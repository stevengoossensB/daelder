import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type VatPeriod, belgianVatReturnDueDate, shiftDate, vatPeriod, vatPeriodCode, vatPeriodFromRange, vatPeriodLabel, vatPeriodOf } from '@/core/belgium/periods';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { GRIDS } from '@/core/belgium/grids';
import { belgianOutsideReturn } from '@/core/belgium/split-period';
import { buildBelgianVatClosing } from '@/core/belgium/vat-closing';
import { QUARTER_STATES, type QuarterBooks, quarterState } from '@/core/quarter-state';
import { type VatTag } from '@/core/vat';
import { today } from '@/core/today';
import { VatClosingError } from '@/core/vat-closing';
import { insertJournalEntry } from '@/db/journal-store';
import { journalEntries, periodLocks, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { isLocked, loadQuarterBooks, outsideReturnSchema, periodCounts } from '../closing';
import { type Ctx, ServiceError } from '../context';
import { requireCountry } from '../country';
import { mutate, parseInput, read } from '../run';
import { lockPeriods, systemAccount } from '../vat-return';
import { loadVatPeriods } from './periods';

/**
 * Closing a Belgian VAT period, a quarter or a month (docs/beslissingen-belgie.md BE5). It follows the closing
 * of a Dutch quarter in ../closing.ts: not available via MCP (PLAN.md 8), one transaction that starts
 * with `app.lock_periods_for_closing()`. The fiscal year is closed in ../closing.ts for both countries.
 */

const ONLY = 'Een btw-periode met roosters';

const idempotencyKey = z.string().min(1).max(200).optional();
const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);

/** The return as stored: exact amounts per grid, positive as on the form (BE2). */
export const vatReturnTotalsSchema = z.object({
  grids: z.record(z.enum(GRIDS), z.number().int()),
  /** Total XX: VAT the business owes. */
  dueCents: z.number().int(),
  /** Total YY: VAT the business gets back. */
  deductibleCents: z.number().int(),
  /** Positive: to pay (grid 71). Negative: a credit (grid 72). */
  totalCents: z.number().int(),
});
export type VatReturnTotals = z.infer<typeof vatReturnTotalsSchema>;

const periodRef = z.object({ kind: z.enum(['month', 'quarter']), year: z.number().int(), number: z.number().int(), label: z.string() });

export const closingBlockersSchema = z.object({
  /** Unprocessed bank transactions in the period, also of archived bank accounts. */
  unprocessedBankTransactions: z.number().int(),
  /** Draft purchase documents dated (invoice or delivery date) in the period, or without any date (B40). */
  draftPurchaseDocuments: z.number().int(),
  /** The period before this one is not closed yet (periods close in order, B32). */
  previousPeriodOpen: periodRef.nullable(),
  /** The period has not ended yet. */
  notEnded: z.boolean(),
  /** The period lies before the start of the bookkeeping. */
  beforeBookkeepingStart: z.boolean(),
  /** Postings on the VAT accounts without grid: the return would not match the ledger. */
  vatAccountsMismatch: z.boolean(),
  /** Not blocking (B40): draft sales invoices dated in the period; they can still be re-dated. */
  draftSalesInvoices: z.number().int(),
  /** Not blocking (B40): draft memoriaal entries dated in the period. */
  draftManualEntries: z.number().int(),
});
export type ClosingBlockers = z.infer<typeof closingBlockersSchema>;

export const vatPeriodSchema = periodRef.extend({
  periodStart: z.string(),
  periodEnd: z.string(),
  /** Last day to file the return. */
  returnDueDate: z.string(),
  /** Set when the period is closed. */
  vatReturnId: z.uuid().nullable(),
  closed: z.boolean(),
  /** The return per grid; for an open period what closing would file. */
  vatReturn: vatReturnTotalsSchema.nullable(),
  /** Amount to pay (negative: to receive), as booked on Btw-rekening. */
  payableCents: z.number().int().nullable(),
  journalEntryId: z.uuid().nullable(),
  filedOn: z.string().nullable(),
  closedAt: z.string().nullable(),
  blockers: closingBlockersSchema.nullable(),
  canClose: z.boolean(),
  state: z
    .enum(QUARTER_STATES)
    .describe('open: af te sluiten in Daelder zodra de periode voorbij is en blockers leeg is. closed: afgesloten in Daelder. imported: de laatste dag van de periode is geïmporteerd, dus de aangifte is met het vorige programma gedaan; hier is niets af te sluiten, en vatReturn en blockers zijn null. before_start: de periode ligt voor de start van de boekhouding.'),
  outsideReturn: outsideReturnSchema
    .nullable()
    .describe('Alleen bij state open of closed: als het eerste deel van de periode niet in deze aangifte zit, omdat het is geïmporteerd of voor de start van de boekhouding ligt: vatReturn is dan niet de hele aangifte. Geef message door voordat de gebruiker aangifte doet.'),
  /**
   * The start of the bookkeeping used for closing: the earliest of the setting and the first entry
   * (B40). Periods before it need no return; null when nothing is booked and no start is set.
   */
  bookkeepingStart: z.string().nullable(),
});
export type VatPeriodView = z.infer<typeof vatPeriodSchema>;

