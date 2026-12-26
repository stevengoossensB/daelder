import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { vatPeriodName, vatPeriodsToClose } from '@/core/belgium/periods';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { today } from '@/core/today';
import { quartersToClose } from '@/core/vat-closing';
import { type BankFacts, YEAR_STEPS, type YearFacts, yearCheck } from '@/core/year-check';
import { yearCheckExplanations } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { loadAccruals } from './belgium/accruals';
import { registerAgainstLedger } from './belgium/fixed-assets';
import { loadVatPeriods } from './belgium/periods';
import { bookkeepingStart, isLocked, periodCounts } from './closing';
import { type Ctx, ServiceError } from './context';
import { countryOf } from './country';
import { mutate, parseInput, read } from './run';
import { loadVatPeriod } from './vat-period';

/**
 * The yearly check (docs/beslissingen-belgie.md BE32): whether the books of a year are complete, for both countries.
 * It reads the journal and the source tables and has no rules of its own about bookkeeping; the rules about what is
 * missing are in src/core/year-check.ts.
 */

const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);
const explanationSchema = z.object({ key: z.string(), fingerprint: z.string(), reason: z.string(), by: z.string().nullable(), at: z.string() });

export const yearCheckSchema = z.object({
  year: z.number().int(),
  steps: z.array(
    z.object({
      step: z.enum(YEAR_STEPS),
      title: z.string(),
      /** `todo`: something has to change. `check`: look at it, and fix or explain it. `not_yet`: the year is not over. */
      status: z.enum(['done', 'todo', 'check', 'not_yet']),
      findings: z.array(
        z.object({
          key: z.string(),
          step: z.enum(YEAR_STEPS),
          severity: z.enum(['todo', 'check']),
          message: z.string(),
          fingerprint: z.string(),
          href: z.string(),
          explanation: explanationSchema.nullable(),
          /** An explanation of before the facts changed; it no longer counts. */
          outdatedExplanation: explanationSchema.nullable(),
        }),
      ),
    }),
  ),
  /** The first step that still needs something. */
  next: z.enum(YEAR_STEPS).nullable(),
});
export type YearCheckView = z.infer<typeof yearCheckSchema>;

async function bankFacts(tx: Tx, ctx: Ctx, y: number): Promise<BankFacts[]> {
  const [first, last] = [`${y}-01-01`, `${y}-12-31`];
  const accounts = await tx.execute<{ id: string; name: string; archived: boolean; unprocessed: number; first_day: string | null; months: number[] }>(sql`
    select b.id, b.name, b.archived_at is not null as archived,
           (select count(*)::int from bank_transactions t where t.administration_id = b.administration_id and t.bank_account_id = b.id and t.journal_entry_id is null and t.booking_date between ${first}::date and ${last}::date) as unprocessed,
           least((select min(t.booking_date) from bank_transactions t where t.administration_id = b.administration_id and t.bank_account_id = b.id),
                 (select min(i.period_start) from bank_imports i where i.administration_id = b.administration_id and i.bank_account_id = b.id))::text as first_day,
           coalesce((select array_agg(m order by m) from generate_series(1, 12) m
             where exists (select 1 from bank_transactions t where t.administration_id = b.administration_id and t.bank_account_id = b.id
                            and t.booking_date >= make_date(${y}, m, 1) and t.booking_date < make_date(${y}, m, 1) + interval '1 month')
                or exists (select 1 from bank_imports i where i.administration_id = b.administration_id and i.bank_account_id = b.id
                            and i.period_start <= (make_date(${y}, m, 1) + interval '1 month' - interval '1 day')::date and i.period_end >= make_date(${y}, m, 1))), '{}') as months
      from bank_accounts b where b.administration_id = ${ctx.administrationId} order by b.name`);
  // One import per start date: the same statement can be imported twice.
  const imports = await tx.execute<{ account: string; start: string; opening: string; stored: string }>(sql`
    with i as (
      select distinct on (bank_account_id, period_start) bank_account_id, period_start, opening_balance_cents
        from bank_imports where administration_id = ${ctx.administrationId} and opening_balance_cents is not null
       order by bank_account_id, period_start, created_at desc),
    n as (select *, lead(period_start) over (partition by bank_account_id order by period_start) as until from i)
    select n.bank_account_id as account, n.period_start::text as start, n.opening_balance_cents::text as opening,
           coalesce((select sum(t.amount_cents) from bank_transactions t where t.administration_id = ${ctx.administrationId} and t.bank_account_id = n.bank_account_id
                      and t.booking_date >= n.period_start and t.booking_date < n.until), 0)::text as stored
      from n order by 1, 2`);
  return accounts.rows.map((a) => ({
    id: a.id,
    name: a.name,
    unprocessed: a.unprocessed,
    months: a.months,
    firstDay: a.first_day,
    archived: a.archived,
    imports: imports.rows.filter((i) => i.account === a.id).map((i) => ({ periodStart: i.start, openingBalanceCents: Number(i.opening), storedUntilNextCents: Number(i.stored) })),
  }));
}

