import { describe, expect, it } from 'vitest';
import { buildPurchaseEntry } from './postings';
import { type ParsedExtraction, emptyExtraction, proposePurchase, purchaseLinesWithVatIncluded, purchaseTotals, separateReturnWarning } from './purchase';
import { type FinalizationInput, validateFinalization } from './sales-invoice';
import { STANDARD_VAT_CODES } from './seed-data';
import { vatCodeMap } from './vat';
import { type ClosedVatRange, belongsInVatReturn, codeWithoutVat, isStandardCodeWithoutVat, vatClosedOn } from './vat-period';

// PLAN.md fase 10 (B82, B83): an administration that files no VAT returns.

const codes = vatCodeMap(STANDARD_VAT_CODES);
const accounts = { fallbackExpense: 'KOSTEN', prepayment: 'VOORUIT' };
const NL = { name: 'Leverancier', vatId: null, kvkNumber: null, countryCode: 'NL', iban: null };
const extraction = (over: Partial<ParsedExtraction>): ParsedExtraction => ({ ...emptyExtraction(), supplier: NL, description: 'Bon', customerDetailsOnDocument: true, ...over });
const propose = (e: ParsedExtraction, remembered: Parameters<typeof proposePurchase>[0]['remembered'] = null) => proposePurchase({ extraction: e, remembered, codes, accounts, vatPeriod: 'none' });

describe('VAT codes without VAT returns', () => {
  it('only the codes without VAT and without rubric can be used', () => {
    expect(STANDARD_VAT_CODES.filter((c) => !belongsInVatReturn(c)).map((c) => c.code).sort()).toEqual(['IGEEN', 'VGEEN', 'VVRIJ']);
  });

  it('finds the code per direction, also when the standard one is missing', () => {
    expect(codeWithoutVat(STANDARD_VAT_CODES, 'purchase')?.code).toBe('IGEEN');
    expect(codeWithoutVat(STANDARD_VAT_CODES, 'sales')?.code).toBe('VGEEN');
    expect(codeWithoutVat(STANDARD_VAT_CODES.filter((c) => c.code !== 'VGEEN'), 'sales')?.code).toBe('VVRIJ');
    expect(codeWithoutVat([], 'sales')).toBeNull();
  });

  it('knows the two codes the app puts on a line itself', () => {
    expect(STANDARD_VAT_CODES.filter((c) => isStandardCodeWithoutVat(c.code)).map((c) => c.code).sort()).toEqual(['IGEEN', 'VGEEN']);
  });
});

