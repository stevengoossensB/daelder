import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { FORECAST_KINDS, type KnownItem, expectedDates, forecast, lastForecastDay } from '@/core/cash-forecast';
import { formatEuro } from '@/core/money';
import { duePeriods } from '@/core/recurring';
import { addDays, formatDateNl, invoiceTotals } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { vatCodeMap } from '@/core/vat';
import { administrations, contacts, expectedPayments, vatCodes } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { listLoanInstalmentsDue } from './belgium/loans';
import { type Ctx, ServiceError, notFound } from './context';
import { listRecurringInvoices } from './recurring-invoices';
import { type DashboardView, getDashboardView, loadBooks, openItemViews } from './reports';
import { mutate, parseInput, read } from './run';
import { toDef } from './sales-invoices';

/**
 * What the bank balance may do in the coming weeks, for both countries (docs/beslissingen-belgie.md BE98): from the balance
 * in the books and what is known to come. It books nothing, and it says what it does not know.
 */

const cents = z.number().int();

const expectedSchema = z.object({
  id: z.uuid(),
  description: z.string(),
  amountCents: cents.describe('Positief komt binnen, negatief gaat eruit.'),
  firstOn: z.string(),
  intervalMonths: z.number().int().nullable().describe('null: een keer.'),
  endOn: z.string().nullable(),
  nextOn: z.string().nullable().describe('De volgende keer vanaf vandaag, binnen vijf jaar; null als er geen meer komt.'),
});
export type ExpectedPayment = z.infer<typeof expectedSchema>;

export const cashForecastSchema = z.object({
  date: z.string().describe('Vandaag: het begin van de prognose.'),
  openingCents: cents.describe('Saldo van de bankrekeningen in de boeken, vandaag.'),
  accounts: z.array(z.object({ name: z.string(), iban: z.string(), balanceCents: cents, lastTransactionOn: z.string().nullable().describe('De laatste ingelezen banktransactie.') })),
  weeks: z.array(z.object({ from: z.string(), to: z.string(), inCents: cents, outCents: cents.describe('Negatief.'), closingCents: cents.describe('Verwacht saldo aan het einde van de week.') })),
  lowest: z.object({ to: z.string(), cents }).describe('Het laagste saldo aan het einde van een week.'),
  items: z
    .array(
      z.object({
        kind: z.enum(FORECAST_KINDS).describe('sales_invoice en purchase_document: open facturen; recurring_invoice: facturen die nog gemaakt worden; vat: btw; loan: aflossing met rente; expected: zelf toegevoegd.'),
        id: z.uuid().nullable(),
        label: z.string(),
        dueOn: z.string().nullable(),
        countsOn: z.string().describe('De dag waarop het meetelt: de vervaldatum, of vandaag als die voorbij is of ontbreekt.'),
        amountCents: cents.describe('Positief komt binnen, negatief gaat eruit.'),
      }),
    )
    .describe('Alles waaruit de prognose is opgebouwd.'),
  laterCount: z.number().int().describe('Aantal bekende bedragen na de laatste week.'),
  unknown: z.array(z.object({ code: z.string(), message: z.string() })).describe('Wat de prognose niet weet of waar ze van uitgaat.'),
  expected: z.array(expectedSchema).describe('De bedragen die de gebruiker zelf heeft toegevoegd.'),
});
export type CashForecast = z.infer<typeof cashForecastSchema>;

export const DEFAULT_WEEKS = 13;
export const cashForecastInput = z.object({ weeks: z.number().int().min(1).max(52).default(DEFAULT_WEEKS) }).strict();

interface Bank extends Record<string, unknown> {
  name: string;
  iban: string;
  archived: boolean;
  balance: string;
  last: string | null;
  open_count: number;
  open_cents: string;
}

async function loadBank(tx: Tx, ctx: Ctx, on: string): Promise<Bank[]> {
  const r = await tx.execute<Bank>(sql`
    select b.name, b.iban, b.archived_at is not null as archived,
           (select coalesce(sum(l.amount_cents), 0) from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
             where l.administration_id = b.administration_id and l.ledger_account_id = b.ledger_account_id and e.date <= ${on}::date)::text as balance,
           t.last::text as last, t.open_count, t.open_cents::text as open_cents
      from bank_accounts b
      cross join lateral (
        select max(x.booking_date) as last, count(*) filter (where x.journal_entry_id is null)::int as open_count, coalesce(sum(x.amount_cents) filter (where x.journal_entry_id is null), 0) as open_cents
          from bank_transactions x where x.administration_id = b.administration_id and x.bank_account_id = b.id) t
     where b.administration_id = ${ctx.administrationId} order by b.name, b.id`);
  return r.rows;
}

