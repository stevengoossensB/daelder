import { describe, expect, it } from 'vitest';
import { type JournalLineDraft, isBalanced } from '../journal';
import { buildSignedPurchaseEntry } from '../postings';
import {
  type ParsedExtraction,
  type PurchaseLineDraft,
  emptyExtraction,
  matchSupplier,
  parseExtraction,
  proposePurchase,
  purchaseTotals,
  purchaseVatDate,
  purchaseWarnings,
  rememberedDefaults,
  toEuroCents,
} from '../purchase';
import { BELGIAN_VAT_CODES } from './seed-data';
import { vatCodeMap } from '../vat';

const codes = vatCodeMap(BELGIAN_VAT_CODES);
const accounts = { creditors: 'CRED', vatPayable: 'BTW_TB', vatReceivable: 'BTW_TV' };
const proposalAccounts = { fallbackExpense: 'KOSTEN', prepayment: 'VOORUIT' };

type Row = [account: string, amount: number, rubric: string | null, component: string | null];
const rows = (lines: JournalLineDraft[]): Row[] => lines.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null, l.vatComponent ?? null]);

/** A valid API answer; tests override parts of it. Invented supplier data, never from fixtures/. */
function apiAnswer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    document_type: 'invoice',
    supplier: { name: 'Voorbeeld Hosting BV', vat_id: 'BE0999999922', enterprise_number: '0999999922', country_code: 'BE', iban: 'BE68539007547034' },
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
  const r = parseExtraction(apiAnswer(overrides), 'BE');
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function book(lines: readonly PurchaseLineDraft[]): JournalLineDraft[] {
  return buildSignedPurchaseEntry({ lines, codes, accounts });
}

describe('the Zod schema of the extraction', () => {
  it('accepts a complete answer and converts amounts to cents', () => {
    const r = parseExtraction(apiAnswer(), 'BE');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({ totalCents: 12100, amountDueCents: null, vatLines: [{ rateBps: 2100, baseCents: 10000, vatCents: 2100 }], currency: 'EUR' });
    expect(r.value.supplier.vatId).toBe('BE0999999922');
  });

  it.each(['currency', 'total_amount', 'vat_lines', 'vat_treatment', 'supplier', 'customer_details_on_document'])('refuses a missing field: %s', (field) => {
    const answer = apiAnswer();
    delete answer[field];
    const r = parseExtraction(answer, 'BE');
    expect(r.ok).toBe(false);
  });

  it('refuses a missing nested field', () => {
    const r = parseExtraction(apiAnswer({ supplier: { name: 'X', vat_id: null, enterprise_number: null, country_code: 'NL' } }), 'BE');
    expect(r.ok).toBe(false);
  });

  it('refuses extra fields, top level and nested', () => {
    expect(parseExtraction(apiAnswer({ confidence: 0.9 }), 'BE').ok).toBe(false);
    expect(parseExtraction(apiAnswer({ vat_lines: [{ rate_percent: '21', base_amount: '100.00', vat_amount: '21.00', note: 'x' }] }), 'BE').ok).toBe(false);
  });

  it('refuses amounts as numbers or in Dutch notation, unknown enums and invalid dates', () => {
    expect(parseExtraction(apiAnswer({ total_amount: 121 }), 'BE').ok).toBe(false);
    expect(parseExtraction(apiAnswer({ total_amount: '121,00' }), 'BE').ok).toBe(false);
    expect(parseExtraction(apiAnswer({ vat_treatment: 'maybe' }), 'BE').ok).toBe(false);
    expect(parseExtraction(apiAnswer({ invoice_date: '2026-02-30' }), 'BE').ok).toBe(false);
    expect(parseExtraction(apiAnswer({ currency: 'euro' }), 'BE').ok).toBe(false);
  });

  it('a refused answer is a failure with a message, never a partial value', () => {
    const r = parseExtraction({ ...apiAnswer(), total_amount: 'veel' }, 'BE');
    expect(r).toEqual({ ok: false, error: expect.stringContaining('total_amount') });
    expect('value' in r).toBe(false);
  });

  it('refuses non-objects', () => {
    expect(parseExtraction(null, 'BE').ok).toBe(false);
    expect(parseExtraction('{"a":1}', 'BE').ok).toBe(false);
  });
});

