import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { INVOICE_LANGUAGES } from '@/core/invoice-language';
import { duePeriods, resumeOn } from '@/core/recurring';
import { lineTotalCents } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { contacts, recurringInvoiceLines, recurringInvoicePeriods, recurringInvoices, salesInvoiceLines, salesInvoices } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { languageForCustomer } from './invoice-languages';
import { mutate, parseInput, read, requirePermission } from './run';
import { insertInvoiceDraft, invoiceLineInput, loadContact, resolveLines } from './sales-invoices';

/**
 * Recurring sales invoices (docs/beslissingen-belgie.md BE74): on the date of a period the app prepares a draft. It gets
 * no number and is not booked or sent; the user makes it final like any other. A period gets one draft, ever.
 */

const RECURRING_STATUSES = ['active', 'paused', 'stopped'] as const;

const lineSchema = z.object({
  productId: z.uuid().nullable(),
  description: z.string(),
  quantityMilli: z.number().int(),
  unitPriceCents: z.number().int(),
  vatCodeId: z.uuid(),
  revenueAccountId: z.uuid(),
});
const periodSchema = z.object({
  date: z.string().describe('De datum van de periode, ook de factuurdatum van het concept.'),
  preparedOn: z.string().describe('De dag waarop het concept is gemaakt. Later dan date: de app stond toen uit.'),
  salesInvoiceId: z.uuid().nullable().describe('null als het concept verwijderd is. Die periode komt niet terug.'),
  number: z.string().nullable(),
  status: z.enum(['draft', 'final']).nullable(),
});
export const recurringInvoiceSchema = z.object({
  id: z.uuid(),
  contactId: z.uuid(),
  contactName: z.string(),
  status: z.enum(RECURRING_STATUSES),
  /** No period is left before the end date. */
  ended: z.boolean().describe('De einddatum is bereikt: er komt niets meer.'),
  intervalMonths: z.number().int(),
  nextDate: z.string(),
  endDate: z.string().nullable(),
  reference: z.string().nullable(),
  notes: z.string().nullable(),
  language: z.enum(INVOICE_LANGUAGES),
  subtotalCents: z.number().int().describe('Exclusief btw, per keer.'),
  problem: z.string().nullable().describe('Waarom het laatste concept niet kon worden gemaakt.'),
  lines: z.array(lineSchema),
  /** The latest periods, newest first. */
  periods: z.array(periodSchema),
});
export type RecurringInvoice = z.infer<typeof recurringInvoiceSchema>;

export const preparedInvoicesSchema = z.object({ drafts: z.number().int().describe('Nieuwe concepten.'), problems: z.number().int().describe('Terugkerende facturen waarvan het concept niet kon worden gemaakt; zie problem in list_recurring_invoices.') });

const idempotencyKey = z.string().min(1).max(200).optional();
const text = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable().optional();
const intervalMonths = z.number().int().min(1, 'Kies elke 1 tot 60 maanden.').max(60, 'Kies elke 1 tot 60 maanden.');
const lines = z.array(invoiceLineInput).min(1, 'Een terugkerende factuur heeft minstens één regel.').max(200);

export const createRecurringInvoiceInput = z
  .object({ invoiceId: z.uuid(), intervalMonths, nextDate: z.iso.date(), endDate: z.iso.date().nullable().optional(), reference: text(200), notes: text(2000), lines: lines.optional(), idempotencyKey })
  .strict();
export const updateRecurringInvoiceInput = z
  .object({ id: z.uuid(), status: z.enum(RECURRING_STATUSES).optional(), intervalMonths: intervalMonths.optional(), nextDate: z.iso.date().optional(), endDate: z.iso.date().nullable().optional(), reference: text(200), notes: text(2000), lines: lines.optional(), idempotencyKey })
  .strict();

const PERIODS_SHOWN = 12;

