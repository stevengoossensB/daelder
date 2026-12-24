import { type JournalLineDraft, assertValidJournalLines, mergeLines } from './journal';
import { type LegalForm } from './legal-forms';
import { type Cents, assertCents } from './money';
import { type Rubric, type VatComponent } from './vat';
import { type GridTotals, sumGrids } from './vat-report';

/**
 * Closing a VAT period and a fiscal year (docs/beslissingen.md BE5-BE7). Pure functions: the
 * services gather the journal lines and store the result.
 */

export class VatClosingError extends Error {
  constructor(
    public readonly code: 'vat_accounts_mismatch',
    message: string,
  ) {
    super(message);
  }
}

// ===== VAT closing entry =====

export interface VatClosingLineInput {
  amountCents: Cents;
  vatRubric?: Rubric | null;
  vatComponent?: VatComponent | null;
  accountCode?: string | null;
  /** The system role of the line's account, as far as it matters here. */
  account: 'vat_payable' | 'vat_receivable' | 'other';
}

export interface VatClosingAccounts {
  vatPayable: string;
  vatReceivable: string;
  vatSettlement: string;
}

export interface VatClosing {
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
export function buildVatClosing(input: { lines: readonly VatClosingLineInput[]; accounts: VatClosingAccounts }): VatClosing {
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

// ===== Year closing entry =====

export interface AccountBalance {
  accountId: string;
  type: string;
  systemRole: string | null;
  /** Balance on 31-12 (debit positive). */
  balanceCents: Cents;
}

export interface YearClosing {
  /** Profit (positive) or loss (negative): minus the sum of the revenue and expense balances. */
  resultCents: Cents;
  /** Net balance of the private accounts (debit positive: more withdrawn than deposited). */
  privateCents: Cents;
  lines: JournalLineDraft[];
}

/**
 * Revenue and expense accounts are closed. For a sole proprietorship the private accounts are closed too:
 * every equity account except the capital itself. A company keeps its capital and reserves (BE7).
 */
export function isYearClosingAccount(a: Pick<AccountBalance, 'type' | 'systemRole'>, legalForm: LegalForm): boolean {
  return a.type === 'revenue' || a.type === 'expense' || (legalForm === 'sole_proprietorship' && a.type === 'equity' && a.systemRole !== 'equity');
}

/**
 * The year closing entry per 31-12: the result goes to the equity account, which is the capital of a
 * sole proprietorship (with the private accounts) or the result carried forward of a company.
 */
export function buildYearClosing(input: { balances: readonly AccountBalance[]; equityAccountId: string; legalForm: LegalForm }): YearClosing {
  let result = 0n;
  let priv = 0n;
  let total = 0n;
  const lines: JournalLineDraft[] = [];
  for (const b of input.balances) {
    assertCents(b.balanceCents);
    if (b.accountId === input.equityAccountId || !isYearClosingAccount(b, input.legalForm) || b.balanceCents === 0) continue;
    const bal = BigInt(b.balanceCents);
    if (b.type === 'equity') priv += bal;
    else result -= bal;
    total += bal;
    lines.push({ accountId: b.accountId, amountCents: -b.balanceCents, description: 'Afsluiting boekjaar' });
  }
  if (total !== 0n) lines.push({ accountId: input.equityAccountId, amountCents: Number(total), description: input.legalForm === 'company' ? 'Resultaat naar overgedragen winst' : 'Resultaat en privé naar kapitaal' });
  if (lines.length > 0) assertValidJournalLines(lines);
  const norm = (n: bigint) => (n === 0n ? 0 : Number(n));
  return { resultCents: norm(result), privateCents: norm(priv), lines };
}
