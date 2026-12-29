import { describe, expect, it } from 'vitest';
import { type MatchTransaction, type OpenItem, containsDocumentNumber, suggestMatches } from './bank-matching';

// Invented data only.

const tx = (over: Partial<MatchTransaction> = {}): MatchTransaction => ({
  amountCents: 12100,
  bookingDate: '2026-03-10',
  counterpartyName: null,
  counterpartyIban: null,
  description: null,
  paymentReference: null,
  endToEndId: null,
  ...over,
});

const sale = (id: string, number: string, openCents: number, over: Partial<OpenItem> = {}): OpenItem => ({
  kind: 'sales_invoice',
  id,
  number,
  contactId: 'c-alfa',
  contactName: 'Klant Alfa B.V.',
  openCents,
  date: '2026-03-01',
  dueDate: '2026-03-15',
  ...over,
});

const purchase = (id: string, number: string | null, openCents: number, over: Partial<OpenItem> = {}): OpenItem => ({
  kind: 'purchase_document',
  id,
  number,
  contactId: 'c-host',
  contactName: 'Cloudhost Noord B.V.',
  openCents,
  date: '2026-03-01',
  dueDate: null,
  ...over,
});

const ids = (s: ReturnType<typeof suggestMatches>) => s.map((x) => x.items.map((i) => i.id).join('+'));

describe('suggestMatches', () => {
  const items = [
    sale('inv-1', '2026-0001', 12100),
    sale('inv-2', '2026-0002', 12100, { contactId: 'c-beta', contactName: 'Klant Beta', date: '2026-01-05', dueDate: '2026-01-19' }),
    sale('inv-3', '2026-0003', 5000, { contactId: 'c-beta', contactName: 'Klant Beta' }),
    sale('inv-4', '2026-0004', 7100, { contactId: 'c-beta', contactName: 'Klant Beta' }),
    purchase('pur-1', 'INV-778812', -12100),
    purchase('pur-2', '12', -2420),
  ];
  const ibans = new Map([['NL90XBNK0000001001', 'c-beta']]);

  it.each([
    ['invoice number in the description wins over amount alone', tx({ description: 'Betaling factuur 2026-0001' }), 'inv-1', ['number', 'amount', 'date']],
    ['number in the payment reference', tx({ paymentReference: '2026-0002' }), 'inv-2', ['number', 'amount']],
    ['number written without separator', tx({ description: 'factuur 20260001 dank' }), 'inv-1', ['number', 'amount', 'date']],
    ['known IBAN of the contact', tx({ counterpartyIban: 'NL90 XBNK 0000 0010 01', amountCents: 5000 }), 'inv-3', ['amount', 'iban', 'date']],
    ['name of the contact', tx({ counterpartyName: 'KLANT ALFA BV', amountCents: 12100 }), 'inv-1', ['amount', 'name', 'date']],
    ['outgoing payment only matches purchases', tx({ amountCents: -12100, description: 'INV-778812' }), 'pur-1', ['number', 'amount', 'date']],
  ] as const)('%s', (_n, t, first, reasons) => {
    const s = suggestMatches(t, items, ibans);
    expect(s[0]?.items.map((i) => i.id)).toEqual([first]);
    expect(s[0]?.reasons).toEqual(reasons);
  });

  it('ranks number > amount, and on equal score the item closest in date first', () => {
    const s = suggestMatches(tx({ description: 'factuur 2026-0001' }), items, ibans);
    expect(ids(s)).toEqual(['inv-1', 'inv-2']);
    expect(s[0]!.score).toBeGreaterThan(s[1]!.score);
    const far = [
      sale('a', '2026-0100', 12100, { date: '2025-06-01', dueDate: '2025-06-15' }),
      sale('b', '2026-0101', 12100, { date: '2025-12-01', dueDate: '2025-12-15' }),
    ];
    const tie = suggestMatches(tx(), far, new Map());
    expect(tie[0]!.score).toBe(tie[1]!.score);
    expect(ids(tie)).toEqual(['b', 'a']);
  });

  it('no match: nothing in amount, number, IBAN or name', () => {
    expect(suggestMatches(tx({ amountCents: 999, description: 'iets anders' }), items, ibans)).toEqual([]);
    expect(suggestMatches(tx({ amountCents: 12100 }), [], ibans)).toEqual([]);
  });

  it('never suggests items in the other direction or without an open amount', () => {
    const s = suggestMatches(tx({ amountCents: 2420, description: 'INV-778812' }), [...items, sale('inv-0', '2026-0000', 0)], ibans);
    expect(ids(s)).not.toContain('pur-1');
    expect(ids(s)).not.toContain('inv-0');
  });

  it('a short supplier number such as "12" is not looked for in the text', () => {
    const s = suggestMatches(tx({ amountCents: -100, description: 'order 12 januari' }), items, ibans);
    expect(ids(s)).toEqual([]);
  });

  it('several invoice numbers in the text that add up to the amount become one suggestion', () => {
    const s = suggestMatches(tx({ amountCents: 12100, description: 'facturen 2026-0003 en 2026-0004' }), items, ibans);
    expect(ids(s)[0]).toBe('inv-3+inv-4');
    expect(s[0]!.totalCents).toBe(12100);
    expect(s[0]!.reasons).toEqual(['number', 'amount']);
  });

  it('all open items of the contact that add up to the amount become one suggestion', () => {
    const s = suggestMatches(tx({ amountCents: 24200, counterpartyIban: 'NL90XBNK0000001001' }), items, ibans);
    expect(ids(s)[0]).toBe('inv-2+inv-3+inv-4');
    expect(s[0]!.reasons).toEqual(['amount', 'iban']);
  });

  it('a partial payment from a known contact still suggests its items, without the amount reason', () => {
    const s = suggestMatches(tx({ amountCents: 3000, counterpartyIban: 'NL90XBNK0000001001' }), items, ibans);
    expect(ids(s)).toEqual(['inv-3', 'inv-4', 'inv-2']);
    expect(s.every((x) => !x.reasons.includes('amount'))).toBe(true);
  });

  it('limits the number of suggestions', () => {
    const many = Array.from({ length: 12 }, (_, i) => sale(`m-${i}`, `2026-1${String(i).padStart(3, '0')}`, 12100, { date: `2026-02-${String(i + 1).padStart(2, '0')}` }));
    expect(suggestMatches(tx(), many, ibans)).toHaveLength(5);
    expect(suggestMatches(tx(), many, ibans, 3)).toHaveLength(3);
  });
});

describe('containsDocumentNumber', () => {
  it.each([
    ['Factuur 2026-0001.', '2026-0001', true],
    ['Factuur 2026-00011', '2026-0001', false],
    ['X2026-0001', '2026-0001', false],
    ['ref 20260001', '2026-0001', true],
    ['inv-778812 paid', 'INV-778812', true],
    ['order 12', '12', false],
    ['betaling abc 12 dank', 'ABC 12', true],
    ['betaling café 2026 dank', 'CAFÉ 2026', true],
    ['betaling abc 123 dank', 'ABC 12', false],
    ['', '2026-0001', false],
  ])('%s contains %s: %s', (text, number, expected) => {
    expect(containsDocumentNumber(text, number)).toBe(expected);
  });
});
