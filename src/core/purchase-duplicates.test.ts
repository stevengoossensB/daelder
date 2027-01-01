import { describe, expect, it } from 'vitest';
import { type DirectPayment, type DuplicateCandidate, type PaidDocument, directPaymentWarning, directReceiptMessage, duplicateWarning, findDirectPayment, findDirectReceipt, findPurchaseDuplicates, normalizeInvoiceNumber } from './purchase-duplicates';

/** Invented documents of one supplier; the caller only passes documents of the same supplier. */
function doc(overrides: Partial<DuplicateCandidate> = {}): DuplicateCandidate {
  return { id: 'a', status: 'booked', invoiceNumber: 'VH-2026-0042', invoiceDate: '2026-03-02', currency: 'EUR', totalCents: 12100, totalForeignCents: null, ...overrides };
}
const kinds = (d: DuplicateCandidate, others: DuplicateCandidate[]) => findPurchaseDuplicates(d, others).map((m) => [m.document.id, m.kind]);

describe('normalizing an invoice number', () => {
  it('ignores case, spaces and punctuation', () => {
    for (const n of ['VH-2026-0042', 'vh 2026 0042', 'VH/2026.0042', ' vh20260042 ']) expect(normalizeInvoiceNumber(n), n).toBe('VH20260042');
  });
  it('keeps leading zeros: 0042 and 42 are different numbers', () => {
    expect(normalizeInvoiceNumber('0042')).not.toBe(normalizeInvoiceNumber('42'));
  });
  it('is null without a letter or digit', () => {
    for (const n of [null, '', '  ', '-', '...']) expect(normalizeInvoiceNumber(n)).toBeNull();
  });
});

describe('duplicates of a purchase document of the same supplier', () => {
  const draft = doc({ id: 'new', status: 'draft' });

  it('the same number is a duplicate, whatever the date and amount', () => {
    expect(kinds(draft, [doc({ invoiceNumber: 'vh 2026 0042', invoiceDate: '2026-05-01', totalCents: 5000 })])).toEqual([['a', 'number']]);
  });
  it('the same number still counts when a total is not known yet', () => {
    expect(kinds(doc({ id: 'new', status: 'draft', totalCents: null }), [doc()])).toEqual([['a', 'number']]);
  });
  it('the same date and total with another or no number is a possible duplicate', () => {
    expect(kinds(draft, [doc({ invoiceNumber: 'VH-2026-0047' })])).toEqual([['a', 'date_and_amount']]);
    expect(kinds(doc({ id: 'new', status: 'draft', invoiceNumber: null }), [doc({ invoiceNumber: null })])).toEqual([['a', 'date_and_amount']]);
  });
  it('a monthly subscription is not a duplicate: other number and date, same amount', () => {
    expect(kinds(draft, [doc({ invoiceNumber: 'VH-2026-0041', invoiceDate: '2026-02-02' })])).toEqual([]);
  });
  it('the same date with another total is not a duplicate', () => {
    expect(kinds(draft, [doc({ invoiceNumber: 'VH-2026-0043', totalCents: 12101 })])).toEqual([]);
  });
  it('a credit note is not a duplicate of the invoice, also with the same number', () => {
    expect(kinds(draft, [doc({ totalCents: -12100 })])).toEqual([]);
    expect(kinds(doc({ id: 'new', totalCents: -12100 }), [doc({ totalCents: -12100 })])).toEqual([['a', 'number']]);
  });
  it('a foreign amount is compared in its own currency, also without a rate', () => {
    const usd = { currency: 'USD', invoiceNumber: null, totalForeignCents: 2000 };
    expect(kinds(doc({ ...usd, id: 'new', totalCents: null }), [doc({ ...usd, totalCents: 1843 })])).toEqual([['a', 'date_and_amount']]);
    expect(kinds(doc({ invoiceNumber: null, id: 'new', totalCents: 2000 }), [doc({ ...usd, totalCents: 1843 })])).toEqual([]);
    expect(kinds(doc({ ...usd, id: 'new', invoiceNumber: 'X1', totalCents: null }), [doc({ ...usd, invoiceNumber: 'X1', totalCents: -1843, totalForeignCents: -2000 })])).toEqual([]);
  });
  it('empty drafts are not duplicates of each other', () => {
    const empty = { invoiceNumber: null, invoiceDate: null, totalCents: null };
    expect(kinds(doc({ ...empty, id: 'new' }), [doc(empty)])).toEqual([]);
    expect(kinds(doc({ invoiceNumber: null, id: 'new', totalCents: 0 }), [doc({ invoiceNumber: null, totalCents: 0 })])).toEqual([]);
  });
  it('reversed documents and the document itself do not count', () => {
    expect(kinds(draft, [doc({ status: 'reversed' }), draft])).toEqual([]);
  });
  it('gives matches on number first', () => {
    expect(kinds(draft, [doc({ id: 'x', invoiceNumber: null }), doc({ id: 'y' })])).toEqual([['y', 'number'], ['x', 'date_and_amount']]);
  });
});

