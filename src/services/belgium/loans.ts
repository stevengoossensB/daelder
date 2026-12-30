import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type Instalment,
  LOAN_METHODS,
  LoanError,
  type LoanErrorCode,
  type LoanYearEnd,
  PERIOD_MONTHS,
  effectiveInstalments,
  loanAtYearEnd,
  loanInstalments,
  splitPrincipal,
  takeOwnSchedule,
} from '@/core/belgium/loans';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { formatEuro } from '@/core/money';
import { ledgerAccounts, loanBookings, loanInstalments as instalmentRows, loanPayments, loanSchedules, loans } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { bookkeepingStart, isLocked } from '../closing';
import { type Ctx, ServiceError, notFound } from '../context';
import { countryOf, requireCountry } from '../country';
import { insertManualEntryDraft } from '../manual-entries';
import { mutate, parseInput, read } from '../run';

/**
 * The register of loans (docs/beslissingen-belgie.md BE94). It holds the schedule; what is repaid comes from the bank
 * bookings that are linked to it, and the entries at the end of a year are memoriaal drafts.
 */

const ONLY = 'Het leningenregister';
const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);
const idempotencyKey = z.string().min(1).max(200).optional();
const cents = z.number().int();

const MESSAGES: Record<LoanErrorCode, string> = {
  invalid_plan: 'Kijk het bedrag, de rentevoet (0 tot 100 procent) en het aantal termijnen (1 tot 600) na.',
  invalid_payment: 'Een aflossing is een betaling, en de rente is niet hoger dan het betaalde bedrag.',
  schedule_line: 'Een regel van het aflossingsplan is niet te lezen.',
  schedule_order: 'Een aflossingsplan heeft 1 tot 600 termijnen, in volgorde van datum en zonder negatieve bedragen.',
  schedule_total: 'Het kapitaal van alle termijnen samen is niet gelijk aan het bedrag van de lening.',
};
function checked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof LoanError) throw new ServiceError('validation', MESSAGES[e.code], { code: e.code });
    throw e;
  }
}

const bookingSchema = z.object({ manualEntryId: z.uuid(), kind: z.enum(['reclass', 'interest', 'interest_reversal']), year: z.number().int(), amountCents: cents, status: z.enum(['draft', 'posted', 'reversed']) });
export const loanSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  lender: z.string(),
  startOn: z.string().describe('Vanaf deze datum volgt het register de lening.'),
  principalCents: cents.describe('Wat er op startOn te betalen was.'),
  longAccount: z.string(),
  shortAccount: z.string(),
  interestAccount: z.string(),
  schedules: z.array(z.object({ fromOn: z.string(), principalCents: cents, method: z.enum(LOAN_METHODS), rateMilli: z.number().int().nullable().describe('Rente per jaar in duizendsten van een procent.') })),
  instalments: z.array(z.object({ id: z.uuid(), dueOn: z.string(), principalCents: cents, interestCents: cents, balanceCents: cents.describe('Wat er na deze termijn nog te betalen is.'), paidOn: z.string().nullable() })),
  extraRepaidCents: cents.describe('Afgelost buiten het aflossingsplan.'),
  remainingCents: cents.describe('Nog te betalen kapitaal volgens de geboekte aflossingen.'),
  scheduleDifferenceCents: cents.describe('remainingCents min wat het aflossingsplan nog verwacht. Niet 0: er is een nieuw aflossingsplan nodig.'),
  yearEnd: z.object({ remainingCents: cents, withinYearCents: cents, overFiveYearsCents: cents, reclassCents: cents, interestCents: cents }).describe('Op 31 december van het gevraagde jaar.'),
  yearEndStatus: z.enum(['nothing', 'open', 'draft', 'posted']),
  bookings: z.array(bookingSchema),
  canDelete: z.boolean(),
});
export type LoanView = z.infer<typeof loanSchema>;

