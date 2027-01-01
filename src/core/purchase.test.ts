import { describe, expect, it } from 'vitest';
import { type JournalLineDraft, isBalanced } from './journal';
import { MAX_DOCUMENT_LINE_COUNT, StatedVatError, buildPurchaseEntry } from './postings';
import {
  type ParsedExtraction,
  type PurchaseLineDraft,
  decimalToCents,
  emptyExtraction,
  matchSupplier,
  parseExtraction,
  percentToBps,
  proposePurchase,
  purchaseTotals,
  purchaseVatDate,
  purchaseWarnings,
  rememberedDefaults,
  statedVatText,
  toEuroCents,
} from './purchase';
import { STANDARD_VAT_CODES } from './seed-data';
import { vatCodeMap } from './vat';

const codes = vatCodeMap(STANDARD_VAT_CODES);
const accounts = { creditors: 'CRED', vatPayable: 'BTW_TB', vatReceivable: 'BTW_TV' };
const proposalAccounts = { fallbackExpense: 'KOSTEN', prepayment: 'VOORUIT' };

type Row = [account: string, amount: number, rubric: string | null, component: string | null];
const rows = (lines: JournalLineDraft[]): Row[] => lines.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null, l.vatComponent ?? null]);

/** A valid API answer; tests override parts of it. Invented supplier data, never from fixtures/. */
function apiAnswer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    document_type: 'invoice',
    supplier: { name: 'Voorbeeld Hosting B.V.', vat_id: 'NL000099998B57', kvk_number: '12345678', country_code: 'NL', iban: 'NL91ABNA0417164300' },
    invoice_number: 'F-2026-001',
    invoice_date: '2026-03-02',
    delivery_date: null,
    due_date: '2026-03-16',
    currency: 'EUR',
    total_amount: '121.00',
    amount_due: null,
    vat_lines: [{ rate_percent: '21', base_amount: '100.00', vat_amount: '21.00' }],
    vat_treatment: 'charged',
    supply_type: 'services',
    customer_details_on_document: true,
    description: 'Hosting maart',
    ...overrides,
  };
}