describe('a purchase without VAT returns', () => {
  it('puts the VAT of every rate in the costs, on one line', () => {
    const p = propose(extraction({ totalCents: 23000, vatLines: [{ rateBps: 2100, baseCents: 10000, vatCents: 2100 }, { rateBps: 900, baseCents: 10000, vatCents: 900 }] }));
    expect(p.lines).toEqual([{ description: 'Bon', accountId: 'KOSTEN', vatCode: 'IGEEN', amountCents: 23000 }]);
    expect(p.warnings).toEqual([]);
    const entry = buildPurchaseEntry({ kind: 'invoice', lines: p.lines, codes, accounts: { creditors: 'CRED', vatPayable: 'TB', vatReceivable: 'TV' } });
    expect(entry.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null])).toEqual([['KOSTEN', 23000, null], ['CRED', -23000, null]]);
  });

  it('never uses a remembered VAT code of the supplier or the account', () => {
    const remembered = { accountId: 'HOSTING', vatCode: 'IEUD', accountVatCode: 'I21' };
    for (const vatTreatment of ['charged', 'foreign_vat', 'none', 'reverse_charge', 'intra_community'] as const) {
      expect(propose(extraction({ totalCents: 12100, vatTreatment, supplier: { ...NL, countryCode: 'DE' } }), remembered).lines).toEqual([{ description: 'Bon', accountId: 'HOSTING', vatCode: 'IGEEN', amountCents: 12100 }]);
    }
  });

  it('keeps a credit note negative and a settled prepayment on its own line', () => {
    expect(propose(extraction({ documentType: 'credit_note', totalCents: 1210, vatLines: [{ rateBps: 2100, baseCents: 1000, vatCents: 210 }] })).lines.map((l) => l.amountCents)).toEqual([-1210]);
    const p = propose(extraction({ totalCents: 12100, amountDueCents: 2100, vatLines: [{ rateBps: 2100, baseCents: 10000, vatCents: 2100 }] }));
    expect(p.lines.map((l) => [l.accountId, l.vatCode, l.amountCents])).toEqual([['KOSTEN', 'IGEEN', 12100], ['VOORUIT', 'IGEEN', -10000]]);
    expect(p.warnings.map((w) => w.code)).toEqual(['prepayment_settled']);
  });

  it('says nothing about deducting VAT', () => {
    const p = propose(extraction({ totalCents: 50000, customerDetailsOnDocument: false, vatLines: [] }));
    expect(p.warnings).toEqual([]);
  });

  it('is unchanged for an administration with VAT returns', () => {
    const e = extraction({ totalCents: 12100, vatLines: [{ rateBps: 2100, baseCents: 10000, vatCents: 2100 }], supplier: { ...NL, countryCode: 'DE' } });
    const before = proposePurchase({ extraction: e, remembered: null, codes, accounts });
    expect(proposePurchase({ extraction: e, remembered: null, codes, accounts, vatPeriod: 'quarter' })).toEqual(before);
    expect(before.lines[0]).toMatchObject({ vatCode: 'I21', amountCents: 10000, vatCents: 2100 });
    expect(before.warnings).toEqual([]);
  });
});

describe('drafts from before the choice', () => {
  it('get their VAT in the amount, with the same total', () => {
    // Per line 3 x 1,05 VAT on 5,00; per document 21% of 15,00 = 3,15. Lines of 0,33: 3 x 0,07, together 21% of 0,99 = 0,21.
    expect(purchaseLinesWithVatIncluded([500, 500, 500].map((amountCents) => ({ amountCents, vatCode: 'I21', vatCents: null })), codes)).toEqual([605, 605, 605]);
    // 21% of 0,02 is 0,00 per line (0,42 cent), 21% of 0,06 is 0,01 per document.
    const small = [2, 2, 2].map((amountCents) => ({ amountCents, vatCode: 'I21', vatCents: null }));
    expect(purchaseLinesWithVatIncluded(small, codes)).toEqual([3, 2, 2]);
    expect(purchaseTotals(small.map((l) => ({ accountId: 'K', amountCents: l.amountCents, vatCode: l.vatCode })), codes).totalCents).toBe(7);
    expect(purchaseLinesWithVatIncluded([{ amountCents: 10000, vatCode: 'I21', vatCents: 2101 }, { amountCents: 5000, vatCode: 'IEUD', vatCents: null }, { amountCents: 700, vatCode: 'IGEEN', vatCents: null }], codes)).toEqual([12101, 5000, 700]);
  });
});

