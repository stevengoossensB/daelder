import { describe, expect, it } from 'vitest';
import { isBalanced } from './journal';
import { STANDARD_VAT_CODES } from './seed-data';
import {
  type FinalizationInput,
  type InvoiceLineInput,
  addDays,
  buildSalesInvoiceEntry,
  formatDateNl,
  formatInvoiceNumber,
  formatQuantity,
  invoiceSeriesKey,
  invoiceTotals,
  invoiceVatDate,
  lineTotalCents,
  parseQuantityMilli,
  signedAmount,
  validateFinalization,
  validateNumberFormat,
} from './sales-invoice';
import { vatCodeMap } from './vat';

const codes = vatCodeMap(STANDARD_VAT_CODES);
const accounts = { debtors: 'D', vatPayable: 'VP' };
const line = (amountCents: number, vatCode: string, quantityMilli = 1000, revenueAccountId = 'R'): InvoiceLineInput => ({
  description: 'Werk',
  quantityMilli,
  unitPriceCents: amountCents,
  vatCode,
  revenueAccountId,
});

describe('dates', () => {
  it.each([
    ['2026-01-31', 1, '2026-02-01'],
    ['2026-12-20', 14, '2027-01-03'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2026-03-01', -1, '2026-02-28'],
  ])('addDays(%s, %i) = %s', (d, n, expected) => expect(addDays(d, n)).toBe(expected));

  it('formats dd-mm-jjjj and rejects invalid dates', () => {
    expect(formatDateNl('2026-11-05')).toBe('05-11-2026');
    expect(() => addDays('2026-02-30', 1)).toThrow();
  });
});

describe('line totals', () => {
  it.each([
    [1000, 10000, 10000],
    [2500, 8000, 20000],
    [1500, 333, 500], // 499.5 -> 500
    [333, 100, 33], // 33.3
    [500, 1, 1], // 0.5 -> 1 (half away from zero)
    [-1000, 2500, -2500],
    [-500, 1, -1],
    [0, 999, 0],
  ])('%i/1000 x %i cents = %i', (q, p, expected) => expect(lineTotalCents(q, p)).toBe(expected));

  it('rejects non-integer input', () => {
    expect(() => lineTotalCents(1.5, 100)).toThrow();
    expect(() => lineTotalCents(1000, 0.5)).toThrow();
  });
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

describe('numbering (B13)', () => {
  it.each([
    ['{jjjj}-{nnnn}', '2026-03-01', 1, '2026-0001'],
    ['{jjjj}-{nnnn}', '2027-01-01', 12345, '2027-12345'],
    ['F{jj}.{nnn}', '2026-03-01', 7, 'F26.007'],
    ['{nnnnn}', '2026-03-01', 42, '00042'],
  ])('%s on %s, %i -> %s', (format, date, n, expected) => expect(formatInvoiceNumber(format, date, n)).toBe(expected));

  it('the year of the series follows the invoice date', () => {
    expect(invoiceSeriesKey('{jjjj}-{nnnn}', '2025-12-31')).toBe('2025');
    expect(invoiceSeriesKey('{jjjj}-{nnnn}', '2026-01-01')).toBe('2026');
    expect(invoiceSeriesKey('F{jj}{nnnn}', '2026-01-01')).toBe('2026');
    expect(invoiceSeriesKey('{nnnn}', '2026-01-01')).toBe('all');
  });

  it.each([
    ['{jjjj}-{nnnn}', true],
    ['{nnnn}', true],
    ['{jjjj}', false],
    ['{nn}', false],
    ['{nnnn}-{nnnn}', false],
    ['{jjjj} {nnnn}', false],
    ['{mm}-{nnnn}', false],
  ])('format %s valid: %s', (format, valid) => expect(validateNumberFormat(format) === null).toBe(valid));
});

const seller = { name: 'Testzaak', addressLine1: 'Straat 1', postalCode: '3000', city: 'Leuven', countryCode: 'BE', vatId: 'BE0999999922', enterpriseNumber: '0999999922' };
const beBuyer = { name: 'Klant BV', addressLine1: 'Weg 2', postalCode: '9000', city: 'Gent', countryCode: 'BE', vatId: null };
const deBuyer = { ...beBuyer, name: 'Kunde GmbH', city: 'Berlin', countryCode: 'DE', vatId: 'DE123456789' };
const base = (over: Partial<FinalizationInput> = {}): FinalizationInput => ({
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

describe('VAT date', () => {
  it.each<[string, Partial<FinalizationInput>, string]>([
    ['invoice date by default (B10)', { deliveryDate: '2026-02-01' }, '2026-03-10'],
    ['EU services: delivery date (B6, O6)', { lines: [line(100, 'VEUD')], deliveryDate: '2026-02-01' }, '2026-02-01'],
    ['EU services without delivery date: invoice date', { lines: [line(100, 'VEUD')] }, '2026-03-10'],
    ['credit note: its own date (O4)', { kind: 'credit_note', lines: [line(100, 'VEUD')], deliveryDate: '2026-02-01' }, '2026-03-10'],
  ])('%s', (_, over, expected) => expect(invoiceVatDate(base(over))).toBe(expected));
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

describe('quantities', () => {
  it.each([
    ['2', 2000],
    ['1,5', 1500],
    ['0.25', 250],
    ['-1', -1000],
    [' 3,125 ', 3125],
  ])('parse %s = %i', (s, expected) => expect(parseQuantityMilli(s)).toBe(expected));

  it.each(['', 'abc', '1,2345', '1.000,5', '1e3'])('rejects %s', (s) => expect(() => parseQuantityMilli(s)).toThrow());

  it.each([
    [2000, '2'],
    [1500, '1,5'],
    [250, '0,25'],
    [-1250, '-1,25'],
  ])('format %i = %s', (n, expected) => expect(formatQuantity(n)).toBe(expected));
});