describe('proposal: VAT code per treatment and the journal entry it books (PLAN.md 7)', () => {
  const propose = (overrides: Record<string, unknown>, remembered: Parameters<typeof proposePurchase>[0]['remembered'] = null) =>
    proposePurchase({ extraction: parsed(overrides), remembered, codes, accounts: proposalAccounts, country: 'BE' });

  it('21%: D cost 100, D VAT receivable 21 (59), C creditors 121', () => {
    const p = propose({});
    expect(p.lines).toEqual([{ description: 'Hosting maart', accountId: 'KOSTEN', vatCode: 'I21', amountCents: 10000, vatCents: 2100 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 10000, 'IN', 'base'],
      ['BTW_TV', 2100, '59', 'vat'],
      ['CRED', -12100, null, null],
    ]);
    expect(p.warnings).toEqual([]);
  });

  it('two rates on one receipt: one line per rate, VAT as stated', () => {
    const p = propose({
      document_type: 'receipt',
      total_amount: '33.94',
      vat_lines: [
        { rate_percent: '21', base_amount: '10.00', vat_amount: '2.10' },
        { rate_percent: '6', base_amount: '20.60', vat_amount: '1.24' },
      ],
    });
    expect(p.lines.map((l) => [l.vatCode, l.amountCents, l.vatCents])).toEqual([
      ['I21', 1000, 210],
      ['I6', 2060, 124],
    ]);
    const entry = book(p.lines);
    expect(rows(entry)).toEqual([
      ['KOSTEN', 1000, 'IN', 'base'],
      ['KOSTEN', 2060, 'IN', 'base'],
      ['BTW_TV', 210, '59', 'vat'],
      ['BTW_TV', 124, '59', 'vat'],
      ['CRED', -3394, null, null],
    ]);
    expect(isBalanced(entry)).toBe(true);
  });

  it('EU service, reverse charged: 4b base and VAT, 5b deduction', () => {
    const p = propose({
      supplier: { name: 'Beispiel GmbH', vat_id: 'DE123456789', enterprise_number: null, country_code: 'DE', iban: null },
      total_amount: '100.00',
      vat_lines: [{ rate_percent: '0', base_amount: '100.00', vat_amount: '0.00' }],
      vat_treatment: 'reverse_charge',
      supply_type: 'services',
    });
    expect(p.lines).toMatchObject([{ vatCode: 'IEUD', amountCents: 10000 }]);
    expect(p.lines[0]!.vatCents).toBeUndefined();
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 10000, '88', 'base'],
      ['BTW_TV', 2100, '59', 'vat'],
      ['BTW_TB', -2100, '55', 'vat'],
      ['CRED', -10000, null, null],
    ]);
  });

  it('EU goods (intracommunautaire levering, 0% on the invoice): IEUG', () => {
    const p = propose({
      supplier: { name: 'Exemple SARL', vat_id: 'FR12345678901', enterprise_number: null, country_code: 'FR', iban: null },
      total_amount: '1249.95',
      vat_lines: [{ rate_percent: '0', base_amount: '1249.95', vat_amount: '0.00' }],
      vat_treatment: 'intra_community',
      supply_type: 'goods',
    });
    expect(p.lines).toMatchObject([{ vatCode: 'IEUG', amountCents: 124995 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 124995, '86', 'base'],
      ['BTW_TV', 26249, '59', 'vat'],
      ['BTW_TB', -26249, '55', 'vat'],
      ['CRED', -124995, null, null],
    ]);
  });

  it('service from outside the EU: IBEUD, rubric 4a', () => {
    const p = propose({
      supplier: { name: 'Example Inc.', vat_id: null, enterprise_number: null, country_code: 'US', iban: null },
      total_amount: '50.00',
      vat_lines: [],
      vat_treatment: 'none',
      supply_type: 'services',
    });
    expect(p.lines).toMatchObject([{ vatCode: 'IBEUD', amountCents: 5000 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 5000, '87', 'base'],
      ['BTW_TV', 1050, '59', 'vat'],
      ['BTW_TB', -1050, '56', 'vat'],
      ['CRED', -5000, null, null],
    ]);
  });

  it('no VAT (Belgian supplier, exempt or no VAT): gross on costs, no rubric', () => {
    const p = propose({ total_amount: '35.00', vat_lines: [], vat_treatment: 'none' });
    expect(p.lines).toMatchObject([{ vatCode: 'IGEEN', amountCents: 3500 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', 3500, null, null],
      ['CRED', -3500, null, null],
    ]);
  });

  it('foreign VAT is not deductible: gross on costs with IGEEN (B19)', () => {
    const p = propose({
      supplier: { name: 'Exemple SA', vat_id: 'FR12345678901', enterprise_number: null, country_code: 'FR', iban: null },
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
      ['KOSTEN', 3050, 'IN', 'base'],
      ['VOORUIT', -525, null, null],
      ['BTW_TV', 641, '59', 'vat'],
      ['CRED', -3166, null, null],
    ]);
    expect(p.warnings.map((w) => w.code)).toEqual(['prepayment_settled']);
    expect(purchaseTotals(p.lines, codes)).toEqual({ subtotalCents: 2525, vatCents: 641, totalCents: 3166 });
  });

  it('a credit note gets negative lines and debits creditors', () => {
    const p = propose({ document_type: 'credit_note', total_amount: '121.00' });
    expect(p.lines).toMatchObject([{ vatCode: 'I21', amountCents: -10000, vatCents: -2100 }]);
    expect(rows(book(p.lines))).toEqual([
      ['KOSTEN', -10000, 'INC', 'base'],
      ['BTW_TV', -2100, '63', 'vat'],
      ['CRED', 12100, null, null],
    ]);
  });

  it('warns when the stated amounts do not add up to the total', () => {
    const p = propose({ total_amount: '125.00' });
    expect(p.warnings).toContainEqual({ code: 'totals_mismatch', message: expect.stringContaining('EUR 4,00') });
  });

  it('an unknown rate under "charged" falls back to IGEEN with a warning', () => {
    const p = propose({ vat_lines: [{ rate_percent: '19', base_amount: '100.00', vat_amount: '19.00' }], total_amount: '119.00' });
    expect(p.lines).toMatchObject([{ vatCode: 'IGEEN', amountCents: 11900 }]);
    expect(p.warnings.map((w) => w.code)).toContain('unknown_rate');
  });

  it('an empty extraction gives one empty line on the fallback account', () => {
    const p = proposePurchase({ extraction: emptyExtraction(), remembered: null, codes, accounts: proposalAccounts, country: 'BE' });
    expect(p.lines).toEqual([{ description: '', accountId: 'KOSTEN', vatCode: 'I21', amountCents: 0 }]);
  });
});

