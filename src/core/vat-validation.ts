import { type Rubric, type VatCodeDef, type VatComponent, creditNoteRubric } from './vat';

/** The sales grid follows from the rate: 01 is 6%, 02 is 12% and 03 is 21%. */
export const SALES_GRID_BY_RATE: Readonly<Record<number, Rubric>> = { 600: '01', 1200: '02', 2100: '03' };
const SALES_NO_VAT_BASE = new Set<Rubric>(['00', '44', '45', '46', '47']);
/** Base grid of a reverse-charge purchase, with the VAT grids it can go to. */
const REVERSE_VAT: Partial<Record<Rubric, readonly Rubric[]>> = { '86': ['55'], '87': ['56', '57'], '88': ['55'] };

export type VatCodeError =
  | 'rate_out_of_range'
  | 'charged_needs_rate'
  | 'deductible_out_of_range'
  | 'sales_has_deduction'
  | 'sales_base_rubric'
  | 'sales_charged_needs_grid_of_rate'
  | 'sales_vat_rubric_without_charge'
  | 'sales_reverse_charge'
  | 'purchase_charged_needs_in_and_59'
  | 'purchase_reverse_needs_matching_rubrics'
  | 'purchase_none_has_rubrics';

/**
 * A VAT code's mapping must be consistent with its direction and mechanism, otherwise the generated
 * entries land in the wrong grid. The database enforces the same rules (0014_belgium.sql).
 */
export function validateVatCodeDef(
  def: Pick<VatCodeDef, 'direction' | 'rateBps' | 'mechanism' | 'baseRubric' | 'vatRubric' | 'deductionRubric'> & { deductibleBps?: number },
): VatCodeError[] {
  const e: VatCodeError[] = [];
  const deductible = def.deductibleBps ?? 10000;
  if (!Number.isSafeInteger(def.rateBps) || def.rateBps < 0 || def.rateBps > 10000) e.push('rate_out_of_range');
  if (def.mechanism === 'charged' && def.rateBps <= 0) e.push('charged_needs_rate');
  if (!Number.isSafeInteger(deductible) || deductible < 0 || deductible > 10000 || (deductible !== 10000 && (def.direction === 'sales' || def.mechanism === 'none'))) e.push('deductible_out_of_range');
  if (def.direction === 'sales') {
    if (def.deductionRubric !== null) e.push('sales_has_deduction');
    if (def.mechanism === 'reverse_charge') e.push('sales_reverse_charge');
    if (def.mechanism === 'charged' && !(def.vatRubric === '54' && def.baseRubric !== null && SALES_GRID_BY_RATE[def.rateBps] === def.baseRubric)) e.push('sales_charged_needs_grid_of_rate');
    if (def.mechanism === 'none') {
      if (def.baseRubric !== null && !SALES_NO_VAT_BASE.has(def.baseRubric)) e.push('sales_base_rubric');
      if (def.vatRubric !== null) e.push('sales_vat_rubric_without_charge');
    }
  } else {
    if (def.mechanism === 'charged' && !(def.baseRubric === 'IN' && def.vatRubric === null && def.deductionRubric === '59')) e.push('purchase_charged_needs_in_and_59');
    if (
      def.mechanism === 'reverse_charge' &&
      !(def.baseRubric !== null && def.vatRubric !== null && (REVERSE_VAT[def.baseRubric] ?? []).includes(def.vatRubric) && def.deductionRubric === '59')
    ) {
      e.push('purchase_reverse_needs_matching_rubrics');
    }
    if (def.mechanism === 'none' && ((def.baseRubric !== null && def.baseRubric !== 'IN') || def.vatRubric !== null || def.deductionRubric !== null)) e.push('purchase_none_has_rubrics');
  }
  return e;
}

/**
 * Whether a journal line's tag belongs to the mapping of its VAT code: the tags of the code, their
 * credit note variants, and `IN`/`INC` for the non-deductible VAT of a reverse-charge purchase.
 */
export function isRubricAllowed(
  def: Pick<VatCodeDef, 'direction' | 'mechanism' | 'baseRubric' | 'vatRubric' | 'deductionRubric'>,
  rubric: Rubric,
  component: VatComponent,
): boolean {
  const own = component === 'base' ? [def.baseRubric] : [def.vatRubric, def.deductionRubric];
  if (own.some((r) => r !== null && (r === rubric || creditNoteRubric(def, r) === rubric))) return true;
  return component === 'base' && def.direction === 'purchase' && def.mechanism === 'reverse_charge' && (rubric === 'IN' || rubric === 'INC');
}

/** Whether a VAT amount with this tag may be on this VAT account. 62 is on both (BE3). */
export function isVatAccountForRubric(systemRole: string | null, rubric: Rubric): boolean {
  if (rubric === '62') return systemRole === 'vat_receivable' || systemRole === 'vat_payable';
  return systemRole === (rubric === '59' || rubric === '63' ? 'vat_receivable' : 'vat_payable');
}