async function loadRecurring(tx: Tx, ctx: Ctx, id?: string): Promise<RecurringInvoice[]> {
  const mine = eq(recurringInvoices.administrationId, ctx.administrationId);
  const rows = await tx
    .select({ r: recurringInvoices, contactName: contacts.companyName })
    .from(recurringInvoices)
    .innerJoin(contacts, and(eq(contacts.administrationId, recurringInvoices.administrationId), eq(contacts.id, recurringInvoices.contactId)))
    .where(id ? and(mine, eq(recurringInvoices.id, id)) : mine)
    .orderBy(sql`${recurringInvoices.status} = 'stopped'`, asc(recurringInvoices.nextDate), asc(recurringInvoices.id));
  if (rows.length === 0) return [];
  const ids = rows.map((x) => x.r.id);
  const lineRows = await tx
    .select()
    .from(recurringInvoiceLines)
    .where(and(eq(recurringInvoiceLines.administrationId, ctx.administrationId), inArray(recurringInvoiceLines.recurringInvoiceId, ids)))
    .orderBy(asc(recurringInvoiceLines.position));
  const periods = await tx.execute<{ recurring: string; date: string; prepared: string; invoice: string | null; number: string | null; status: 'draft' | 'final' | null }>(sql`
    select x.recurring, x.date, x.prepared, x.invoice, i.number, i.status
      from (select p.recurring_invoice_id as recurring, p.period_date::text as date, p.prepared_on::text as prepared, p.sales_invoice_id as invoice,
                   row_number() over (partition by p.recurring_invoice_id order by p.period_date desc) as n
              from recurring_invoice_periods p where p.administration_id = ${ctx.administrationId} ${id ? sql`and p.recurring_invoice_id = ${id}` : sql``}) x
      left join sales_invoices i on i.administration_id = ${ctx.administrationId} and i.id = x.invoice
     where x.n <= ${PERIODS_SHOWN} order by x.date desc`);
  return rows.map(({ r, contactName }) => {
    const own = lineRows.filter((l) => l.recurringInvoiceId === r.id);
    return {
      id: r.id,
      contactId: r.contactId,
      contactName,
      status: r.status,
      ended: r.endDate !== null && r.nextDate > r.endDate,
      intervalMonths: r.intervalMonths,
      nextDate: r.nextDate,
      endDate: r.endDate,
      reference: r.reference,
      notes: r.notes,
      language: r.language,
      subtotalCents: own.reduce((sum, l) => sum + lineTotalCents(l.quantityMilli, l.unitPriceCents), 0),
      problem: r.problem,
      lines: own.map((l) => ({ productId: l.productId, description: l.description, quantityMilli: l.quantityMilli, unitPriceCents: l.unitPriceCents, vatCodeId: l.vatCodeId, revenueAccountId: l.revenueAccountId })),
      periods: periods.rows.filter((p) => p.recurring === r.id).map((p) => ({ date: p.date, preparedOn: p.prepared, salesInvoiceId: p.invoice, number: p.number, status: p.status })),
    };
  });
}

async function loadOne(tx: Tx, ctx: Ctx, id: string): Promise<RecurringInvoice> {
  const [r] = await loadRecurring(tx, ctx, id);
  if (!r) throw notFound('Terugkerende factuur');
  return r;
}

export async function listRecurringInvoices(ctx: Ctx): Promise<{ items: RecurringInvoice[] }> {
  return read(ctx, async (tx) => ({ items: await loadRecurring(tx, ctx) }));
}

export async function getRecurringInvoice(ctx: Ctx, id: string): Promise<RecurringInvoice> {
  const rid = parseInput(z.uuid(), id);
  return read(ctx, (tx) => loadOne(tx, ctx, rid));
}