describe('the remembered category per supplier', () => {
  it('the second receipt of a supplier gets the remembered account', () => {
    const p = proposePurchase({ extraction: parsed({}), remembered: { accountId: 'SOFTWARE', vatCode: 'I21' }, codes, accounts: proposalAccounts, country: 'BE' });
    expect(p.lines[0]).toMatchObject({ accountId: 'SOFTWARE', vatCode: 'I21' });
  });

  it('a remembered account without deduction wins over the rate on the receipt (horeca, B20)', () => {
    const p = proposePurchase({
      extraction: parsed({ document_type: 'receipt', total_amount: '10.60', vat_lines: [{ rate_percent: '6', base_amount: '10.00', vat_amount: '0.60' }] }),
      remembered: { accountId: 'ETEN', vatCode: 'IGEEN', accountVatCode: 'IGEEN' },
      codes,
      accounts: proposalAccounts,
      country: 'BE',
    });
    expect(p.lines).toEqual([{ description: 'Hosting maart', accountId: 'ETEN', vatCode: 'IGEEN', amountCents: 1060 }]);
  });

  it('a remembered car account limits the deduction to half; the rest is a cost (BE4)', () => {
    const p = proposePurchase({ extraction: parsed({}), remembered: { accountId: 'AUTO', vatCode: 'I21A50', accountVatCode: 'I21A50' }, codes, accounts: proposalAccounts, country: 'BE' });
    expect(p.lines).toMatchObject([{ accountId: 'AUTO', vatCode: 'I21A50', amountCents: 10000, vatCents: 2100 }]);
    const entry = book(p.lines);
    expect(isBalanced(entry)).toBe(true);
    expect(entry.filter((l) => l.accountId === 'BTW_TV').map((l) => l.amountCents)).toEqual([1050]);
    expect(entry.filter((l) => l.accountId === 'AUTO').reduce((s, l) => s + l.amountCents, 0)).toBe(11050);
  });

  it('the code of the account decides, not the one of the last receipt: a new car method counts at once (BE27)', () => {
    const p = proposePurchase({ extraction: parsed({}), remembered: { accountId: 'AUTO', vatCode: 'I21A50', accountVatCode: 'I21A35' }, codes, accounts: proposalAccounts, country: 'BE' });
    expect(p.lines).toMatchObject([{ accountId: 'AUTO', vatCode: 'I21A35', amountCents: 10000, vatCents: 2100 }]);
    expect(book(p.lines).filter((l) => l.accountId === 'BTW_TV').map((l) => l.amountCents)).toEqual([735]);
  });

  it('a supplier once booked without VAT does not lose the deduction on a later invoice with VAT', () => {
    const p = proposePurchase({ extraction: parsed({}), remembered: { accountId: 'HOSTING', vatCode: 'IGEEN', accountVatCode: 'I21' }, codes, accounts: proposalAccounts, country: 'BE' });
    expect(p.lines).toMatchObject([{ accountId: 'HOSTING', vatCode: 'I21', amountCents: 10000, vatCents: 2100 }]);
  });

  it('a remembered reverse charge code decides between EU goods and EU services', () => {
    const p = proposePurchase({
      extraction: parsed({ supplier: { name: 'B', vat_id: 'DE1', enterprise_number: null, country_code: 'DE', iban: null }, vat_treatment: 'reverse_charge', supply_type: 'unknown', vat_lines: [], total_amount: '10.00' }),
      remembered: { accountId: 'SOFTWARE', vatCode: 'IEUG' },
      codes,
      accounts: proposalAccounts,
      country: 'BE',
    });
    expect(p.lines[0]).toMatchObject({ vatCode: 'IEUG' });
  });

  it('a remembered charged code does not override the rate on the document', () => {
    const p = proposePurchase({
      extraction: parsed({ vat_lines: [{ rate_percent: '6', base_amount: '100.00', vat_amount: '6.00' }], total_amount: '106.00' }),
      remembered: { accountId: 'BOEKEN', vatCode: 'I21' },
      codes,
      accounts: proposalAccounts,
      country: 'BE',
    });
    expect(p.lines[0]).toMatchObject({ accountId: 'BOEKEN', vatCode: 'I6' });
  });

  it('remembers the account and code of the largest category line', () => {
    expect(
      rememberedDefaults([
        { accountId: 'A', vatCode: 'I21', amountCents: 500, isCategory: true },
        { accountId: 'B', vatCode: 'I6', amountCents: -2000, isCategory: true },
        { accountId: 'VOORUIT', vatCode: 'IGEEN', amountCents: -9000, isCategory: false },
      ]),
    ).toEqual({ accountId: 'B', vatCode: 'I6' });
    expect(rememberedDefaults([{ accountId: 'VOORUIT', vatCode: 'IGEEN', amountCents: -9000, isCategory: false }])).toBeNull();
  });
});

