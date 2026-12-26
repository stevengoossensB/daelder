import { type Cents, divRoundHalfAwayFromZero } from '../money';

/** Which fees of a year need a slip 281.50, and what stands on it (docs/beslissingen-belgie.md BE37). */

/** Up to and including this total for one person in one year no slip is needed (art. 30 KB/WIB 92). */
export const FEE_SLIP_FREE_CENTS: Cents = 250_00;

/** Accounts of the standard chart with fees: subcontracting and professional fees. */
export const DEFAULT_FEE_ACCOUNTS = ['602000', '613000'] as const;

export const FEE_CHOICES = ['auto', 'all', 'none'] as const;
export const FEE_BOXES = ['fee', 'commission'] as const;
export const FEE_KINDS = ['individual', 'company'] as const;

export interface FeeDecision {
  /** auto: only what has no invoice; all: everything; none: no slip at all. */
  slip: (typeof FEE_CHOICES)[number];
  box: (typeof FEE_BOXES)[number];
  /** Benefits in kind and repaid expenses that are not in the payments. */
  benefitCents: Cents;
  expenseCents: Cents;
  reason: string;
}

export interface FeeIdentity {
  kind: (typeof FEE_KINDS)[number];
  name: string;
  firstName: string;
  street: string;
  number: string;
  box: string;
  postalCode: string;
  city: string;
  country: string;
  nationalNumber: string | null;
  enterpriseNumber: string | null;
}

/** Eleven digits; the last two are 97 minus the rest modulo 97, with a 2 in front for who was born from 2000. */
export function isNationalNumber(value: string): boolean {
  if (!/^\d{11}$/.test(value)) return false;
  const check = Number(value.slice(9));
  return [value.slice(0, 9), `2${value.slice(0, 9)}`].some((base) => 97 - (Number(base) % 97) === check);
}

/** The fees without VAT in a payment of a document: the payment times the part the fees have in the total. */
export function paidFee(p: { paidCents: Cents; totalCents: Cents; feeCents: Cents }): Cents {
  return p.totalCents === 0 ? 0 : Number(divRoundHalfAwayFromZero(BigInt(p.paidCents) * BigInt(p.feeCents), BigInt(p.totalCents)));
}

export interface FeeSlip {
  /** What counts for the slip before benefits and expenses. */
  amountCents: Cents;
  needed: boolean;
  commissionCents: Cents;
  feeCents: Cents;
  benefitCents: Cents;
  expenseCents: Cents;
  totalCents: Cents;
  missing: string[];
  ready: boolean;
}

export function feeSlip(f: { invoicedCents: Cents; otherCents: Cents; decision: FeeDecision | null; identity: FeeIdentity | null }): FeeSlip {
  const slip = f.decision?.slip ?? 'auto';
  const amount = Math.max(0, slip === 'all' ? f.invoicedCents + f.otherCents : slip === 'none' ? 0 : f.otherCents);
  const [benefit, expense] = [f.decision?.benefitCents ?? 0, f.decision?.expenseCents ?? 0];
  const total = amount + benefit + expense;
  const needed = slip !== 'none' && total > FEE_SLIP_FREE_CENTS;
  const missing: string[] = [];
  if (needed) {
    if (!f.decision) missing.push('Bevestig dat deze fiche nodig is.');
    const i = f.identity;
    if (!i) missing.push('Vul in wie de begunstigde is.');
    else {
      if (!i.name || (i.kind === 'individual' && !i.firstName)) missing.push('Vul de volledige naam in.');
      if (!i.street || !i.number || !i.postalCode || !i.city) missing.push('Vul het volledige adres in.');
      if (i.country === 'BE' && !i.enterpriseNumber && !(i.kind === 'individual' && i.nationalNumber)) missing.push(i.kind === 'company' ? 'Vul het ondernemingsnummer in.' : 'Vul het rijksregisternummer of het ondernemingsnummer in.');
    }
  }
  const box = f.decision?.box ?? 'fee';
  return { amountCents: amount, needed, commissionCents: box === 'commission' ? amount : 0, feeCents: box === 'fee' ? amount : 0, benefitCents: benefit, expenseCents: expense, totalCents: total, missing, ready: missing.length === 0 };
}
