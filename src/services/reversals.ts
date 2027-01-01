import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { belgianReversalNotice } from '@/core/belgium/reversal';
import { type ClosedDates, type EntryReversal, type ReversibleEntry, entryReversal } from '@/core/reversal';
import { today } from '@/core/today';
import { vatClosedOn } from '@/core/vat-period';
import { type journalEntries, journalLines, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import type { Ctx } from './context';
import { countryOf } from './country';
import { closedPeriods } from './direct-payments';
import { firstQuarterWithoutReturn, quarterRef, quarterSchema, reopenedQuarterText, reversalTarget, reversalTermPassed, reversalTermPassedText } from './vat-corrections';
import { loadClosedVatRanges } from './vat-period';

/** What reversing a booking would do now (B242, B254): the same for the screen, an MCP client and the reversal itself. */

export const reversalSchema = z.object({
  date: z.string().describe('Voorgestelde datum: die van de boeking zolang die periode open is, anders vandaag.'),
  vatDate: z.string().nullable().describe('Btw-datum van de tegenboeking op de voorgestelde datum: die van de boeking, of bij een correctie een dag in het eerste kwartaal zonder aangifte. Null zonder btw voor de aangifte, of als die periode geen btw meer kan krijgen; dan telt de datum van de tegenboeking.'),
  correctsQuarter: quarterSchema.nullable().describe('De tegenboeking wordt een correctie op de afgesloten btw-aangifte over dit kwartaal, en vraagt daarvoor een bevestiging. Null als dat niet zo is, ook als dat kwartaal te lang geleden is om nog te corrigeren.'),
  notice: z.string().nullable().describe('Wat de gebruiker vooraf moet weten: de tegenboeking wordt een correctie op een afgesloten aangifte, haalt de btw uit een ander kwartaal dan waarin ze staat, of kan niet (meer). Dan staat erbij waarom, en wat wel kan.'),
});

type EntryRow = typeof journalEntries.$inferSelect;

/** Whether an entry has VAT for a return, or only touches the VAT accounts. The same lines as the database guards in a closed VAT period. */
export async function vatOfEntry(tx: Tx, ctx: Ctx, entryId: string): Promise<ReversibleEntry['vat']> {
  const lines = await tx
    .select({ rubric: journalLines.vatRubric })
    .from(journalLines)
    .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.administrationId, journalLines.administrationId), eq(ledgerAccounts.id, journalLines.ledgerAccountId)))
    .where(and(eq(journalLines.administrationId, ctx.administrationId), eq(journalLines.entryId, entryId), or(isNotNull(journalLines.vatRubric), inArray(ledgerAccounts.systemRole, ['vat_payable', 'vat_receivable']))));
  if (lines.length === 0) return 'none';
  return lines.some((l) => l.rubric !== null) ? 'return' : 'accounts';
}

export async function loadClosedDates(tx: Tx, ctx: Ctx): Promise<ClosedDates> {
  const { isClosed } = await closedPeriods(tx, ctx);
  const vatRanges = await loadClosedVatRanges(tx, ctx.administrationId);
  return { entriesOn: (date) => isClosed(date, false), vatOn: (date) => vatClosedOn(vatRanges, date) };
}

/** `closed` is given when several entries are read at once. */
export async function reversalOf(tx: Tx, ctx: Ctx, entry: Pick<EntryRow, 'id' | 'date' | 'vatDate'>, what: 'stuk' | 'boeking', closed?: ClosedDates): Promise<EntryReversal> {
  const vat = await vatOfEntry(tx, ctx, entry.id);
  const target = vat === 'return' ? await reversalTarget(tx, ctx.administrationId, entry) : null;
  // A quarter that ended too long ago takes no correction, so the reversal is none: it is refused.
  const expired = target !== null && reversalTermPassed(target);
  const first = target?.hasReturn && !expired ? await firstQuarterWithoutReturn(tx, ctx.administrationId) : null;
  const corrects = target && first ? { quarter: quarterRef(target.quarter), open: target.open, firstQuarterWithoutReturn: first } : null;
  const reversal = entryReversal({ date: entry.date, vatDate: entry.vatDate, vat, corrects }, closed ?? (await loadClosedDates(tx, ctx)), today(), what);
  if (expired) return { ...reversal, vatDate: null, notice: reversalTermPassedText(target.quarter) };
  // Without a correction a notice always means that the period of the VAT is closed.
  if (reversal.notice && (await countryOf(tx, ctx.administrationId)) === 'BE') {
    return { ...reversal, notice: belgianReversalNotice(what, vatClosedOn(await loadClosedVatRanges(tx, ctx.administrationId), entry.vatDate)!) };
  }
  return target && !target.hasReturn ? { ...reversal, notice: reopenedQuarterText(target.quarter) } : reversal;
}

export const fixedDateReversalSchema = reversalSchema.pick({ correctsQuarter: true, notice: true });

/**
 * The same for a booking that is always reversed on its own date, like that of a bank transaction (B28). Without a
 * correction there is nothing to say: in a closed fiscal year or a period closed elsewhere the reversal is refused. For a
 * quarter that ended too long ago the notice says why it is no correction any more.
 */
export async function fixedDateReversalOf(tx: Tx, ctx: Ctx, entry: Pick<EntryRow, 'id' | 'date' | 'vatDate'>): Promise<z.infer<typeof fixedDateReversalSchema>> {
  const none = { correctsQuarter: null, notice: null };
  const target = (await vatOfEntry(tx, ctx, entry.id)) === 'return' ? await reversalTarget(tx, ctx.administrationId, entry) : null;
  if (target && reversalTermPassed(target)) return { correctsQuarter: null, notice: reversalTermPassedText(target.quarter) };
  if (!target || (await closedPeriods(tx, ctx)).isClosed(entry.date, false)) return none;
  const { correctsQuarter, notice } = await reversalOf(tx, ctx, entry, 'boeking');
  return { correctsQuarter, notice };
}