export const loansSchema = z.object({
  year: z.number().int(),
  items: z.array(loanSchema),
  overFiveYearsCents: cents,
  comparison: z.array(z.object({ account: z.string(), registerCents: cents, ledgerCents: cents, differenceCents: cents })).describe('Op 31 december: het register naast het grootboek, een schuld is positief.'),
  yearClosed: z.boolean(),
});
export type Loans = z.infer<typeof loansSchema>;

type Row = typeof loans.$inferSelect;
type Payment = { loanId: string; instalmentId: string | null; date: string; principalCents: number; shortCents: number };
type Booking = z.infer<typeof bookingSchema> & { loanId: string; date: string };
interface Loaded {
  row: Row;
  schedules: (typeof loanSchedules.$inferSelect & { instalments: (Instalment & { id: string })[] })[];
  payments: Payment[];
  bookings: Booking[];
  /** Also counts reversed bookings: with one the loan stays in the register. */
  used: boolean;
}

const reversedEntry = sql`exists (select 1 from journal_entries r where r.administration_id = e.administration_id and r.reverses_entry_id = e.id)`;

async function loadLoans(tx: Tx, ctx: Ctx, id?: string): Promise<Loaded[]> {
  const mine = eq(loans.administrationId, ctx.administrationId);
  const rows = await tx.select().from(loans).where(id ? and(mine, eq(loans.id, id)) : mine).orderBy(asc(loans.startOn), asc(loans.id));
  if (rows.length === 0) return [];
  const schedules = await tx.select().from(loanSchedules).where(eq(loanSchedules.administrationId, ctx.administrationId)).orderBy(asc(loanSchedules.fromOn));
  const instalments = await tx.select().from(instalmentRows).where(eq(instalmentRows.administrationId, ctx.administrationId)).orderBy(asc(instalmentRows.dueOn));
  const payments = await tx.execute<{ loan: string; instalment: string | null; date: string; principal: string; short: string; reversed: boolean }>(sql`
    select p.loan_id as loan, p.instalment_id as instalment, e.date::text as date, p.principal_cents::text as principal, p.short_cents::text as short, ${reversedEntry} as reversed
      from loan_payments p join journal_entries e on e.administration_id = p.administration_id and e.id = p.journal_entry_id
     where p.administration_id = ${ctx.administrationId} order by e.date, e.entry_no`);
  const bookings = await tx.execute<{ loan: string; entry: string; kind: Booking['kind']; year: number; amount: string; date: string; status: Booking['status'] }>(sql`
    select b.loan_id as loan, b.manual_entry_id as entry, b.kind, b.year, b.amount_cents::text as amount, m.date::text as date,
           case when m.status = 'draft' then 'draft' when exists (select 1 from journal_entries e where e.administration_id = m.administration_id and e.manual_entry_id = m.id and ${reversedEntry}) then 'reversed' else 'posted' end as status
      from loan_bookings b join manual_entries m on m.administration_id = b.administration_id and m.id = b.manual_entry_id
     where b.administration_id = ${ctx.administrationId} order by m.date, b.id`);
  return rows.map((row) => {
    const paid = payments.rows.filter((p) => p.loan === row.id);
    const booked = bookings.rows.filter((b) => b.loan === row.id);
    return {
      row,
      schedules: schedules.filter((s) => s.loanId === row.id).map((s) => ({ ...s, instalments: instalments.filter((i) => i.scheduleId === s.id) })),
      payments: paid.filter((p) => !p.reversed).map((p) => ({ loanId: p.loan, instalmentId: p.instalment, date: p.date, principalCents: Number(p.principal), shortCents: Number(p.short) })),
      bookings: booked.map((b) => ({ loanId: b.loan, manualEntryId: b.entry, kind: b.kind, year: b.year, amountCents: Number(b.amount), date: b.date, status: b.status })),
      used: paid.length > 0 || booked.length > 0,
    };
  });
}

const FAR = '9999-12-31';