const refOf = (p: VatPeriod) => ({ kind: p.kind, year: p.year, number: p.number, label: vatPeriodLabel(p) });

/** A closing that was reopened since no longer answers a repeated call with the same idempotency key. */
async function vatReturnCounts(tx: Tx, r: VatPeriodView): Promise<boolean> {
  const rows = await tx.select({ id: vatReturns.id }).from(vatReturns).where(and(eq(vatReturns.id, r.vatReturnId!), isNull(vatReturns.reopenedAt)));
  return rows.length > 0;
}

interface PeriodComputation {
  closing: ReturnType<typeof buildBelgianVatClosing> | null;
  blockers: ClosingBlockers;
  accounts: { vatPayable: string; vatReceivable: string; vatSettlement: string };
}

/** What closing the period would file. Imported entries are left out (BE122): the previous program files their VAT, and their balance stays on the VAT accounts. */
async function computePeriod(tx: Tx, ctx: Ctx, books: QuarterBooks, period: VatPeriod): Promise<PeriodComputation> {
  const { start, end } = period;
  const accounts = {
    vatPayable: await systemAccount(tx, ctx, 'vat_payable', 'Verschuldigde btw'),
    vatReceivable: await systemAccount(tx, ctx, 'vat_receivable', 'Terugvorderbare btw'),
    vatSettlement: await systemAccount(tx, ctx, 'vat_settlement', 'Btw-rekening'),
  };
  const counts = await periodCounts(tx, ctx, books, start, end);
  const prev = vatPeriodOf(shiftDate(start, -1), period.kind);
  const previousOpen = books.start !== null && quarterState(prev, books) === 'open';

  const lines = await tx.execute<{ amount_cents: string; vat_rubric: string | null; vat_component: string | null; system_role: string | null; code: string }>(sql`
    select l.amount_cents::text as amount_cents, l.vat_rubric, l.vat_component, a.system_role, a.code
      from journal_entries e
      join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where e.administration_id = ${ctx.administrationId} and e.vat_date between ${start}::date and ${end}::date
       and e.ledger_import_id is null
       and (l.vat_rubric is not null or a.system_role in ('vat_payable', 'vat_receivable'))
       and not app.is_vat_transfer(e.administration_id, e.id)`);
  let closing: PeriodComputation['closing'] = null;
  let mismatch = false;
  try {
    closing = buildBelgianVatClosing({
      accounts,
      lines: lines.rows.map((l) => ({
        amountCents: Number(l.amount_cents),
        vatRubric: l.vat_rubric as VatTag | null,
        vatComponent: l.vat_component as 'base' | 'vat' | null,
        accountCode: l.code,
        account: l.system_role === 'vat_payable' || l.system_role === 'vat_receivable' ? l.system_role : 'other',
      })),
    });
  } catch (e) {
    if (!(e instanceof VatClosingError)) throw e;
    mismatch = true;
  }
  return {
    closing,
    accounts,
    blockers: {
      unprocessedBankTransactions: counts.bank,
      draftPurchaseDocuments: counts.drafts,
      previousPeriodOpen: previousOpen ? refOf(prev) : null,
      notEnded: end >= today(),
      beforeBookkeepingStart: quarterState(period, books) === 'before_start',
      vatAccountsMismatch: mismatch,
      draftSalesInvoices: counts.draftSales,
      draftManualEntries: counts.draftManual,
    },
  };
}

const hasBlockers = (b: ClosingBlockers) =>
  b.unprocessedBankTransactions > 0 || b.draftPurchaseDocuments > 0 || b.previousPeriodOpen !== null || b.notEnded || b.beforeBookkeepingStart || b.vatAccountsMismatch;

function blockerMessage(b: ClosingBlockers): string {
  const parts: string[] = [];
  if (b.notEnded) parts.push('de periode is nog niet voorbij');
  if (b.beforeBookkeepingStart) parts.push('de periode ligt voor de startdatum van de boekhouding');
  if (b.previousPeriodOpen) parts.push(`sluit eerst ${b.previousPeriodOpen.label} af`);
  if (b.unprocessedBankTransactions > 0) parts.push(`${b.unprocessedBankTransactions} onverwerkte banktransactie(s) in de periode (ook van gearchiveerde rekeningen)`);
  if (b.draftPurchaseDocuments > 0) parts.push(`${b.draftPurchaseDocuments} conceptbon(nen) in de periode of zonder datum`);
  if (b.vatAccountsMismatch) parts.push('op Verschuldigde of Terugvorderbare btw staan boekingen zonder btw-rooster; boek die tegen in dezelfde periode');
  return `Deze periode kan nog niet worden afgesloten: ${parts.join('; ')}.`;
}