describe('receipt without customer details (BE13)', () => {
  it('warns for every document without the details of the customer, whatever the amount', () => {
    expect(purchaseWarnings({ totalCents: 12535, customerDetailsOnDocument: false }, 'BE').map((w) => w.code)).toEqual(['no_customer_details']);
    expect(purchaseWarnings({ totalCents: 500, customerDetailsOnDocument: false }, 'BE').map((w) => w.code)).toEqual(['no_customer_details']);
    expect(purchaseWarnings({ totalCents: 0, customerDetailsOnDocument: false }, 'BE')).toEqual([]);
    expect(purchaseWarnings({ totalCents: 12535, customerDetailsOnDocument: true }, 'BE')).toEqual([]);
    expect(purchaseWarnings({ totalCents: -12535, customerDetailsOnDocument: false }, 'BE').map((w) => w.code)).toEqual(['no_customer_details']);
    expect(purchaseWarnings({ totalCents: 12535, customerDetailsOnDocument: null }, 'BE')).toEqual([]);
  });

  it('is part of the proposal', () => {
    const p = proposePurchase({
      extraction: parsed({ document_type: 'receipt', customer_details_on_document: false, total_amount: '121.90', vat_lines: [{ rate_percent: '6', base_amount: '115.00', vat_amount: '6.90' }] }),
      remembered: null,
      codes,
      accounts: proposalAccounts,
      country: 'BE',
    });
    expect(p.warnings.map((w) => w.code)).toEqual(['no_customer_details']);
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
      extraction: parsed({ supplier: { name: 'Example Inc.', vat_id: null, enterprise_number: null, country_code: 'US', iban: null }, currency: 'USD', total_amount: '108.50', vat_lines: [], vat_treatment: 'none' }),
      remembered: null,
      codes,
      accounts: proposalAccounts,
      country: 'BE',
    });
    expect(p.currency).toBe('USD');
    expect(p.lines).toMatchObject([{ vatCode: 'IBEUD', amountCents: 10850 }]);
    expect(p.warnings.map((w) => w.code)).toContain('foreign_currency');
    const euro = p.lines.map((l) => ({ ...l, amountCents: toEuroCents(l.amountCents, 1_085_000) }));
    expect(rows(book(euro))).toEqual([
      ['KOSTEN', 10000, '87', 'base'],
      ['BTW_TV', 2100, '59', 'vat'],
      ['BTW_TB', -2100, '56', 'vat'],
      ['CRED', -10000, null, null],
    ]);
  });
});

