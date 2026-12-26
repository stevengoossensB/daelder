import { BankFileError } from '../bank-statement';
import { type Cents, assertCents } from '../money';
import { type VatCodeDef, splitDeductible, vatFromGross, vatOnBase } from '../vat';
import { belgianAmountToCents, belgianDate, readCsv } from './bank-shared';

/**
 * The itemized payout reconciliation report of Stripe (docs/beslissingen-belgie.md BE40). A payout reaches the bank as one
 * net amount; the report says which sales, refunds and fees are in it. A payout with a row that is not one of those three is
 * left out as a whole: half a payout would leave a difference on the clearing account.
 */

export class PaymentReportError extends Error {}

export interface StripePart {
  /** yyyy-mm of the sales, so revenue and VAT land in their own period. */
  month: string;
  /** The last day of the part that is in the report, or the payout date in the month of the payout. */
  date: string;
  salesCents: Cents;
  /** Positive. */
  refundsCents: Cents;
  /** Positive is a cost. */
  feesCents: Cents;
}
export interface StripePayout {
  id: string;
  date: string;
  netCents: Cents;
  parts: StripePart[];
}
export interface StripeReport {
  payouts: StripePayout[];
  skipped: { payoutId: string; date: string; reason: string }[];
  /** Rows that are in no automatic payout (yet). */
  unsettledRows: number;
}

const REQUIRED = ['automatic_payout_id', 'automatic_payout_effective_at', 'balance_transaction_id', 'currency', 'gross', 'fee', 'net', 'reporting_category'];
const CREATED = ['created_utc', 'created'];

export function parseStripePayouts(text: string): StripeReport {
  try {
    return parse(text);
  } catch (e) {
    if (e instanceof BankFileError) throw new PaymentReportError(e.message);
    throw e;
  }
}

function parse(text: string): StripeReport {
  const [header, ...rows] = readCsv(text.replace(/^\uFEFF/, ''), ',');
  const names = (header?.fields ?? []).map((h) => h.trim().toLowerCase());
  const created = CREATED.find((c) => names.includes(c));
  const missing = [...REQUIRED.filter((c) => !names.includes(c)), ...(created ? [] : ['created_utc'])];
  if (missing.length) throw new PaymentReportError(`Dit is niet het rapport "Itemized payout reconciliation" van Stripe: ${missing.join(', ')} ontbreekt.`);

  const open = new Map<string, { date: string; parts: Map<string, StripePart>; netCents: Cents; seen: Set<string>; reason: string | null }>();
  let unsettledRows = 0;
  for (const { line, fields } of rows) {
    const get = (name: string) => (fields[names.indexOf(name)] ?? '').trim();
    const id = get('automatic_payout_id');
    if (!id) {
      unsettledRows++;
      continue;
    }
    const day = (name: string) => belgianDate(get(name).slice(0, 10), `${name} in regel ${line}`);
    const cents = (name: string) => belgianAmountToCents(get(name), `${name} in regel ${line}`);
    const date = day('automatic_payout_effective_at');
    const payout = open.get(id) ?? { date, parts: new Map<string, StripePart>(), netCents: 0, seen: new Set<string>(), reason: null };
    open.set(id, payout);
    const [gross, fee, net] = [cents('gross'), cents('fee'), cents('net')];
    const category = get('reporting_category');
    const transaction = get('balance_transaction_id');
    if (get('currency').toUpperCase() !== 'EUR') payout.reason ??= `De uitbetaling is in ${get('currency').toUpperCase()}, niet in euro.`;
    else if (gross - fee !== net) payout.reason ??= `In regel ${line} is bruto min kosten niet gelijk aan netto.`;
    else if (!transaction || payout.seen.has(transaction)) payout.reason ??= `De verrichting in regel ${line} staat er twee keer in, of heeft geen nummer.`;
    else if (payout.date !== date) payout.reason ??= 'De uitbetaling heeft twee verschillende datums.';
    else if (!['charge', 'refund', 'fee'].includes(category)) payout.reason ??= `Een regel van de soort "${category || 'onbekend'}" herkent de app niet. Boek deze uitbetaling zelf.`;
    payout.seen.add(transaction);
    const on = day(created!);
    const month = on.slice(0, 7);
    const part = payout.parts.get(month) ?? { month, date: on, salesCents: 0, refundsCents: 0, feesCents: 0 };
    payout.parts.set(month, part);
    if (on > part.date) part.date = on;
    if (category === 'charge') part.salesCents += gross;
    else if (category === 'refund') part.refundsCents -= gross;
    else part.feesCents -= gross;
    part.feesCents += fee;
    payout.netCents += net;
  }
  if (open.size === 0) throw new PaymentReportError('In dit rapport staat geen enkele automatische uitbetaling.');

  const report: StripeReport = { payouts: [], skipped: [], unsettledRows };
  for (const [id, p] of [...open].sort(([, a], [, b]) => a.date.localeCompare(b.date))) {
    if (p.reason) {
      report.skipped.push({ payoutId: id, date: p.date, reason: p.reason });
      continue;
    }
    const parts = [...p.parts.values()].sort((a, b) => a.month.localeCompare(b.month));
    for (const part of parts) {
      if (part.month === p.date.slice(0, 7)) part.date = p.date;
      [part.salesCents, part.refundsCents, part.feesCents] = [part.salesCents || 0, part.refundsCents || 0, part.feesCents || 0];
      assertCents(part.salesCents - part.refundsCents - part.feesCents);
    }
    report.payouts.push({ id, date: p.date, netCents: p.netCents, parts });
  }
  return report;
}