/** The capital that is left on a day by the bookings, and which part of it is on the account for this year's debts. */
function balanceOn(l: Loaded, date: string): { remainingCents: number; shortCents: number } {
  const paid = l.payments.filter((p) => p.date <= date);
  const moved = l.bookings.filter((b) => b.kind === 'reclass' && b.status === 'posted' && b.date <= date).reduce((n, b) => n + b.amountCents, 0);
  return { remainingCents: l.row.principalCents - paid.reduce((n, p) => n + p.principalCents, 0), shortCents: l.row.openingShortCents + moved - paid.reduce((n, p) => n + p.shortCents, 0) };
}

/** The instalments that hold on a day, with the ones paid by then. */
function instalmentsOn(l: Loaded, date: string) {
  const paid = new Map(l.payments.filter((p) => p.date <= date && p.instalmentId).map((p) => [p.instalmentId!, p.date]));
  return effectiveInstalments(l.schedules.filter((s) => s.fromOn <= date || s === l.schedules[0])).map((i) => ({ ...i, paid: paid.has(i.id), paidOn: paid.get(i.id) ?? null }));
}

const expected = (xs: readonly { paid: boolean; principalCents: number }[]) => xs.reduce((n, x) => n + (x.paid ? 0 : x.principalCents), 0);

const NOTHING: LoanYearEnd = { remainingCents: 0, withinYearCents: 0, overFiveYearsCents: 0, reclassCents: 0, interestCents: 0 };
function yearEndOf(l: Loaded, y: number): LoanYearEnd & { differenceCents: number } {
  const end = `${y}-12-31`;
  if (l.row.startOn > end) return { ...NOTHING, differenceCents: 0 };
  const instalments = instalmentsOn(l, end);
  const { remainingCents, shortCents } = balanceOn(l, end);
  return { ...loanAtYearEnd({ year: y, startOn: l.row.startOn, instalments, shortCents }), differenceCents: remainingCents - expected(instalments) };
}

const bookedFor = (l: Loaded, y: number) => l.bookings.filter((b) => b.year === y && b.status !== 'reversed');
function yearEndStatus(l: Loaded, y: number): LoanView['yearEndStatus'] {
  const own = bookedFor(l, y);
  if (own.length > 0) return own.some((b) => b.status === 'draft') ? 'draft' : 'posted';
  const e = yearEndOf(l, y);
  return e.reclassCents === 0 && e.interestCents === 0 ? 'nothing' : 'open';
}

function view(l: Loaded, y: number, label: ReadonlyMap<string, string>): LoanView {
  const { row } = l;
  const instalments = instalmentsOn(l, FAR);
  const { remainingCents } = balanceOn(l, FAR);
  const { differenceCents: _, ...yearEnd } = yearEndOf(l, y);
  // After the instalment: everything that is still to come in the schedule.
  let left = instalments.reduce((n, i) => n + i.principalCents, 0);
  return {
    id: row.id,
    name: row.name,
    lender: row.lender,
    startOn: row.startOn,
    principalCents: row.principalCents,
    longAccount: label.get(row.longAccountId) ?? '',
    shortAccount: label.get(row.shortAccountId) ?? '',
    interestAccount: label.get(row.interestAccountId) ?? '',
    schedules: l.schedules.map(({ fromOn, principalCents, method, rateMilli }) => ({ fromOn, principalCents, method, rateMilli })),
    instalments: instalments.map(({ id, dueOn, principalCents, interestCents, paidOn }) => ({ id, dueOn, principalCents, interestCents, balanceCents: (left -= principalCents), paidOn })),
    extraRepaidCents: l.payments.filter((p) => !p.instalmentId).reduce((n, p) => n + p.principalCents, 0),
    remainingCents,
    scheduleDifferenceCents: remainingCents - expected(instalments),
    yearEnd,
    yearEndStatus: yearEndStatus(l, y),
    bookings: l.bookings.map(({ manualEntryId, kind, year: of, amountCents, status }) => ({ manualEntryId, kind, year: of, amountCents, status })),
    canDelete: !l.used,
  };
}

async function accountRows(tx: Tx, ctx: Ctx) {
  const rows = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId));
  return { rows, label: new Map(rows.map((a) => [a.id, `${a.code} ${a.name}`])) };
}