function parsed(overrides: Record<string, unknown> = {}): ParsedExtraction {
  const r = parseExtraction(apiAnswer(overrides));
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function book(lines: readonly PurchaseLineDraft[]): JournalLineDraft[] {
  return buildPurchaseEntry({ kind: 'invoice', lines, codes, accounts });
}

describe('decimal text to cents (API output is never a float)', () => {
  it.each([
    ['0', 0],
    ['121.00', 12100],
    ['1249.95', 124995],
    ['-5.25', -525],
    ['0.5', 50],
    ['99999999.99', 9999999999],
  ])('%s', (text, cents) => expect(decimalToCents(text)).toBe(cents));

  it.each(['1,50', '1.234,56', '1.999', '', ' 12', 'abc', '12.', '.5', '1e3', 'NaN'])('rejects %j', (text) => {
    expect(() => decimalToCents(text)).toThrow();
  });

  it.each([
    ['21', 2100],
    ['21.00', 2100],
    ['9', 900],
    ['5.5', 550],
    ['0', 0],
  ])('percentage %s is %d basis points', (text, bps) => expect(percentToBps(text)).toBe(bps));
});

describe('the Zod schema of the extraction', () => {
  it('accepts a complete answer and converts amounts to cents', () => {
    const r = parseExtraction(apiAnswer());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({ totalCents: 12100, amountDueCents: null, vatLines: [{ rateBps: 2100, baseCents: 10000, vatCents: 2100 }], currency: 'EUR' });
    expect(r.value.supplier.vatId).toBe('NL000099998B57');
  });

  it.each(['currency', 'total_amount', 'vat_lines', 'vat_treatment', 'supplier', 'customer_details_on_document'])('refuses a missing field: %s', (field) => {
    const answer = apiAnswer();
    delete answer[field];
    const r = parseExtraction(answer);
    expect(r.ok).toBe(false);
  });

  it('refuses a missing nested field', () => {
    const r = parseExtraction(apiAnswer({ supplier: { name: 'X', vat_id: null, kvk_number: null, country_code: 'NL' } }));
    expect(r.ok).toBe(false);
  });

  it('refuses extra fields, top level and nested', () => {
    expect(parseExtraction(apiAnswer({ confidence: 0.9 })).ok).toBe(false);
    expect(parseExtraction(apiAnswer({ vat_lines: [{ rate_percent: '21', base_amount: '100.00', vat_amount: '21.00', note: 'x' }] })).ok).toBe(false);
  });

  it('refuses amounts as numbers or in Dutch notation, unknown enums and invalid dates', () => {
    expect(parseExtraction(apiAnswer({ total_amount: 121 })).ok).toBe(false);
    expect(parseExtraction(apiAnswer({ total_amount: '121,00' })).ok).toBe(false);
    expect(parseExtraction(apiAnswer({ vat_treatment: 'maybe' })).ok).toBe(false);
    expect(parseExtraction(apiAnswer({ invoice_date: '2026-02-30' })).ok).toBe(false);
    expect(parseExtraction(apiAnswer({ currency: 'euro' })).ok).toBe(false);
  });

  it('a refused answer is a failure with a message, never a partial value', () => {
    const r = parseExtraction({ ...apiAnswer(), total_amount: 'veel' });
    expect(r).toEqual({ ok: false, error: expect.stringContaining('total_amount') });
    expect('value' in r).toBe(false);
  });

  it('refuses non-objects', () => {
    expect(parseExtraction(null).ok).toBe(false);
    expect(parseExtraction('{"a":1}').ok).toBe(false);
  });
});

describe('proposal: VAT code per treatment and the journal entry it books (PLAN.md 7)', () => {
  const propose = (overrides: Record<string, unknown>, remembered: Parameters<typeof proposePurchase>[0]['remembered'] = null) =>
    proposePurchase({ extraction: parsed(overrides), remembered, codes, accounts: proposalAccounts });

  it('21%: D cost 100, D VAT receivable 21 (5b), C creditors 121', () => {
    const p = propose({});
    expect(p.lines).toEqual([{ description: 'Hosting maart', accountId: 'KOSTEN', vatCode: 'I21', amountCents: 10000, vatCents: 2100 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 10000, null, null],
      ['BTW_TV', 2100, '5b', 'vat'],
      ['CRED', -12100, null, null],
    ]);
    expect(p.warnings).toEqual([]);
  });

  it('two rates on one receipt: one line per rate, VAT as stated', () => {
    const p = propose({
      document_type: 'receipt',
      total_amount: '34.55',
      vat_lines: [
        { rate_percent: '21', base_amount: '10.00', vat_amount: '2.10' },
        { rate_percent: '9', base_amount: '20.60', vat_amount: '1.85' },
      ],
    });
    expect(p.lines.map((l) => [l.vatCode, l.amountCents, l.vatCents])).toEqual([
      ['I21', 1000, 210],
      ['I9', 2060, 185],
    ]);
    const entry = book(p.lines);
    expect(rows(entry)).toEqual([
      ['KOSTEN', 1000, null, null],
      ['KOSTEN', 2060, null, null],
      ['BTW_TV', 210, '5b', 'vat'],
      ['BTW_TV', 185, '5b', 'vat'],
      ['CRED', -3455, null, null],
    ]);
    expect(isBalanced(entry)).toBe(true);
  });

  it('EU service, reverse charged: 4b base and VAT, 5b deduction', () => {
    const p = propose({
      supplier: { name: 'Beispiel GmbH', vat_id: 'DE123456789', kvk_number: null, country_code: 'DE', iban: null },
      total_amount: '100.00',
      vat_lines: [{ rate_percent: '0', base_amount: '100.00', vat_amount: '0.00' }],
      vat_treatment: 'reverse_charge',
      supply_type: 'services',
    });
    expect(p.lines).toMatchObject([{ vatCode: 'IEUD', amountCents: 10000 }]);
    expect(p.lines[0]!.vatCents).toBeUndefined();
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 10000, '4b', 'base'],
      ['BTW_TV', 2100, '5b', 'vat'],
      ['BTW_TB', -2100, '4b', 'vat'],
      ['CRED', -10000, null, null],
    ]);
  });

  it('EU goods (intracommunautaire levering, 0% on the invoice): IEUG', () => {
    const p = propose({
      supplier: { name: 'Exemple SARL', vat_id: 'FR12345678901', kvk_number: null, country_code: 'FR', iban: null },
      total_amount: '1249.95',
      vat_lines: [{ rate_percent: '0', base_amount: '1249.95', vat_amount: '0.00' }],
      vat_treatment: 'intra_community',
      supply_type: 'goods',
    });
    expect(p.lines).toMatchObject([{ vatCode: 'IEUG', amountCents: 124995 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 124995, '4b', 'base'],
      ['BTW_TV', 26249, '5b', 'vat'],
      ['BTW_TB', -26249, '4b', 'vat'],
      ['CRED', -124995, null, null],
    ]);
  });

  it('service from outside the EU: IBEUD, rubric 4a', () => {
    const p = propose({
      supplier: { name: 'Example Inc.', vat_id: null, kvk_number: null, country_code: 'US', iban: null },
      total_amount: '50.00',
      vat_lines: [],
      vat_treatment: 'none',
      supply_type: 'services',
    });
    expect(p.lines).toMatchObject([{ vatCode: 'IBEUD', amountCents: 5000 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 5000, '4a', 'base'],
      ['BTW_TV', 1050, '5b', 'vat'],
      ['BTW_TB', -1050, '4a', 'vat'],
      ['CRED', -5000, null, null],
    ]);
  });

  it.each([
    ['service', 'services', 'none', 'IEUD'],
    ['service, reverse charged', 'services', 'reverse_charge', 'IEUD'],
    ['goods', 'goods', 'intra_community', 'IEUG'],
  ])('Monaco counts as France (B244), %s: rubric 4b', (_, supplyType, treatment, vatCode) => {
    const p = propose({
      supplier: { name: 'Exemple SAM', vat_id: 'FR12345678901', kvk_number: null, country_code: 'MC', iban: null },
      total_amount: '50.00',
      vat_lines: [],
      vat_treatment: treatment,
      supply_type: supplyType,
    });
    expect(p.lines).toMatchObject([{ vatCode, amountCents: 5000 }]);
    expect(p.warnings).toEqual([]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 5000, '4b', 'base'],
      ['BTW_TV', 1050, '5b', 'vat'],
      ['BTW_TB', -1050, '4b', 'vat'],
      ['CRED', -5000, null, null],
    ]);
  });

  it('no VAT (Dutch supplier, exempt or no VAT): gross on costs, no rubric', () => {
    const p = propose({ total_amount: '35.00', vat_lines: [], vat_treatment: 'none' });
    expect(p.lines).toMatchObject([{ vatCode: 'IGEEN', amountCents: 3500 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 3500, null, null],
      ['CRED', -3500, null, null],
    ]);
  });

  it('foreign VAT is not deductible: gross on costs with IGEEN (B19)', () => {
    const p = propose({
      supplier: { name: 'Exemple SA', vat_id: 'BE0123456789', kvk_number: null, country_code: 'BE', iban: null },
      total_amount: '121.00',
      vat_lines: [{ rate_percent: '21', base_amount: '100.00', vat_amount: '21.00' }],
      vat_treatment: 'foreign_vat',
    });
    expect(p.lines).toEqual([{ description: 'Hosting maart', accountId: 'KOSTEN', vatCode: 'IGEEN', amountCents: 12100 }]);
    expect(p.warnings.map((w) => w.code)).toContain('foreign_vat');
  });

  it('invoice with a settled prepayment: the prepayment is credited, creditors get the amount due', () => {
    const p = propose({
      total_amount: '36.91',
      amount_due: '31.66',
      vat_lines: [{ rate_percent: '21', base_amount: '30.50', vat_amount: '6.41' }],
    });
    expect(p.lines).toEqual([
      { description: 'Hosting maart', accountId: 'KOSTEN', vatCode: 'I21', amountCents: 3050, vatCents: 641 },
      { description: 'Verrekende vooruitbetaling', accountId: 'VOORUIT', vatCode: 'IGEEN', amountCents: -525 },
    ]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 3050, null, null],
      ['VOORUIT', -525, null, null],
      ['BTW_TV', 641, '5b', 'vat'],
      ['CRED', -3166, null, null],
    ]);
    expect(p.warnings.map((w) => w.code)).toEqual(['prepayment_settled']);
    expect(purchaseTotals(p.lines, codes)).toEqual({ subtotalCents: 2525, vatCents: 641, totalCents: 3166 });
  });

  it('a credit note gets negative lines and debits creditors', () => {
    const p = propose({ document_type: 'credit_note', total_amount: '121.00' });
    expect(p.lines).toMatchObject([{ vatCode: 'I21', amountCents: -10000, vatCents: -2100 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', -10000, null, null],
      ['BTW_TV', -2100, '5b', 'vat'],
      ['CRED', 12100, null, null],
    ]);
  });

  it('warns when the stated amounts do not add up to the total', () => {
    const p = propose({ total_amount: '125.00' });
    expect(p.warnings).toContainEqual({ code: 'totals_mismatch', message: expect.stringContaining('EUR 4,00') });
  });

  it.each([
    ['VAT rounded per line by the supplier: 4 x 12.50, 4 x 2.63', '60.52', '50.00', '10.52', 'EUR 0,02'],
    ['misread VAT', '65.00', '50.00', '15.00', 'EUR 4,50'],
  ])('VAT outside the rounding margin gives a warning, not an error: %s', (_, total, base, vat, difference) => {
    const p = propose({ total_amount: total, vat_lines: [{ rate_percent: '21', base_amount: base, vat_amount: vat }] });
    expect(p.lines).toMatchObject([{ vatCode: 'I21', amountCents: decimalToCents(base), vatCents: decimalToCents(vat) }]);
    expect(p.warnings).toEqual([{ code: 'totals_mismatch', message: expect.stringContaining('Controleer de btw') }]);
    expect(p.warnings[0]!.message).toContain(`een verschil van ${difference}.`);
    // The reader gives totals per rate, so a line stands for one line of the document until the user says otherwise.
    expect(p.lines[0]!.documentLineCount).toBeUndefined();
    expect(() => book(p.lines)).toThrow(StatedVatError);
  });

  it('a line that stands for four lines of the document takes VAT rounded per line, but not a misread amount (B243)', () => {
    const lines = (vatCents: number, documentLineCount?: number) => [{ accountId: 'KOSTEN', vatCode: 'I21', amountCents: 5000, vatCents, ...(documentLineCount ? { documentLineCount } : {}) }];
    expect(rows(book(lines(1052, 4)))).toEqual([
      ['KOSTEN', 5000, null, null],
      ['BTW_TV', 1052, '5b', 'vat'],
      ['CRED', -6052, null, null],
    ]);
    expect(purchaseTotals(lines(1052, 4), codes)).toEqual({ subtotalCents: 5000, vatCents: 1052, totalCents: 6052 });
    expect(rows(book(lines(1052, 3)))).toContainEqual(['BTW_TV', 1052, '5b', 'vat']);
    for (const count of [1, 2]) expect(() => book(lines(1052, count)), String(count)).toThrow(StatedVatError);
    // EUR 15,00 where EUR 10,50 is right: no count explains that.
    for (const count of [4, 450, MAX_DOCUMENT_LINE_COUNT]) expect(() => book(lines(1500, count)), String(count)).toThrow(StatedVatError);
  });

  it('says what the difference is, and to count the lines only when rounding can explain it (B243)', () => {
    const message = (vatCents: number, others = 0) => {
      const line = { accountId: 'KOSTEN', vatCode: 'I21', amountCents: 5000 };
      try {
        purchaseTotals([{ ...line, vatCents }, ...Array.from({ length: others }, () => ({ ...line, vatCents: 1050 }))], codes);
      } catch (e) {
        return statedVatText(e as StatedVatError);
      }
    };
    expect(message(1052)).toBe(
      'Het btw-bedrag wijkt meer af dan een afrondingsverschil. Bij btw-code I21 staat EUR 10,52 op het stuk en is EUR 10,50 berekend: een verschil van EUR 0,02. Controleer de btw. Rondt de leverancier de btw per regel af, vul dan in hoeveel regels van het stuk bij dit tarief horen.',
    );
    // What 500 lines can explain at 21%, for every line of the code.
    expect(message(1050 + 303)).toContain('per regel');
    expect(message(1050 + 304)).not.toContain('per regel');
    expect(message(1500)).toMatch(/verschil van EUR 4,50\. Controleer de btw\.$/);
    expect(message(1050 + 606, 1)).toContain('per regel');
    expect(message(1050 + 607, 1)).not.toContain('per regel');
  });

  it('an unknown rate under "charged" falls back to IGEEN with a warning', () => {
    const p = propose({ vat_lines: [{ rate_percent: '19', base_amount: '100.00', vat_amount: '19.00' }], total_amount: '119.00' });
    expect(p.lines).toMatchObject([{ vatCode: 'IGEEN', amountCents: 11900 }]);
    expect(p.warnings.map((w) => w.code)).toContain('unknown_rate');
  });

  it('an empty extraction gives one empty line on the fallback account', () => {
    const p = proposePurchase({ extraction: emptyExtraction(), remembered: null, codes, accounts: proposalAccounts });
    expect(p.lines).toEqual([{ description: '', accountId: 'KOSTEN', vatCode: 'I21', amountCents: 0 }]);
  });
});