export interface StripeLine {
  accountId: string;
  amountCents: Cents;
  description: string;
  vatCode: string | null;
}

/** The journal lines of one part. What stays on the clearing account is what the bank receives. */
export function stripeEntryLines(
  part: Pick<StripePart, 'salesCents' | 'refundsCents' | 'feesCents'>,
  options: { accounts: { clearing: string; sales: string; fees: string; vatPayable: string; vatReceivable: string }; salesCode: VatCodeDef; feesCode: VatCodeDef },
): StripeLine[] {
  const { accounts, salesCode, feesCode } = options;
  const lines: StripeLine[] = [];
  const add = (accountId: string, amountCents: Cents, description: string, vatCode: string | null) => {
    if (amountCents !== 0) lines.push({ accountId, amountCents, description, vatCode });
  };
  const revenue = (gross: Cents, sign: 1 | -1, text: string) => {
    const { baseCents, vatCents } = salesCode.mechanism === 'charged' ? vatFromGross(gross, salesCode.rateBps) : { baseCents: gross, vatCents: 0 };
    add(accounts.clearing, sign * gross, text, null);
    add(accounts.sales, -sign * baseCents, text, salesCode.code);
    add(accounts.vatPayable, -sign * vatCents, text, salesCode.code);
  };
  revenue(part.salesCents, 1, 'Verkopen via Stripe');
  revenue(part.refundsCents, -1, 'Terugbetalingen via Stripe');
  const fees = 'Kosten van Stripe';
  add(accounts.clearing, -part.feesCents, fees, null);
  if (feesCode.vatRubric && feesCode.deductionRubric) {
    const vat = vatOnBase(part.feesCents, feesCode.rateBps);
    const { deductibleCents, nonDeductibleCents } = splitDeductible(vat, feesCode.deductibleBps);
    add(accounts.fees, part.feesCents + nonDeductibleCents, fees, feesCode.code);
    add(accounts.vatPayable, -vat, fees, feesCode.code);
    add(accounts.vatReceivable, deductibleCents, fees, feesCode.code);
  } else add(accounts.fees, part.feesCents, fees, feesCode.code);
  return lines;
}