/**
 * Payments booked straight on a cost account. Costs without a document of their own are left out: pay, depreciation,
 * taxes and bank costs in Belgium (classes 62 to 67), accounts without a VAT code in the Netherlands.
 */
async function withoutDocument(tx: Tx, ctx: Ctx, y: number, belgian: boolean): Promise<{ count: number; amountCents: number }> {
  const needsDocument = belgian ? sql`a.code !~ '^6[2-7]'` : sql`a.default_vat_code_id is not null`;
  const r = await tx.execute<{ n: number; amount: string }>(sql`
    select count(*)::int as n, coalesce(-sum(t.amount_cents), 0)::text as amount
      from bank_transactions t
     where t.administration_id = ${ctx.administrationId} and t.booking_date between ${`${y}-01-01`}::date and ${`${y}-12-31`}::date and t.amount_cents < 0
       and exists (select 1 from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
                    where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id and a.type = 'expense' and ${needsDocument} and a.system_role is null)
       and not exists (select 1 from journal_lines l where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id and (l.purchase_document_id is not null or l.sales_invoice_id is not null))`);
  return { count: r.rows[0]?.n ?? 0, amountCents: Number(r.rows[0]?.amount ?? 0) };
}

async function roleBalance(tx: Tx, ctx: Ctx, role: string, until: string): Promise<{ id: string | null; cents: number }> {
  const r = await tx.execute<{ id: string; n: string }>(sql`
    select a.id, coalesce((select sum(l.amount_cents) from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
                            where l.administration_id = a.administration_id and l.ledger_account_id = a.id and e.date <= ${until}::date), 0)::text as n
      from ledger_accounts a where a.administration_id = ${ctx.administrationId} and a.system_role = ${role}`);
  return { id: r.rows[0]?.id ?? null, cents: Number(r.rows[0]?.n ?? 0) };
}

async function openVatPeriods(tx: Tx, ctx: Ctx, y: number, belgian: boolean, start: string | null): Promise<{ label: string; end: string }[]> {
  if (start === null) return [];
  const periods = belgian
    ? vatPeriodsToClose(await loadVatPeriods(tx, ctx, y), start).map((p) => ({ label: vatPeriodName(p), end: p.end }))
    : quartersToClose(y, start).map((q) => ({ label: `kwartaal ${q.quarter}`, end: q.end }));
  const open = [];
  for (const p of periods) if (p.end < today() && !(await isLocked(tx, ctx, p.end, ['vat', 'full']))) open.push(p);
  return open;
}

