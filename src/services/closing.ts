import { and, asc, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type LegalForm } from '@/core/legal-forms';
import {
  type VatPeriod,
  type VatPeriodKind,
  shiftDate,
  vatPeriod,
  vatPeriodCode,
  vatPeriodFromRange,
  vatPeriodLabel,
  vatPeriodName,
  vatPeriodOf,
  vatPeriodsToClose,
  vatPeriodsWithClosed,
  vatReturnDueDate,
} from '@/core/periods';
import { type Rubric } from '@/core/vat';
import { VatClosingError, buildVatClosing, buildYearClosing } from '@/core/vat-closing';
import { GRIDS } from '@/core/vat-report';
import { insertJournalEntry } from '@/db/journal-store';
import { administrations, fiscalYearClosings, journalEntries, ledgerAccounts, periodLocks, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from './context';
import { mutate, parseInput, read } from './run';

/**
 * Closing a VAT period (a quarter or a month, BE5) and a fiscal year (PLAN.md 5.6, SPEC 11; B30, B32, BE7). Not available via
 * MCP (PLAN.md 8). Each closing runs in one transaction that starts with
 * `app.lock_periods_for_closing()`, so no booking runs while the period is being closed. Reopening is in
 * reopen.ts (owner role, script only); a reopened closing and its released lock no longer count here.
 */

const idempotencyKey = z.string().min(1).max(200).optional();
const year = z.number().int().min(2000).max(2999);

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
  /**
   * The start of the bookkeeping used for closing: the earliest of the setting and the first entry
   * (B40). Periods before it need no return; null when nothing is booked and no start is set.
   */
  bookkeepingStart: z.string().nullable(),
});
export type VatPeriodView = z.infer<typeof vatPeriodSchema>;

export const fiscalYearClosingSchema = z.object({
  id: z.uuid(),
  year: z.number().int(),
  resultCents: z.number().int(),
  privateCents: z.number().int(),
  journalEntryId: z.uuid().nullable(),
  closedAt: z.string(),
});
export type FiscalYearClosing = z.infer<typeof fiscalYearClosingSchema>;

// ===== Helpers =====

/** Today in Belgium. */
function today(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Brussels' }).format(new Date());
}

async function lockPeriods(tx: Tx): Promise<void> {
  await tx.execute(sql`select app.lock_periods_for_closing()`);
}

async function settings(tx: Tx, ctx: Ctx): Promise<{ kind: VatPeriodKind; legalForm: LegalForm }> {
  const [a] = await tx.select({ kind: administrations.vatPeriod, legalForm: administrations.legalForm }).from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!a) throw new ServiceError('not_found', 'Administratie niet gevonden.');
  return a;
}

const refOf = (p: VatPeriod) => ({ kind: p.kind, year: p.year, number: p.number, label: vatPeriodLabel(p) });

/** The VAT periods of a year: closed ones as they were filed, the rest by the current setting. */
export async function loadVatPeriods(tx: Tx, ctx: Ctx, y: number): Promise<VatPeriod[]> {
  const { kind } = await settings(tx, ctx);
  const closed = await tx
    .select({ start: vatReturns.periodStart, end: vatReturns.periodEnd })
    .from(vatReturns)
    .where(and(eq(vatReturns.administrationId, ctx.administrationId), isNull(vatReturns.reopenedAt), gte(vatReturns.periodStart, `${y}-01-01`), lte(vatReturns.periodStart, `${y}-12-31`)));
  return vatPeriodsWithClosed(y, kind, closed);
}

async function systemAccount(tx: Tx, ctx: Ctx, role: string, name: string): Promise<string> {
  const [a] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.systemRole, role)));
  if (!a) throw new ServiceError('validation', `De rekening ${name} ontbreekt in het grootboekschema.`);
  return a.id;
}

/**
 * Whether `date` lies in a lock of one of the given kinds. The period of an XAF import counts as
 * VAT-closed (B39): its VAT was filed by the earlier package, and the database keeps it read-only (B33).
 */
async function isLocked(tx: Tx, ctx: Ctx, date: string, kinds: ('vat' | 'full')[]): Promise<boolean> {
  const r = await tx.execute<{ n: number }>(sql`
    select (select count(*)::int from period_locks
             where administration_id = ${ctx.administrationId} and released_at is null and kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
               and ${date}::date between start_date and end_date)
         + (case when ${kinds.includes('vat')} then
              (select count(*)::int from ledger_imports
                where administration_id = ${ctx.administrationId} and ${date}::date between period_start and period_end)
            else 0 end) as n`);
  return (r.rows[0]?.n ?? 0) > 0;
}