describe('the remembered category per supplier', () => {
  it('the second receipt of a supplier gets the remembered account', () => {
    const p = proposePurchase({ extraction: parsed({}), remembered: { accountId: 'SOFTWARE', vatCode: 'I21' }, codes, accounts: proposalAccounts });
    expect(p.lines[0]).toMatchObject({ accountId: 'SOFTWARE', vatCode: 'I21' });
  });

  it('a remembered account without deduction wins over the rate on the receipt (horeca, B20)', () => {
    const p = proposePurchase({
      extraction: parsed({ document_type: 'receipt', total_amount: '10.90', vat_lines: [{ rate_percent: '9', base_amount: '10.00', vat_amount: '0.90' }] }),
      remembered: { accountId: 'ETEN', vatCode: 'IGEEN', accountVatCode: 'IGEEN' },
      codes,
      accounts: proposalAccounts,
    });
    expect(p.lines).toEqual([{ description: 'Hosting maart', accountId: 'ETEN', vatCode: 'IGEEN', amountCents: 1090 }]);
  });

  it('a supplier once booked without VAT does not lose the deduction on a later invoice with VAT', () => {
    const p = proposePurchase({ extraction: parsed({}), remembered: { accountId: 'HOSTING', vatCode: 'IGEEN', accountVatCode: 'I21' }, codes, accounts: proposalAccounts });
    expect(p.lines).toMatchObject([{ accountId: 'HOSTING', vatCode: 'I21', amountCents: 10000, vatCents: 2100 }]);
  });

  it('a remembered reverse charge code decides between EU goods and EU services', () => {
    const p = proposePurchase({
      extraction: parsed({ supplier: { name: 'B', vat_id: 'DE1', kvk_number: null, country_code: 'DE', iban: null }, vat_treatment: 'reverse_charge', supply_type: 'unknown', vat_lines: [], total_amount: '10.00' }),
      remembered: { accountId: 'SOFTWARE', vatCode: 'IEUG' },
      codes,
      accounts: proposalAccounts,
    });
    expect(p.lines[0]).toMatchObject({ vatCode: 'IEUG' });
  });

  it('a remembered charged code does not override the rate on the document', () => {
    const p = proposePurchase({
      extraction: parsed({ vat_lines: [{ rate_percent: '9', base_amount: '100.00', vat_amount: '9.00' }], total_amount: '109.00' }),
      remembered: { accountId: 'BOEKEN', vatCode: 'I21' },
      codes,
      accounts: proposalAccounts,
    });
    expect(p.lines[0]).toMatchObject({ accountId: 'BOEKEN', vatCode: 'I9' });
  });

  it('remembers the account and code of the largest category line', () => {
    expect(
      rememberedDefaults([
        { accountId: 'A', vatCode: 'I21', amountCents: 500, isCategory: true },
        { accountId: 'B', vatCode: 'I9', amountCents: -2000, isCategory: true },
        { accountId: 'VOORUIT', vatCode: 'IGEEN', amountCents: -9000, isCategory: false },
      ]),
    ).toEqual({ accountId: 'B', vatCode: 'I9' });
    expect(rememberedDefaults([{ accountId: 'VOORUIT', vatCode: 'IGEEN', amountCents: -9000, isCategory: false }])).toBeNull();
  });
});

