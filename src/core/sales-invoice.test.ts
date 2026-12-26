import { describe, expect, it } from 'vitest';
import { isBalanced } from './journal';
import { STANDARD_VAT_CODES } from './seed-data';
import {
  type FinalizationInput,
  type CreditedVat,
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
    { name: '21% and 9%', lines: [line(10000, 'V21'), line(5050, 'V9')], subtotal: 15050, vat: 2100 + 455 },
    { name: 'reverse charge EU: no VAT', lines: [line(10000, 'VEUD')], subtotal: 10000, vat: 0 },
    { name: 'exempt', lines: [line(10000, 'VVRIJ')], subtotal: 10000, vat: 0 },
    { name: 'discount line', lines: [line(10000, 'V21'), line(-1000, 'V21')], subtotal: 9000, vat: 1890 },
  ])('$name', ({ lines, subtotal, vat }) => {
    const t = invoiceTotals(lines, codes);
    expect(t.subtotalCents).toBe(subtotal);
    expect(t.vatCents).toBe(vat);
    expect(t.totalCents).toBe(subtotal + vat);
  });

  describe('credit notes for parts of one invoice add up to the invoice (B73)', () => {
    /** Credits the parts one after another, as final credit notes. */
    const creditAll = (parts: InvoiceLineInput[][]) => {
      const before: CreditedVat[] = [];
      return parts.map((lines) => {
        const creditedBefore = [...before];
        const t = invoiceTotals(lines, codes, creditedBefore);
        const entry = buildSalesInvoiceEntry({ kind: 'credit_note', lines, codes, accounts, originalOpenCents: 0, creditedBefore });
        expect(isBalanced(entry)).toBe(true);
        expect(entry[0]).toMatchObject({ accountId: 'D', amountCents: -t.totalCents });
        before.push(...t.perCode.map((c) => ({ vatCode: c.vatCode, rateBps: codes.get(c.vatCode)!.rateBps, baseCents: c.baseCents, vatCents: c.chargedVatCents })));
        return t;
      });
    };

    it.each([
      { name: '2 x 12,50', parts: [[line(1250, 'V21')], [line(1250, 'V21')]], vat: [263, 262] },
      { name: '2 x 10,02', parts: [[line(1002, 'V21')], [line(1002, 'V21')]], vat: [210, 211] },
      { name: '21% and 9%', parts: [[line(1250, 'V21'), line(50, 'V9')], [line(50, 'V9')], [line(1250, 'V21')]], vat: [268, 4, 262] },
      { name: 'reverse charge', parts: [[line(1250, 'VEUD')], [line(1250, 'VEUD')]], vat: [0, 0] },
      { name: '100 x 0,03', parts: Array.from({ length: 100 }, () => [line(3, 'V21')]), vat: null },
    ])('$name', ({ parts, vat }) => {
      const credits = creditAll(parts);
      if (vat) expect(credits.map((t) => t.vatCents)).toEqual(vat);
      expect(credits.every((t) => t.vatCents >= 0)).toBe(true);
      expect(credits.reduce((a, t) => a + t.totalCents, 0)).toBe(invoiceTotals(parts.flat(), codes).totalCents);
    });

    it('credit notes at another rate do not count', () => {
      expect(invoiceTotals([line(1250, 'V21')], codes, [{ vatCode: 'V21', rateBps: 1900, baseCents: 1250, vatCents: 238 }]).vatCents).toBe(263);
    });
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

const seller = { name: 'Frugal', addressLine1: 'Straat 1', postalCode: '1234 AB', city: 'Utrecht', countryCode: 'NL', vatId: 'NL123456789B01', kvkNumber: '12345678' };
const nlBuyer = { name: 'Klant BV', addressLine1: 'Weg 2', postalCode: '2345 BC', city: 'Gouda', countryCode: 'NL', vatId: null };
const deBuyer = { ...nlBuyer, name: 'Kunde GmbH', city: 'Berlin', countryCode: 'DE', vatId: 'DE123456789' };
const base = (over: Partial<FinalizationInput> = {}): FinalizationInput => ({
  kind: 'invoice',
  invoiceDate: '2026-03-10',
  deliveryDate: null,
  seller,
  buyer: nlBuyer,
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
    ['seller with a VAT number instead of a VAT id', { seller: { ...seller, vatId: '123456789B01' } }, 'seller_vat_id'],
    ['seller without KVK number (B12)', { seller: { ...seller, kvkNumber: '' } }, 'seller_kvk'],
    ['seller without address (B11)', { seller: { ...seller, city: null } }, 'seller_address'],
    ['buyer without address (B11)', { buyer: { ...nlBuyer, addressLine1: ' ' } }, 'buyer_address'],
    ['buyer without name', { buyer: { ...nlBuyer, name: null } }, 'buyer_name'],
    ['no lines', { lines: [] }, 'no_lines'],
    ['line without description', { lines: [{ ...line(100, 'V21'), description: '' }] }, 'line_description'],
    ['purchase code on a sales invoice', { lines: [line(100, 'I21')] }, 'vat_code'],
    ['reverse charge without customer VAT id (B14)', { lines: [line(100, 'VVERL')] }, 'buyer_vat_id'],
    ['EU services to a Dutch customer', { lines: [line(100, 'VEUD')], buyer: { ...nlBuyer, vatId: 'NL999999999B01' } }, 'buyer_country'],
    ['EU services outside the EU', { lines: [line(100, 'VEUD')], buyer: { ...deBuyer, countryCode: 'US' } }, 'buyer_country'],
    ['zero total', { lines: [line(100, 'V21'), line(-100, 'V21')] }, 'total'],
    ['negative base for a code', { lines: [line(1000, 'V21'), line(-100, 'V9')] }, 'negative_base'],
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
    ['the rest after a partial credit that was rounded up', { totalCents: 3025, alreadyCreditedCents: 1513, creditedBefore: [{ vatCode: 'V21', rateBps: 2100, baseCents: 1250, vatCents: 263 }] }, true],
    ['within the invoiced base of the code (B77)', { invoiced: [{ vatCode: 'V21', baseCents: 10000 }] }, true],
    ['VAT on an invoice without VAT (B77)', { invoiced: [{ vatCode: 'V0', baseCents: 12100 }] }, false],
    ['more at a code than was invoiced at it (B77)', { totalCents: 50000, invoiced: [{ vatCode: 'V21', baseCents: 9999 }, { vatCode: 'V9', baseCents: 30000 }] }, false],
    ['more at a code together with an earlier credit note (B77)', { totalCents: 50000, alreadyCreditedCents: 121, creditedBefore: [{ vatCode: 'V21', rateBps: 2100, baseCents: 100, vatCents: 21 }], invoiced: [{ vatCode: 'V21', baseCents: 10000 }, { vatCode: 'V9', baseCents: 30000 }] }, false],
    ['the lines of an imported invoice are not known (B77)', { invoiced: null }, true],
  ])('credit note: %s', (name, over, ok) => {
    const errs = validateFinalization(base({ kind: 'credit_note', credited: { ...credited, ...over }, ...(name.startsWith('the rest') ? { lines: [line(1250, 'V21')] } : {}) }));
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
    { code: 'V21', expected: [['D', 12100, null, null, 'self'], ['R', -10000, '1a', 'base', null], ['VP', -2100, '1a', 'vat', null]] },
    { code: 'V9', expected: [['D', 10900, null, null, 'self'], ['R', -10000, '1b', 'base', null], ['VP', -900, '1b', 'vat', null]] },
    { code: 'V0', expected: [['D', 10000, null, null, 'self'], ['R', -10000, '1e', 'base', null]] },
    { code: 'VVERL', expected: [['D', 10000, null, null, 'self'], ['R', -10000, '1e', 'base', null]] },
    { code: 'VEUD', expected: [['D', 10000, null, null, 'self'], ['R', -10000, '3b', 'base', null]] },
    { code: 'VVRIJ', expected: [['D', 10000, null, null, 'self'], ['R', -10000, null, null, null]] },
    { code: 'VGEEN', expected: [['D', 10000, null, null, 'self'], ['R', -10000, null, null, null]] },
  ])('$code, 100 excl.', ({ code, expected }) => {
    const entry = buildSalesInvoiceEntry({ kind: 'invoice', lines: [line(10000, code)], codes, accounts });
    expect(amounts(entry)).toEqual(expected);
    expect(isBalanced(entry)).toBe(true);
  });

  it('a credit note is the mirror image and reduces the open item of the original', () => {
    const lines = [line(10000, 'V21'), line(5000, 'V9', 1000, 'R2')];
    const invoice = buildSalesInvoiceEntry({ kind: 'invoice', lines, codes, accounts });
    const credit = buildSalesInvoiceEntry({ kind: 'credit_note', lines, codes, accounts, originalOpenCents: 17550 });
    expect(credit.map((l) => -l.amountCents)).toEqual(invoice.map((l) => l.amountCents));
    expect(credit.find((l) => l.accountId === 'D')).toMatchObject({ amountCents: -17550, openItem: 'original' });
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