/** Per account at the end of the year. Accounts of loans in a foreign currency have their own register (BE39). */
async function compare(tx: Tx, ctx: Ctx, all: Loaded[], y: number, label: ReadonlyMap<string, string>): Promise<Loans['comparison']> {
  if (all.length === 0) return [];
  const end = `${y}-12-31`;
  const register = new Map<string, number>();
  const add = (id: string, n: number) => register.set(id, (register.get(id) ?? 0) + n);
  for (const l of all) {
    if (l.row.startOn > end) continue;
    const { remainingCents, shortCents } = balanceOn(l, end);
    add(l.row.shortAccountId, shortCents);
    add(l.row.longAccountId, remainingCents - shortCents);
  }
  const r = await tx.execute<{ id: string; code: string; debt: string }>(sql`
    select a.id, a.code, (0 - coalesce(sum(l.amount_cents), 0))::text as debt
      from ledger_accounts a join journal_lines l on l.administration_id = a.administration_id and l.ledger_account_id = a.id
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
     where a.administration_id = ${ctx.administrationId} and e.date <= ${end}::date
       and not exists (select 1 from currency_accounts c where c.administration_id = a.administration_id and c.ledger_account_id = a.id)
     group by a.id, a.code`);
  const ledger = new Map(r.rows.filter((a) => register.has(a.id) || (/^(173|423)/.test(a.code) && a.debt !== '0')).map((a) => [a.id, Number(a.debt)]));
  return [...new Set([...register.keys(), ...ledger.keys()])]
    .map((id) => ({ account: label.get(id)!, registerCents: register.get(id) ?? 0, ledgerCents: ledger.get(id) ?? 0, differenceCents: (ledger.get(id) ?? 0) - (register.get(id) ?? 0) }))
    .sort((a, b) => (a.account < b.account ? -1 : 1));
}

export const listLoansInput = z.object({ year }).strict();
export async function listLoans(ctx: Ctx, input: z.input<typeof listLoansInput>): Promise<Loans> {
  const q = parseInput(listLoansInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const all = await loadLoans(tx, ctx);
    const { label } = await accountRows(tx, ctx);
    const items = all.map((l) => view(l, q.year, label));
    return { year: q.year, items, overFiveYearsCents: items.reduce((n, l) => n + l.yearEnd.overFiveYearsCents, 0), comparison: await compare(tx, ctx, all, q.year, label), yearClosed: await isLocked(tx, ctx, `${q.year}-12-31`, ['full']) };
  });
}

/** For the annual accounts (BE34): what falls due after more than five years; null without a loan in the register. */
export async function debtOverFiveYears(tx: Tx, ctx: Ctx, y: number): Promise<number | null> {
  const all = (await loadLoans(tx, ctx)).filter((l) => l.row.startOn <= `${y}-12-31`);
  return all.length === 0 ? null : all.reduce((n, l) => n + yearEndOf(l, y).overFiveYearsCents, 0);
}

/** For the yearly check: loans without their entries for the year, and where the register and the ledger differ. */
export async function loanFindings(tx: Tx, ctx: Ctx, y: number): Promise<{ open: string[]; differences: { account: string; differenceCents: number }[] }> {
  const all = await loadLoans(tx, ctx);
  const { label } = await accountRows(tx, ctx);
  return { open: all.filter((l) => yearEndStatus(l, y) === 'open').map((l) => l.row.name), differences: (await compare(tx, ctx, all, y, label)).filter((c) => c.differenceCents !== 0) };
}

/** The accounts a loan can be on, for the form. */
export async function getLoanForm(ctx: Ctx): Promise<{ long: { id: string; label: string }[]; short: { id: string; label: string }[] }> {
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const { rows } = await accountRows(tx, ctx);
    const own = await currencyLedgers(tx, ctx);
    const of = (prefix: string) => rows.filter((a) => a.type === 'liability' && !a.archivedAt && a.code.startsWith(prefix) && !own.has(a.id)).sort((a, b) => (a.code < b.code ? -1 : 1)).map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }));
    return { long: of('17'), short: of('42') };
  });
}