describe('the warning', () => {
  it('names the other document and points to it', () => {
    const [m] = findPurchaseDuplicates(doc({ id: 'new', status: 'draft' }), [doc()]);
    expect(duplicateWarning(m!)).toEqual({
      code: 'duplicate_invoice_number',
      message: 'Factuurnummer VH-2026-0042 van deze leverancier staat ook op een ander geboekt stuk (02-03-2026, EUR 121,00).',
      purchaseDocumentId: 'a',
    });
  });
  it('for the same date and amount asks to check', () => {
    const [m] = findPurchaseDuplicates(doc({ id: 'new', status: 'draft' }), [doc({ status: 'draft', invoiceNumber: null })]);
    const w = duplicateWarning(m!);
    expect(w).toMatchObject({ code: 'duplicate_date_amount', purchaseDocumentId: 'a' });
    expect(w.message).toMatch(/ander concept.*zonder factuurnummer.*Controleer/);
  });
});

describe('a payment that was booked as costs before its document', () => {
  const paid = (o: Partial<PaidDocument> = {}): PaidDocument => ({ invoiceNumber: 'VH-2026-0042', invoiceDate: '2026-03-02', dueDate: '2026-03-16', totalCents: 12100, supplierName: 'Voorbeeld Hosting B.V.', supplierIbans: [], ...o });
  const payment = (o: Partial<DirectPayment> = {}): DirectPayment => ({ id: 'p', bookingDate: '2026-03-10', amountCents: -12100, counterpartyName: 'Voorbeeld Hosting', counterpartyIban: null, text: '', vatCents: 2100, ...o });
  const hit = (d: PaidDocument, ...p: DirectPayment[]) => findDirectPayment(d, p)?.id ?? null;

  it('needs two of number, amount and supplier', () => {
    expect(hit(paid(), payment())).toBe('p');
    expect(hit(paid(), payment({ counterpartyName: null, text: 'Factuur VH-2026-0042' }))).toBe('p');
    expect(hit(paid(), payment({ amountCents: -5000, text: 'Factuur VH-2026-0042' }))).toBe('p');
    expect(hit(paid({ supplierIbans: ['NL02TEST0000000055'] }), payment({ counterpartyName: 'Incasso', counterpartyIban: 'NL02 TEST 0000 0000 55' }))).toBe('p');
    expect(hit(paid(), payment({ counterpartyName: 'Iemand anders' }))).toBeNull();
    expect(hit(paid(), payment({ amountCents: -5000 }))).toBeNull();
    expect(hit(paid(), payment({ amountCents: -5000, counterpartyName: null, text: 'VH-2026-0042' }))).toBeNull();
  });
  it('without the number only a payment close in date counts', () => {
    const on = (bookingDate: string, text = '') => hit(paid(), payment({ bookingDate, text }));
    expect([on('2026-02-22'), on('2026-02-23'), on('2026-04-15'), on('2026-04-16')]).toEqual([null, 'p', 'p', null]);
    expect([on('2026-06-01', 'VH-2026-0042'), on('2027-03-03', 'VH-2026-0042')]).toEqual(['p', null]);
  });
  it('the direction must fit: a refund belongs to a credit note', () => {
    expect(hit(paid(), payment({ amountCents: 12100 }))).toBeNull();
    expect(hit(paid({ totalCents: -12100 }), payment({ amountCents: 12100 }))).toBe('p');
    expect(hit(paid({ totalCents: -12100 }), payment())).toBeNull();
  });
  it('prefers the payment with the number, then the earliest', () => {
    expect(hit(paid(), payment({ id: 'a', bookingDate: '2026-04-01' }), payment({ id: 'b', bookingDate: '2026-03-05' }))).toBe('b');
    expect(hit(paid(), payment({ id: 'a', bookingDate: '2026-04-01', text: 'VH-2026-0042' }), payment({ id: 'b', bookingDate: '2026-03-05' }))).toBe('a');
  });
  it('without a date or an amount to pay there is nothing to compare', () => {
    expect(hit(paid({ invoiceDate: null }), payment())).toBeNull();
    expect(hit(paid({ totalCents: 0 }), payment())).toBeNull();
    expect(hit(paid({ totalCents: null }), payment({ text: 'VH-2026-0042' }))).toBe('p');
  });
  it('a document moved out of a closed period is also compared on its own date', () => {
    const moved = { invoiceDate: '2026-05-01', dueDate: null };
    expect(hit(paid(moved), payment())).toBeNull();
    expect(hit(paid({ ...moved, closedDate: '2026-03-02' }), payment())).toBe('p');
    // The days between the two dates do not count: that may be another month of a subscription.
    expect(hit(paid({ ...moved, closedDate: '2026-03-02' }), payment({ bookingDate: '2026-04-10' }))).toBeNull();
  });
  it('the advice fits what can still be done', () => {
    const advice = (booked: boolean, periodClosed: boolean, documentPeriodClosed = false, vatCents = 2100) => directPaymentWarning(payment({ vatCents }), { booked, periodClosed, documentPeriodClosed }).message;
    expect(advice(false, false)).toMatch(/Boek die bankboeking eerst tegen, boek dan dit stuk/);
    expect(advice(false, false, true)).toMatch(/afgesloten periode. Geef dit stuk een datum in een open kwartaal, boek die bankboeking tegen, boek dan dit stuk en koppel/);
    expect(advice(true, false, true)).toBe(advice(true, false));
    expect(advice(true, false)).toMatch(/tellen nu dubbel. Boek die bankboeking tegen/);
    expect(advice(false, true)).toMatch(/afgesloten periode.* Boek dit stuk toch;.*daarna weer uit met een memoriaalboeking op de datum van dit stuk/);
    expect(advice(false, true, true)).toMatch(/Geef dit stuk een datum in een open kwartaal en boek het toch;.*op de datum van dit stuk/);
    expect(advice(true, true)).toMatch(/tellen nu dubbel.*afgesloten periode.*memoriaalboeking op de datum van dit stuk/);
    expect(advice(true, true, true)).toMatch(/memoriaalboeking in een open kwartaal/);
    for (const a of [advice(false, true), advice(false, true, true), advice(true, true), advice(true, true, true)]) expect(a).not.toMatch(/als concept|dit stuk tegen\b|suppletie/);
  });
  it('above EUR 1.000 VAT it explains the suppletion message, unless the document is in a filed quarter', () => {
    const advice = (booked: boolean, documentPeriodClosed: boolean, vatCents: number) => directPaymentWarning(payment({ vatCents }), { booked, periodClosed: true, documentPeriodClosed }).message;
    expect([advice(false, false, 100000), advice(false, false, 100001), advice(true, true, 100001)].map((m) => /suppletie.*geldt hier niet/.test(m))).toEqual([false, true, false]);
  });
  it('for a document that corrects a closed quarter, the manual entry corrects it too (B250)', () => {
    const advice = (booked: boolean) => directPaymentWarning(payment({ vatCents: 100001 }), { booked, periodClosed: true, documentPeriodClosed: false, corrects: { year: 2026, quarter: 1 } }).message;
    for (const booked of [false, true]) {
      expect(advice(booked)).toMatch(/memoriaalboeking op de datum van dit stuk, met het eerste kwartaal van 2026 als het kwartaal dat ze verbetert: de regels van de bankboeking/);
      expect(advice(booked)).not.toContain('suppletie');
    }
    const later = directPaymentWarning(payment(), { booked: true, periodClosed: true, documentPeriodClosed: true, corrects: { year: 2025, quarter: 4 } }).message;
    expect(later).toMatch(/memoriaalboeking in een open kwartaal, met het vierde kwartaal van 2025 als het kwartaal dat ze verbetert: /);
  });
  it('without VAT returns it mentions no VAT and no quarter', () => {
    for (const booked of [false, true]) for (const periodClosed of [false, true]) for (const documentPeriodClosed of [false, true]) {
      const { message } = directPaymentWarning(payment({ vatCents: 0 }), { booked, periodClosed, documentPeriodClosed, withVat: false });
      expect(message).not.toMatch(/btw|kwartaal|suppletie/);
      if (booked) expect(message).toContain('De kosten tellen nu dubbel.');
    }
  });
  it('the warning names the transaction', () => {
    expect(directPaymentWarning(payment(), { booked: false, periodClosed: false, documentPeriodClosed: false })).toMatchObject({ code: 'payment_booked_directly', bankTransactionId: 'p', message: expect.stringMatching(/10-03-2026.*EUR 121,00.*Voorbeeld Hosting/) });
  });
});