export async function loadYearFacts(tx: Tx, ctx: Ctx, y: number): Promise<YearFacts> {
  const belgian = (await countryOf(tx, ctx.administrationId)) === 'BE';
  const [first, last] = [`${y}-01-01`, `${y}-12-31`];
  const start = await bookkeepingStart(tx, ctx);
  const until = today() < last ? today() : last;
  const counts = await periodCounts(tx, ctx, first, last);
  const suspense = await roleBalance(tx, ctx, 'suspense', until);
  const transfers = await roleBalance(tx, ctx, 'transfers', until);
  const hasVatReturns = (await loadVatPeriod(tx, ctx.administrationId)) !== 'none';
  const register = belgian ? await registerAgainstLedger(tx, ctx, y) : { missingCents: 0, differences: [] };
  // An accrual belongs to the year of its first entry; the second is in the next year. Neither is a separate draft.
  const accruals = belgian ? await loadAccruals(tx, ctx, { year: y }) : [];
  const drafts = accruals.filter((a) => a.status === 'draft').length;
  const earlier = belgian ? (await loadAccruals(tx, ctx, { year: y - 1 })).filter((a) => a.status === 'draft').length : 0;
  return {
    year: y,
    today: today(),
    bookkeepingStart: start,
    bank: await bankFacts(tx, ctx, y),
    withoutDocument: await withoutDocument(tx, ctx, y, belgian),
    draftPurchases: counts.drafts,
    draftManualEntries: counts.draftManual - drafts - earlier,
    draftSales: counts.draftSales,
    suspenseCents: suspense.cents,
    transfersCents: transfers.cents,
    accountIds: { suspense: suspense.id, transfers: transfers.id },
    openVatPeriods: hasVatReturns ? await openVatPeriods(tx, ctx, y, belgian, start) : [],
    hasVatReturns,
    missingDepreciationCents: register.missingCents,
    assetDifferences: register.differences,
    brokenAccruals: accruals.filter((a) => a.sourceReversed && a.status === 'posted').length,
    draftAccruals: drafts,
    previousYearOpen: start !== null && start < first && !(await isLocked(tx, ctx, `${y - 1}-12-31`, ['full'])),
    closed: await isLocked(tx, ctx, last, ['full']),
  };
}

async function load(tx: Tx, ctx: Ctx, y: number): Promise<YearCheckView> {
  const rows = await tx.execute<{ key: string; fingerprint: string; reason: string; name: string | null; at: string }>(sql`
    select x.finding_key as key, x.fingerprint, x.reason, u.name, to_json(x.created_at) #>> '{}' as at
      from year_check_explanations x left join auth.users u on u.id = x.created_by_user_id
     where x.administration_id = ${ctx.administrationId} and x.year = ${y}`);
  return { year: y, ...yearCheck(await loadYearFacts(tx, ctx, y), rows.rows.map((r) => ({ key: r.key, fingerprint: r.fingerprint, reason: r.reason, by: r.name, at: new Date(r.at).toISOString() }))) };
}

/** What is done and what is missing for a year, step by step. */
export async function getYearCheck(ctx: Ctx, input: { year: number }): Promise<YearCheckView> {
  const q = parseInput(z.object({ year }).strict(), input);
  return read(ctx, (tx) => load(tx, ctx, q.year));
}

export const explainFindingInput = z.object({ year, key: z.string().min(1).max(200), fingerprint: z.string().max(2000), reason: z.string().trim().min(3).max(1000) }).strict();

/** Marks a finding as right, with a reason and the name of the user. App only: it is a judgement of the owner. */
export async function explainFinding(ctx: Ctx, input: z.input<typeof explainFindingInput>): Promise<YearCheckView> {
  const data = parseInput(explainFindingInput, input);
  return mutate(ctx, { action: 'year_check.explain', entityType: 'year_check', input: data }, async (tx) => {
    const finding = (await load(tx, ctx, data.year)).steps.flatMap((s) => s.findings).find((f) => f.key === data.key);
    if (!finding || finding.fingerprint !== data.fingerprint) throw new ServiceError('conflict', 'Dit punt is intussen veranderd. Kijk het opnieuw na.');
    if (finding.severity !== 'check') throw new ServiceError('validation', 'Dit punt los je op; het kan niet met een uitleg worden afgesloten.');
    await remove(tx, ctx, data);
    await tx.insert(yearCheckExplanations).values({ administrationId: ctx.administrationId, year: data.year, findingKey: data.key, fingerprint: data.fingerprint, reason: data.reason, createdByUserId: ctx.userId });
    return { result: await load(tx, ctx, data.year), summary: { year: data.year, key: data.key } };
  });
}

const remove = (tx: Tx, ctx: Ctx, d: { year: number; key: string }) =>
  tx.delete(yearCheckExplanations).where(and(eq(yearCheckExplanations.administrationId, ctx.administrationId), eq(yearCheckExplanations.year, d.year), eq(yearCheckExplanations.findingKey, d.key)));

/** Takes an explanation back. App only. */
export async function withdrawExplanation(ctx: Ctx, input: { year: number; key: string }): Promise<YearCheckView> {
  const data = parseInput(z.object({ year, key: z.string().min(1).max(200) }).strict(), input);
  return mutate(ctx, { action: 'year_check.withdraw', entityType: 'year_check', input: data }, async (tx) => {
    await remove(tx, ctx, data);
    return { result: await load(tx, ctx, data.year), summary: data };
  });
}