/**
 * Whether every day of [from, to] lies in a VAT or full lock, in an imported period (B39) or before the
 * start of the bookkeeping (N2, B60): an imported year that starts mid-quarter is covered that way.
 */
async function isCovered(tx: Tx, ctx: Ctx, from: string, to: string, start: string | null): Promise<boolean> {
  const r = await tx.execute<{ covered: boolean }>(sql`
    select coalesce((select range_agg(daterange(s, e, '[]')) from (
        select start_date as s, end_date as e from period_locks
         where administration_id = ${ctx.administrationId} and released_at is null and kind in ('vat', 'full')
        union all
        select period_start, period_end from ledger_imports where administration_id = ${ctx.administrationId}
        union all
        select '-infinity'::date, ${start}::date - 1 where ${start}::date is not null
      ) x) @> daterange(${from}::date, ${to}::date, '[]'), false) as covered`);
  return r.rows[0]?.covered === true;
}

/**
 * The start of the bookkeeping: the earliest of the setting and the first journal entry (an XAF import
 * moves the setting past the imported year, but that year is still part of the books). Null: nothing
 * booked and no setting.
 */
async function bookkeepingStart(tx: Tx, ctx: Ctx): Promise<string | null> {
  const r = await tx.execute<{ d: string | null }>(sql`
    select least((select bookkeeping_start_date from administrations where id = ${ctx.administrationId}),
                 (select least(min(date), min(vat_date)) from journal_entries where administration_id = ${ctx.administrationId}))::text as d`);
  return r.rows[0]?.d ?? null;
}

/** A closing that was reopened since no longer answers a repeated call with the same idempotency key. */
async function vatReturnCounts(tx: Tx, r: VatPeriodView): Promise<boolean> {
  const rows = await tx.select({ id: vatReturns.id }).from(vatReturns).where(and(eq(vatReturns.id, r.vatReturnId!), isNull(vatReturns.reopenedAt)));
  return rows.length > 0;
}
async function yearClosingCounts(tx: Tx, c: FiscalYearClosing): Promise<boolean> {
  const rows = await tx.select({ id: fiscalYearClosings.id }).from(fiscalYearClosings).where(and(eq(fiscalYearClosings.id, c.id), isNull(fiscalYearClosings.reopenedAt)));
  return rows.length > 0;
}

interface PeriodComputation {
  closing: ReturnType<typeof buildVatClosing> | null;
  blockers: ClosingBlockers;
  accounts: { vatPayable: string; vatReceivable: string; vatSettlement: string };
}