describe('the warning that a separate return may be needed (B83)', () => {
  const warn = (countries: (string | null)[], vatTreatment: ParsedExtraction['vatTreatment'] | null = 'charged', supplyType: ParsedExtraction['supplyType'] = 'unknown') => separateReturnWarning({ countries, vatTreatment, supplyType })?.message ?? null;

  it('explains the limit for goods from another EU country, also with foreign VAT on the document', () => {
    for (const t of ['charged', 'foreign_vat', 'none', 'reverse_charge', 'intra_community', null] as const) {
      const m = warn(['DE'], t)!;
      expect(m).toContain('EUR 10.000');
      expect(m).toContain('losse btw-aangifte');
      expect(m).toContain('diensten geldt geen grens');
    }
    expect(warn([null], 'intra_community')).toContain('EUR 10.000');
    expect(warn([null], 'reverse_charge')).toContain('Vul het land van de leverancier in');
    expect(warn([null], 'reverse_charge')).not.toContain('komt uit een ander EU-land');
    expect(warn(['NL', 'BE'])).toContain('EUR 10.000');
    // Monaco counts as France (B244).
    expect(warn(['MC'], 'none', 'goods')).toBe(warn(['FR'], 'none', 'goods'));
    expect(warn(['MC'], 'none', 'services')).toContain('uit een ander EU-land');
  });

  it('warns about VAT reverse-charged within the Netherlands and services from outside the EU', () => {
    expect(warn(['NL'], 'reverse_charge')).toMatch(/verlegd/);
    expect(warn(['NL'], 'reverse_charge')).not.toContain('10.000');
    expect(warn(['US'], 'none', 'services')).toMatch(/buiten de EU/);
    expect(warn(['US'], 'none', 'unknown')).toMatch(/buiten de EU/);
    expect(warn(['US'], 'none', 'services')).toContain('ook zonder btw-id');
    expect(warn(['DE'], 'none', 'services')).toContain('gebouw of grond in Nederland');
    expect(warn(['DE'], 'charged', 'services')).toContain('al Nederlandse btw op de factuur');
    expect(warn(['US'], 'none', 'goods')).toBeNull();
  });

  it('says nothing for an ordinary Dutch purchase or an unknown supplier', () => {
    for (const t of ['charged', 'none', null] as const) {
      expect(warn(['NL'], t)).toBeNull();
      expect(warn([null, null], t)).toBeNull();
    }
  });

  it('is part of the proposal', () => {
    const e = extraction({ totalCents: 11900, vatTreatment: 'foreign_vat', supplier: { ...NL, countryCode: 'DE' } });
    expect(propose(e).warnings.map((w) => w.code)).toEqual(['separate_vat_return']);
  });
});

describe('a sales invoice without VAT returns', () => {
  const party = { name: 'X', addressLine1: 'Straat 1', postalCode: '1234 AB', city: 'Utrecht', countryCode: 'NL', vatId: null };
  const input = (over: Partial<FinalizationInput> = {}): FinalizationInput => ({
    kind: 'invoice', invoiceDate: '2025-05-01', deliveryDate: null, seller: { ...party, kvkNumber: '12345678' }, buyer: party,
    lines: [{ description: 'Les', quantityMilli: 1000, unitPriceCents: 5000, vatCode: 'VGEEN' }], codes, vatPeriod: 'none', ...over,
  });

  it('needs no VAT id of the seller', () => {
    expect(validateFinalization(input())).toEqual([]);
    expect(validateFinalization(input({ vatPeriod: 'quarter' })).map((e) => e.code)).toEqual(['seller_vat_id']);
    expect(validateFinalization(input({ vatPeriod: undefined })).map((e) => e.code)).toEqual(['seller_vat_id']);
  });

  it('refuses every code with VAT', () => {
    for (const vatCode of ['V21', 'V9', 'VEUD']) expect(validateFinalization(input({ lines: [{ description: 'Les', quantityMilli: 1000, unitPriceCents: 5000, vatCode }] })).map((e) => e.code)).toContain('vat_code');
  });
});

describe('vatClosedOn (B232)', () => {
  const ranges: ClosedVatRange[] = [
    { from: '', to: '2025-09-30', reason: 'voor de start' },
    { from: '2026-01-01', to: '2026-03-31', reason: 'dicht' },
  ];

  it('a range counts from its first through its last day', () => {
    expect(['2025-12-31', '2026-01-01', '2026-03-31', '2026-04-01'].map((date) => vatClosedOn(ranges, date))).toEqual([null, 'dicht', 'dicht', null]);
  });

  it('an empty start is everything up to and including the last day', () => {
    expect(['1999-01-01', '2025-09-30', '2025-10-01'].map((date) => vatClosedOn(ranges, date))).toEqual(['voor de start', 'voor de start', null]);
  });

  it('nothing is closed without ranges', () => expect(vatClosedOn([], '2026-02-01')).toBeNull());
});