describe('matching the supplier to a contact', () => {
  const contacts = [
    { id: 'c1', companyName: 'Voorbeeld Hosting BV', vatId: 'BE0999999922', enterpriseNumber: null },
    { id: 'c2', companyName: 'Boekhandel De Letter', vatId: null, enterpriseNumber: '0876543270' },
    { id: 'c3', companyName: 'Exemple SARL', vatId: null, enterpriseNumber: null },
  ];
  const supplier = (s: Partial<ParsedExtraction['supplier']>): ParsedExtraction['supplier'] => ({ name: null, kvkNumber: null, vatId: null, enterpriseNumber: null, countryCode: null, iban: null, ...s });

  it('on VAT id, ignoring spaces, dots and case', () => {
    expect(matchSupplier(supplier({ vatId: 'be 0999.999.922', name: 'Iets anders' }), contacts)).toEqual({ contactId: 'c1', matchedOn: 'vat_id' });
  });
  it('on enterprise number', () => {
    expect(matchSupplier(supplier({ enterpriseNumber: '0876.543.270' }), contacts)).toEqual({ contactId: 'c2', matchedOn: 'enterprise_number' });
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

describe('purchaseVatDate for Belgian codes (OE25)', () => {
  const date = (...vatCodes: string[]) => purchaseVatDate({ invoiceDate: '2026-04-02', deliveryDate: '2026-03-31', vatCodes, codes });
  it('a service from the EU counts on its own date, from outside the EU on the invoice date', () => {
    expect(date('IEUD')).toBe('2026-03-31');
    expect(date('IBEUD')).toBe('2026-04-02');
  });
  it('a purchase without VAT that is on the return keeps the invoice date, one that is not does not matter', () => {
    expect(() => date('IEUD', 'I0')).toThrow(/afwijkende leverdatum/);
    expect(date('IEUD', 'IGEEN')).toBe('2026-03-31');
  });
});