async function computePeriod(tx: Tx, ctx: Ctx, period: VatPeriod): Promise<PeriodComputation> {
  const { start, end } = period;
  const accounts = {
    vatPayable: await systemAccount(tx, ctx, 'vat_payable', 'Verschuldigde btw'),
    vatReceivable: await systemAccount(tx, ctx, 'vat_receivable', 'Terugvorderbare btw'),
    vatSettlement: await systemAccount(tx, ctx, 'vat_settlement', 'Btw-rekening'),
  };
  const counts = await periodCounts(tx, ctx, start, end);
  const startDate = await bookkeepingStart(tx, ctx);
  const prevEnd = shiftDate(start, -1);
  const prev = vatPeriodOf(prevEnd, period.kind);
  const previousOpen = startDate !== null && startDate <= prevEnd && !(await isLocked(tx, ctx, prevEnd, ['vat', 'full']));

  const lines = await tx.execute<{ amount_cents: string; vat_rubric: string | null; vat_component: string | null; system_role: string | null; code: string }>(sql`
    select l.amount_cents::text as amount_cents, l.vat_rubric, l.vat_component, a.system_role, a.code
      from journal_entries e
      join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where e.administration_id = ${ctx.administrationId} and e.vat_date between ${start}::date and ${end}::date
       and (l.vat_rubric is not null or a.system_role in ('vat_payable', 'vat_receivable'))
       and not app.is_vat_transfer(e.administration_id, e.id)`);
  let closing: PeriodComputation['closing'] = null;
  let mismatch = false;
  try {
    closing = buildVatClosing({
      accounts,
      lines: lines.rows.map((l) => ({
        amountCents: Number(l.amount_cents),
        vatRubric: l.vat_rubric as Rubric | null,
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
      beforeBookkeepingStart: startDate !== null && end < startDate,
      vatAccountsMismatch: mismatch,
      draftSalesInvoices: counts.draftSales,
      draftManualEntries: counts.draftManual,
    },
  };
}

/**
 * What blocks closing a period (B32, B40): unprocessed bank transactions in it (also of archived bank
 * accounts) and draft purchase documents dated in it or without any date. Draft sales invoices and
 * memoriaal entries are counted but do not block: they can be re-dated, and the database refuses a
 * date in a closed period when they are finalized or posted.
 */
async function periodCounts(tx: Tx, ctx: Ctx, start: string, end: string): Promise<{ bank: number; drafts: number; draftSales: number; draftManual: number }> {
  const r = await tx.execute<{ bank: number; drafts: number; draft_sales: number; draft_manual: number }>(sql`
    select
      (select count(*)::int from bank_transactions t
        where t.administration_id = ${ctx.administrationId} and t.journal_entry_id is null
          and t.booking_date between ${start}::date and ${end}::date) as bank,
      (select count(*)::int from purchase_documents d
        where d.administration_id = ${ctx.administrationId} and d.status = 'draft'
          and (d.invoice_date between ${start}::date and ${end}::date or d.delivery_date between ${start}::date and ${end}::date
               or (d.invoice_date is null and d.delivery_date is null))) as drafts,
      (select count(*)::int from sales_invoices s
        where s.administration_id = ${ctx.administrationId} and s.status = 'draft'
          and s.invoice_date between ${start}::date and ${end}::date) as draft_sales,
      (select count(*)::int from manual_entries m
        where m.administration_id = ${ctx.administrationId} and m.status = 'draft'
          and m.date between ${start}::date and ${end}::date) as draft_manual`);
  const row = r.rows[0];
  return { bank: row?.bank ?? 0, drafts: row?.drafts ?? 0, draftSales: row?.draft_sales ?? 0, draftManual: row?.draft_manual ?? 0 };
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
  const [entry] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.vatReturnId, r.id), isNull(journalEntries.reversesEntryId)));
  return {
    ...refOf(p),
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    returnDueDate: vatReturnDueDate(p),
    vatReturnId: r.id,
    closed: true,
    vatReturn: vatReturnTotalsSchema.parse(r.grids),
    payableCents: r.payableCents,
    journalEntryId: entry?.id ?? null,
    filedOn: r.filedOn,
    closedAt: r.createdAt.toISOString(),
    blockers: null,
    canClose: false,
    bookkeepingStart: await bookkeepingStart(tx, ctx),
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
    const { start, end } = p;
    const [closed] = await tx.select().from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.periodStart, start), eq(vatReturns.periodEnd, end), isNull(vatReturns.reopenedAt)));
    if (closed) return closedView(tx, ctx, closed);
    const c = await computePeriod(tx, ctx, p);
    const fullyLocked = await isLocked(tx, ctx, end, ['full']);
    const ownPeriod = (await loadVatPeriods(tx, ctx, p.year)).some((x) => x.start === start && x.end === end);
    return {
      ...refOf(p),
      periodStart: start,
      periodEnd: end,
      returnDueDate: vatReturnDueDate(p),
      vatReturnId: null,
      closed: fullyLocked,
      vatReturn: c.closing?.totals ?? null,
      payableCents: c.closing?.payableCents ?? null,
      journalEntryId: null,
      filedOn: null,
      closedAt: null,
      blockers: c.blockers,
      canClose: ownPeriod && !fullyLocked && !hasBlockers(c.blockers),
      bookkeepingStart: await bookkeepingStart(tx, ctx),
    };
  });
}

/** The closed VAT periods, newest first (a return whose period was reopened no longer counts). */
export async function listVatReturns(ctx: Ctx): Promise<{ items: VatPeriodView[] }> {
  return read(ctx, async (tx) => {
    const rows = await tx.select().from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), isNull(vatReturns.reopenedAt))).orderBy(desc(vatReturns.periodStart));
    const items: VatPeriodView[] = [];
    for (const r of rows) items.push(await closedView(tx, ctx, r));
    return { items };
  });
}

/** The closed fiscal years, newest first (without closings that were reopened). */
export async function listFiscalYearClosings(ctx: Ctx): Promise<{ items: FiscalYearClosing[] }> {
  return read(ctx, async (tx) => {
    const rows = await tx
      .select({ c: fiscalYearClosings, entryId: journalEntries.id })
      .from(fiscalYearClosings)
      .leftJoin(journalEntries, and(eq(journalEntries.administrationId, fiscalYearClosings.administrationId), eq(journalEntries.fiscalYearClosingId, fiscalYearClosings.id), isNull(journalEntries.reversesEntryId)))
      .where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), isNull(fiscalYearClosings.reopenedAt)))
      .orderBy(desc(fiscalYearClosings.year));
    const items = [];
    for (const r of rows) items.push(await yearView(tx, ctx, r.c, r.entryId));
    return { items };
  });
}