/** VAT of closed returns that is not settled with the bank yet, and of periods before `before` that were never closed. Positive is to pay. */
async function loadVat(tx: Tx, ctx: Ctx, before: string | null) {
  const r = await tx.execute<{ settlement: string; older: string }>(sql`
    select coalesce(-sum(l.amount_cents) filter (where a.system_role = 'vat_settlement'), 0)::text as settlement,
           coalesce(-sum(l.amount_cents) filter (where a.system_role in ('vat_payable', 'vat_receivable') and coalesce(e.vat_date, e.date) < ${before}::date), 0)::text as older
      from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where l.administration_id = ${ctx.administrationId} and a.system_role in ('vat_settlement', 'vat_payable', 'vat_receivable')`);
  return { settlementCents: Number(r.rows[0]!.settlement), olderCents: Number(r.rows[0]!.older) };
}

type Unknown = CashForecast['unknown'][number];

function vatItems(d: DashboardView, vat: { settlementCents: number; olderCents: number }, unknown: Unknown[]): KnownItem[] {
  if (!d.vat || !d.previousQuarterVat) return [];
  const items: KnownItem[] = [];
  const add = (label: string, dueOn: string | null, toPayCents: number) => {
    if (toPayCents > 0) items.push({ kind: 'vat', id: null, label, dueOn, amountCents: 0 - toPayCents });
    if (toPayCents < 0) unknown.push({ code: 'vat_refund', message: `Je krijgt ${formatEuro(0 - toPayCents)} btw terug (${label}). Wanneer is niet bekend, dus dat telt niet mee.` });
  };
  const name = (v: NonNullable<DashboardView['vat']>) => `btw van ${formatDateNl(v.from)} tot en met ${formatDateNl(v.to)}`;
  const previous = d.previousQuarterVat;
  add('btw van afgesloten aangiften', previous.vatLocked ? previous.returnDueDate : null, vat.settlementCents);
  if (!previous.vatLocked) add(name(previous), previous.returnDueDate, previous.totalCents);
  if (!d.vat.vatLocked) add(name(d.vat), d.vat.returnDueDate, d.vat.totalCents);
  unknown.push({ code: 'vat_running', message: 'Van de lopende btw-periode telt alleen mee wat nu geboekt is. Btw op latere facturen en over latere periodes ontbreekt.' });
  if (vat.olderCents !== 0) unknown.push({ code: 'vat_older', message: `Btw van voor ${formatDateNl(previous.from)} is nog niet afgesloten (${formatEuro(vat.olderCents)}) en telt niet mee.` });
  return items;
}