describe('simplified invoice over EUR 100 (B18)', () => {
  it('warns for a receipt above EUR 100 incl. VAT without customer details, and only then', () => {
    expect(purchaseWarnings({ totalCents: 12535, customerDetailsOnDocument: false }).map((w) => w.code)).toEqual(['simplified_invoice_over_limit']);
    expect(purchaseWarnings({ totalCents: 10000, customerDetailsOnDocument: false })).toEqual([]);
    expect(purchaseWarnings({ totalCents: 12535, customerDetailsOnDocument: true })).toEqual([]);
    expect(purchaseWarnings({ totalCents: -12535, customerDetailsOnDocument: false }).map((w) => w.code)).toEqual(['simplified_invoice_over_limit']);
    expect(purchaseWarnings({ totalCents: 12535, customerDetailsOnDocument: null })).toEqual([]);
  });

  it('is part of the proposal', () => {
    const p = proposePurchase({
      extraction: parsed({ document_type: 'receipt', customer_details_on_document: false, total_amount: '125.35', vat_lines: [{ rate_percent: '9', base_amount: '115.00', vat_amount: '10.35' }] }),
      remembered: null,
      codes,
      accounts: proposalAccounts,
    });
    expect(p.warnings.map((w) => w.code)).toEqual(['simplified_invoice_over_limit']);
  });
});

