import { describe, expect, it } from 'vitest';
import { STANDARD_VAT_CODES } from './seed-data';
import { isRubricAllowed, validateVatCodeDef, vatCodeErrorText } from './vat-validation';

type Def = Parameters<typeof validateVatCodeDef>[0];
const d = (direction: Def['direction'], mechanism: Def['mechanism'], rateBps: number, baseRubric: Def['baseRubric'], vatRubric: Def['vatRubric'], deductionRubric: Def['deductionRubric']): Def => ({ direction, mechanism, rateBps, baseRubric, vatRubric, deductionRubric, requiresCustomerVatId: false, invoiceNote: null });

describe('validateVatCodeDef', () => {
  it.each(STANDARD_VAT_CODES.map((c) => [c.code, c] as const))('standard code %s is consistent', (_code, def) => {
    expect(validateVatCodeDef(def)).toEqual([]);
  });

  it.each<[string, Def, string]>([
    ['purchase charged with a sales base rubric', d('purchase', 'charged', 2100, '1a', null, '5b'), 'purchase_charged_needs_only_5b'],
    ['purchase charged without deduction', d('purchase', 'charged', 2100, null, null, null), 'purchase_charged_needs_only_5b'],
    ['sales charged without VAT rubric', d('sales', 'charged', 2100, '1a', null, null), 'sales_charged_needs_matching_vat_rubric'],
    ['sales charged with different base and VAT rubric', d('sales', 'charged', 2100, '1a', '1b', null), 'sales_charged_needs_matching_vat_rubric'],
    ['sales with deduction rubric', d('sales', 'charged', 2100, '1a', '1a', '5b'), 'sales_has_deduction'],
    ['sales with a purchase base rubric', d('sales', 'none', 0, '4b', null, null), 'sales_base_rubric'],
    ['sales reverse charge', d('sales', 'reverse_charge', 2100, '1e', '1a', '5b'), 'sales_reverse_charge'],
    ['sales none with VAT rubric', d('sales', 'none', 0, '1e', '1a', null), 'sales_vat_rubric_without_charge'],
    ['reverse charge with mismatched rubrics', d('purchase', 'reverse_charge', 2100, '4b', '4a', '5b'), 'purchase_reverse_needs_matching_rubrics'],
    ['reverse charge without deduction', d('purchase', 'reverse_charge', 2100, '4b', '4b', null), 'purchase_reverse_needs_matching_rubrics'],
    ['purchase none with rubric', d('purchase', 'none', 0, '4b', null, null), 'purchase_none_has_rubrics'],
    ['charged at 0%', d('sales', 'charged', 0, '1a', '1a', null), 'charged_needs_rate'],
    ['rate above 100%', d('sales', 'none', 10001, '1e', null, null), 'rate_out_of_range'],
  ])('%s is refused', (_name, def, error) => {
    expect(validateVatCodeDef(def)).toContain(error);
  });

  // B235: the words on the invoice, and the VAT id the ICP return needs.
  const sale = (baseRubric: Def['baseRubric'], requiresCustomerVatId: boolean, invoiceNote: string | null): Def => ({ ...d('sales', 'none', 0, baseRubric, null, null), requiresCustomerVatId, invoiceNote });
  it.each<[string, Def, string[]]>([
    ['3b as it should be', sale('3b', true, 'Btw verlegd'), []],
    ['3b in other words', sale('3b', true, 'Reverse charge, article 196'), []],
    ['3b without a customer VAT id', sale('3b', false, 'Btw verlegd'), ['sales_3b_needs_customer_vat_id']],
    ['3b without a note', sale('3b', true, null), ['sales_reverse_charge_needs_note']],
    ['3b with neither', sale('3b', false, ' '), ['sales_3b_needs_customer_vat_id', 'sales_reverse_charge_needs_note']],
    ['reverse charge in 1e without a note', sale('1e', true, ''), ['sales_reverse_charge_needs_note']],
    ['reverse charge in 1e with a note about something else', sale('1e', true, 'Margeregeling'), ['sales_reverse_charge_needs_note']],
    ['0% in 1e needs no note', sale('1e', false, null), []],
    ['an exempt code needs no note', sale(null, false, null), []],
    ['a purchase needs no note', d('purchase', 'reverse_charge', 2100, '4b', '4b', '5b'), []],
  ])('%s', (_name, def, errors) => expect(validateVatCodeDef(def)).toEqual(errors));

  it('says why in Dutch, and falls back to the text about the mapping', () => {
    expect(vatCodeErrorText(['sales_reverse_charge_needs_note'], 'Mapping.')).toMatch(/^Bij deze btw-code is de btw verlegd.*de wet vraagt.*"btw verlegd"/i);
    expect(vatCodeErrorText(['sales_3b_needs_customer_vat_id'], 'Mapping.')).toMatch(/ICP-opgave/);
    expect(vatCodeErrorText(['sales_base_rubric'], 'Mapping.')).toBe('Mapping.');
    expect(vatCodeErrorText(['sales_base_rubric', 'sales_reverse_charge', 'sales_3b_needs_customer_vat_id'], 'Mapping.')).toMatch(/^Mapping\. .*ICP-opgave/);
  });
});

describe('isRubricAllowed', () => {
  const byCode = new Map(STANDARD_VAT_CODES.map((c) => [c.code, c]));
  it.each<[string, string, 'base' | 'vat', boolean]>([
    ['V21', '1a', 'base', true],
    ['V21', '1a', 'vat', true],
    ['V21', '1b', 'vat', false],
    ['I21', '5b', 'vat', true],
    ['I21', '1a', 'vat', false],
    ['I21', '5b', 'base', false],
    ['IEUD', '4b', 'base', true],
    ['IEUD', '4b', 'vat', true],
    ['IEUD', '5b', 'vat', true],
    ['IEUD', '4a', 'base', false],
    ['VEUD', '3b', 'base', true],
    ['VEUD', '3b', 'vat', false],
    ['V0', '1e', 'vat', false],
  ])('%s %s %s -> %s', (code, rubric, component, allowed) => {
    expect(isRubricAllowed(byCode.get(code)!, rubric as never, component)).toBe(allowed);
  });
});