describe('a receipt that was booked as revenue before its sales invoice', () => {
  const receipt = (p: Partial<DirectPayment> = {}): DirectPayment => ({ id: 'r', bookingDate: '2026-03-10', amountCents: 12100, counterpartyName: 'Voorbeeld Klant B.V.', counterpartyIban: null, text: '', vatCents: -2100, ...p });
  const hit = (...receipts: DirectPayment[]) =>
    findDirectReceipt({ invoiceDate: '2026-03-20', dueDate: '2026-04-19', totalCents: 12100, customerName: 'Voorbeeld Klant', customerIbans: ['NL02TEST0000000055'] }, receipts)?.id ?? null;
  it('needs the exact amount and the customer', () => {
    expect(hit(receipt())).toBe('r');
    expect(hit(receipt({ counterpartyName: 'Andere naam', counterpartyIban: 'NL02 TEST 0000 0000 55' }))).toBe('r');
    expect(hit(receipt({ counterpartyName: 'Iemand anders' }))).toBeNull();
    expect(hit(receipt({ amountCents: 12101 }))).toBeNull();
    expect(hit(receipt({ amountCents: -12100 }))).toBeNull();
  });
  it('needs a date from a month before the invoice until 30 days after it is due', () => {
    const on = (bookingDate: string) => hit(receipt({ bookingDate }));
    expect(['2026-02-16', '2026-02-17', '2026-05-19', '2026-05-20'].map(on)).toEqual([null, 'r', 'r', null]);
  });
  it('prefers the one closest to the invoice date', () => {
    expect(hit(receipt({ id: 'a', bookingDate: '2026-02-20' }), receipt({ id: 'b', bookingDate: '2026-03-22' }))).toBe('b');
  });
  it('the advice fits what can still be done', () => {
    const advice = (periodClosed: boolean, withVat = true, vatCents = -2100) => directReceiptMessage(receipt({ vatCents }), { periodClosed, withVat });
    expect(advice(false)).toMatch(/10-03-2026 van EUR 121,00 \(Voorbeeld Klant B.V.\).*eerst tegen, maak dan de factuur definitief en koppel.*de omzet en de btw dubbel/);
    expect(advice(true)).toMatch(/kan niet meer worden tegengeboekt.*memoriaalboeking op de factuurdatum.*Debiteuren bij deze factuur/);
    expect(advice(true)).not.toMatch(/suppletie/);
    expect(advice(true, true, -100_001)).toMatch(/suppletie.*geldt hier niet/);
    for (const closed of [false, true]) expect(advice(closed, false, 0)).not.toMatch(/btw|kwartaal/);
    const correction = directReceiptMessage(receipt({ vatCents: -100_001 }), { periodClosed: true, withVat: true, corrects: { year: 2025, quarter: 4 } });
    expect(correction).toMatch(/memoriaalboeking op de factuurdatum, met het vierde kwartaal van 2025 als het kwartaal dat ze verbetert: /);
    expect(correction).not.toContain('suppletie');
  });
});
