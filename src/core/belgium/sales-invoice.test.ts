import { describe, expect, it } from 'vitest';
import { isBalanced } from '../journal';
import { BELGIAN_VAT_CODES } from './seed-data';
import {
  type FinalizationInput,
  type InvoiceLineInput,
  buildSalesInvoiceEntry,
  invoiceTotals,
  signedAmount,
  validateFinalization,
  } from '../sales-invoice';
import { vatCodeMap } from '../vat';

const codes = vatCodeMap(BELGIAN_VAT_CODES);
const accounts = { debtors: 'D', vatPayable: 'VP' };
const line = (amountCents: number, vatCode: string, quantityMilli = 1000, revenueAccountId = 'R'): InvoiceLineInput => ({
  description: 'Werk',
  quantityMilli,
  unitPriceCents: amountCents,
  vatCode,
  revenueAccountId,
});

describe('invoice totals: VAT per code over the summed base (B8)', () => {
  it.each([
    { name: '21% on 100', lines: [line(10000, 'V21')], subtotal: 10000, vat: 2100 },
    { name: 'two lines rounded once: 2x 0,03 at 21%', lines: [line(3, 'V21'), line(3, 'V21')], subtotal: 6, vat: 1 },
    { name: '21% and 6%', lines: [line(10000, 'V21'), line(5050, 'V6')], subtotal: 15050, vat: 2100 + 303 },
    { name: 'reverse charge EU: no VAT', lines: [line(10000, 'VEUD')], subtotal: 10000, vat: 0 },
    { name: 'exempt', lines: [line(10000, 'VVRIJ')], subtotal: 10000, vat: 0 },
    { name: 'discount line', lines: [line(10000, 'V21'), line(-1000, 'V21')], subtotal: 9000, vat: 1890 },
  ])('$name', ({ lines, subtotal, vat }) => {
    const t = invoiceTotals(lines, codes);
    expect(t.subtotalCents).toBe(subtotal);
    expect(t.vatCents).toBe(vat);
    expect(t.totalCents).toBe(subtotal + vat);
  });

  it('a credit note is negative when signed', () => {
    expect(signedAmount('credit_note', 12100)).toBe(-12100);
    expect(signedAmount('invoice', 12100)).toBe(12100);
    expect(signedAmount('credit_note', 0)).toBe(0);
  });
});

const seller = { name: 'Testzaak', addressLine1: 'Straat 1', postalCode: '3000', city: 'Leuven', countryCode: 'BE', vatId: 'BE0999999922', kvkNumber: null, enterpriseNumber: '0999999922' };
const beBuyer = { name: 'Klant BV', addressLine1: 'Weg 2', postalCode: '9000', city: 'Gent', countryCode: 'BE', vatId: null };
const deBuyer = { ...beBuyer, name: 'Kunde GmbH', city: 'Berlin', countryCode: 'DE', vatId: 'DE123456789' };
const base = (over: Partial<FinalizationInput> = {}): FinalizationInput => ({
  country: 'BE',
  kind: 'invoice',
  invoiceDate: '2026-03-10',
  deliveryDate: null,
  seller,
  buyer: beBuyer,
  lines: [line(10000, 'V21')],
  codes,
  credited: null,
  ...over,
});
const errorCodes = (input: FinalizationInput) => validateFinalization(input).map((e) => e.code);

