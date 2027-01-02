import { type Cents, assertCents, divRoundHalfAwayFromZero } from './money';

export const RUBRICS = ['1a', '1b', '1c', '1d', '1e', '2a', '3a', '3b', '3c', '4a', '4b', '5b'] as const;
export type Rubric = (typeof RUBRICS)[number];

/**
 * The VAT tag a journal line carries in a Belgian administration (docs/beslissingen-belgie.md BE1). Most tags
 * are the grid of the Belgian periodic VAT return. Three things have no grid of their own on the line:
 * - `IN`: the base of a purchase. The return splits it over 81, 82 and 83 by the ledger account.
 * - `INC`, `86C`, `87C`, `88C`: the base of a purchase credit note. It lowers 81-83 (and 86-88) and is
 *   also reported in 84 or 85.
 */
export const BELGIAN_BASE_TAGS = ['00', '01', '02', '03', '44', '45', '46', '47', '48', '49', 'IN', '86', '87', '88', 'INC', '86C', '87C', '88C'] as const;
export const BELGIAN_VAT_TAGS = ['54', '55', '56', '57', '59', '61', '62', '63', '64'] as const;
export const BELGIAN_TAGS = [...BELGIAN_BASE_TAGS, ...BELGIAN_VAT_TAGS] as const;
export type BelgianTag = (typeof BELGIAN_TAGS)[number];

/** A rubric of the Dutch return or a tag of the Belgian one. No value occurs in both. */
export const VAT_TAGS = [...RUBRICS, ...BELGIAN_TAGS] as const;
export type VatTag = Rubric | BelgianTag;

const DUTCH = new Set<string>(RUBRICS);
export function isDutchRubric(tag: VatTag): tag is Rubric {
  return DUTCH.has(tag);
}
export type VatMechanism = 'charged' | 'reverse_charge' | 'none';
export type VatDirection = 'sales' | 'purchase';
export type VatComponent = 'base' | 'vat';

export interface VatCodeDef {
  code: string;
  name: string;
  direction: VatDirection;
  rateBps: number;
  mechanism: VatMechanism;
  baseRubric: VatTag | null;
  vatRubric: VatTag | null;
  deductionRubric: VatTag | null;
  /** The deductible part of the VAT on a purchase, in basis points; everything when absent. 5000 for a car in Belgium (BE4). */
  deductibleBps?: number;
  periodBasis: 'invoice_date' | 'delivery_date';
  requiresCustomerVatId: boolean;
  invoiceNote: string | null;
}

/** Whether the text of a VAT code says that the VAT is reverse charged. A code of the user can say something else, such as an exemption. */
export const isReverseCharged = (note: string | null | undefined): boolean => /verlegd|reverse charge|steuerschuldnerschaft|autoliquidation/i.test(note ?? '');

/** A sale on which the customer pays the VAT: 3b, and 1e when the code asks for the customer's VAT id (B234). */
export const isReverseChargedSale = (def: Pick<VatCodeDef, 'direction' | 'baseRubric' | 'requiresCustomerVatId'>): boolean =>
  def.direction === 'sales' && (def.baseRubric === '3b' || (def.baseRubric === '1e' && def.requiresCustomerVatId));

/** Whether a sale with this code needs the customer's VAT id: a code with the mark, and always rubric 3b, which the ICP return lists per VAT id (B245). */
export const needsCustomerVatId = (def: Pick<VatCodeDef, 'direction' | 'baseRubric' | 'requiresCustomerVatId'>): boolean =>
  def.direction === 'sales' && (def.requiresCustomerVatId || def.baseRubric === '3b');

/** Whether a sale is taxed at a rate, the zero rate included. Reverse charge, an exemption and no VAT have none (B235). */
export const saleHasRate = (def: Pick<VatCodeDef, 'direction' | 'mechanism' | 'baseRubric' | 'requiresCustomerVatId'>): boolean =>
  def.mechanism === 'charged' || (def.baseRubric === '1e' && !isReverseChargedSale(def));