async function yearView(tx: Tx, ctx: Ctx, c: typeof fiscalYearClosings.$inferSelect, entryId: string | null): Promise<FiscalYearClosing> {
  // Result and private amounts from the closing entry itself: what went to Eigen vermogen.
  const r = await tx.execute<{ result: string; priv: string }>(sql`
    select coalesce(sum(case when a.type in ('revenue', 'expense') then l.amount_cents end), 0)::text as result,
           coalesce(sum(case when a.type = 'equity' and a.system_role is distinct from 'equity' then -l.amount_cents end), 0)::text as priv
      from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where l.administration_id = ${ctx.administrationId} and l.entry_id = ${entryId ?? '00000000-0000-0000-0000-000000000000'}::uuid`);
  const norm = (s: string | undefined) => {
    const n = Number(s ?? 0);
    return n === 0 ? 0 : n;
  };
  return { id: c.id, year: c.year, resultCents: norm(r.rows[0]?.result), privateCents: norm(r.rows[0]?.priv), journalEntryId: entryId, closedAt: c.closedAt.toISOString() };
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
    // First, before any booking or row lock: no booking of this administration runs until commit.
    await lockPeriods(tx);
    const { start, end } = p;
    const [existing] = await tx.select({ id: vatReturns.id }).from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.periodStart, start), isNull(vatReturns.reopenedAt)));
    if (existing || (await isLocked(tx, ctx, start, ['vat', 'full'])) || (await isLocked(tx, ctx, end, ['vat', 'full']))) {
      throw new ServiceError('conflict', `De btw-periode ${vatPeriodLabel(p)} is al afgesloten.`);
    }
    if (!(await loadVatPeriods(tx, ctx, p.year)).some((x) => x.start === start && x.end === end)) {
      throw new ServiceError('validation', p.kind === 'quarter' ? 'Deze administratie doet maandelijks btw-aangifte.' : 'Deze administratie doet per kwartaal btw-aangifte.');
    }
    if (data.filedOn && data.filedOn <= end) throw new ServiceError('validation', 'De aangifte kan pas na afloop van de periode zijn ingediend.');
    const c = await computePeriod(tx, ctx, p);
    if (hasBlockers(c.blockers) || !c.closing) throw new ServiceError('validation', blockerMessage(c.blockers), c.blockers);
    const closing = c.closing;
    const [ret] = await tx
      .insert(vatReturns)
      .values({
        administrationId: ctx.administrationId,
        periodStart: start,
        periodEnd: end,
        grids: closing.totals,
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

// ===== Close a fiscal year =====

export const closeFiscalYearInput = z.object({ year, idempotencyKey }).strict();

/**
 * Closes a fiscal year (PLAN.md 5.6, B32): the closing entry per 31-12 brings revenue and expenses
 * (and for a sole proprietorship the private accounts, BE7) to the equity account, then a full lock.
 * Requires the VAT locks of every VAT period of the year (from the period of the bookkeeping start date) and a closed previous year.
 */
export async function closeFiscalYear(ctx: Ctx, input: z.input<typeof closeFiscalYearInput>): Promise<FiscalYearClosing> {
  const { idempotencyKey: key, ...data } = parseInput(closeFiscalYearInput, input);
  return mutate(ctx, { action: 'fiscal_year.close', entityType: 'fiscal_year_closing', input: data, idempotencyKey: key, stillHolds: yearClosingCounts }, async (tx) => {
    await lockPeriods(tx);
    const first = `${data.year}-01-01`;
    const last = `${data.year}-12-31`;
    const [existing] = await tx.select({ id: fiscalYearClosings.id }).from(fiscalYearClosings).where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), eq(fiscalYearClosings.year, data.year), isNull(fiscalYearClosings.reopenedAt)));
    if (existing || (await isLocked(tx, ctx, last, ['full'])) || (await isLocked(tx, ctx, first, ['full']))) throw new ServiceError('conflict', `Boekjaar ${data.year} is al afgesloten.`);
    if (last >= today()) throw new ServiceError('validation', `Boekjaar ${data.year} is nog niet voorbij.`);
    const start = await bookkeepingStart(tx, ctx);
    // Without a start (nothing booked, no setting) an empty year can be closed, like its periods.
    if (start !== null && last < start) throw new ServiceError('validation', `Boekjaar ${data.year} ligt voor de start van de boekhouding.`);
    // Nothing may be left that can only be booked in this year (B40): after the full lock it never could.
    const counts = await periodCounts(tx, ctx, first, last);
    const blocking: string[] = [];
    if (counts.bank > 0) blocking.push(`${counts.bank} onverwerkte banktransactie(s) in het jaar (ook van gearchiveerde rekeningen)`);
    if (counts.drafts > 0) blocking.push(`${counts.drafts} conceptbon(nen) in het jaar of zonder datum`);
    if (blocking.length > 0) throw new ServiceError('validation', `Boekjaar ${data.year} kan nog niet worden afgesloten: ${blocking.join('; ')}.`, counts);
    // The previous year must be closed (full lock), unless it lies entirely before the start (B40).
    const prevEnd = shiftDate(first, -1);
    if (start !== null && prevEnd >= start && !(await isLocked(tx, ctx, prevEnd, ['full']))) throw new ServiceError('validation', `Sluit eerst boekjaar ${data.year - 1} af.`);

    const open: string[] = [];
    for (const p of vatPeriodsToClose(await loadVatPeriods(tx, ctx, data.year), start)) {
      if (!(await isCovered(tx, ctx, p.start, p.end, start))) open.push(vatPeriodName(p));
    }
    if (open.length > 0) throw new ServiceError('validation', `Sluit eerst de btw-perioden af: ${open.join(', ')} ${data.year}.`, { openPeriods: open });

    const balancesOn = async (date: string) => {
      const r = await tx.execute<{ id: string; type: string; system_role: string | null; balance: string }>(sql`
        select a.id, a.type, a.system_role, sum(l.amount_cents)::text as balance
          from journal_entries e
          join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
          join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
         where e.administration_id = ${ctx.administrationId} and e.date <= ${date}::date
         group by a.id, a.type, a.system_role, a.code
         order by a.code`);
      return r.rows.map((b) => ({ accountId: b.id, type: b.type, systemRole: b.system_role, balanceCents: Number(b.balance) }));
    };
    const equity = await systemAccount(tx, ctx, 'equity', 'Eigen vermogen');
    const closing = buildYearClosing({ balances: await balancesOn(last), equityAccountId: equity, legalForm: (await settings(tx, ctx)).legalForm });

    const [row] = await tx.insert(fiscalYearClosings).values({ administrationId: ctx.administrationId, year: data.year, closedByUserId: ctx.userId, createdVia: ctx.source }).returning();
    if (!row) throw new Error('fiscal year closing insert returned nothing');
    let entry: { id: string; entryNo: number } | null = null;
    if (closing.lines.length > 0) {
      entry = await insertJournalEntry(tx, ctx.administrationId, {
        date: last,
        vatDate: last,
        description: `Afsluiting boekjaar ${data.year}`,
        sourceType: 'year_close',
        fiscalYearClosingId: row.id,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: closing.lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: l.description ?? null })),
      });
    }
    await tx.insert(periodLocks).values({ administrationId: ctx.administrationId, kind: 'full', startDate: first, endDate: last, closedByUserId: ctx.userId });
    return {
      result: { id: row.id, year: row.year, resultCents: closing.resultCents, privateCents: closing.privateCents, journalEntryId: entry?.id ?? null, closedAt: row.closedAt.toISOString() },
      entityId: row.id,
      summary: { year: data.year, resultCents: closing.resultCents, privateCents: closing.privateCents, entryNo: entry?.entryNo ?? null },
    };
  });
}