describe('finalization checks', () => {
  it('a complete invoice passes', () => expect(validateFinalization(base())).toEqual([]));

  it.each<[string, Partial<FinalizationInput>, string]>([
    ['seller without VAT id (B11, B16)', { seller: { ...seller, vatId: null } }, 'seller_vat_id'],
    ['seller with a VAT number that fails the check digits', { seller: { ...seller, vatId: 'BE0999999923' } }, 'seller_vat_id'],
    ['seller with a foreign VAT number', { seller: { ...seller, vatId: 'NL123456789B01' } }, 'seller_vat_id'],
    ['seller without enterprise number (BE9)', { seller: { ...seller, enterpriseNumber: '' } }, 'seller_enterprise_number'],
    ['seller with an invalid enterprise number', { seller: { ...seller, enterpriseNumber: '0999999923' } }, 'seller_enterprise_number'],
    ['seller without address (B11)', { seller: { ...seller, city: null } }, 'seller_address'],
    ['buyer without address (B11)', { buyer: { ...beBuyer, addressLine1: ' ' } }, 'buyer_address'],
    ['buyer without name', { buyer: { ...beBuyer, name: null } }, 'buyer_name'],
    ['no lines', { lines: [] }, 'no_lines'],
    ['line without description', { lines: [{ ...line(100, 'V21'), description: '' }] }, 'line_description'],
    ['purchase code on a sales invoice', { lines: [line(100, 'I21')] }, 'vat_code'],
    ['reverse charge without customer VAT id (B14)', { lines: [line(100, 'VVERL')] }, 'buyer_vat_id'],
    ['EU services to a Belgian customer', { lines: [line(100, 'VEUD')], buyer: { ...beBuyer, vatId: 'BE0123456749' } }, 'buyer_country'],
    ['EU goods to a Belgian VAT number abroad', { lines: [line(100, 'VEUG')], buyer: { ...deBuyer, vatId: 'BE0123456749' } }, 'buyer_vat_id'],
    ['co-contractor with a foreign VAT number', { lines: [line(100, 'VVERL')], buyer: deBuyer }, 'buyer_vat_id'],
    ['customer VAT number with wrong check digits', { buyer: { ...beBuyer, vatId: 'BE0123456789' } }, 'buyer_vat_id'],
    ['EU services outside the EU', { lines: [line(100, 'VEUD')], buyer: { ...deBuyer, countryCode: 'US' } }, 'buyer_country'],
    ['zero total', { lines: [line(100, 'V21'), line(-100, 'V21')] }, 'total'],
    ['negative base for a code', { lines: [line(1000, 'V21'), line(-100, 'V6')] }, 'negative_base'],
    ['credit note without original (B15)', { kind: 'credit_note' }, 'credited'],
    [
      'EU services and 21% with another delivery date',
      { lines: [line(100, 'VEUD'), line(100, 'V21')], buyer: deBuyer, deliveryDate: '2026-02-20' },
      'vat_date',
    ],
  ])('%s', (_, over, expected) => expect(errorCodes(base(over))).toContain(expected));

  // Goods to Northern Ireland are intra-Community supplies, services are not (BE26).
  it.each([
    ['goods to Northern Ireland', 'VEUG', 'GB', 'XI123456789', []],
    ['goods to Great Britain', 'VEUG', 'GB', 'GB123456789', ['buyer_country']],
    ['services to Northern Ireland', 'VEUD', 'GB', 'XI123456789', ['buyer_country']],
    ['goods to Croatia', 'VEUG', 'HR', 'HR12345678901', []],
  ])('%s', (_n, code, countryCode, vatId, expected) => {
    expect(errorCodes(base({ lines: [line(100, code)], buyer: { ...deBuyer, countryCode, vatId } }))).toEqual(expected);
  });

  it('EU services with a customer VAT id in another member state pass', () => {
    expect(validateFinalization(base({ lines: [line(100, 'VEUD')], buyer: deBuyer }))).toEqual([]);
  });

  const credited = { kind: 'invoice' as const, status: 'final' as const, sameContact: true, totalCents: 12100, alreadyCreditedCents: 0 };
  it.each<[string, Partial<NonNullable<FinalizationInput['credited']>>, boolean]>([
    ['full credit', {}, true],
    ['original is a draft', { status: 'draft' }, false],
    ['original is a credit note', { kind: 'credit_note' }, false],
    ['other customer', { sameContact: false }, false],
    ['credits more than the original', { alreadyCreditedCents: 1 }, false],
  ])('credit note: %s', (_, over, ok) => {
    const errs = validateFinalization(base({ kind: 'credit_note', credited: { ...credited, ...over } }));
    expect(errs.length === 0).toBe(ok);
  });
});

describe('journal entry of an invoice (paragraph 7)', () => {
  const amounts = (lines: { accountId: string; amountCents: number; vatRubric?: string | null; vatComponent?: string | null; openItem?: string }[]) =>
    lines.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null, l.vatComponent ?? null, l.openItem ?? null]);

  it.each([
    { code: 'V21', expected: [['D', 12100, null, null, 'self'], ['R', -10000, '03', 'base', null], ['VP', -2100, '54', 'vat', null]] },
    { code: 'V6', expected: [['D', 10600, null, null, 'self'], ['R', -10000, '01', 'base', null], ['VP', -600, '54', 'vat', null]] },
    { code: 'V0', expected: [['D', 10000, null, null, 'self'], ['R', -10000, '00', 'base', null]] },
    { code: 'VVERL', expected: [['D', 10000, null, null, 'self'], ['R', -10000, '45', 'base', null]] },
    { code: 'VEUD', expected: [['D', 10000, null, null, 'self'], ['R', -10000, '44', 'base', null]] },
    { code: 'VVRIJ', expected: [['D', 10000, null, null, 'self'], ['R', -10000, null, null, null]] },
    { code: 'VGEEN', expected: [['D', 10000, null, null, 'self'], ['R', -10000, null, null, null]] },
  ])('$code, 100 excl.', ({ code, expected }) => {
    const entry = buildSalesInvoiceEntry({ kind: 'invoice', lines: [line(10000, code)], codes, accounts });
    expect(amounts(entry)).toEqual(expected);
    expect(isBalanced(entry)).toBe(true);
  });

  it('a credit note is the mirror image and reduces the open item of the original', () => {
    const lines = [line(10000, 'V21'), line(5000, 'V6', 1000, 'R2')];
    const invoice = buildSalesInvoiceEntry({ kind: 'invoice', lines, codes, accounts });
    const credit = buildSalesInvoiceEntry({ kind: 'credit_note', lines, codes, accounts, originalOpenCents: 17400 });
    expect(credit.map((l) => -l.amountCents)).toEqual(invoice.map((l) => l.amountCents));
    expect(credit.find((l) => l.accountId === 'D')).toMatchObject({ amountCents: -17400, openItem: 'original' });
  });

  it('a credit note on a paid invoice is its own (negative) open item', () => {
    const credit = buildSalesInvoiceEntry({ kind: 'credit_note', lines: [line(10000, 'V21')], codes, accounts, originalOpenCents: 0 });
    expect(credit.filter((l) => l.accountId === 'D')).toEqual([{ accountId: 'D', amountCents: -12100, openItem: 'self' }]);
  });

  it('a credit note on a partly paid invoice splits the debtors line', () => {
    const credit = buildSalesInvoiceEntry({ kind: 'credit_note', lines: [line(10000, 'V21')], codes, accounts, originalOpenCents: 5000 });
    expect(credit.filter((l) => l.accountId === 'D').map((l) => [l.amountCents, l.openItem])).toEqual([
      [-5000, 'original'],
      [-7100, 'self'],
    ]);
    expect(isBalanced(credit)).toBe(true);
  });
});

