import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { vatPeriod } from '@/core/belgium/periods';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { type CheckedEntry, type CheckedPayment, DAYS_SAME_REFERENCE, VAT_CHECKS, type VatExplanation, vatCheck } from '@/core/vat-check';
import { shiftDate } from '@/core/vat-closing';
import { yearCheckExplanations } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from './context';
import { countryOf } from './country';
import { needsDocument } from './payment-documents';
import { mutate, parseInput, read } from './run';
import { loadVatPeriod } from './vat-period';

/**
 * The check before a VAT return (docs/beslissingen-belgie.md BE77), for both countries. The questions are in
 * src/core/vat-check.ts. An explanation is stored with those of the yearly check, under a key of its own.
 */

const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);
const explanationSchema = z.object({ key: z.string(), fingerprint: z.string(), reason: z.string(), by: z.string().nullable(), at: z.string() });

export const vatCheckSchema = z.object({
  from: z.string(),
  to: z.string(),
  hasVatReturns: z.boolean().describe('false: deze administratie doet geen btw-aangifte, dus er is niets na te kijken.'),
  open: z.number().int().describe('Punten zonder geldige uitleg.'),
  findings: z.array(
    z.object({
      key: z.string(),
      kind: z.enum(VAT_CHECKS),
      date: z.string().describe('De btw-datum van de boeking, of de datum van de laatste betaling.'),
      message: z.string(),
      fingerprint: z.string(),
      amountCents: z.number().int().describe('De afgetrokken btw, of bij double_payment het betaalde bedrag; positief.'),
      href: z.string().describe('Het scherm in de app met de boeking.'),
      explanation: explanationSchema.nullable().describe('Waarom het klopt, volgens de gebruiker.'),
      outdatedExplanation: explanationSchema.nullable().describe('Een uitleg van voor de cijfers veranderden; telt niet meer.'),
    }),
  ),
});
export type VatCheckView = z.infer<typeof vatCheckSchema>;
export type VatCheckFinding = VatCheckView['findings'][number];

interface EntryRow extends Record<string, unknown> {
  id: string;
  date: string;
  description: string;
  source_type: CheckedEntry['sourceType'];
  source_id: string | null;
  has_document: boolean | null;
  deducted: string;
  supplier: CheckedEntry['supplier'];
  lines: CheckedEntry['lines'];
}

/** The bookings with a purchase VAT code that still stand; one that is reversed and its reversal cancel out. */
async function loadEntries(tx: Tx, ctx: Ctx, from: string, to: string): Promise<CheckedEntry[]> {
  const r = await tx.execute<EntryRow>(sql`
    select e.id, e.vat_date::text as date, e.description, e.source_type, coalesce(e.purchase_document_id, e.bank_transaction_id, e.manual_entry_id) as source_id,
           case e.source_type
             when 'purchase_document' then d.document_id is not null
             when 'bank_transaction' then exists (select 1 from payment_documents p where p.administration_id = e.administration_id and p.bank_transaction_id = e.bank_transaction_id)
           end as has_document,
           x.deducted::text, x.lines,
           case when c.id is not null then json_build_object('name', c.company_name, 'countryCode', c.country_code, 'vatId', c.vat_id) end as supplier
      from journal_entries e
      left join purchase_documents d on d.administration_id = e.administration_id and d.id = e.purchase_document_id
      left join bank_transactions t on t.administration_id = e.administration_id and t.id = e.bank_transaction_id
      left join contact_ibans i on i.administration_id = t.administration_id and i.iban = t.counterparty_iban
      left join contacts c on c.administration_id = e.administration_id and c.id = coalesce(d.contact_id, i.contact_id)
      cross join lateral (
        select coalesce(sum(l.amount_cents) filter (where l.vat_component = 'vat' and l.vat_rubric in ('5b', '59')), 0) as deducted,
               json_agg(json_build_object('account', a.code || ' ' || a.name, 'mechanism', v.mechanism, 'baseRubric', v.base_rubric, 'vatRubric', v.vat_rubric,
                 'bps', case when v.deduction_rubric is null then 0 else v.deductible_bps end,
                 'usualBps', case when u.id is null then null when u.deduction_rubric is null then 0 else u.deductible_bps end) order by l.line_no)
                 filter (where a.system_role is distinct from 'vat_receivable' and a.system_role is distinct from 'vat_payable') as lines
          from journal_lines l
          join vat_codes v on v.administration_id = l.administration_id and v.id = l.vat_code_id and v.direction = 'purchase'
          join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
          left join vat_codes u on u.administration_id = a.administration_id and u.id = a.default_vat_code_id and u.direction = 'purchase'
         where l.administration_id = e.administration_id and l.entry_id = e.id) x
     where e.administration_id = ${ctx.administrationId} and e.vat_date between ${from}::date and ${to}::date
       and e.source_type in ('purchase_document', 'bank_transaction', 'private_payment', 'manual') and x.deducted > 0
       and e.reverses_entry_id is null and not exists (select 1 from journal_entries z where z.administration_id = e.administration_id and z.reverses_entry_id = e.id)
     order by e.vat_date, e.id`);
  return r.rows.map((e) => ({
    id: e.id,
    date: e.date,
    description: e.description,
    sourceType: e.source_type,
    sourceId: e.source_id,
    supplier: e.supplier,
    hasDocument: e.has_document,
    deductedVatCents: Number(e.deducted),
    lines: e.lines ?? [],
  }));
}

