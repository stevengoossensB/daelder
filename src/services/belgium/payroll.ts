import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { PAYROLL_COSTS, PAYROLL_DEBTS, PAYROLL_KEYS, type PayrollTotals, payrollComparison, payrollEntry } from '@/core/belgium/payroll';
import { MoneyError } from '@/core/money';
import { ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { requireCountry } from '../country';
import { type Ctx, ServiceError, notFound } from '../context';
import { insertManualEntryDraft } from '../manual-entries';
import { mutate, parseInput, read } from '../run';
import { loadYearInput, saveYearInput } from './year-inputs';

/**
 * The payroll totals of the social secretariat against the books and the bank (docs/beslissingen-belgie.md BE38). The entry
 * comes from the documents; a difference is never booked away but explained by somebody.
 */

const ONLY = 'De loonafstemming';
const KIND = 'payroll';

interface Statement extends PayrollTotals {
  manualEntryId: string;
}
interface Saved {
  noWages: boolean;
  /** By period: 2026 for a whole year, 2026-03 for a month. */
  statements: Record<string, Statement>;
  explanations: Record<string, { differenceCents: number; name: string; text: string }>;
}
const EMPTY: Saved = { noWages: false, statements: {}, explanations: {} };

const cents = z.number().int();
const totals = { staffGrossCents: cents, directorGrossCents: cents, employerCents: cents, employeeCents: cents, withholdingCents: cents, otherCents: cents, netCents: cents };
export const payrollYearSchema = z.object({
  year: z.number().int(),
  noWages: z.boolean(),
  statements: z.array(z.object({ period: z.string(), ...totals, manualEntryId: z.uuid(), status: z.enum(['draft', 'posted']) })),
  rows: z.array(
    z.object({
      key: z.enum(PAYROLL_KEYS),
      documentCents: cents,
      bookedCents: cents.describe('Kosten: geboekt. Schulden: betaald.'),
      openingCents: cents,
      paidJanuaryCents: cents.describe('Betaald in januari na het jaar.'),
      differenceCents: cents,
      explanation: z.object({ name: z.string(), text: z.string() }).nullable(),
    }),
  ),
  /** Nothing is left to do for this year. */
  done: z.boolean(),
  todo: z.array(z.string()),
});
export type PayrollYear = z.infer<typeof payrollYearSchema>;

const saved = async (tx: Tx, ctx: Ctx, year: number): Promise<Saved> => ({ ...EMPTY, ...(await loadYearInput<Saved>(tx, ctx, KIND, year)) });

/** The statements whose entry is still there: a deleted draft or a reversed entry no longer counts. */
async function live(tx: Tx, ctx: Ctx, s: Saved): Promise<(Statement & { period: string; status: 'draft' | 'posted' })[]> {
  const all = Object.entries(s.statements);
  if (all.length === 0) return [];
  const r = await tx.execute<{ id: string; status: 'draft' | 'posted' }>(sql`
    select m.id, m.status from manual_entries m
     where m.administration_id = ${ctx.administrationId} and m.id in (${sql.join(all.map(([, t]) => sql`${t.manualEntryId}::uuid`), sql`, `)})
       and not exists (select 1 from journal_entries o join journal_entries v on v.administration_id = o.administration_id and v.reverses_entry_id = o.id where o.administration_id = m.administration_id and o.manual_entry_id = m.id)`);
  const status = new Map(r.rows.map((x) => [x.id, x.status]));
  return all.flatMap(([period, t]) => (status.has(t.manualEntryId) ? [{ ...t, period, status: status.get(t.manualEntryId)! }] : [])).sort((a, b) => a.period.localeCompare(b.period));
}

async function load(tx: Tx, ctx: Ctx, year: number): Promise<PayrollYear> {
  const s = await saved(tx, ctx, year);
  const statements = await live(tx, ctx, s);
  // In an imported year (BE57) nothing says which entry came from the bank: what lowers the debt there is a payment.
  const payment = sql`(e.bank_transaction_id is not null or (e.source_type = 'ledger_import' and l.amount_cents > 0))`;
  const r = await tx.execute<{ code: string; year: string; opening: string; paid: string; january: string }>(sql`
    select a.code,
           coalesce(sum(l.amount_cents) filter (where e.date >= ${`${year}-01-01`}::date and e.date <= ${`${year}-12-31`}::date and e.source_type not in ('year_close', 'opening_balance')), 0)::text as year,
           coalesce(sum(l.amount_cents) filter (where e.date < ${`${year}-01-01`}::date or (e.source_type = 'opening_balance' and e.date <= ${`${year}-12-31`}::date)), 0)::text as opening,
           coalesce(sum(l.amount_cents) filter (where e.date >= ${`${year}-01-01`}::date and e.date <= ${`${year}-12-31`}::date and ${payment}), 0)::text as paid,
           coalesce(sum(l.amount_cents) filter (where e.date >= ${`${year + 1}-01-01`}::date and e.date <= ${`${year + 1}-01-31`}::date and ${payment}), 0)::text as january
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where l.administration_id = ${ctx.administrationId} and a.code in (${sql.join(PAYROLL_KEYS.map((c) => sql`${c}`), sql`, `)}) group by a.code`);
  const of = (code: string, f: 'year' | 'opening' | 'paid' | 'january') => Number(r.rows.find((x) => x.code === code)?.[f] ?? 0);
  const pick = <K extends string>(codes: readonly K[], f: 'year' | 'opening' | 'paid' | 'january', sign = 1) => Object.fromEntries(codes.map((c) => [c, sign === 1 ? of(c, f) : 0 - of(c, f)])) as Record<K, number>;
  const rows = payrollComparison(statements, { costs: pick(PAYROLL_COSTS, 'year'), opening: pick(PAYROLL_DEBTS, 'opening', -1), paid: pick(PAYROLL_DEBTS, 'paid'), paidJanuary: pick(PAYROLL_DEBTS, 'january') }).map((row) => {
    const e = s.explanations[row.key];
    // An explanation is for this difference; when the amount changes it has to be looked at again.
    return { ...row, explanation: e && e.differenceCents === row.differenceCents && row.differenceCents !== 0 ? { name: e.name, text: e.text } : null };
  });
  const todo: string[] = [];
  const drafts = statements.filter((t) => t.status === 'draft').length;
  const open = rows.filter((x) => x.differenceCents !== 0 && !x.explanation).length;
  const used = rows.some((x) => x.bookedCents !== 0 || x.openingCents !== 0);
  if (statements.length === 0 && !s.noWages) todo.push('Vul de totalen van het sociaal secretariaat in, of duid aan dat er geen lonen waren.');
  if (s.noWages && used) todo.push('Er staan bedragen op de loonrekeningen, maar het jaar is aangeduid als een jaar zonder lonen.');
  if (drafts > 0) todo.push(`${drafts} ${drafts === 1 ? 'boeking is' : 'boekingen zijn'} nog een concept.`);
  if (open > 0) todo.push(`${open} ${open === 1 ? 'verschil heeft' : 'verschillen hebben'} nog geen uitleg.`);
  return { year, noWages: s.noWages, statements: statements.map(({ manualEntryId, period, status, ...t }) => ({ period, ...t, manualEntryId, status })), rows, done: todo.length === 0, todo };
}

const year = z.number().int().min(2020).max(2999);
const idempotencyKey = z.string().min(1).max(200).optional();
const yearInput = z.object({ year }).strict();
const lock = (tx: Tx, ctx: Ctx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`payroll:${ctx.administrationId}`}, 0))`);

export async function getPayroll(ctx: Ctx, input: z.input<typeof yearInput>): Promise<PayrollYear> {
  const q = parseInput(yearInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    return load(tx, ctx, q.year);
  });
}

const amount = z.number().int().min(0).max(1e12);
export const savePayrollInput = z
  .object({
    /** 2026 for a whole year, 2026-03 for a month. */
    period: z.string().regex(/^20[2-9]\d(-(0[1-9]|1[0-2]))?$/),
    staffGrossCents: amount.default(0),
    directorGrossCents: amount.default(0),
    employerCents: amount.default(0),
    employeeCents: amount.default(0),
    withholdingCents: amount.default(0),
    otherCents: amount.default(0),
    netCents: amount.default(0),
    idempotencyKey,
  })
  .strict();

const lastDay = (period: string) => (period.length === 4 ? `${period}-12-31` : new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 0)).toISOString().slice(0, 10));

/** Keeps the totals of one document and prepares its memoriaal entry. */
export async function savePayrollStatement(ctx: Ctx, input: z.input<typeof savePayrollInput>): Promise<PayrollYear> {
  const { idempotencyKey: key, period, ...t } = parseInput(savePayrollInput, input);
  const y = Number(period.slice(0, 4));
  let lines: ReturnType<typeof payrollEntry>;
  try {
    lines = payrollEntry(t);
  } catch (e) {
    if (e instanceof MoneyError) throw new ServiceError('validation', e.message);
    throw e;
  }
  if (lines.length === 0) throw new ServiceError('validation', 'Vul de bedragen van het document in.');
  return mutate(ctx, { action: 'payroll.save', entityType: 'manual_entry', input: { period, ...t }, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const s = await saved(tx, ctx, y);
    const existing = await live(tx, ctx, s);
    if (existing.some((x) => x.period === period)) throw new ServiceError('conflict', 'Voor deze periode is er al een loonboeking. Verwijder het concept bij Memoriaal, of boek de definitieve boeking tegen, en vul ze dan opnieuw in.');
    if (existing.some((x) => (x.period.length === 4) !== (period.length === 4))) throw new ServiceError('conflict', 'Kies voor een jaar of een jaartotaal, of maandtotalen. Allebei telt de lonen dubbel.');
    const accounts = new Map((await tx.select({ id: ledgerAccounts.id, code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId))).map((a) => [a.code, a.id]));
    const draft = await insertManualEntryDraft(tx, ctx, {
      date: lastDay(period),
      description: `Lonen ${period}`,
      lines: lines.map((l) => {
        const id = accounts.get(l.account);
        if (!id) throw notFound(`Grootboekrekening ${l.account}`);
        return { ledgerAccountId: id, amountCents: l.cents, description: null, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null };
      }),
    });
    const kept = Object.fromEntries(existing.map((x) => [x.period, s.statements[x.period]!]));
    await saveYearInput(tx, ctx, KIND, y, { ...s, noWages: false, statements: { ...kept, [period]: { ...t, manualEntryId: draft.id } } });
    return { result: await load(tx, ctx, y), entityId: draft.id, summary: { period } };
  });
}

export const setNoWagesInput = z.object({ year, noWages: z.boolean(), idempotencyKey }).strict();

export async function setNoWages(ctx: Ctx, input: z.input<typeof setNoWagesInput>): Promise<PayrollYear> {
  const { idempotencyKey: key, ...data } = parseInput(setNoWagesInput, input);
  return mutate(ctx, { action: 'payroll.no_wages', entityType: 'year_inputs', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const s = await saved(tx, ctx, data.year);
    if (data.noWages && (await live(tx, ctx, s)).length > 0) throw new ServiceError('conflict', 'Er zijn al loonboekingen voor dit jaar.');
    const id = await saveYearInput(tx, ctx, KIND, data.year, { ...s, noWages: data.noWages });
    return { result: await load(tx, ctx, data.year), entityId: id, summary: data };
  });
}

export const explainPayrollInput = z.object({ year, key: z.enum(PAYROLL_KEYS), differenceCents: z.number().int(), name: z.string().trim().min(2).max(200), text: z.string().trim().min(3).max(1000), idempotencyKey }).strict();

/** Somebody explains a difference; the amount has to be the one on the screen. */
export async function explainPayrollDifference(ctx: Ctx, input: z.input<typeof explainPayrollInput>): Promise<PayrollYear> {
  const { idempotencyKey: k, ...data } = parseInput(explainPayrollInput, input);
  return mutate(ctx, { action: 'payroll.explain', entityType: 'year_inputs', input: data, idempotencyKey: k }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const row = (await load(tx, ctx, data.year)).rows.find((r) => r.key === data.key)!;
    if (row.differenceCents === 0 || row.differenceCents !== data.differenceCents) throw new ServiceError('conflict', 'Dit verschil is intussen veranderd. Bekijk het opnieuw.');
    const s = await saved(tx, ctx, data.year);
    const id = await saveYearInput(tx, ctx, KIND, data.year, { ...s, explanations: { ...s.explanations, [data.key]: { differenceCents: data.differenceCents, name: data.name, text: data.text } } });
    return { result: await load(tx, ctx, data.year), entityId: id, summary: { year: data.year, key: data.key, differenceCents: data.differenceCents } };
  });
}