const currencyLedgers = async (tx: Tx, ctx: Ctx) => new Set((await tx.execute<{ id: string }>(sql`select ledger_account_id as id from currency_accounts where administration_id = ${ctx.administrationId}`)).rows.map((r) => r.id));

const amount = z.number().int().min(0).max(1e13);
/** Either the terms of the loan, or the instalments as the lender gives them. */
const scheduleFields = {
  method: z.enum(LOAN_METHODS),
  rateMilli: z.number().int().min(0).max(100_000).optional(),
  count: z.number().int().min(1).max(600).optional(),
  monthsPer: z.union(PERIOD_MONTHS.map((n) => z.literal(n))).optional(),
  firstDueOn: z.iso.date().optional(),
  instalments: z.array(z.object({ dueOn: z.iso.date(), principalCents: amount, interestCents: amount }).strict()).max(600).optional(),
};
type ScheduleInput = { method: (typeof LOAN_METHODS)[number]; rateMilli?: number; count?: number; monthsPer?: number; firstDueOn?: string; instalments?: Instalment[] };

function scheduleOf(s: ScheduleInput, principalCents: number, fromOn: string): Instalment[] {
  let out: Instalment[];
  if (s.method === 'own') out = checked(() => takeOwnSchedule(s.instalments ?? [], principalCents));
  else {
    if (s.rateMilli === undefined || s.count === undefined || s.firstDueOn === undefined) throw new ServiceError('validation', 'Vul de rentevoet, het aantal termijnen en de eerste vervaldag in, of neem het aflossingsplan van de bank over.');
    const plan = { principalCents, rateMilli: s.rateMilli, method: s.method, count: s.count, monthsPer: s.monthsPer ?? 1, firstDueOn: s.firstDueOn };
    out = checked(() => loanInstalments(plan));
  }
  if (out[0]!.dueOn <= fromOn) throw new ServiceError('validation', 'De eerste termijn vervalt na de datum waarop het aflossingsplan begint.');
  return out;
}

async function insertSchedule(tx: Tx, ctx: Ctx, loanId: string, fromOn: string, principalCents: number, s: ScheduleInput): Promise<void> {
  const instalments = scheduleOf(s, principalCents, fromOn);
  const [row] = await tx.insert(loanSchedules).values({ administrationId: ctx.administrationId, loanId, fromOn, principalCents, method: s.method, rateMilli: s.method === 'own' ? null : s.rateMilli!, createdByUserId: ctx.userId }).returning({ id: loanSchedules.id });
  await tx.insert(instalmentRows).values(instalments.map((i) => ({ administrationId: ctx.administrationId, scheduleId: row!.id, ...i })));
}