type VatReturnRow = typeof vatReturns.$inferSelect;

async function closedView(tx: Tx, ctx: Ctx, r: VatReturnRow): Promise<VatPeriodView> {
  const p = vatPeriodFromRange(r.periodStart, r.periodEnd);
  if (!p) throw new Error(`VAT return ${r.id} is not a month or a quarter`);
  const books = await loadQuarterBooks(tx, ctx);
  const [entry] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.vatReturnId, r.id), isNull(journalEntries.reversesEntryId)));
  return {
    ...refOf(p),
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    returnDueDate: belgianVatReturnDueDate(p),
    vatReturnId: r.id,
    closed: true,
    vatReturn: vatReturnTotalsSchema.parse(r.rubrics),
    payableCents: r.payableCents,
    journalEntryId: entry?.id ?? null,
    filedOn: r.filedOn,
    closedAt: r.createdAt.toISOString(),
    blockers: null,
    canClose: false,
    state: 'closed',
    outsideReturn: belgianOutsideReturn(p, books),
    bookkeepingStart: books.start,
  };
}

// ===== Read =====

const periodFields = {
  year,
  quarter: z.number().int().min(1).max(4).optional().describe('Kwartaal 1-4. Geef een kwartaal of een maand, niet allebei.'),
  month: z.number().int().min(1).max(12).optional().describe('Maand 1-12, voor wie maandelijks aangeeft.'),
};
export const vatPeriodInput = z.object(periodFields).strict();

function periodOf(q: { year: number; quarter?: number | undefined; month?: number | undefined }): VatPeriod {
  if ((q.quarter === undefined) === (q.month === undefined)) throw new ServiceError('validation', 'Geef een kwartaal of een maand.');
  return q.quarter !== undefined ? vatPeriod('quarter', q.year, q.quarter) : vatPeriod('month', q.year, q.month!);
}

/**
 * A VAT period: closed (the filed return) or open (what closing would file, and what blocks it).
 * For the closing screen.
 */
export async function getVatPeriod(ctx: Ctx, input: z.input<typeof vatPeriodInput>): Promise<VatPeriodView> {
  const p = periodOf(parseInput(vatPeriodInput, input));
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const { start, end } = p;
    const [closed] = await tx.select().from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.periodStart, start), eq(vatReturns.periodEnd, end), isNull(vatReturns.reopenedAt)));
    if (closed) return closedView(tx, ctx, closed);
    const books = await loadQuarterBooks(tx, ctx);
    const state = quarterState(p, books);
    const c = state === 'imported' ? null : await computePeriod(tx, ctx, books, p);
    const fullyLocked = await isLocked(tx, ctx, end, ['full']);
    const ownPeriod = (await loadVatPeriods(tx, ctx, p.year)).some((x) => x.start === start && x.end === end);
    return {
      ...refOf(p),
      periodStart: start,
      periodEnd: end,
      returnDueDate: belgianVatReturnDueDate(p),
      vatReturnId: null,
      closed: fullyLocked,
      vatReturn: c?.closing?.totals ?? null,
      payableCents: c?.closing?.payableCents ?? null,
      journalEntryId: null,
      filedOn: null,
      closedAt: null,
      blockers: c?.blockers ?? null,
      canClose: c !== null && ownPeriod && state === 'open' && !hasBlockers(c.blockers),
      state,
      outsideReturn: belgianOutsideReturn(p, books),
      bookkeepingStart: books.start,
    };
  });
}

/** The closed VAT periods, newest first (a return whose period was reopened no longer counts). */
export async function listVatPeriodReturns(ctx: Ctx): Promise<{ items: VatPeriodView[] }> {
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const rows = await tx.select().from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), isNull(vatReturns.reopenedAt))).orderBy(desc(vatReturns.periodStart));
    const items: VatPeriodView[] = [];
    for (const r of rows) items.push(await closedView(tx, ctx, r));
    return { items };
  });
}

// ===== Close a VAT period =====

export const closeVatPeriodInput = z
  .object({
    ...periodFields,
    /** The date the return was filed with Intervat, if already known. */
    filedOn: z.iso.date().nullable().optional(),
    idempotencyKey,
  })
  .strict();

/**
 * Closes a VAT period (BE5, B32): stores the return per grid, books the closing entry (Verschuldigde
 * and Terugvorderbare btw to Btw-rekening) and sets the VAT lock, in one transaction. Refused
 * for a period that is not one the business files, and while the period has unprocessed bank transactions (also of archived bank
 * accounts) or draft purchase documents, while the previous period is open, and before the period
 * has ended.
 */