describe('foreign currency', () => {
  it('converts with the ECB quote (foreign units per euro, times 10^6), half away from zero', () => {
    expect(toEuroCents(10850, 1_085_000)).toBe(10000);
    expect(toEuroCents(10000, 1_085_000)).toBe(9217);
    expect(toEuroCents(-10000, 1_085_000)).toBe(-9217);
    expect(toEuroCents(1, 2_000_000)).toBe(1);
    expect(() => toEuroCents(100, 0)).toThrow();
  });

  it('a USD invoice of a non-EU service: proposal in USD, booked in euro after conversion', () => {
    const p = proposePurchase({
      extraction: parsed({ supplier: { name: 'Example Inc.', vat_id: null, kvk_number: null, country_code: 'US', iban: null }, currency: 'USD', total_amount: '108.50', vat_lines: [], vat_treatment: 'none' }),
      remembered: null,
      codes,
      accounts: proposalAccounts,
    });
    expect(p.currency).toBe('USD');
    expect(p.lines).toMatchObject([{ vatCode: 'IBEUD', amountCents: 10850 }]);
    expect(p.warnings.map((w) => w.code)).toContain('foreign_currency');
    const euro = p.lines.map((l) => ({ ...l, amountCents: toEuroCents(l.amountCents, 1_085_000) }));
    expect(rows(book(euro))).toEqual([
      ['KOSTEN', 10000, '4a', 'base'],
      ['BTW_TV', 2100, '5b', 'vat'],
      ['BTW_TB', -2100, '4a', 'vat'],
      ['CRED', -10000, null, null],
    ]);
  });
});