const lock = (tx: Tx, ctx: Ctx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`loans:${ctx.administrationId}`}, 0))`);

async function one(tx: Tx, ctx: Ctx, id: string): Promise<Loaded> {
  const [l] = await loadLoans(tx, ctx, id);
  if (!l) throw notFound('De lening');
  return l;
}
const viewOne = async (tx: Tx, ctx: Ctx, id: string, y: number) => view(await one(tx, ctx, id), y, (await accountRows(tx, ctx)).label);

export const createLoanInput = z
  .object({
    name: z.string().trim().min(2).max(200),
    lender: z.string().trim().min(2).max(200),
    /** The start, or a later day with what was left then: for a loan from earlier books. */
    startOn: z.iso.date(),
    principalCents: z.number().int().min(1).max(1e13),
    /** Of it, what is on the account for debts due within the year already. */
    openingShortCents: amount.default(0),
    /** Left out: 173000 and 423000. */
    longAccountId: z.uuid().optional(),
    shortAccountId: z.uuid().optional(),
    ...scheduleFields,
    idempotencyKey,
  })
  .strict();

export async function createLoan(ctx: Ctx, input: z.input<typeof createLoanInput>): Promise<LoanView> {
  const { idempotencyKey: key, ...data } = parseInput(createLoanInput, input);
  return mutate(ctx, { action: 'loan.create', entityType: 'loan', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const { rows } = await accountRows(tx, ctx);
    const foreign = await currencyLedgers(tx, ctx);
    const debt = (id: string | undefined, prefix: string, standard: string) => {
      const a = rows.find((x) => (id ? x.id === id : x.code === standard));
      if (!a || a.type !== 'liability' || a.archivedAt || !a.code.startsWith(prefix) || foreign.has(a.id)) throw new ServiceError('validation', `Kies een schuldrekening die met ${prefix} begint, zoals ${standard}.`);
      return a.id;
    };
    const interest = rows.find((a) => a.code === '650000' && a.type === 'expense' && !a.archivedAt);
    if (!interest) throw notFound('Grootboekrekening 650000');
    const start = await bookkeepingStart(tx, ctx);
    if (start && data.startOn < start) throw new ServiceError('validation', `De boekhouding begint op ${start.split('-').reverse().join('-')}. Neem die datum of een latere, met wat er toen nog af te lossen was.`);
    if (data.openingShortCents > data.principalCents) throw new ServiceError('validation', 'Het deel dat binnen het jaar vervalt, is niet hoger dan de lening.');
    const [row] = await tx
      .insert(loans)
      .values({ administrationId: ctx.administrationId, name: data.name, lender: data.lender, startOn: data.startOn, principalCents: data.principalCents, openingShortCents: data.openingShortCents, longAccountId: debt(data.longAccountId, '17', '173000'), shortAccountId: debt(data.shortAccountId, '42', '423000'), interestAccountId: interest.id, createdByUserId: ctx.userId, createdVia: ctx.source })
      .returning({ id: loans.id });
    await insertSchedule(tx, ctx, row!.id, data.startOn, data.principalCents, data);
    return { result: await viewOne(tx, ctx, row!.id, Number(data.startOn.slice(0, 4))), entityId: row!.id, summary: { principalCents: data.principalCents, startOn: data.startOn } };
  });
}

export const rescheduleLoanInput = z
  .object({
    id: z.uuid(),
    /** The first day of the new schedule; instalments that fall due before it stay as they are. */
    fromOn: z.iso.date(),
    /** Left out: what is left by the bookings, without the instalments that still fall due before that day. */
    principalCents: z.number().int().min(1).max(1e13).optional(),
    ...scheduleFields,
    idempotencyKey,
  })
  .strict();

/** A new schedule after an early repayment or another rate. What is booked stays, and so does the old schedule. */
export async function rescheduleLoan(ctx: Ctx, input: z.input<typeof rescheduleLoanInput>): Promise<LoanView> {
  const { idempotencyKey: key, ...data } = parseInput(rescheduleLoanInput, input);
  return mutate(ctx, { action: 'loan.reschedule', entityType: 'loan', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const l = await one(tx, ctx, data.id);
    if (data.fromOn <= l.schedules.at(-1)!.fromOn) throw new ServiceError('validation', 'Het nieuwe aflossingsplan begint na het vorige.');
    const instalments = instalmentsOn(l, FAR);
    if (instalments.some((i) => i.paid && i.dueOn >= data.fromOn)) throw new ServiceError('validation', 'Een termijn die na deze datum vervalt, is al betaald. Neem een latere datum.');
    const before = instalments.filter((i) => !i.paid && i.dueOn < data.fromOn).reduce((n, i) => n + i.principalCents, 0);
    const principalCents = data.principalCents ?? balanceOn(l, FAR).remainingCents - before;
    if (principalCents <= 0) throw new ServiceError('validation', 'Er blijft na deze datum niets af te lossen.');
    await insertSchedule(tx, ctx, l.row.id, data.fromOn, principalCents, data);
    return { result: await viewOne(tx, ctx, l.row.id, Number(data.fromOn.slice(0, 4))), entityId: l.row.id, summary: { fromOn: data.fromOn, principalCents } };
  });
}

/** Takes a loan out of the register while nothing is booked for it. App only. */
export async function deleteLoan(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'loan.delete', entityType: 'loan', input: { id } }, async (tx) => {
    await lock(tx, ctx);
    const l = await one(tx, ctx, id);
    if (l.used) throw new ServiceError('conflict', 'Er is al geboekt voor deze lening. Ze blijft in het register.');
    await tx.delete(loans).where(and(eq(loans.administrationId, ctx.administrationId), eq(loans.id, id)));
    return { result: { id }, entityId: id };
  });
}

export const createLoanYearEndInput = z.object({ year, idempotencyKey }).strict();

/**
 * The drafts of 31 December for every loan that has none: what falls due within the year to its own account, and the interest
 * until that day. The interest goes back on 1 January, because the next instalment is booked with all of its interest.
 */
export async function createLoanYearEndDrafts(ctx: Ctx, input: z.input<typeof createLoanYearEndInput>): Promise<{ manualEntryIds: string[] }> {
  const { idempotencyKey: key, ...data } = parseInput(createLoanYearEndInput, input);
  return mutate(ctx, { action: 'loan.year_end', entityType: 'manual_entry', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const [end, next] = [`${data.year}-12-31`, `${data.year + 1}-01-01`];
    for (const date of [end, next]) if (await isLocked(tx, ctx, date, ['full'])) throw new ServiceError('validation', `Boekjaar ${date.slice(0, 4)} is afgesloten.`);
    const due = (await loadLoans(tx, ctx)).filter((l) => yearEndStatus(l, data.year) === 'open').map((l) => ({ l, e: yearEndOf(l, data.year) }));
    if (due.length === 0) throw new ServiceError('validation', `Voor ${data.year} is er voor geen enkele lening nog iets te boeken.`);
    const off = due.find((d) => d.e.differenceCents !== 0);
    if (off) throw new ServiceError('validation', `Het aflossingsplan van ${off.l.row.name} klopt op 31 december niet met wat er is afgelost: ${formatEuro(Math.abs(off.e.differenceCents))} verschil. Maak eerst een nieuw aflossingsplan.`);
    const { rows } = await accountRows(tx, ctx);
    const accrued = rows.find((a) => a.code === '492000');
    if (!accrued) throw notFound('Grootboekrekening 492000');
    const line = (ledgerAccountId: string, amountCents: number, description: string) => ({ ledgerAccountId, amountCents, description, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null });
    const reclass = due.filter((d) => d.e.reclassCents !== 0).flatMap(({ l, e }) => [line(l.row.longAccountId, e.reclassCents, l.row.name), line(l.row.shortAccountId, 0 - e.reclassCents, l.row.name)]);
    const interest = (sign: 1 | -1) => due.filter((d) => d.e.interestCents !== 0).flatMap(({ l, e }) => [line(l.row.interestAccountId, sign * e.interestCents, l.row.name), line(accrued.id, 0 - sign * e.interestCents, l.row.name)]);
    const first = await insertManualEntryDraft(tx, ctx, { date: end, description: `Leningen op 31 december ${data.year}`, lines: [...reclass, ...interest(1)] });
    const back = interest(-1);
    const second = back.length > 0 ? await insertManualEntryDraft(tx, ctx, { date: next, description: `Toegerekende rente ${data.year}, terug`, lines: back }) : null;
    const values = due.flatMap(({ l, e }) => [
      ...(e.reclassCents !== 0 ? [{ loanId: l.row.id, manualEntryId: first.id, kind: 'reclass' as const, amountCents: e.reclassCents }] : []),
      ...(e.interestCents !== 0 ? [{ loanId: l.row.id, manualEntryId: first.id, kind: 'interest' as const, amountCents: e.interestCents }, { loanId: l.row.id, manualEntryId: second!.id, kind: 'interest_reversal' as const, amountCents: e.interestCents }] : []),
    ]);
    await tx.insert(loanBookings).values(values.map((v) => ({ ...v, administrationId: ctx.administrationId, year: data.year })));
    return { result: { manualEntryIds: [first.id, ...(second ? [second.id] : [])] }, entityId: first.id, summary: { year: data.year, loans: due.length } };
  });
}

// ===== Repayments from the bank =====

export const loanPaymentOptionSchema = z.object({
  loanId: z.uuid(),
  name: z.string(),
  remainingCents: cents,
  next: z.object({ instalmentId: z.uuid(), dueOn: z.string(), principalCents: cents, interestCents: cents }).nullable(),
});
export type LoanPaymentOption = z.infer<typeof loanPaymentOptionSchema>;

/** Every loan that is not repaid, with its first instalment that is not paid. Empty for a Dutch administration. */
export async function listLoanPaymentOptions(ctx: Ctx): Promise<LoanPaymentOption[]> {
  return read(ctx, async (tx) => {
    if ((await countryOf(tx, ctx.administrationId)) !== 'BE') return [];
    return (await loadLoans(tx, ctx)).flatMap((l) => {
      const { remainingCents } = balanceOn(l, FAR);
      if (remainingCents <= 0) return [];
      const next = instalmentsOn(l, FAR).find((i) => !i.paid);
      return [{ loanId: l.row.id, name: l.row.name, remainingCents, next: next ? { instalmentId: next.id, dueOn: next.dueOn, principalCents: next.principalCents, interestCents: next.interestCents } : null }];
    });
  });
}

/** The instalments up to and including a day that are not paid, for the cash forecast (BE98). Empty for a Dutch administration. */
export async function listLoanInstalmentsDue(ctx: Ctx, until: string): Promise<{ loanId: string; name: string; dueOn: string; amountCents: number }[]> {
  return read(ctx, async (tx) => {
    if ((await countryOf(tx, ctx.administrationId)) !== 'BE') return [];
    return (await loadLoans(tx, ctx)).flatMap((l) =>
      instalmentsOn(l, FAR)
        .filter((i) => !i.paid && i.dueOn <= until)
        .map((i) => ({ loanId: l.row.id, name: l.row.name, dueOn: i.dueOn, amountCents: i.principalCents + i.interestCents })),
    );
  });
}

/** What the bank booking of a repayment needs, and how it is kept once the entry is there. */
export async function prepareLoanPayment(tx: Tx, ctx: Ctx, p: { loanId: string; instalmentId: string | null; interestCents?: number; amountCents: number; date: string }) {
  await requireCountry(tx, ctx, 'BE', ONLY);
  await lock(tx, ctx);
  const l = await one(tx, ctx, p.loanId);
  const instalment = p.instalmentId ? instalmentsOn(l, FAR).find((i) => i.id === p.instalmentId) : null;
  if (p.instalmentId && !instalment) throw notFound('De termijn');
  if (instalment?.paid) throw new ServiceError('conflict', 'Deze termijn is al betaald. Ververs de pagina en kies de volgende.');
  if (p.date < l.row.startOn) throw new ServiceError('validation', 'Deze betaling is van voor de lening.');
  const interestCents = p.interestCents ?? instalment?.interestCents ?? 0;
  const principalCents = 0 - p.amountCents - interestCents;
  const { remainingCents } = balanceOn(l, FAR);
  if (principalCents > remainingCents) throw new ServiceError('validation', `Dit is meer dan er van deze lening nog af te lossen is (${formatEuro(remainingCents)}).`);
  const shortBalanceCents = Math.min(Math.max(balanceOn(l, p.date).shortCents, 0), Math.max(balanceOn(l, FAR).shortCents, 0));
  return {
    spec: { longAccountId: l.row.longAccountId, shortAccountId: l.row.shortAccountId, interestAccountId: l.row.interestAccountId, interestCents, shortBalanceCents },
    record: (journalEntryId: string) => tx.insert(loanPayments).values({ administrationId: ctx.administrationId, loanId: l.row.id, instalmentId: instalment?.id ?? null, journalEntryId, principalCents, shortCents: splitPrincipal(principalCents, shortBalanceCents).shortCents, interestCents }),
  };
}