/** The period locks that count, oldest first (for the closing screen). */
export async function listPeriodLocks(ctx: Ctx): Promise<{ items: { kind: string; startDate: string; endDate: string; vatReturnId: string | null; closedAt: string }[] }> {
  return read(ctx, async (tx) => {
    const rows = await tx.select().from(periodLocks).where(and(eq(periodLocks.administrationId, ctx.administrationId), isNull(periodLocks.releasedAt))).orderBy(asc(periodLocks.startDate), asc(periodLocks.kind));
    return { items: rows.map((r) => ({ kind: r.kind, startDate: r.startDate, endDate: r.endDate, vatReturnId: r.vatReturnId, closedAt: r.closedAt.toISOString() })) };
  });
}

// ===== Filing date =====

export const setVatReturnFiledOnInput = z.object({ vatReturnId: z.uuid(), filedOn: z.iso.date(), idempotencyKey }).strict();

/**
 * Records the date the return of a closed period was filed (closing usually comes first). Set once,
 * after the end of the period; the database refuses a second change and any other change (0008).
 */
export async function setVatReturnFiledOn(ctx: Ctx, input: z.input<typeof setVatReturnFiledOnInput>): Promise<VatPeriodView> {
  const { idempotencyKey: key, ...data } = parseInput(setVatReturnFiledOnInput, input);
  return mutate(ctx, { action: 'vat_return.set_filed_on', entityType: 'vat_return', input: data, idempotencyKey: key }, async (tx) => {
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
