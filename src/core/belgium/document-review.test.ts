import { describe, expect, it } from 'vitest';
import { BELGIAN_MOCK_ANSWER } from '../../lib/extraction';
import { type BookedDocument, compareWithBooking, drawSample, estimateReview, parseReview } from './document-review';

const answer = (over: object = {}) => ({ ...structuredClone(BELGIAN_MOCK_ANSWER), buyer: { name: 'Eigen Zaak BV', vat_id: null }, ...over });
const read = (over: object = {}) => {
  const r = parseReview(answer(over));
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const booked = (over: Partial<BookedDocument> = {}): BookedDocument => ({
  supplier: { id: 's', companyName: 'Voorbeeld Hosting', vatId: 'BE0123456749', enterpriseNumber: null },
  own: { names: ['Eigen Zaak', 'Eigen Zaak BV'], vatId: 'BE0999999922', enterpriseNumber: '0999999922' },
  invoiceNumber: 'VH 2026 0042',
  invoiceDate: '2026-03-02',
  currency: 'EUR',
  totalCents: 12_100,
  vatCents: 2_100,
  accounts: ['612400 Hosting en domeinen'],
  usualAccount: '612400 Hosting en domeinen',
  ...over,
});
const fields = (b: BookedDocument, r = read()) => compareWithBooking(b, r).map((f) => f.field);

describe('second reading of a booked document (BE43)', () => {
  it('finds nothing when the booking says what the document says', () => {
    expect(fields(booked())).toEqual([]);
    expect(fields(booked({ totalCents: -12_100, vatCents: -2_100 }), read({ document_type: 'credit_note' }))).toEqual([]);
    // VAT that is not on the document cannot be compared.
    expect(fields(booked({ vatCents: 0, totalCents: 10_000 }), read({ vat_lines: [], total_amount: '100.00', vat_treatment: 'reverse_charge' }))).toEqual([]);
  });

  it('names each difference with both sides', () => {
    expect(compareWithBooking(booked({ invoiceDate: '2026-02-03', totalCents: 1_210 }), read())).toEqual([
      { field: 'date', document: '2026-03-02', booked: '2026-02-03' },
      { field: 'total', document: '121.00 EUR', booked: '12.10 EUR' },
    ]);
    expect(fields(booked({ supplier: { id: 's', companyName: 'Iemand anders', vatId: 'BE0876543270', enterpriseNumber: null } }))).toEqual(['supplier']);
    expect(fields(booked({ supplier: null }))).toEqual(['supplier']);
    expect(fields(booked({ vatCents: 1_200 }))).toEqual(['vat']);
    expect(fields(booked({ invoiceNumber: 'VH-2026-0043' }))).toEqual(['number']);
    expect(fields(booked({ currency: 'USD' }))).toEqual(['total']);
    expect(fields(booked({ accounts: ['612300 Software en abonnementen'] }))).toEqual(['account']);
    expect(fields(booked({ accounts: ['612300 Software en abonnementen'], usualAccount: null }))).toEqual([]);
  });

  it('doubts an invoice to somebody else, by number first and otherwise by name', () => {
    const to = (name: string | null, vat_id: string | null) => fields(booked(), read({ buyer: { name, vat_id } }));
    expect(to('Andere Firma NV', null)).toEqual(['addressee']);
    expect(to('Eigen Zaak BV', 'BE0876543270')).toEqual(['addressee']);
    expect(to('Een schrijfwijze', 'BE 0999.999.922')).toEqual([]);
    expect(to('EIGEN ZAAK B.V.', null)).toEqual([]);
    expect(to(null, null)).toEqual([]);
  });

  it('draws the same sample for the same seed, without repeats', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `d${i}`);
    const a = drawSample(ids, 10, 42);
    expect(new Set(a).size).toBe(10);
    expect(drawSample([...ids].reverse(), 10, 42)).toEqual(a);
    expect(drawSample(ids, 10, 43)).not.toEqual(a);
    expect(drawSample(ids, 99, 1)).toHaveLength(50);
  });

  it('estimates the cost rounded up, or says that the price is unknown', () => {
    expect(estimateReview({ documents: 10, model: 'claude-sonnet-5-5', averages: { input: 3_000, output: 1_000 } })).toEqual({ inputTokens: 30_000, outputTokens: 10_000, usdCents: 16 });
    expect(estimateReview({ documents: 1, model: 'claude-sonnet-5-5', averages: null }).usdCents).toBeGreaterThan(0);
    expect(estimateReview({ documents: 10, model: 'iets-anders', averages: null }).usdCents).toBeNull();
    expect(parseReview({}).ok).toBe(false);
  });
});
