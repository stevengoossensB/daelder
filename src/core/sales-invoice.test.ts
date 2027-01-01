import { describe, expect, it } from 'vitest';
import { isBalanced } from './journal';
import { STANDARD_VAT_CODES } from './seed-data';
import {
  type FinalizationInput,
  type CreditedVat,
  type InvoiceLineInput,
  addDays,
  buildSalesInvoiceEntry,
  draftsWithVatInQuarter,
  formatDateNl,
  formatInvoiceNumber,
  formatQuantity,
  icpVatIdNotice,
  invoiceSeriesKey,
  invoiceTotals,
  invoiceVatTiming,
  lateDraftsAdvice,
  vatTimingText,
  latestInvoiceDate,
  lineTotalCents,
  parseQuantityMilli,
  signedAmount,
  validateFinalization,
  validateNumberFormat,
} from './sales-invoice';
import { vatCodeMap } from './vat';
import { vatCalendar } from './vat-correction';
import { type ClosedVatRange } from './vat-period';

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

  // B234: the VAT id decides whether reverse charge belongs in 1e, or in 3b and the ICP return.
  const customer = (countryCode: string, vatId: string | null) => ({ ...deBuyer, countryCode, vatId });
  const NL_ID = 'NL999999999B01';
  it.each<[string, string, string, string | null, string[]]>([
    ['reverse charge inside the Netherlands, German customer', 'VVERL', 'DE', 'DE123456789', ['buyer_vat_id']],
    ['reverse charge inside the Netherlands, customer outside the EU', 'VVERL', 'US', 'US123456789', ['buyer_vat_id']],
    ['reverse charge inside the Netherlands, Dutch customer with a German id', 'VVERL', 'NL', 'DE123456789', ['buyer_vat_id']],
    ['reverse charge inside the Netherlands without a VAT id: said once', 'VVERL', 'DE', null, ['buyer_vat_id']],
    ['reverse charge inside the Netherlands, Dutch customer', 'VVERL', 'NL', NL_ID, []],
    ['reverse charge inside the Netherlands, customer abroad with a Dutch id', 'VVERL', 'DE', 'nl 9999.99999.b01', []],
    ['0% inside the Netherlands has no VAT id to check', 'V0', 'DE', 'DE123456789', []],
    ['EU services with an id of the same country', 'VEUD', 'DE', 'DE123456789', []],
    ['EU services with an id of another member state', 'VEUD', 'DE', 'FR12345678901', []],
    ['EU services, Greece writes EL', 'VEUD', 'GR', 'EL123456789', []],
    ['EU services, GR is not how a Greek id starts', 'VEUD', 'GR', 'GR123456789', ['buyer_vat_id']],
    ['EU services with a Dutch id', 'VEUD', 'DE', NL_ID, ['buyer_vat_id']],
    ['EU services with an id without country letters', 'VEUD', 'DE', '123456789', ['buyer_vat_id']],
    ['EU services with an id from outside the EU', 'VEUD', 'DE', 'CH123456789', ['buyer_vat_id']],
    ['EU services with an id of Northern Ireland, which is for goods only', 'VEUD', 'IE', 'XI123456789', ['buyer_vat_id']],
    ['EU services with a malformed id', 'VEUD', 'DE', 'DEHALLO', ['buyer_vat_id']],
    ['EU services without a VAT id: said once', 'VEUD', 'DE', null, ['buyer_vat_id']],
    // Monaco counts as France and its businesses have a French VAT id (B244).
    ['EU services, customer in Monaco with a French id', 'VEUD', 'MC', 'FR12345678901', []],
    ['EU services, customer in Monaco without a VAT id', 'VEUD', 'MC', null, ['buyer_vat_id']],
    ['EU services, customer in Monaco with a Dutch id', 'VEUD', 'MC', NL_ID, ['buyer_vat_id']],
    ['EU services, customer in Monaco with an id from outside the EU', 'VEUD', 'MC', 'CH123456789', ['buyer_vat_id']],
    ['EU services, MC is not how an id from Monaco starts', 'VEUD', 'MC', 'MC12345678901', ['buyer_vat_id']],
    ['EU services, the Isle of Man is outside the EU', 'VEUD', 'IM', 'FR12345678901', ['buyer_country']],
    // An id that only starts with NL, and a dash where the id should be.
    ['reverse charge inside the Netherlands, an id that starts with NL but is none', 'VVERL', 'NL', 'NL123', ['buyer_vat_id']],
    ['reverse charge inside the Netherlands, a dash for a VAT id', 'VVERL', 'NL', '-', ['buyer_vat_id']],
    ['EU services, a dash for a VAT id', 'VEUD', 'DE', '-', ['buyer_vat_id']],
  ])('%s', (_, vatCode, countryCode, vatId, expected) => {
    const over = { lines: [line(100, vatCode)], buyer: customer(countryCode, vatId) };
    expect(errorCodes(base(over))).toEqual(expected);
  });

  it('what to do about reverse charge inside the Netherlands depends on where the customer is (B234)', () => {
    const message = (countryCode: string, vatId: string) => validateFinalization(base({ lines: [line(100, 'VVERL')], buyer: customer(countryCode, vatId) }))[0]?.message;
    const first = (id: string) => `Btw verlegd binnen Nederland kan alleen als het btw-id van de klant met NL begint. Bij deze klant staat ${id}.`;
    expect(message('DE', 'DE123456789')).toBe(`${first('DE123456789')} Gebruik voor een dienst aan een ondernemer in een ander EU-land de btw-code voor diensten binnen de EU (rubriek 3b).`);
    expect(message('US', 'US123456789')).toBe(first('US123456789'));
    expect(message('MC', 'FR12345678901')).toContain('(rubriek 3b)');
    expect(message('NL', 'DE123456789')).toBe(first('DE123456789'));
  });

  it('own codes follow the same rules, by rubric (B234)', () => {
    const own = vatCodeMap([
      ...STANDARD_VAT_CODES,
      { ...codes.get('VVERL')!, code: 'EIGEN1E' },
      { ...codes.get('VEUD')!, code: 'EIGEN3B', requiresCustomerVatId: false },
      { ...codes.get('V0')!, code: 'NUL' },
    ]);
    const check = (vatCode: string, buyer: FinalizationInput['buyer']) => errorCodes(base({ codes: own, lines: [line(100, vatCode)], buyer }));
    expect(check('EIGEN1E', deBuyer)).toEqual(['buyer_vat_id']);
    expect(check('EIGEN3B', customer('DE', NL_ID))).toEqual(['buyer_vat_id']);
    expect(check('EIGEN3B', customer('DE', null))).toEqual(['buyer_vat_id']);
    expect(check('EIGEN3B', deBuyer)).toEqual([]);
    expect(check('NUL', deBuyer)).toEqual([]);
  });

  it('a credit note keeps the code of its invoice, also a wrong one (B233, B234)', () => {
    for (const [vatCode, buyer] of [['VVERL', deBuyer], ['VEUD', customer('DE', NL_ID)]] as const) {
      const credit = { kind: 'invoice' as const, status: 'final' as const, sameContact: true, totalCents: 100, alreadyCreditedCents: 0, invoiced: [{ vatCode, baseCents: 100 }] };
      expect(validateFinalization(base({ kind: 'credit_note', lines: [line(100, vatCode)], buyer, credited: credit })), vatCode).toEqual([]);
    }
  });

  it('a credit note for EU services stays possible when the customer is elsewhere now (B233, B234)', () => {
    const credit = { kind: 'invoice' as const, status: 'final' as const, sameContact: true, totalCents: 100, alreadyCreditedCents: 0, invoiced: [{ vatCode: 'VEUD', baseCents: 100 }] };
    const creditNote = (buyer: FinalizationInput['buyer']) => errorCodes(base({ kind: 'credit_note', lines: [line(100, 'VEUD')], buyer, credited: credit }));
    for (const countryCode of ['CH', 'NL']) expect(creditNote(customer(countryCode, 'DE123456789')), countryCode).toEqual([]);
    // The VAT id belongs on the credit note too, and can be put back at the contact.
    expect(creditNote(customer('DE', null))).toEqual(['buyer_vat_id']);
    expect(creditNote(customer('DE', '-'))).toEqual(['buyer_vat_id']);
    // An invoice to that customer is still refused.
    expect(errorCodes(base({ lines: [line(100, 'VEUD')], buyer: customer('CH', 'DE123456789') }))).toEqual(['buyer_country']);
  });

  it('says what a Dutch VAT id looks like when reverse charge inside the Netherlands has another one (B234)', () => {
    expect(validateFinalization(base({ lines: [line(100, 'VVERL')], buyer: customer('NL', 'NL123') }))).toEqual([
      { code: 'buyer_vat_id', message: 'Btw verlegd binnen Nederland vraagt een geldig Nederlands btw-id van de klant, in de vorm NL123456789B01. Bij deze klant staat NL123. Pas het aan bij het contact.' },
    ]);
  });

  it('refuses reverse charge when the text of the code does not say so, on a credit note too (B235)', () => {
    const withNote = (code: string, invoiceNote: string | null) => vatCodeMap([...STANDARD_VAT_CODES.filter((c) => c.code !== code), { ...codes.get(code)!, invoiceNote }]);
    const nl = customer('NL', NL_ID);
    for (const note of [null, ' ', 'Eigen tekst']) {
      expect(validateFinalization(base({ codes: withNote('VEUD', note), lines: [line(100, 'VEUD')], buyer: deBuyer }))).toEqual([
        { code: 'vat_note', message: 'Bij btw-code VEUD is de btw verlegd, maar de tekst van die code zegt dat niet. De wet vraagt de woorden "btw verlegd" op de factuur. Zet ze in de tekst van de btw-code, of gebruik een btw-code die ze heeft.' },
      ]);
      expect(errorCodes(base({ codes: withNote('VVERL', note), lines: [line(100, 'VVERL')], buyer: nl }))).toEqual(['vat_note']);
      const credit = { kind: 'invoice' as const, status: 'final' as const, sameContact: true, totalCents: 100, alreadyCreditedCents: 0, invoiced: [{ vatCode: 'VVERL', baseCents: 100 }] };
      // The code of a credit note is fixed (B233), so another code is no advice there.
      expect(validateFinalization(base({ kind: 'credit_note', codes: withNote('VVERL', note), lines: [line(100, 'VVERL')], buyer: nl, credited: credit }))).toEqual([{ code: 'vat_note', message: expect.stringMatching(/Zet ze in de tekst van de btw-code\.$/) }]);
    }
    expect(errorCodes(base({ codes: withNote('VEUD', 'Reverse charge'), lines: [line(100, 'VEUD')], buyer: deBuyer }))).toEqual([]);
    // A code that is not on the invoice does not matter, and other codes need no text.
    expect(errorCodes(base({ codes: withNote('VEUD', null) }))).toEqual([]);
    expect(errorCodes(base({ lines: [line(100, 'V0')] }))).toEqual([]);
    expect(errorCodes(base({ codes: withNote('VVRIJ', null), lines: [line(100, 'VVRIJ')] }))).toEqual([]);
  });

  it('without VAT returns the VAT id of the customer does not matter (B234)', () => {
    expect(validateFinalization(base({ vatPeriod: 'none', lines: [line(100, 'VGEEN')], buyer: customer('DE', NL_ID) }))).toEqual([]);
    expect(errorCodes(base({ vatPeriod: 'none', lines: [line(100, 'VEUD')], buyer: customer('DE', NL_ID) }))).toEqual(['vat_code']);
  });

  it('says that the ICP return carries an id of another member state than the customer is in (B234)', () => {
    const notice = (countryCode: string, vatId: string | null, over: Partial<FinalizationInput> = {}) => icpVatIdNotice(base({ lines: [line(100, 'VEUD')], buyer: customer(countryCode, vatId), ...over }));
    expect(notice('DE', 'FR 12 345678901')).toBe('Het btw-id van de klant begint met FR, maar de klant zit in Duitsland. In de ICP-opgave komt het btw-id FR12345678901. Controleer of dat klopt.');
    expect(notice('DE', 'EL123456789')).toContain('begint met EL, maar');
    expect(notice('DE', 'DE123456789')).toBeNull();
    expect(notice('GR', 'EL123456789')).toBeNull();
    // Monaco counts as France (B244); an id of another member state is still named, with the country of the address.
    expect(notice('MC', 'FR12345678901')).toBeNull();
    expect(notice('MC', 'DE123456789')).toBe('Het btw-id van de klant begint met DE, maar de klant zit in Monaco. In de ICP-opgave komt het btw-id DE123456789. Controleer of dat klopt.');
    // Refused, so there is nothing to confirm.
    for (const [country, id] of [['DE', NL_ID], ['DE', null], ['US', 'FR12345678901'], ['NL', 'FR12345678901']] as const) expect(notice(country, id), `${country} ${id}`).toBeNull();
    expect(notice('DE', 'FR12345678901', { lines: [line(100, 'V21')] })).toBeNull();
    expect(notice('DE', 'FR12345678901', { kind: 'credit_note' })).toBeNull();
    expect(notice('DE', 'FR12345678901', { vatPeriod: 'none' })).toBeNull();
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

  // The buyer has a VAT id and is in another member state, so that only the code itself can be refused.
  const creditNote = (vatCode: string, amountCents: number, over: Partial<NonNullable<FinalizationInput['credited']>>, rest: Partial<FinalizationInput> = {}) =>
    validateFinalization(base({ kind: 'credit_note', buyer: deBuyer, lines: [line(amountCents, vatCode)], credited: { ...credited, number: '2026-0007', ...over }, ...rest }));
  const on = (vatCode: string, baseCents: number) => ({ totalCents: baseCents, invoiced: [{ vatCode, baseCents }] });

  it.each(['VEUD', 'V0', 'VVERL'])('credit note: %s on an invoice with V21 is refused, with what to do (B233)', (vatCode) => {
    expect(creditNote(vatCode, 100, on('V21', 10000))).toEqual([
      { code: 'credited', message: `Op factuur 2026-0007 staat geen btw-code ${vatCode}. Crediteer met dezelfde btw-code als de factuur: V21. Had de factuur zelf de verkeerde btw-code, crediteer hem dan helemaal met dezelfde code en maak een nieuwe factuur.` },
    ]);
  });

  it('credit note: a code that reports without charging has the cap of its invoice, over all credit notes (B233)', () => {
    const before = (baseCents: number) => ({ alreadyCreditedCents: baseCents, creditedBefore: [{ vatCode: 'VEUD', rateBps: 0, baseCents, vatCents: 0 }] });
    expect(creditNote('VEUD', 10000, on('VEUD', 10000))).toEqual([]);
    expect(creditNote('VEUD', 6000, { ...on('VEUD', 10000), ...before(4000) })).toEqual([]);
    // Another code on the invoice leaves room in the total, not for this code.
    const mixed = { totalCents: 15000, invoiced: [{ vatCode: 'VEUD', baseCents: 10000 }, { vatCode: 'VGEEN', baseCents: 5000 }] };
    expect(creditNote('VEUD', 6000, { ...mixed, ...before(4000) })).toEqual([]);
    expect(creditNote('VEUD', 6001, { ...mixed, ...before(4000) })).toEqual([
      { code: 'credited', message: 'Met btw-code VEUD wordt meer gecrediteerd dan er met die code op factuur 2026-0007 staat. Crediteer elk bedrag met de btw-code die het op de factuur heeft.' },
    ]);
  });

  it('credit note with several codes: each code has its own cap (B233)', () => {
    const invoice = { number: '2026-0007', totalCents: 20000, invoiced: [{ vatCode: 'VEUD', baseCents: 10000 }, { vatCode: 'V0', baseCents: 10000 }] };
    const lines = (v0Cents: number) => base({ kind: 'credit_note', buyer: deBuyer, lines: [line(4000, 'VEUD'), line(v0Cents, 'V0')], credited: { ...credited, ...invoice } });
    expect(validateFinalization(lines(10000))).toEqual([]);
    expect(validateFinalization(lines(10001))).toEqual([
      { code: 'credited', message: 'Met btw-code V0 wordt meer gecrediteerd dan er met die code op factuur 2026-0007 staat. Crediteer elk bedrag met de btw-code die het op de factuur heeft.' },
    ]);
  });

  it.each<[string, () => unknown[]]>([
    ['VGEEN on an invoice with V21', () => creditNote('VGEEN', 5000, on('V21', 10000))],
    ['VVRIJ on an invoice with V21', () => creditNote('VVRIJ', 5000, on('V21', 10000))],
    ['any code on an open item without lines', () => creditNote('VEUD', 5000, { totalCents: 10000, invoiced: null })],
    ['without VAT returns, on an invoice that had VAT', () => creditNote('VGEEN', 5000, on('V21', 10000), { vatPeriod: 'none' })],
  ])('credit note, still possible: %s (B233)', (_, errors) => expect(errors()).toEqual([]));
});