async function writeLines(tx: Tx, ctx: Ctx, recurringInvoiceId: string, contact: typeof contacts.$inferSelect, input: z.output<typeof invoiceLineInput>[]): Promise<void> {
  const resolved = await resolveLines(tx, ctx.administrationId, contact, input);
  for (const l of resolved) if (!l.description.trim()) throw new ServiceError('validation', `Regel ${l.position}: vul een omschrijving in.`);
  await tx.delete(recurringInvoiceLines).where(and(eq(recurringInvoiceLines.administrationId, ctx.administrationId), eq(recurringInvoiceLines.recurringInvoiceId, recurringInvoiceId)));
  await tx.insert(recurringInvoiceLines).values(
    resolved.map((l) => ({ administrationId: ctx.administrationId, recurringInvoiceId, position: l.position, productId: l.productId, description: l.description, quantityMilli: l.quantityMilli, unitPriceCents: l.unitPriceCents, vatCodeId: l.vatCodeId, revenueAccountId: l.revenueAccountId })),
  );
}

function checkDates(nextDate: string | null, endDate: string | null | undefined, from: string): void {
  // Otherwise a typing error in the year prepares a pile of drafts.
  if (nextDate !== null && nextDate < today()) throw new ServiceError('validation', 'De volgende datum mag niet in het verleden liggen. Maak een factuur over een eerdere periode zelf.');
  if (endDate && endDate < from) throw new ServiceError('validation', 'De einddatum ligt voor de volgende datum.');
}

/** Repeats an invoice: the customer, the texts and the lines come from it, unless other ones are given. */
export async function createRecurringInvoice(ctx: Ctx, input: z.input<typeof createRecurringInvoiceInput>): Promise<RecurringInvoice> {
  const { idempotencyKey: key, ...data } = parseInput(createRecurringInvoiceInput, input);
  return mutate(ctx, { action: 'recurring_invoice.save', entityType: 'recurring_invoice', input: data, idempotencyKey: key }, async (tx) => {
    const [inv] = await tx.select().from(salesInvoices).where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.id, data.invoiceId)));
    if (!inv) throw notFound('Factuur');
    if (inv.kind !== 'invoice') throw new ServiceError('validation', 'Een creditfactuur kan niet terugkeren.');
    checkDates(data.nextDate, data.endDate, data.nextDate);
    const contact = await loadContact(tx, ctx.administrationId, inv.contactId);
    if (contact.archivedAt) throw new ServiceError('validation', 'Dit contact is gearchiveerd.');
    const fromInvoice = await tx.select().from(salesInvoiceLines).where(and(eq(salesInvoiceLines.administrationId, ctx.administrationId), eq(salesInvoiceLines.invoiceId, inv.id))).orderBy(asc(salesInvoiceLines.position));
    const chosen = data.lines ?? fromInvoice.map((l) => ({ productId: l.productId, description: l.description, quantityMilli: l.quantityMilli, unitPriceCents: l.unitPriceCents, vatCodeId: l.vatCodeId, revenueAccountId: l.revenueAccountId }));
    if (chosen.length === 0) throw new ServiceError('validation', 'Deze factuur heeft geen regels.');
    const [row] = await tx
      .insert(recurringInvoices)
      .values({
        administrationId: ctx.administrationId,
        contactId: contact.id,
        intervalMonths: data.intervalMonths,
        day: Number(data.nextDate.slice(8)),
        nextDate: data.nextDate,
        endDate: data.endDate ?? null,
        reference: data.reference === undefined ? inv.reference : data.reference,
        notes: data.notes === undefined ? inv.notes : data.notes,
        language: inv.language,
      })
      .returning({ id: recurringInvoices.id });
    await writeLines(tx, ctx, row!.id, contact, chosen);
    return { result: await loadOne(tx, ctx, row!.id), entityId: row!.id, summary: { intervalMonths: data.intervalMonths, nextDate: data.nextDate, lines: chosen.length } };
  });
}