/** The bank transactions with a counterparty account whose amount occurs more than once for it. */
async function loadPayments(tx: Tx, ctx: Ctx, belgian: boolean, from: string, to: string): Promise<CheckedPayment[]> {
  const r = await tx.execute<{ id: string; date: string; amount: string; name: string | null; iban: string; reference: string | null; documents: string[]; booked: boolean; cost: boolean }>(sql`
    with t as (
      select *, count(*) over (partition by counterparty_iban, abs(amount_cents)) as n from bank_transactions
       where administration_id = ${ctx.administrationId} and counterparty_iban is not null and booking_date between ${from}::date and ${to}::date)
    select t.id, t.booking_date::text as date, t.amount_cents::text as amount, t.counterparty_name as name, t.counterparty_iban as iban, t.payment_reference as reference,
           array(select distinct l.purchase_document_id::text from journal_lines l where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id and l.purchase_document_id is not null) as documents,
           t.journal_entry_id is not null as booked,
           t.amount_cents < 0 and (t.journal_entry_id is null or exists (
             select 1 from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
              where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id and (l.purchase_document_id is not null or l.vat_rubric in ('5b', '59') or (${needsDocument(belgian)})))) as cost
      from t where t.n > 1`);
  return r.rows.map((t) => ({ id: t.id, date: t.date, amountCents: Number(t.amount), name: t.name, iban: t.iban, reference: t.reference, documentIds: t.documents, booked: t.booked, cost: t.cost }));
}

async function loadExplanations(tx: Tx, ctx: Ctx, y: number): Promise<VatExplanation[]> {
  const r = await tx.execute<{ key: string; fingerprint: string; reason: string; name: string | null; at: string }>(sql`
    select x.finding_key as key, x.fingerprint, x.reason, u.name, to_json(x.created_at) #>> '{}' as at
      from year_check_explanations x left join auth.users u on u.id = x.created_by_user_id
     where x.administration_id = ${ctx.administrationId} and x.year = ${y} and x.finding_key like 'vat\\_check:%'`);
  return r.rows.map((e) => ({ key: e.key, fingerprint: e.fingerprint, reason: e.reason, by: e.name, at: new Date(e.at).toISOString() }));
}

interface Period {
  year: number;
  quarter?: number | undefined;
  month?: number | undefined;
}

async function load(tx: Tx, ctx: Ctx, p: Period): Promise<VatCheckView> {
  const part = p.month ? vatPeriod('month', p.year, p.month) : p.quarter ? vatPeriod('quarter', p.year, p.quarter) : { start: `${p.year}-01-01`, end: `${p.year}-12-31` };
  const [from, to] = [part.start, part.end];
  if ((await loadVatPeriod(tx, ctx.administrationId)) === 'none') return { from, to, hasVatReturns: false, open: 0, findings: [] };
  const home = await countryOf(tx, ctx.administrationId);
  const payments = await loadPayments(tx, ctx, home === 'BE', shiftDate(from, -DAYS_SAME_REFERENCE), shiftDate(to, DAYS_SAME_REFERENCE));
  return { from, to, hasVatReturns: true, ...vatCheck({ home, from, to, entries: await loadEntries(tx, ctx, from, to), payments }, await loadExplanations(tx, ctx, p.year)) };
}

export const getVatCheckInput = z
  .object({ year, quarter: z.number().int().min(1).max(4).optional(), month: z.number().int().min(1).max(12).optional() })
  .strict()
  .refine((p) => p.quarter === undefined || p.month === undefined, { error: 'Geef een kwartaal of een maand, niet allebei.' });

/** What to look at before the return of a quarter or a month, or in the whole year. */
export async function getVatCheck(ctx: Ctx, input: z.input<typeof getVatCheckInput>): Promise<VatCheckView> {
  const q = parseInput(getVatCheckInput, input);
  return read(ctx, (tx) => load(tx, ctx, q));
}

const key = z.string().startsWith('vat_check:').max(200);
export const explainVatFindingInput = z.object({ year, key, fingerprint: z.string().max(2000), reason: z.string().trim().min(3).max(1000) }).strict();

/** Marks a finding as right, with a reason and the name of the user. App only, as for the yearly check (BE32). */
export async function explainVatFinding(ctx: Ctx, input: z.input<typeof explainVatFindingInput>): Promise<{ key: string }> {
  const data = parseInput(explainVatFindingInput, input);
  return mutate(ctx, { action: 'vat_check.explain', entityType: 'vat_check', input: data }, async (tx) => {
    const finding = (await load(tx, ctx, { year: data.year })).findings.find((f) => f.key === data.key);
    if (!finding || finding.fingerprint !== data.fingerprint) throw new ServiceError('conflict', 'Dit punt is intussen veranderd. Kijk het opnieuw na.');
    await remove(tx, ctx, data);
    await tx.insert(yearCheckExplanations).values({ administrationId: ctx.administrationId, year: data.year, findingKey: data.key, fingerprint: data.fingerprint, reason: data.reason, createdByUserId: ctx.userId });
    return { result: { key: data.key }, summary: { year: data.year, key: data.key } };
  });
}

const remove = (tx: Tx, ctx: Ctx, d: { year: number; key: string }) =>
  tx.delete(yearCheckExplanations).where(and(eq(yearCheckExplanations.administrationId, ctx.administrationId), eq(yearCheckExplanations.year, d.year), eq(yearCheckExplanations.findingKey, d.key)));

/** Takes an explanation back. App only. */
export async function withdrawVatExplanation(ctx: Ctx, input: { year: number; key: string }): Promise<{ key: string }> {
  const data = parseInput(z.object({ year, key }).strict(), input);
  return mutate(ctx, { action: 'vat_check.withdraw', entityType: 'vat_check', input: data }, async (tx) => {
    await remove(tx, ctx, data);
    return { result: { key: data.key }, summary: data };
  });
}
