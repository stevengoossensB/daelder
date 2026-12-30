import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type BudgetReport, type MonthCents, actualMonths, budgetReport, canHaveBudget, changedBy, spreadYear } from '@/core/budget';
import type { ReportAccount } from '@/core/reports';
import { today } from '@/core/today';
import { budgetMonths, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { bookkeepingStart } from './closing';
import { type Ctx, ServiceError, notFound } from './context';
import { loadBooks, loadLines } from './reports';
import { mutate, parseInput, read } from './run';

/**
 * A budget per account per year next to the books, for both countries (docs/beslissingen-belgie.md BE97). A plan: it makes
 * no journal entry, and no other report reads it.
 */

const cents = z.number().int();
const totalsSchema = z.object({
  yearCents: cents.describe('Budget van het hele jaar.'),
  budgetCents: cents.describe('Budget van januari tot en met throughMonth.'),
  actualCents: cents.describe('Geboekt van januari tot en met throughMonth.'),
  differenceCents: cents.describe('Geboekt min budget. Bij kosten is positief dus meer uitgegeven dan gepland.'),
  lastYearCents: cents.describe('Het hele jaar ervoor; 0 als er toen geen boekhouding was.'),
});
const rowSchema = totalsSchema.extend({ accountId: z.uuid(), code: z.string(), name: z.string(), monthCents: z.array(cents).nullable().describe('Budget per maand, januari eerst; null zonder budget voor deze rekening.') });

export const budgetSchema = z.object({
  year: z.number().int(),
  throughMonth: z.number().int().describe('Tot en met welke maand budget en boeken worden vergeleken.'),
  hasBudget: z.boolean(),
  hasLastYear: z.boolean().describe('false: er is geen boekhouding van een jaar eerder.'),
  lastYearComplete: z.boolean().describe('false: de boekhouding begon pas in de loop van dat jaar, of dat jaar is nog niet voorbij.'),
  revenue: z.array(rowSchema).describe('Omzet, positief.'),
  expenses: z.array(rowSchema).describe('Kosten, positief, zonder de belasting op de winst.'),
  revenueTotals: totalsSchema,
  expenseTotals: totalsSchema,
  resultTotals: totalsSchema.describe('Omzet min kosten, voor de belasting op de winst.'),
});
export type Budget = z.infer<typeof budgetSchema>;

const year = z.number().int().min(2000).max(2999);
export const getBudgetInput = z.object({ year, throughMonth: z.number().int().min(1).max(12).optional() }).strict();

const amount = cents.min(-1_000_000_000_000).max(1_000_000_000_000);
const lineInput = z.union([
  z.object({ ledgerAccountId: z.uuid(), monthCents: z.array(amount).length(12) }).strict(),
  z.object({ ledgerAccountId: z.uuid(), yearCents: amount, spread: z.enum(['even', 'last_year']).optional() }).strict(),
]);
export const saveBudgetInput = z.object({ year, lines: z.array(lineInput).min(1).max(200), idempotencyKey: z.string().min(1).max(200).optional() }).strict();
export const startBudgetInput = z.object({ year, changeBps: z.number().int().min(-10_000).max(100_000).optional(), idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** The last month that is over; the whole year for another year. In January there is only January. */
export function lastFullMonth(ofYear: number, on = today()): number {
  return Number(on.slice(0, 4)) === ofYear ? Math.max(1, Number(on.slice(5, 7)) - 1) : 12;
}

async function loadMonths(tx: Tx, ctx: Ctx, accounts: readonly ReportAccount[], ofYear: number): Promise<Map<string, number[]>> {
  const ids = accounts.filter(canHaveBudget).map((a) => a.id);
  return actualMonths(accounts, await loadLines(tx, ctx.administrationId, { dateFrom: `${ofYear}-01-01`, dateTo: `${ofYear}-12-31`, accountIds: ids }), ofYear);
}

async function loadBudget(tx: Tx, ctx: Ctx, ofYear: number): Promise<Map<string, number[]>> {
  const rows = await tx.select().from(budgetMonths).where(and(eq(budgetMonths.administrationId, ctx.administrationId), eq(budgetMonths.year, ofYear)));
  const out = new Map<string, number[]>();
  for (const r of rows) {
    const months = out.get(r.ledgerAccountId) ?? Array.from({ length: 12 }, () => 0);
    months[r.month - 1] = r.amountCents;
    out.set(r.ledgerAccountId, months);
  }
  return out;
}

async function view(tx: Tx, ctx: Ctx, ofYear: number, throughMonth = lastFullMonth(ofYear)): Promise<Budget> {
  const { accounts } = await loadBooks(tx, ctx.administrationId);
  const budget = await loadBudget(tx, ctx, ofYear);
  const start = await bookkeepingStart(tx, ctx);
  const report: BudgetReport = budgetReport(accounts, budget, await loadMonths(tx, ctx, accounts, ofYear), await loadMonths(tx, ctx, accounts, ofYear - 1), throughMonth);
  return {
    year: ofYear,
    throughMonth,
    hasBudget: budget.size > 0,
    hasLastYear: start !== null && start <= `${ofYear - 1}-12-31` && ofYear - 1 <= Number(today().slice(0, 4)),
    lastYearComplete: start !== null && start <= `${ofYear - 1}-01-01` && today() > `${ofYear - 1}-12-31`,
    ...report,
  };
}

export async function getBudget(ctx: Ctx, input: z.input<typeof getBudgetInput>): Promise<Budget> {
  const q = parseInput(getBudgetInput, input);
  return read(ctx, (tx) => view(tx, ctx, q.year, q.throughMonth));
}

async function loadArchived(tx: Tx, ctx: Ctx): Promise<Set<string>> {
  const rows = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), isNotNull(ledgerAccounts.archivedAt)));
  return new Set(rows.map((a) => a.id));
}