/** Changes what comes next; drafts and invoices that are already there stay as they are. */
export async function updateRecurringInvoice(ctx: Ctx, input: z.input<typeof updateRecurringInvoiceInput>): Promise<RecurringInvoice> {
  const { idempotencyKey: key, id, lines: newLines, ...data } = parseInput(updateRecurringInvoiceInput, input);
  return mutate(ctx, { action: 'recurring_invoice.save', entityType: 'recurring_invoice', input: { id, lines: newLines, ...data }, idempotencyKey: key }, async (tx) => {
    const [r] = await tx.select().from(recurringInvoices).where(and(eq(recurringInvoices.administrationId, ctx.administrationId), eq(recurringInvoices.id, id))).for('update');
    if (!r) throw notFound('Terugkerende factuur');
    if (r.status === 'stopped') throw new ServiceError('conflict', 'Deze terugkerende factuur is gestopt. Maak een nieuwe vanuit een factuur.');
    const moved = data.nextDate !== undefined && data.nextDate !== r.nextDate ? data.nextDate : null;
    const interval = data.intervalMonths ?? r.intervalMonths;
    const day = moved ? Number(moved.slice(8)) : r.day;
    // After a break it goes on with the first period from today; the ones in between are not invoiced afterwards.
    const nextDate = moved ?? (data.status === 'active' && r.status === 'paused' ? resumeOn({ nextDate: r.nextDate, intervalMonths: interval, day }, today()) : r.nextDate);
    checkDates(moved, data.endDate, nextDate);
    if (moved) {
      const [last] = await tx
        .select({ date: recurringInvoicePeriods.periodDate })
        .from(recurringInvoicePeriods)
        .where(and(eq(recurringInvoicePeriods.administrationId, ctx.administrationId), eq(recurringInvoicePeriods.recurringInvoiceId, id)))
        .orderBy(desc(recurringInvoicePeriods.periodDate))
        .limit(1);
      if (last && moved <= last.date) throw new ServiceError('validation', 'Voor deze datum is al een concept gemaakt. Kies een latere datum.');
    }
    await tx
      .update(recurringInvoices)
      .set({ ...data, nextDate, day, intervalMonths: interval, problem: null, updatedAt: new Date() })
      .where(and(eq(recurringInvoices.administrationId, ctx.administrationId), eq(recurringInvoices.id, id)));
    if (newLines) await writeLines(tx, ctx, id, await loadContact(tx, ctx.administrationId, r.contactId), newLines);
    return { result: await loadOne(tx, ctx, id), entityId: id, summary: { fields: [...Object.keys(data), ...(newLines ? ['lines'] : [])], nextDate } };
  });
}

/** Makes the drafts of every period that has started, also of those that were missed while the app was off. */
export async function prepareRecurringInvoices(ctx: Ctx): Promise<z.infer<typeof preparedInvoicesSchema>> {
  await requirePermission(ctx, 'recurring_invoice.prepare');
  const on = today();
  const due = await read(ctx, (tx) => tx.select({ id: recurringInvoices.id, problem: recurringInvoices.problem }).from(recurringInvoices).where(isDue(ctx, on)).orderBy(asc(recurringInvoices.nextDate), asc(recurringInvoices.id)));
  const out = { drafts: 0, problems: 0 };
  for (const { id, problem } of due) {
    try {
      out.drafts += await prepareOne(ctx, id, on);
    } catch (e) {
      if (!(e instanceof ServiceError) || e.code === 'forbidden') throw e;
      out.problems++;
      // Once in the log, not every hour.
      if (e.message !== problem) await noteProblem(ctx, id, e.message);
    }
  }
  return out;
}

const isDue = (ctx: Ctx, on: string) =>
  and(eq(recurringInvoices.administrationId, ctx.administrationId), eq(recurringInvoices.status, 'active'), sql`${recurringInvoices.nextDate} <= ${on} and (${recurringInvoices.endDate} is null or ${recurringInvoices.nextDate} <= ${recurringInvoices.endDate})`);