describe('VAT date of a purchase document', () => {
  it('services from outside the EU too, also with the code of an older administration (B166)', () => {
    const old = new Map([...codes, ['IBEUD', { ...codes.get('IBEUD')!, periodBasis: 'invoice_date' as const }]]);
    const date = (vatCodes: string[], creditNote = false) => purchaseVatDate({ invoiceDate: '2026-04-02', deliveryDate: '2026-03-31', vatCodes, codes: old, creditNote });
    expect(date(['IBEUD'])).toBe('2026-03-31');
    expect(date(['IVERL'])).toBe('2026-04-02');
    // A line without VAT belongs to no VAT period.
    expect([date(['IBEUD', 'IGEEN']), date(['IGEEN'])]).toEqual(['2026-03-31', '2026-04-02']);
    // A credit note counts in the period it was issued in (B167).
    expect(date(['IBEUD'], true)).toBe('2026-04-02');
  });

  it('EU services use the delivery date (B166), others the invoice date', () => {
    expect(purchaseVatDate({ invoiceDate: '2026-04-02', deliveryDate: '2026-03-31', vatCodes: ['IEUD'], codes })).toBe('2026-03-31');
    expect(purchaseVatDate({ invoiceDate: '2026-04-02', deliveryDate: '2026-03-31', vatCodes: ['I21'], codes })).toBe('2026-04-02');
    expect(purchaseVatDate({ invoiceDate: '2026-04-02', deliveryDate: null, vatCodes: ['IEUD'], codes })).toBe('2026-04-02');
    expect(() => purchaseVatDate({ invoiceDate: '2026-04-02', deliveryDate: '2026-03-31', vatCodes: ['IEUD', 'I21'], codes })).toThrow();
  });
});