async function recurringItems(ctx: Ctx, last: string, unknown: Unknown[]): Promise<KnownItem[]> {
  const active = (await listRecurringInvoices(ctx)).items.filter((r) => r.status === 'active' && !r.ended);
  if (active.length === 0) return [];
  if (active.some((r) => r.problem)) unknown.push({ code: 'recurring_problem', message: 'Een terugkerende factuur kon niet worden klaargezet. Kijk ze na bij Verkoop.' });
  return read(ctx, async (tx) => {
    const codes = (await tx.select().from(vatCodes).where(eq(vatCodes.administrationId, ctx.administrationId))).map((c) => ({ id: c.id, def: toDef(c) }));
    const byCode = vatCodeMap(codes.map((c) => c.def));
    const codeOf = new Map(codes.map((c) => [c.id, c.def.code]));
    const terms = await tx.select({ id: contacts.id, days: contacts.paymentTermDays }).from(contacts).where(eq(contacts.administrationId, ctx.administrationId));
    const [adm] = await tx.select({ days: administrations.defaultPaymentTermDays }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    return active.flatMap((r) => {
      const days = terms.find((c) => c.id === r.contactId)?.days ?? adm!.days;
      const { totalCents } = invoiceTotals(r.lines.map((l) => ({ quantityMilli: l.quantityMilli, unitPriceCents: l.unitPriceCents, vatCode: codeOf.get(l.vatCodeId)! })), byCode);
      // The day of the month is the one of the next date; a shorter month before it can only make it a few days early.
      const { due } = duePeriods({ nextDate: r.nextDate, intervalMonths: r.intervalMonths, day: Number(r.nextDate.slice(8)), endDate: r.endDate }, last, 60);
      return due.filter(() => totalCents !== 0).map((date): KnownItem => ({ kind: 'recurring_invoice', id: r.id, label: `${r.contactName}, factuur van ${formatDateNl(date)}`, dueOn: addDays(date, days), amountCents: totalCents }));
    });
  });
}

const FAR_YEARS = 5;
function toExpected(r: typeof expectedPayments.$inferSelect, on: string): ExpectedPayment {
  return { id: r.id, description: r.description, amountCents: r.amountCents, firstOn: r.firstOn, intervalMonths: r.intervalMonths, endOn: r.endOn, nextOn: expectedDates(r, on, `${Number(on.slice(0, 4)) + FAR_YEARS}-12-31`)[0] ?? null };
}
const loadExpected = (tx: Tx, ctx: Ctx) => tx.select().from(expectedPayments).where(eq(expectedPayments.administrationId, ctx.administrationId)).orderBy(asc(expectedPayments.firstOn), asc(expectedPayments.id));

const STALE_DAYS = 7;

export async function getCashForecast(ctx: Ctx, input: z.input<typeof cashForecastInput> = {}): Promise<CashForecast> {
  const { weeks } = parseInput(cashForecastInput, input);
  const on = today();
  const last = lastForecastDay(on, weeks);
  const unknown: Unknown[] = [];
  const dashboard = await getDashboardView(ctx, { date: on });
  const { bank, open, vat, expected, drafts } = await read(ctx, async (tx) => ({
    bank: await loadBank(tx, ctx, on),
    open: await openItemViews(tx, ctx, await loadBooks(tx, ctx.administrationId), undefined),
    vat: await loadVat(tx, ctx, dashboard.previousQuarterVat?.from ?? null),
    expected: await loadExpected(tx, ctx),
    drafts: (await tx.execute<{ n: number }>(sql`select count(*)::int as n from sales_invoices where administration_id = ${ctx.administrationId} and status = 'draft'`)).rows[0]!.n,
  }));

  const waiting = bank.reduce((n, b) => n + b.open_count, 0);
  if (bank.length === 0) unknown.push({ code: 'no_bank_account', message: 'Er is nog geen bankrekening, dus de prognose begint bij 0.' });
  if (waiting > 0) unknown.push({ code: 'unprocessed', message: `Niet verwerkte banktransacties (${waiting}, samen ${formatEuro(bank.reduce((n, b) => n + Number(b.open_cents), 0))}) zitten nog niet in het beginsaldo. Verwerk ze eerst voor een beter beeld.` });
  for (const b of bank) if (!b.archived && b.last && b.last < addDays(on, -STALE_DAYS)) unknown.push({ code: 'bank_old', message: `De laatste banktransactie van ${b.name} is van ${formatDateNl(b.last)}. Wat daarna gebeurde, is niet bekend.` });

  const items: KnownItem[] = open.views.map((v) => ({
    kind: v.kind,
    id: v.documentId,
    label: [v.contactName, v.number].filter(Boolean).join(', '),
    dueOn: v.dueDate,
    amountCents: v.kind === 'sales_invoice' ? v.openCents : 0 - v.openCents,
  }));
  const late = items.filter((i) => i.kind === 'sales_invoice' && i.amountCents > 0 && i.dueOn !== null && i.dueOn < on);
  if (late.length > 0) unknown.push({ code: 'late', message: `Klanten zijn te laat met ${formatEuro(late.reduce((n, i) => n + i.amountCents, 0))}. De prognose gaat ervan uit dat ze deze week betalen.` });
  const loose = open.open.receivables.unallocatedCents - open.open.payables.unallocatedCents;
  if (open.open.receivables.unallocatedCents !== 0 || open.open.payables.unallocatedCents !== 0) unknown.push({ code: 'unallocated', message: `Bij klanten en leveranciers staat ook ${formatEuro(loose)} zonder factuur open. Dat telt niet mee.` });
  if (drafts > 0) unknown.push({ code: 'sales_drafts', message: `Concepten van verkoopfacturen tellen niet mee (${drafts}).` });
  if (dashboard.purchases.draftCount > 0) unknown.push({ code: 'purchase_drafts', message: `Inkoopstukken die nog niet geboekt zijn, tellen niet mee (${dashboard.purchases.draftCount}).` });

  items.push(...vatItems(dashboard, vat, unknown), ...(await recurringItems(ctx, last, unknown)));
  items.push(...(await listLoanInstalmentsDue(ctx, last)).map((i): KnownItem => ({ kind: 'loan', id: i.loanId, label: i.name, dueOn: i.dueOn, amountCents: 0 - i.amountCents })));
  for (const e of expected) for (const d of expectedDates(e, on, last)) items.push({ kind: 'expected', id: e.id, label: e.description, dueOn: d, amountCents: e.amountCents });
  unknown.push({ code: 'not_added', message: 'Lonen, belastingen op winst, privé-uitgaven, kaartbetalingen en andere kosten zonder factuur staan er alleen in als je ze hieronder toevoegt.' });

  const openingCents = bank.reduce((n, b) => n + Number(b.balance), 0);
  return {
    date: on,
    openingCents,
    accounts: bank.filter((b) => !b.archived || b.balance !== '0').map((b) => ({ name: b.name, iban: b.iban, balanceCents: Number(b.balance), lastTransactionOn: b.last })),
    ...forecast({ today: on, weeks, openingCents, items: items.filter((i) => i.amountCents !== 0) }),
    unknown,
    expected: expected.map((e) => toExpected(e, on)),
  };
}

// ===== What the user expects =====

export const saveExpectedPaymentInput = z
  .object({
    id: z.uuid().optional(),
    description: z.string().trim().min(1).max(200),
    amountCents: cents.min(-1_000_000_000_000).max(1_000_000_000_000),
    firstOn: z.iso.date(),
    intervalMonths: z.number().int().min(1).max(60).nullable().optional(),
    endOn: z.iso.date().nullable().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

/** Adds an expected amount, or replaces the one with this id. */
export async function saveExpectedPayment(ctx: Ctx, input: z.input<typeof saveExpectedPaymentInput>): Promise<ExpectedPayment> {
  const { idempotencyKey, ...q } = parseInput(saveExpectedPaymentInput, input);
  return mutate(ctx, { action: 'expected_payment.save', entityType: 'expected_payment', input: q, idempotencyKey }, async (tx) => {
    const intervalMonths = q.intervalMonths ?? null;
    const endOn = q.endOn ?? null;
    if (q.amountCents === 0) throw new ServiceError('validation', 'Vul een bedrag in dat niet 0 is.');
    if (endOn && !intervalMonths) throw new ServiceError('validation', 'Een einddatum hoort bij een bedrag dat terugkeert.');
    if (endOn && endOn < q.firstOn) throw new ServiceError('validation', 'De einddatum ligt voor de eerste datum.');
    const values = { description: q.description, amountCents: q.amountCents, firstOn: q.firstOn, intervalMonths, endOn };
    const [row] = q.id
      ? await tx.update(expectedPayments).set(values).where(and(eq(expectedPayments.administrationId, ctx.administrationId), eq(expectedPayments.id, q.id))).returning()
      : await tx.insert(expectedPayments).values({ ...values, administrationId: ctx.administrationId, createdByUserId: ctx.userId }).returning();
    if (!row) throw notFound('Verwacht bedrag');
    return { result: toExpected(row, today()), entityId: row.id, summary: { firstOn: q.firstOn, intervalMonths, endOn } };
  });
}

/** Only in the app; an assistant can give a returning amount an end date. */
export async function deleteExpectedPayment(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'expected_payment.delete', entityType: 'expected_payment', input: { id } }, async (tx) => {
    const gone = await tx.delete(expectedPayments).where(and(eq(expectedPayments.administrationId, ctx.administrationId), eq(expectedPayments.id, id))).returning({ id: expectedPayments.id });
    if (gone.length === 0) throw notFound('Verwacht bedrag');
    return { result: { id }, entityId: id };
  });
}