describe('VAT date', () => {
  it.each<[string, Partial<FinalizationInput>, string]>([
    ['invoice date by default (B10)', { deliveryDate: '2026-02-01' }, '2026-03-10'],
    ['EU services: delivery date (B6, O6)', { lines: [line(100, 'VEUD')], deliveryDate: '2026-02-01' }, '2026-02-01'],
    ['EU services without delivery date: invoice date', { lines: [line(100, 'VEUD')] }, '2026-03-10'],
    ['credit note: its own date (O4)', { kind: 'credit_note', lines: [line(100, 'VEUD')], deliveryDate: '2026-02-01' }, '2026-03-10'],
  ])('%s', (_, over, expected) => expect(invoiceVatTiming(base(over), vatCalendar([]))).toEqual({ vatDate: expected, late: null, corrects: null }));
});

describe('an invoice that is issued too late (B232)', () => {
  it.each([
    ['2026-01-10', '2026-02-15'],
    ['2026-01-31', '2026-02-15'],
    ['2025-11-30', '2025-12-15'],
    ['2025-12-01', '2026-01-15'],
    ['2024-01-31', '2024-02-15'],
    ['2024-02-29', '2024-03-15'],
    ['2023-02-28', '2023-03-15'],
    ['2024-12-31', '2025-01-15'],
  ])('a supply on %s is invoiced on %s at the latest', (delivery, latest) => expect(latestInvoiceDate(delivery)).toBe(latest));

  const closed: ClosedVatRange[] = [
    { from: '2026-01-01', to: '2026-03-31', reason: 'dicht' },
    { from: '', to: '2025-09-30', reason: 'voor de start' },
  ];
  const timing = (invoiceDate: string, deliveryDate: string | null, over: Partial<FinalizationInput> = {}, ranges: ClosedVatRange[] = []) =>
    invoiceVatTiming(base({ invoiceDate, deliveryDate, ...over }), vatCalendar(ranges));

  it('goes to the earlier quarter while that is open', () => {
    expect(timing('2026-04-02', '2026-01-10')).toEqual({
      vatDate: '2026-02-15',
      late: { deliveryDate: '2026-01-10', latestInvoiceDate: '2026-02-15', invoiceDate: '2026-04-02', belongsIn: { year: 2026, quarter: 1 }, closedReason: null },
      corrects: null,
    });
  });

  it('stays on the invoice date when that quarter was closed elsewhere, and says where it belonged', () => {
    expect(timing('2026-04-02', '2026-01-10', {}, closed)).toEqual({
      vatDate: '2026-04-02',
      late: { deliveryDate: '2026-01-10', latestInvoiceDate: '2026-02-15', invoiceDate: '2026-04-02', belongsIn: { year: 2026, quarter: 1 }, closedReason: 'dicht' },
      corrects: null,
    });
    expect(timing('2026-04-02', '2025-08-31', {}, closed)).toMatchObject({ vatDate: '2026-04-02', late: { belongsIn: { year: 2025, quarter: 3 }, closedReason: 'voor de start' } });
  });

  it('crosses the turn of the year', () => {
    expect(timing('2026-01-20', '2025-11-12')).toMatchObject({ vatDate: '2025-12-15', late: { belongsIn: { year: 2025, quarter: 4 } } });
    expect(timing('2026-04-01', '2025-12-31')).toMatchObject({ vatDate: '2026-01-15', late: { belongsIn: { year: 2026, quarter: 1 } } });
    // The same quarter of another year is another quarter.
    expect(timing('2026-02-20', '2025-01-10')).toMatchObject({ vatDate: '2025-02-15', late: { belongsIn: { year: 2025, quarter: 1 } } });
  });

  it.each<[string, string, string | null, Partial<FinalizationInput>, string]>([
    ['late in the same quarter', '2026-03-20', '2026-01-10', {}, '2026-03-20'],
    ['late, supplied in December and invoiced in the first quarter', '2026-02-20', '2025-12-10', {}, '2026-02-20'],
    ['in time in the next quarter', '2026-04-15', '2026-03-31', {}, '2026-04-15'],
    ['exactly on the 15th', '2026-02-15', '2026-01-10', {}, '2026-02-15'],
    ['no delivery date', '2026-04-02', null, {}, '2026-04-02'],
    ['delivery after the invoice date', '2026-04-02', '2026-05-10', {}, '2026-04-02'],
    ['a credit note', '2026-04-02', '2026-01-10', { kind: 'credit_note' }, '2026-04-02'],
    ['no VAT returns', '2026-04-02', '2026-01-10', { vatPeriod: 'none', lines: [line(100, 'VGEEN')] }, '2026-04-02'],
    ['nothing on it belongs in a VAT return', '2026-04-02', '2026-01-10', { lines: [line(100, 'VVRIJ')] }, '2026-04-02'],
    ['EU services: the delivery date', '2026-04-02', '2026-01-10', { lines: [line(100, 'VEUD')], buyer: deBuyer }, '2026-01-10'],
  ])('unchanged: %s', (_, invoiceDate, deliveryDate, over, vatDate) => {
    expect(timing(invoiceDate, deliveryDate, over)).toEqual({ vatDate, late: null, corrects: null });
    expect(timing(invoiceDate, deliveryDate, over, [{ from: '', to: '2026-03-31', reason: 'dicht' }])).toEqual({ vatDate, late: null, corrects: null });
  });

  it('counts for zero rate and domestic reverse charge too, and for a mixed invoice', () => {
    for (const lines of [[line(100, 'V0')], [line(100, 'VVERL')], [line(100, 'VVRIJ'), line(100, 'V9')]]) expect(timing('2026-04-02', '2026-01-10', { lines }).vatDate).toBe('2026-02-15');
  });

  it('explains what happens before it is final, and what happened after', () => {
    const moved = timing('2026-04-02', '2026-01-10');
    const stays = timing('2026-04-02', '2026-01-10', {}, [{ from: '2026-01-01', to: '2026-03-31', reason: 'de btw van die periode is al afgesloten' }]);
    const start = 'Deze factuur is te laat: bij een levering op 10-01-2026 moest hij uiterlijk op 15-02-2026 zijn verstuurd. ';
    const correction = ' Dat mag als de correctie over het eerste kwartaal van 2026 in totaal hooguit EUR 1.000 is. Is het meer, dan is een suppletie bij de Belastingdienst nodig. Daelder maakt die alleen over een kwartaal waarvan de aangifte in Daelder is afgesloten.';
    expect(vatTimingText(moved, 'draft')).toBe(`${start}De btw komt daarom in het eerste kwartaal van 2026, niet in het tweede kwartaal van 2026.`);
    expect(vatTimingText(moved, 'final')).toBe(`${start}De btw staat daarom in het eerste kwartaal van 2026, niet in het tweede kwartaal van 2026.`);
    expect(vatTimingText(stays, 'draft')).toBe(`${start}De btw hoorde in het eerste kwartaal van 2026, maar de btw van die periode is al afgesloten. Daarom komt de btw in het tweede kwartaal van 2026.${correction}`);
    expect(vatTimingText(stays, 'final')).toBe(`${start}De btw hoorde in het eerste kwartaal van 2026, maar staat in het tweede kwartaal van 2026.${correction}`);
  });

  describe('of a quarter with a return closed in the app (B250)', () => {
    const returned: ClosedVatRange[] = [{ from: '2026-01-01', to: '2026-03-31', reason: 'dicht', isReturn: true }];

    it('makes a late invoice a correction, with a VAT date in the first quarter without a return', () => {
      expect(timing('2026-04-02', '2026-01-10', {}, returned)).toEqual({
        vatDate: '2026-04-02',
        late: { deliveryDate: '2026-01-10', latestInvoiceDate: '2026-02-15', invoiceDate: '2026-04-02', belongsIn: { year: 2026, quarter: 1 }, closedReason: 'dicht' },
        corrects: { year: 2026, quarter: 1 },
      });
      expect(timing('2026-07-02', '2026-01-10', {}, returned)).toMatchObject({ vatDate: '2026-06-30', corrects: { year: 2026, quarter: 1 } });
    });

    it('corrects the quarter of the invoice date when the quarter where the VAT belongs was closed elsewhere', () => {
      const elsewhere: ClosedVatRange[] = [{ from: '2025-01-01', to: '2025-12-31', reason: 'dat boekjaar is geïmporteerd' }, ...returned];
      const late = timing('2026-02-05', '2025-11-10', {}, elsewhere);
      expect(late).toEqual({
        vatDate: '2026-04-01',
        late: { deliveryDate: '2025-11-10', latestInvoiceDate: '2025-12-15', invoiceDate: '2026-02-05', belongsIn: { year: 2025, quarter: 4 }, closedReason: 'dat boekjaar is geïmporteerd' },
        corrects: { year: 2026, quarter: 1 },
      });
      const start = 'Deze factuur is te laat: bij een levering op 10-11-2025 moest hij uiterlijk op 15-12-2025 zijn verstuurd. De btw hoorde in het vierde kwartaal van 2025, maar ';
      const limit = 'Dat mag als de correctie over het vierde kwartaal van 2025 in totaal hooguit EUR 1.000 is. Is het meer, dan is een suppletie bij de Belastingdienst nodig. Daelder maakt die alleen over een kwartaal waarvan de aangifte in Daelder is afgesloten.';
      expect(vatTimingText(late, 'draft')).toBe(
        `${start}dat boekjaar is geïmporteerd. Daarom telt de btw in het eerste kwartaal van 2026. ${limit} De aangifte over het eerste kwartaal van 2026 is al afgesloten, dus definitief maken boekt een correctie op die aangifte. Of die mee kan in de volgende aangifte of dat er een suppletie nodig is, blijkt bij het afsluiten van het kwartaal.`,
      );
      expect(vatTimingText(late, 'final')).toBe(`${start}telt in het eerste kwartaal van 2026. ${limit} De aangifte over het eerste kwartaal van 2026 was al afgesloten, dus de factuur is een correctie op die aangifte.`);
      // Dated in a quarter without a return the VAT stays there, as before.
      expect(timing('2026-04-05', '2025-11-10', {}, elsewhere)).toMatchObject({ vatDate: '2026-04-05', corrects: null });
    });

    it('does the same for an EU service delivered in it, and for an invoice dated in it', () => {
      expect(timing('2026-04-02', '2026-03-10', { lines: [line(100, 'VEUD')], buyer: deBuyer }, returned)).toEqual({ vatDate: '2026-04-02', late: null, corrects: { year: 2026, quarter: 1 } });
      expect(timing('2026-03-20', null, {}, returned)).toEqual({ vatDate: '2026-04-01', late: null, corrects: { year: 2026, quarter: 1 } });
    });

    it('leaves a credit note, exempt lines and an invoice in time alone', () => {
      expect(timing('2026-03-20', null, { kind: 'credit_note' }, returned)).toEqual({ vatDate: '2026-03-20', late: null, corrects: null });
      expect(timing('2026-03-20', null, { lines: [line(100, 'VVRIJ')] }, returned)).toEqual({ vatDate: '2026-03-20', late: null, corrects: null });
      expect(timing('2026-04-02', '2026-03-20', {}, returned)).toEqual({ vatDate: '2026-04-02', late: null, corrects: null });
    });

    it('says so, before and after', () => {
      const start = 'Deze factuur is te laat: bij een levering op 10-01-2026 moest hij uiterlijk op 15-02-2026 zijn verstuurd. ';
      const late = timing('2026-04-02', '2026-01-10', {}, returned);
      expect(vatTimingText(late, 'draft')).toBe(
        `${start}De btw hoort in het eerste kwartaal van 2026, en die aangifte is al afgesloten. Definitief maken boekt daarom een correctie op die aangifte. Of die mee kan in de volgende aangifte of dat er een suppletie nodig is, blijkt bij het afsluiten van het kwartaal.`,
      );
      expect(vatTimingText(late, 'final')).toBe(`${start}De btw hoort in het eerste kwartaal van 2026, maar die aangifte was al afgesloten. De factuur is een correctie op die aangifte.`);
      expect(vatTimingText(timing('2026-03-20', null, {}, returned), 'final')).toBe('De btw van deze factuur hoort in het eerste kwartaal van 2026, maar die aangifte was al afgesloten. De factuur is een correctie op die aangifte.');
      expect(vatTimingText(timing('2026-04-02', null), 'draft')).toBeNull();
    });
  });
});