/** VAT on a base amount: rate in basis points, rounded half away from zero (B8). */
export function vatOnBase(baseCents: Cents, rateBps: number): Cents {
  assertCents(baseCents, 'base');
  if (!Number.isSafeInteger(rateBps) || rateBps < 0) throw new Error('rateBps must be a non-negative integer');
  const v = Number(divRoundHalfAwayFromZero(BigInt(baseCents) * BigInt(rateBps), 10000n));
  return v === 0 ? 0 : v;
}

/** Splits a gross amount (incl. VAT) into base and VAT. VAT = gross * rate / (1 + rate), rounded. */
export function vatFromGross(grossCents: Cents, rateBps: number): { baseCents: Cents; vatCents: Cents } {
  assertCents(grossCents, 'gross');
  if (!Number.isSafeInteger(rateBps) || rateBps < 0) throw new Error('rateBps must be a non-negative integer');
  const vat = Number(divRoundHalfAwayFromZero(BigInt(grossCents) * BigInt(rateBps), 10000n + BigInt(rateBps)));
  const vatCents = vat === 0 ? 0 : vat;
  return { baseCents: grossCents - vatCents, vatCents };
}

/**
 * The tag of a base or VAT amount on a credit note, given the tag it has on an invoice. The Dutch return
 * nets a credit note in the same rubric; the Belgian return has its own grids (BE3).
 */
export function creditNoteRubric(def: Pick<VatCodeDef, 'direction' | 'mechanism'>, rubric: VatTag | null): VatTag | null {
  if (rubric === null || isDutchRubric(rubric)) return rubric;
  if (def.direction === 'sales') {
    if (rubric === '54') return '64';
    return rubric === '44' || rubric === '46' ? '48' : '49';
  }
  switch (rubric) {
    case 'IN':
      return 'INC';
    case '86':
      return '86C';
    case '87':
      return '87C';
    case '88':
      return '88C';
    case '59':
      return def.mechanism === 'reverse_charge' ? '62' : '63';
    default:
      return '62';
  }
}

/** Splits VAT on a purchase into the part that may be deducted and the part that is a cost. */
export function splitDeductible(vatCents: Cents, deductibleBps: number = 10000): { deductibleCents: Cents; nonDeductibleCents: Cents } {
  assertCents(vatCents, 'vat');
  if (!Number.isSafeInteger(deductibleBps) || deductibleBps < 0 || deductibleBps > 10000) throw new Error('deductibleBps must be between 0 and 10000');
  const deductible = Number(divRoundHalfAwayFromZero(BigInt(vatCents) * BigInt(deductibleBps), 10000n));
  const deductibleCents = deductible === 0 ? 0 : deductible;
  return { deductibleCents, nonDeductibleCents: vatCents - deductibleCents };
}

export interface VatTotal {
  vatCode: string;
  baseCents: Cents;
  /** VAT computed over the base: charged on the document, or self-assessed for reverse charge. */
  vatCents: Cents;
  /** VAT that appears on the document and in its total (0 for reverse charge and none). */
  chargedVatCents: Cents;
}

/**
 * VAT totals for one document: per VAT code, the base is summed first and VAT is rounded once
 * (per invoice per code, never per line: B8).
 */
export function documentVatTotals(
  lines: readonly { amountCents: Cents; vatCode: string }[],
  codes: ReadonlyMap<string, VatCodeDef>,
): VatTotal[] {
  const order: string[] = [];
  const bases = new Map<string, bigint>();
  for (const line of lines) {
    assertCents(line.amountCents);
    if (!codes.has(line.vatCode)) throw new Error(`Unknown VAT code ${line.vatCode}`);
    if (!bases.has(line.vatCode)) {
      order.push(line.vatCode);
      bases.set(line.vatCode, 0n);
    }
    bases.set(line.vatCode, (bases.get(line.vatCode) ?? 0n) + BigInt(line.amountCents));
  }
  return order.map((code) => {
    const def = codes.get(code)!;
    const baseCents = Number(bases.get(code) ?? 0n);
    const vatCents = def.mechanism === 'none' ? 0 : vatOnBase(baseCents, def.rateBps);
    return {
      vatCode: code,
      baseCents,
      vatCents,
      chargedVatCents: def.mechanism === 'charged' ? vatCents : 0,
    };
  });
}

export function vatCodeMap(codes: readonly VatCodeDef[]): Map<string, VatCodeDef> {
  return new Map(codes.map((c) => [c.code, c]));
}
