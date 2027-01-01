import { type Rubric, type VatCodeDef, type VatDirection, type VatMechanism, isReverseCharged, isReverseChargedSale, saleHasRate } from '@/core/vat';

/** What the screen for VAT codes shows and asks. The rules themselves are in src/core/vat-validation.ts. */

const WRONG_RATE = 'Geen geldig tarief. Vul een percentage in van 0 tot 100 met hoogstens twee decimalen, zoals 21 of 5,5.';

/** "5,5" -> 550 basis points, with whole numbers only. */
export function parseRateBps(text: string): number {
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?\s*%?$/.exec(text.trim());
  if (!m) throw new Error(WRONG_RATE);
  const bps = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (bps > 10000) throw new Error(WRONG_RATE);
  return bps;
}

/** 550 -> "5,5" */
export function formatRate(bps: number): string {
  const digits = String(bps).padStart(3, '0');
  const decimals = digits.slice(-2).replace(/0+$/, '');
  return `${digits.slice(0, -2)}${decimals && `,${decimals}`}`;
}

/** The rate, or a dash where none applies, as on an invoice (B235). */
export const rateText = (c: Pick<VatCodeDef, 'direction' | 'mechanism' | 'baseRubric' | 'requiresCustomerVatId' | 'rateBps'>): string =>
  c.mechanism === 'none' && !saleHasRate(c) ? '-' : `${formatRate(c.rateBps)}%`;

/** The grid of a Belgian purchase follows from the ledger account (docs/beslissingen-belgie.md BE3). */
const BELGIAN_PURCHASE_GRIDS = '81, 82 of 83';

export const rubricsText = (c: Pick<VatCodeDef, 'baseRubric' | 'vatRubric' | 'deductionRubric'>): string =>
  [...new Set([c.baseRubric, c.vatRubric, c.deductionRubric])].filter((r) => r !== null).map((r) => (r === 'IN' ? BELGIAN_PURCHASE_GRIDS : r)).join(' en ') || '-';

export const DIRECTION_LABELS: Record<VatDirection, string> = { sales: 'Verkoop', purchase: 'Inkoop' };

/** Reverse charge on a sale is not a mechanism of its own: no VAT is computed, and the rubric says why. */
export const MECHANISMS: Record<VatDirection, readonly VatMechanism[]> = { sales: ['charged', 'none'], purchase: ['charged', 'reverse_charge', 'none'] };

const MECHANISM_LABELS: Record<VatDirection, Record<VatMechanism, string>> = {
  sales: { charged: 'Btw berekenen', reverse_charge: 'Btw verlegd', none: 'Geen btw berekenen' },
  purchase: { charged: 'Btw aftrekken', reverse_charge: 'Btw naar jou verlegd', none: 'Geen btw aftrekken' },
};
export const mechanismLabel = (direction: VatDirection, mechanism: VatMechanism): string => MECHANISM_LABELS[direction][mechanism];

export const mechanismText = (c: Pick<VatCodeDef, 'direction' | 'mechanism' | 'baseRubric' | 'requiresCustomerVatId'>): string =>
  isReverseChargedSale(c) ? 'Btw naar de klant verlegd' : mechanismLabel(c.direction, c.mechanism);

/** An empty rubric: the amount is not in the return. */
export type RubricChoice = Rubric | '';

/** The rubrics to choose from; empty when there is nothing to choose. Without the ones the app does not support (B1). */
export function rubricChoices(direction: VatDirection, mechanism: VatMechanism): readonly RubricChoice[] {
  if (direction === 'sales') return mechanism === 'charged' ? ['1a', '1b'] : ['', '1e', '3b'];
  return mechanism === 'reverse_charge' ? ['2a', '4a', '4b'] : [];
}

export interface NewVatCode {
  code: string;
  name: string;
  direction: VatDirection;
  mechanism: VatMechanism;
  rubric: RubricChoice;
  /** A percentage, as typed. */
  rate: string;
  periodBasis: VatCodeDef['periodBasis'];
  requiresCustomerVatId: boolean;
  invoiceNote: string;
}

export const EMPTY_VAT_CODE: NewVatCode = { code: '', name: '', direction: 'sales', mechanism: 'charged', rubric: '1a', rate: '', periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: '' };

const REVERSE_CHARGE_NOTE = 'Btw verlegd';
/** Services from and to other countries count on the day of the service (B6, B7). */
const ON_DELIVERY: readonly RubricChoice[] = ['3b', '4a', '4b'];
const isReversed = (v: NewVatCode) => isReverseChargedSale({ direction: v.direction, baseRubric: v.rubric || null, requiresCustomerVatId: v.requiresCustomerVatId });

/** Applies a choice, and brings what depends on it in line, so that the form always holds a combination that is allowed. */
export function change(before: NewVatCode, patch: Partial<NewVatCode>): NewVatCode {
  const v = { ...before, ...patch };
  if (!MECHANISMS[v.direction].includes(v.mechanism) || v.direction !== before.direction) v.mechanism = 'charged';
  const rubrics = rubricChoices(v.direction, v.mechanism);
  if (!rubrics.includes(v.rubric)) v.rubric = rubrics[0] ?? '';
  if (v.rubric !== before.rubric) v.periodBasis = ON_DELIVERY.includes(v.rubric) ? 'delivery_date' : 'invoice_date';
  if (v.direction === 'purchase') v.requiresCustomerVatId = false;
  else if (v.rubric === '3b') v.requiresCustomerVatId = true;
  if (isReversed(v) && !isReversed(before) && !v.invoiceNote.trim()) v.invoiceNote = REVERSE_CHARGE_NOTE;
  if (!isReversed(v) && isReversed(before) && v.invoiceNote === REVERSE_CHARGE_NOTE) v.invoiceNote = '';
  if (v.direction === 'purchase') v.invoiceNote = '';
  return v;
}

/** The input of createVatCode; throws when the rate is not a percentage. */
export function toVatCodeInput(v: NewVatCode) {
  const base = v.rubric || null;
  return {
    code: v.code.trim().toUpperCase(),
    name: v.name,
    direction: v.direction,
    mechanism: v.mechanism,
    rateBps: v.mechanism === 'none' ? 0 : parseRateBps(v.rate),
    baseRubric: base,
    vatRubric: v.mechanism === 'none' ? null : base,
    deductionRubric: v.direction === 'purchase' && v.mechanism !== 'none' ? ('5b' as const) : null,
    periodBasis: v.periodBasis,
    requiresCustomerVatId: v.requiresCustomerVatId,
    invoiceNote: v.invoiceNote.trim() || null,
  };
}

/** Whether a sale with this code must say on the invoice that the VAT is reverse charged, and does not (B235). */
export const missesReverseChargeText = (c: Pick<VatCodeDef, 'direction' | 'baseRubric' | 'requiresCustomerVatId' | 'invoiceNote'>): boolean => isReverseChargedSale(c) && !isReverseCharged(c.invoiceNote);

/** The codes for a list to choose from: the active ones, and an archived one only where it is already chosen. */
export const selectableCodes = <T extends { id: string; archived: boolean }>(codes: readonly T[], chosen: string | null | undefined): T[] => codes.filter((c) => !c.archived || c.id === chosen);

/** How a code is named in such a list. */
export const codeLabel = (c: { code: string; name: string; archived: boolean }): string => `${c.code} - ${c.name}${c.archived ? ' (gearchiveerd)' : ''}`;