/** The accounts that can have a budget, for the choice in the form. */
export async function listBudgetAccounts(ctx: Ctx): Promise<{ id: string; label: string }[]> {
  return read(ctx, async (tx) => {
    const { accounts } = await loadBooks(tx, ctx.administrationId);
    const gone = await loadArchived(tx, ctx);
    return accounts.filter((a) => canHaveBudget(a) && !gone.has(a.id)).map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }));
  });
}

export interface BudgetAccount {
  id: string;
  label: string;
  monthCents: number[] | null;
  /** Null without a bookkeeping a year earlier. */
  lastYearMonthCents: number[] | null;
}

/** One account with its months, for the form. */
export async function getBudgetAccount(ctx: Ctx, input: { year: number; ledgerAccountId: string }): Promise<BudgetAccount> {
  const q = parseInput(z.object({ year, ledgerAccountId: z.uuid() }).strict(), input);
  return read(ctx, async (tx) => {
    const { accounts } = await loadBooks(tx, ctx.administrationId);
    const a = accounts.find((x) => x.id === q.ledgerAccountId);
    if (!a || !canHaveBudget(a)) throw notFound('Rekening');
    const start = await bookkeepingStart(tx, ctx);
    const before = start !== null && start <= `${q.year - 1}-12-31` ? ((await loadMonths(tx, ctx, accounts, q.year - 1)).get(a.id) ?? Array.from({ length: 12 }, () => 0)) : null;
    return { id: a.id, label: `${a.code} ${a.name}`, monthCents: (await loadBudget(tx, ctx, q.year)).get(a.id) ?? null, lastYearMonthCents: before };
  });
}

async function write(tx: Tx, ctx: Ctx, ofYear: number, lines: readonly (readonly [string, MonthCents])[]): Promise<void> {
  const values = lines.flatMap(([ledgerAccountId, months]) => months.map((amountCents, i) => ({ administrationId: ctx.administrationId, year: ofYear, ledgerAccountId, month: i + 1, amountCents })));
  // In parts: one statement cannot hold the parameters of a whole chart of accounts.
  for (let i = 0; i < values.length; i += 1_200) {
    await tx
      .insert(budgetMonths)
      .values(values.slice(i, i + 1_200))
      .onConflictDoUpdate({ target: [budgetMonths.administrationId, budgetMonths.year, budgetMonths.ledgerAccountId, budgetMonths.month], set: { amountCents: sql`excluded.amount_cents` } });
  }
}

/** Sets the budget of the given accounts; the others stay as they are. */
export async function saveBudget(ctx: Ctx, input: z.input<typeof saveBudgetInput>): Promise<Budget> {
  const { idempotencyKey, ...q } = parseInput(saveBudgetInput, input);
  return mutate(ctx, { action: 'budget.save', entityType: 'budget', input: q, idempotencyKey }, async (tx) => {
    const ids = q.lines.map((l) => l.ledgerAccountId);
    if (new Set(ids).size !== ids.length) throw new ServiceError('validation', 'Elke rekening staat er een keer in.');
    const { accounts } = await loadBooks(tx, ctx.administrationId);
    const known = new Map(accounts.map((a) => [a.id, a]));
    const gone = await loadArchived(tx, ctx);
    for (const id of ids) {
      const a = known.get(id);
      if (!a) throw notFound('Rekening');
      if (!canHaveBudget(a)) throw new ServiceError('validation', `Rekening ${a.code} kan geen budget hebben. Kies een rekening van omzet of kosten.`);
      if (gone.has(id)) throw new ServiceError('validation', `Rekening ${a.code} is gearchiveerd. Haal ze eerst terug bij Grootboek.`);
    }
    const before = q.lines.some((l) => 'yearCents' in l && l.spread === 'last_year') ? await loadMonths(tx, ctx, accounts, q.year - 1) : new Map<string, number[]>();
    await write(tx, ctx, q.year, q.lines.map((l) => [l.ledgerAccountId, 'monthCents' in l ? l.monthCents : spreadYear(l.yearCents, l.spread === 'last_year' ? before.get(l.ledgerAccountId) : undefined)] as const));
    return { result: await view(tx, ctx, q.year), entityId: String(q.year), summary: { year: q.year, accounts: q.lines.length } };
  });
}

/** Last year as a start, with a percentage more or less. An account that already has a budget keeps it. */
export async function startBudgetFromLastYear(ctx: Ctx, input: z.input<typeof startBudgetInput>): Promise<Budget> {
  const { idempotencyKey, ...q } = parseInput(startBudgetInput, input);
  return mutate(ctx, { action: 'budget.save', entityType: 'budget', input: { ...q, start: true }, idempotencyKey }, async (tx) => {
    const { accounts } = await loadBooks(tx, ctx.administrationId);
    const before = await loadMonths(tx, ctx, accounts, q.year - 1);
    if (before.size === 0) throw new ServiceError('validation', `In ${q.year - 1} staan geen omzet of kosten. Vul het budget per rekening in.`);
    const has = await loadBudget(tx, ctx, q.year);
    const gone = await loadArchived(tx, ctx);
    const lines = [...before].filter(([id]) => !has.has(id) && !gone.has(id)).map(([id, months]) => [id, changedBy(months, q.changeBps ?? 0)] as const);
    if (lines.length === 0) throw new ServiceError('validation', `Elke rekening met boekingen in ${q.year - 1} heeft al een budget.`);
    await write(tx, ctx, q.year, lines);
    return { result: await view(tx, ctx, q.year), entityId: String(q.year), summary: { year: q.year, accounts: lines.length, changeBps: q.changeBps ?? 0 } };
  });
}