describe('drafts to make final before a quarter is closed (B240)', () => {
  type Draft = Parameters<typeof draftsWithVatInQuarter>[1][number] & { id: string };
  const Q1 = { year: 2026, quarter: 1 };
  const concept = (invoiceDate: string, deliveryDate: string | null, vatCodes: string[] = ['V21'], kind: Draft['kind'] = 'invoice'): Draft => ({
    id: 'concept',
    kind,
    invoiceDate,
    deliveryDate,
    lines: vatCodes.map((vatCode) => ({ vatCode })),
  });
  const inQuarter = (quarter: { year: number; quarter: number }, draft: Draft, ranges: ClosedVatRange[] = [], vatPeriod: 'quarter' | 'none' = 'quarter') =>
    draftsWithVatInQuarter(quarter, [draft], { codes, vatPeriod, calendar: vatCalendar(ranges) });

  it('names a draft of the next quarter with the last day it could have been issued, and keeps what the caller put on it', () => {
    const draft = concept('2026-04-10', '2026-02-20');
    expect(inQuarter(Q1, draft)).toEqual([{ ...draft, vatDate: '2026-03-15', latestInvoiceDate: '2026-03-15' }]);
    expect(inQuarter({ year: 2026, quarter: 2 }, draft)).toEqual([]);
  });

  it.each<[string, { year: number; quarter: number }, Draft, string]>([
    ['two quarters later', Q1, concept('2026-07-03', '2026-01-10'), '2026-02-15'],
    ['over the turn of the year', { year: 2025, quarter: 4 }, concept('2026-01-20', '2025-11-12'), '2025-12-15'],
    ['the same quarter of the next year', Q1, concept('2027-02-20', '2026-01-10'), '2026-02-15'],
    ['a zero rate and exempt on one invoice', Q1, concept('2026-04-10', '2026-02-20', ['V0', 'VVRIJ']), '2026-03-15'],
    ['EU services follow the delivery date (B6), too late', Q1, concept('2026-04-20', '2026-02-20', ['VEUD']), '2026-02-20'],
    ['EU services follow the delivery date (B6), invoiced in time', Q1, concept('2026-04-10', '2026-03-31', ['VEUD']), '2026-03-31'],
  ])('named: %s', (_, quarter, draft, vatDate) => expect(inQuarter(quarter, draft)).toMatchObject([{ vatDate }]));

  it.each<[string, Draft]>([
    ['the last day lies in the quarter of the invoice date', concept('2026-04-20', '2026-03-10')],
    ['in time', concept('2026-04-10', '2026-03-31')],
    ['late in the quarter itself: that draft is dated in it', concept('2026-03-20', '2026-01-10')],
    ['its VAT belongs in an earlier quarter', concept('2026-04-10', '2025-11-12')],
    ['no delivery date', concept('2026-04-10', null)],
    ['a credit note', concept('2026-04-10', '2026-02-20', ['V21'], 'credit_note')],
    ['only exempt', concept('2026-04-10', '2026-02-20', ['VVRIJ'])],
    ['no lines yet', concept('2026-04-10', '2026-02-20', [])],
    ['codes that cannot be on one invoice, which cannot be made final', concept('2026-04-10', '2026-02-20', ['V21', 'VEUD'])],
  ])('not named: %s', (_, draft) => expect(inQuarter(Q1, draft)).toEqual([]));

  it('names nothing without VAT returns', () => expect(inQuarter(Q1, concept('2026-04-10', '2026-02-20', ['VGEEN']), [], 'none')).toEqual([]));

  it('names nothing when the VAT can no longer go there: it is too late to do something about it', () => {
    const closed: ClosedVatRange[] = [{ from: '2026-01-01', to: '2026-03-31', reason: 'dicht' }];
    for (const code of ['V21', 'VEUD']) expect(inQuarter(Q1, concept('2026-04-10', '2026-02-20', [code]), closed), code).toEqual([]);
    // The books start halfway the quarter: a day before that takes no VAT, a day after it does.
    const start: ClosedVatRange[] = [{ from: '', to: '2026-02-28', reason: 'voor de start' }];
    expect(inQuarter(Q1, concept('2026-04-10', '2026-01-10'), start)).toEqual([]);
    expect(inQuarter(Q1, concept('2026-04-10', '2026-02-20'), start)).toMatchObject([{ vatDate: '2026-03-15' }]);
  });

  it('names nothing for a draft that becomes a correction on an earlier quarter (B250)', () => {
    const returned: ClosedVatRange[] = [{ from: '2026-01-01', to: '2026-03-31', reason: 'dicht', isReturn: true }];
    // Its VAT date is the last day of the second quarter, but it corrects the first.
    expect(inQuarter({ year: 2026, quarter: 2 }, concept('2026-07-10', '2026-01-10'), returned)).toEqual([]);
  });

  it('says what to do, and what happens otherwise', () => {
    const late = inQuarter(Q1, concept('2026-04-10', '2026-02-20'));
    const eu = inQuarter(Q1, concept('2026-04-10', '2026-03-31', ['VEUD']));
    expect(lateDraftsAdvice([])).toBeNull();
    for (const one of [late, eu]) {
      expect(lateDraftsAdvice(one)).toBe('Maak dit concept definitief voordat je dit kwartaal afsluit. Daarna kan het ook nog, maar dan wordt de factuur een correctie op dit kwartaal. Is dat samen meer dan EUR 1.000 aan btw, dan is een suppletie nodig.');
    }
    expect(lateDraftsAdvice([...eu, ...late])).toMatch(/^Maak deze concepten definitief voordat je dit kwartaal afsluit\. Daarna kan het ook nog, maar dan worden de facturen correcties op dit kwartaal\./);
  });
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
