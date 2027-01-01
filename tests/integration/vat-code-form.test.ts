import { describe, expect, it } from 'vitest';
import { STANDARD_VAT_CODES } from '../../src/core/seed-data';
import type { VatDirection, VatMechanism } from '../../src/core/vat';
import { validateVatCodeDef } from '../../src/core/vat-validation';
import { EMPTY_VAT_CODE, MECHANISMS, type NewVatCode, change, formatRate, parseRateBps, rateText, rubricChoices, rubricsText, selectableCodes, toVatCodeInput } from '../../src/lib/vat-code-form';

const filled = (patch: Partial<NewVatCode>): NewVatCode => ({ ...EMPTY_VAT_CODE, code: 'EIGEN', name: 'Eigen code', rate: '21', ...patch });

describe('the rate of a VAT code', () => {
  it.each([['21', 2100], ['9', 900], ['5,5', 550], ['5.5', 550], ['12,25', 1225], [' 21 % ', 2100], ['0', 0], ['100', 10000], ['0,07', 7]])('reads %s as whole basis points', (text, bps) => {
    expect(parseRateBps(text)).toBe(bps);
  });

  it.each(['', 'x', '-9', '9,125', '100,01', '1.000', '21,'])('refuses "%s" in Dutch', (text) => {
    expect(() => parseRateBps(text)).toThrow(/^Geen geldig tarief/);
  });

  it('writes every rate back the way it is read', () => {
    expect([2100, 900, 550, 1225, 0, 10000, 7].map(formatRate)).toEqual(['21', '9', '5,5', '12,25', '0', '100', '0,07']);
    for (let bps = 0; bps <= 10000; bps++) expect(parseRateBps(formatRate(bps))).toBe(bps);
  });

  it('shows a dash where no rate applies (B235)', () => {
    const shown = Object.fromEntries(STANDARD_VAT_CODES.map((c) => [c.code, rateText(c)]));
    expect(shown).toMatchObject({ V21: '21%', V9: '9%', V0: '0%', VVERL: '-', VEUD: '-', VVRIJ: '-', VGEEN: '-', I21: '21%', IGEEN: '-', IVERL: '21%', IEUD: '21%' });
  });
});

describe('the form for a new VAT code', () => {
  const cases = (['sales', 'purchase'] as VatDirection[]).flatMap((direction) =>
    MECHANISMS[direction].flatMap((mechanism) => (rubricChoices(direction, mechanism).length ? rubricChoices(direction, mechanism) : ['' as const]).map((rubric) => [direction, mechanism, rubric] as const)),
  );

  it.each(cases)('%s, %s, rubric "%s" is a combination the rules accept', (direction, mechanism: VatMechanism, rubric) => {
    let v = change(filled({}), { direction });
    v = change(v, { mechanism });
    v = change(v, { rubric });
    expect(v).toMatchObject({ direction, mechanism, rubric });
    expect(validateVatCodeDef(toVatCodeInput(v))).toEqual([]);
  });

  it('another direction takes away the choices that do not belong to it', () => {
    const eu = change(change(filled({}), { mechanism: 'none' }), { rubric: '3b' });
    expect(eu).toMatchObject({ requiresCustomerVatId: true, invoiceNote: 'Btw verlegd', periodBasis: 'delivery_date' });
    const purchase = change(eu, { direction: 'purchase' });
    expect(purchase).toMatchObject({ mechanism: 'charged', rubric: '', requiresCustomerVatId: false, invoiceNote: '', periodBasis: 'invoice_date' });
  });

  it('fills in the text for reverse charge, and leaves a text somebody typed alone', () => {
    const zero = change(change(filled({}), { mechanism: 'none' }), { rubric: '1e' });
    expect(zero.invoiceNote).toBe('');
    const reversed = change(zero, { requiresCustomerVatId: true });
    expect(reversed.invoiceNote).toBe('Btw verlegd');
    expect(change(reversed, { requiresCustomerVatId: false }).invoiceNote).toBe('');
    const typed = change(change(zero, { invoiceNote: 'Btw verlegd naar de afnemer' }), { requiresCustomerVatId: true });
    expect(typed.invoiceNote).toBe('Btw verlegd naar de afnemer');
    expect(change(typed, { requiresCustomerVatId: false }).invoiceNote).toBe('Btw verlegd naar de afnemer');
    // Emptying it is refused by the service; the form does not put it back while somebody is typing.
    expect(change(reversed, { invoiceNote: '' }).invoiceNote).toBe('');
  });

  it('leaves out the rubrics the app does not support (B1) and a rate without VAT', () => {
    expect(rubricChoices('sales', 'charged')).toEqual(['1a', '1b']);
    expect(rubricChoices('sales', 'none')).toEqual(['', '1e', '3b']);
    expect(rubricChoices('purchase', 'reverse_charge')).toEqual(['2a', '4a', '4b']);
    expect(toVatCodeInput(change(filled({ rate: 'x' }), { mechanism: 'none' })).rateBps).toBe(0);
  });

  it('names the rubrics once', () => {
    const shown = Object.fromEntries(STANDARD_VAT_CODES.map((c) => [c.code, rubricsText(c)]));
    expect(shown).toMatchObject({ V21: '1a', VVRIJ: '-', I21: '5b', IEUD: '4b en 5b' });
  });
});

it('an archived code can only be chosen where it already is', () => {
  const codes = [{ id: 'a', archived: false }, { id: 'b', archived: true }, { id: 'c', archived: true }];
  expect(selectableCodes(codes, 'b').map((c) => c.id)).toEqual(['a', 'b']);
  expect(selectableCodes(codes, null).map((c) => c.id)).toEqual(['a']);
});