describe('matching the supplier to a contact', () => {
  const contacts = [
    { id: 'c1', companyName: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57', kvkNumber: null },
    { id: 'c2', companyName: 'Boekhandel De Letter', vatId: null, kvkNumber: '87654321' },
    { id: 'c3', companyName: 'Exemple SARL', vatId: null, kvkNumber: null },
  ];
  const supplier = (s: Partial<ParsedExtraction['supplier']>): ParsedExtraction['supplier'] => ({ name: null, vatId: null, kvkNumber: null, countryCode: null, iban: null, ...s });

  it('on VAT id, ignoring spaces, dots and case', () => {
    expect(matchSupplier(supplier({ vatId: 'nl 0000.99998.b57', name: 'Iets anders' }), contacts)).toEqual({ contactId: 'c1', matchedOn: 'vat_id' });
  });
  it('on KVK number', () => {
    expect(matchSupplier(supplier({ kvkNumber: '8765 4321' }), contacts)).toEqual({ contactId: 'c2', matchedOn: 'kvk_number' });
  });
  it('on name without legal form and punctuation', () => {
    expect(matchSupplier(supplier({ name: 'EXEMPLE S.A.R.L.' }), contacts)).toEqual({ contactId: 'c3', matchedOn: 'name' });
    expect(matchSupplier(supplier({ name: 'voorbeeld hosting bv' }), contacts)).toEqual({ contactId: 'c1', matchedOn: 'name' });
  });
  it('null without a match', () => {
    expect(matchSupplier(supplier({ name: 'Onbekend' }), contacts)).toBeNull();
    expect(matchSupplier(supplier({}), contacts)).toBeNull();
  });
});