export async function closeVatPeriod(ctx: Ctx, input: z.input<typeof closeVatPeriodInput>): Promise<VatPeriodView> {
  const { idempotencyKey: key, ...data } = parseInput(closeVatPeriodInput, input);
  const p = periodOf(data);
  return mutate(ctx, { action: 'vat_period.close', entityType: 'vat_return', input: data, idempotencyKey: key, stillHolds: vatReturnCounts }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    // First, before any booking or row lock: no booking of this administration runs until commit.
    await lockPeriods(tx);
    const { start, end } = p;
    const [existing] = await tx.select({ id: vatReturns.id }).from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.periodStart, start), isNull(vatReturns.reopenedAt)));
    const books = await loadQuarterBooks(tx, ctx);
    const state = quarterState(p, books);
    if (!existing && state === 'imported') throw new ServiceError('conflict', `De btw-periode ${vatPeriodLabel(p)} is geïmporteerd: de aangifte erover heb je met je vorige programma gedaan.`);
    if (existing || state === 'closed') {
      throw new ServiceError('conflict', `De btw-periode ${vatPeriodLabel(p)} is al afgesloten.`);
    }
    if (!(await loadVatPeriods(tx, ctx, p.year)).some((x) => x.start === start && x.end === end)) {
      throw new ServiceError('validation', p.kind === 'quarter' ? 'Deze administratie doet maandelijks btw-aangifte.' : 'Deze administratie doet per kwartaal btw-aangifte.');
    }
    if (data.filedOn && data.filedOn <= end) throw new ServiceError('validation', 'De aangifte kan pas na afloop van de periode zijn ingediend.');
    const c = await computePeriod(tx, ctx, books, p);
    if (hasBlockers(c.blockers) || !c.closing) throw new ServiceError('validation', blockerMessage(c.blockers), c.blockers);
    const closing = c.closing;
    const [ret] = await tx
      .insert(vatReturns)
      .values({
        administrationId: ctx.administrationId,
        periodStart: start,
        periodEnd: end,
        rubrics: closing.totals,
        payableCents: closing.payableCents,
        filedOn: data.filedOn ?? null,
        closedByUserId: ctx.userId,
        createdVia: ctx.source,
      })
      .returning();
    if (!ret) throw new Error('vat return insert returned nothing');
    let entry: { id: string; entryNo: number } | null = null;
    if (closing.lines.length > 0) {
      entry = await insertJournalEntry(tx, ctx.administrationId, {
        date: end,
        vatDate: end,
        description: `Btw-afsluiting ${vatPeriodLabel(p)}`,
        sourceType: 'vat_return',
        vatReturnId: ret.id,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: closing.lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: l.description ?? null })),
      });
    }
    await tx.insert(periodLocks).values({ administrationId: ctx.administrationId, kind: 'vat', startDate: start, endDate: end, vatReturnId: ret.id, closedByUserId: ctx.userId });
    return {
      result: await closedView(tx, ctx, ret),
      entityId: ret.id,
      summary: { period: vatPeriodCode(p), payableCents: closing.payableCents, entryNo: entry?.entryNo ?? null },
    };
  });
}

// ===== Filing date =====

export const setVatPeriodFiledOnInput = z.object({ vatReturnId: z.uuid(), filedOn: z.iso.date(), idempotencyKey }).strict();

/**
 * Records the date the return of a closed period was filed (closing usually comes first). Set once,
 * after the end of the period; the database refuses a second change and any other change (0008).
 */
export async function setVatPeriodFiledOn(ctx: Ctx, input: z.input<typeof setVatPeriodFiledOnInput>): Promise<VatPeriodView> {
  const { idempotencyKey: key, ...data } = parseInput(setVatPeriodFiledOnInput, input);
  return mutate(ctx, { action: 'vat_return.set_filed_on', entityType: 'vat_return', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const [r] = await tx.select().from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.id, data.vatReturnId), isNull(vatReturns.reopenedAt))).for('update');
    if (!r) throw new ServiceError('not_found', 'Btw-aangifte niet gevonden.');
    if (r.filedOn) throw new ServiceError('conflict', `De indieningsdatum van deze aangifte staat al op ${r.filedOn}.`);
    if (data.filedOn <= r.periodEnd) throw new ServiceError('validation', 'De aangifte kan pas na afloop van de periode zijn ingediend.');
    const [updated] = await tx
      .update(vatReturns)
      .set({ filedOn: data.filedOn })
      .where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.id, r.id)))
      .returning();
    return { result: await closedView(tx, ctx, updated!), entityId: r.id, summary: { filedOn: data.filedOn } };
  });
}
