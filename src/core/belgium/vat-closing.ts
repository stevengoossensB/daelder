import { type JournalLineDraft, assertValidJournalLines, mergeLines } from '../journal';
import { type Cents, assertCents } from '../money';
import { VatClosingError, type VatClosingLineInput } from '../vat-closing';
import { type GridTotals, sumGrids } from './grids';

/** Closing a VAT period in Belgium (docs/beslissingen-belgie.md BE5, BE6). The year closing is shared: buildYearClosing. */

export interface BelgianVatClosingLine extends VatClosingLineInput {
  /** Decides between grids 81, 82 and 83 for a purchase. */
  accountCode?: string | null;
}

export interface BelgianVatClosingAccounts {
  vatPayable: string;
  vatReceivable: string;
  vatSettlement: string;
}

export interface BelgianVatClosing {
  /** The return, exact to the cent: the Belgian return is not rounded. */
  totals: GridTotals;
  /** What goes to the VAT current account: positive to pay (grid 71), negative to receive (grid 72). */
  payableCents: Cents;
  /** The closing entry; empty when there is nothing to close. */
  lines: JournalLineDraft[];
}

/**
 * The VAT closing of a period. `lines` are all journal lines with a VAT date in the period that have a
 * tag or are on a VAT account. The entry clears Verschuldigde btw and Terugvorderbare btw for those
 * postings and puts the balance on the VAT settlement account.
 *
 * Each VAT account must hold exactly the VAT that is tagged on it; otherwise the return and the
 * ledger disagree and closing is refused.
 */
export function buildBelgianVatClosing(input: { lines: readonly BelgianVatClosingLine[]; accounts: BelgianVatClosingAccounts }): BelgianVatClosing {
  const totals = sumGrids(input.lines);
  const balance = { vat_payable: 0n, vat_receivable: 0n };
  const tagged = { vat_payable: 0n, vat_receivable: 0n, other: 0n };
  for (const l of input.lines) {
    assertCents(l.amountCents);
    if (l.account !== 'other') balance[l.account] += BigInt(l.amountCents);
    if (l.vatRubric && l.vatComponent === 'vat') tagged[l.account] += BigInt(l.amountCents);
  }
  const total = -(balance.vat_payable + balance.vat_receivable);
  if (balance.vat_payable !== tagged.vat_payable || balance.vat_receivable !== tagged.vat_receivable || tagged.other !== 0n || total !== BigInt(totals.totalCents)) {
    throw new VatClosingError(
      'vat_accounts_mismatch',
      `The VAT accounts do not match the VAT return: payable ${balance.vat_payable} vs ${tagged.vat_payable}, receivable ${balance.vat_receivable} vs ${tagged.vat_receivable}, total ${total} vs ${totals.totalCents}`,
    );
  }
  const payableCents = totals.totalCents;
  const a = input.accounts;
  const lines = mergeLines([
    { accountId: a.vatPayable, amountCents: Number(-balance.vat_payable), description: 'Btw-afsluiting: verschuldigde btw' },
    { accountId: a.vatReceivable, amountCents: Number(-balance.vat_receivable), description: 'Btw-afsluiting: terugvorderbare btw' },
    { accountId: a.vatSettlement, amountCents: -payableCents, description: 'Btw-afsluiting: te betalen of terug te krijgen' },
  ]);
  if (lines.length > 0) assertValidJournalLines(lines);
  return { totals, payableCents, lines };
}