/** All periods of one recurring invoice, or none of them. */
async function prepareOne(ctx: Ctx, id: string, on: string): Promise<number> {
  return mutate(ctx, { action: 'recurring_invoice.prepare', entityType: 'recurring_invoice', input: { id } }, async (tx) => {
    // The lock makes a second round wait, and then it finds the next date moved on.
    const [r] = await tx.select().from(recurringInvoices).where(and(isDue(ctx, on), eq(recurringInvoices.id, id))).for('update');
    if (!r) return { result: 0, entityId: id, summary: { drafts: 0 } };
    const templates = await tx.select().from(recurringInvoiceLines).where(and(eq(recurringInvoiceLines.administrationId, ctx.administrationId), eq(recurringInvoiceLines.recurringInvoiceId, id))).orderBy(asc(recurringInvoiceLines.position));
    const { due, next } = duePeriods(r, on);
    for (const date of due) {
      const draft = await insertInvoiceDraft(tx, ctx, {
        contactId: r.contactId,
        invoiceDate: date,
        reference: r.reference,
        notes: r.notes,
        // A language that was turned off since does not stop the invoice.
        language: await languageForCustomer(tx, ctx.administrationId, r.language),
        lines: templates.map((l) => ({ productId: l.productId, description: l.description, quantityMilli: l.quantityMilli, unitPriceCents: l.unitPriceCents, vatCodeId: l.vatCodeId, revenueAccountId: l.revenueAccountId })),
      });
      await tx.insert(recurringInvoicePeriods).values({ administrationId: ctx.administrationId, recurringInvoiceId: id, periodDate: date, preparedOn: on, salesInvoiceId: draft.id });
    }
    await tx.update(recurringInvoices).set({ nextDate: next, problem: null, updatedAt: new Date() }).where(and(eq(recurringInvoices.administrationId, ctx.administrationId), eq(recurringInvoices.id, id)));
    return { result: due.length, entityId: id, summary: { drafts: due.length, periods: due } };
  });
}

async function noteProblem(ctx: Ctx, id: string, message: string): Promise<void> {
  await mutate(ctx, { action: 'recurring_invoice.prepare', entityType: 'recurring_invoice', input: { id } }, async (tx) => {
    await tx.update(recurringInvoices).set({ problem: message.slice(0, 1000) }).where(and(eq(recurringInvoices.administrationId, ctx.administrationId), eq(recurringInvoices.id, id)));
    return { result: null, entityId: id, summary: { problem: message.slice(0, 1000) } };
  });
}

export interface RecurringWaiting {
  drafts: { salesInvoiceId: string; contactName: string; date: string; late: boolean }[];
  problems: { id: string; contactName: string; problem: string }[];
}

/** For the dashboard: drafts that still have to be made final, and what could not be prepared. */
export async function recurringWaiting(ctx: Ctx): Promise<RecurringWaiting> {
  return read(ctx, async (tx) => {
    const drafts = await tx.execute<RecurringWaiting['drafts'][number]>(sql`
      select i.id as "salesInvoiceId", c.company_name as "contactName", p.period_date::text as date, p.prepared_on > p.period_date as late
        from recurring_invoice_periods p
        join sales_invoices i on i.administration_id = p.administration_id and i.id = p.sales_invoice_id and i.status = 'draft'
        join contacts c on c.administration_id = i.administration_id and c.id = i.contact_id
       where p.administration_id = ${ctx.administrationId} order by p.period_date, i.id`);
    const problems = await tx
      .select({ id: recurringInvoices.id, contactName: contacts.companyName, problem: sql<string>`${recurringInvoices.problem}` })
      .from(recurringInvoices)
      .innerJoin(contacts, and(eq(contacts.administrationId, recurringInvoices.administrationId), eq(contacts.id, recurringInvoices.contactId)))
      .where(and(eq(recurringInvoices.administrationId, ctx.administrationId), eq(recurringInvoices.status, 'active'), sql`${recurringInvoices.problem} is not null`))
      .orderBy(asc(recurringInvoices.nextDate));
    return { drafts: drafts.rows, problems };
  });
}
