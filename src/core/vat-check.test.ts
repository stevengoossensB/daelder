import { describe, expect, it } from 'vitest';
import { type CheckedEntry, type CheckedPayment, doublePayments, entryFindings, vatCheck } from './vat-check';

// BE77: every check with a case that is right and one that is not. All data is invented.

const line = (over: Partial<CheckedEntry['lines'][number]> = {}): CheckedEntry['lines'][number] => ({ account: '612000 Kantoorkosten', usualBps: 10000, mechanism: 'charged', baseRubric: 'IN', vatRubric: null, bps: 10000, ...over });
const entry = (over: Partial<CheckedEntry> = {}): CheckedEntry => ({
  id: 'e1', date: '2026-02-03', description: 'Aankoop', sourceType: 'purchase_document', sourceId: 'p1', supplier: { name: 'Leverancier', countryCode: 'BE', vatId: 'BE0999999922' }, hasDocument: true, deductedVatCents: 2100, lines: [line()], ...over,
});
const kinds = (e: CheckedEntry, home: 'BE' | 'NL' = 'BE') => entryFindings(e, home).map((f) => f.kind);
const supplier = (countryCode: string | null, vatId: string | null = null) => ({ name: 'Leverancier', countryCode, vatId });

describe('domestic VAT of a foreign supplier', () => {
  it('is right with a domestic supplier, or a foreign one with a domestic VAT number', () => {
    expect(kinds(entry())).toEqual([]);
    expect(kinds(entry({ supplier: supplier('DE', 'BE0999999922') }))).toEqual([]);
    expect(kinds(entry({ supplier: supplier('DE', 'nl 0000.99998.B57') }), 'NL')).toEqual([]);
    expect(kinds(entry({ supplier: null }))).toEqual([]);
    expect(kinds(entry({ supplier: supplier('DE'), deductedVatCents: 0, lines: [line({ mechanism: 'none', bps: 0 })] }))).toEqual([]);
  });
  it('is found for any other', () => {
    expect(kinds(entry({ supplier: supplier('DE', 'DE123456789') }))).toEqual(['foreign_supplier_vat']);
    expect(kinds(entry({ supplier: supplier('BE', 'BE0999999922') }), 'NL')).toEqual(['foreign_supplier_vat']);
    const [f] = entryFindings(entry({ supplier: supplier('US') }), 'BE');
    expect(f!.message).toContain('Belgische btw');
    expect(f!.message).toContain('EUR 21,00');
    expect(f).toMatchObject({ key: 'vat_check:foreign_supplier_vat:e1', date: '2026-02-03', href: '/inkoop/p1', amountCents: 2100 });
  });
});

describe('a reverse-charge code and the country of the supplier', () => {
  const rc = (baseRubric: string, vatRubric: string, s: CheckedEntry['supplier'], home: 'BE' | 'NL' = 'BE') => kinds(entry({ supplier: s, lines: [line({ mechanism: 'reverse_charge', baseRubric, vatRubric })] }), home);
  it('fits in Belgium', () => {
    expect(rc('88', '55', supplier('FR'))).toEqual([]);
    expect(rc('86', '55', supplier('GB', 'XI123456789'))).toEqual([]);
    expect(rc('86', '55', supplier('GR', 'EL123456789'))).toEqual([]);
    expect(rc('87', '56', supplier('BE'))).toEqual([]);
    expect(rc('87', '56', supplier('US'))).toEqual([]);
    expect(rc('87', '57', supplier('CN'))).toEqual([]);
    expect(rc('88', '55', null)).toEqual([]);
    expect(rc('88', '55', supplier(null))).toEqual([]);
  });
  it('does not fit in Belgium', () => {
    expect(rc('88', '55', supplier('US'))).toEqual(['reverse_charge_country']);
    expect(rc('86', '55', supplier('BE'))).toEqual(['reverse_charge_country']);
    expect(rc('87', '56', supplier('FR'))).toEqual(['reverse_charge_country']);
    expect(rc('87', '57', supplier('BE'))).toEqual(['reverse_charge_country']);
  });
  it('fits or not in the Netherlands', () => {
    expect(rc('2a', '2a', supplier('NL'), 'NL')).toEqual([]);
    expect(rc('4b', '4b', supplier('BE'), 'NL')).toEqual([]);
    expect(rc('4a', '4a', supplier('US'), 'NL')).toEqual([]);
    expect(rc('2a', '2a', supplier('DE'), 'NL')).toEqual(['reverse_charge_country']);
    expect(rc('4b', '4b', supplier('US'), 'NL')).toEqual(['reverse_charge_country']);
    expect(rc('4a', '4a', supplier('IE'), 'NL')).toEqual(['reverse_charge_country']);
  });
});

describe('VAT on costs that usually give none back', () => {
  it('compares the code with the usual code of the account', () => {
    expect(kinds(entry({ lines: [line({ account: '614100 Autokosten', usualBps: 5000, bps: 5000 })] }))).toEqual([]);
    expect(kinds(entry({ lines: [line({ account: '614100 Autokosten', usualBps: 5000, bps: 3500 })] }))).toEqual([]);
    expect(kinds(entry({ lines: [line({ usualBps: null })] }))).toEqual([]);
    expect(kinds(entry({ deductedVatCents: 0, lines: [line({ account: '614000 Verzekeringen', usualBps: 0, bps: 0, mechanism: 'none' })] }))).toEqual([]);
  });
  it('is found when more is deducted', () => {
    const insurance = entryFindings(entry({ lines: [line(), line({ account: '614000 Verzekeringen', usualBps: 0 })] }), 'BE');
    expect(insurance.map((f) => f.kind)).toEqual(['unusual_deduction']);
    expect(insurance[0]!.message).toContain('614000 Verzekeringen');
    expect(entryFindings(entry({ lines: [line({ account: '614100 Autokosten', usualBps: 5000 })] }), 'BE')[0]!.message).toContain('50%');
  });
});

describe('VAT deducted without a document', () => {
  it('needs a document, except where the app keeps none', () => {
    expect(kinds(entry({ hasDocument: null, sourceType: 'manual' }))).toEqual([]);
    expect(kinds(entry({ hasDocument: false, deductedVatCents: 0, lines: [line({ mechanism: 'none', bps: 0 })] }))).toEqual([]);
    // A credit note gives VAT back to the state.
    expect(kinds(entry({ hasDocument: false, deductedVatCents: -2100 }))).toEqual([]);
    expect(kinds(entry({ hasDocument: false }))).toEqual(['deduction_without_document']);
    expect(entryFindings(entry({ hasDocument: false, sourceType: 'bank_transaction', sourceId: 't1' }), 'BE')[0]!.href).toBe('/rapporten/journaal?van=2026-02-03&tot=2026-02-03&bron=bank_transaction');
  });
});

describe('double payments', () => {
  const pay = (id: string, date: string, over: Partial<CheckedPayment> = {}): CheckedPayment => ({ id, date, amountCents: -12100, name: 'Leverancier', iban: 'BE68539007547034', reference: null, documentIds: [], booked: true, cost: true, ...over });
  const found = (...p: CheckedPayment[]) => doublePayments(p).map((f) => f.key.split(':')[2]);
  it('finds the same amount to the same account within two weeks', () => {
    expect(found(pay('a', '2026-02-01'), pay('b', '2026-02-10'))).toEqual(['b']);
    expect(doublePayments([pay('b', '2026-02-10', { booked: false }), pay('a', '2026-02-01')])[0]).toMatchObject({ kind: 'double_payment', date: '2026-02-10', fingerprint: 'a:12100', amountCents: 12100, href: '/bank' });
    expect(found(pay('a', '2026-02-10'), pay('b', '2026-02-10'), pay('c', '2026-02-11'))).toEqual(['b', 'c']);
  });
  it('finds the same reference for longer, but not a payment that keeps coming back', () => {
    const ref = { reference: '+++000/0000/00097+++' };
    expect(found(pay('a', '2026-02-01', ref), pay('b', '2026-03-15', { reference: '000000000097' }))).toEqual(['b']);
    expect(found(pay('a', '2026-01-01', ref), pay('b', '2026-02-01', ref), pay('c', '2026-03-01', ref))).toEqual([]);
    expect(found(pay('a', '2026-01-01', ref), pay('b', '2026-06-01', ref))).toEqual([]);
  });
  it('leaves out what is clearly something else', () => {
    expect(found(pay('a', '2026-02-01'), pay('b', '2026-03-01'))).toEqual([]);
    expect(found(pay('a', '2026-02-01'), pay('b', '2026-02-02', { amountCents: -12000 }))).toEqual([]);
    expect(found(pay('a', '2026-02-01'), pay('b', '2026-02-02', { iban: 'NL02ABNA0123456789' }))).toEqual([]);
    expect(found(pay('a', '2026-02-01', { iban: null }), pay('b', '2026-02-02', { iban: null }))).toEqual([]);
    expect(found(pay('a', '2026-02-01', { reference: 'F-1' }), pay('b', '2026-02-02', { reference: 'F-2' }))).toEqual([]);
    expect(found(pay('a', '2026-02-01', { documentIds: ['x'] }), pay('b', '2026-02-02', { documentIds: ['y'] }))).toEqual([]);
    expect(found(pay('a', '2026-02-01', { cost: false }), pay('b', '2026-02-02', { cost: false }))).toEqual([]);
    // Paid back.
    expect(found(pay('a', '2026-02-01'), pay('b', '2026-02-02'), pay('c', '2026-02-20', { amountCents: 12100, cost: false }))).toEqual([]);
  });
});

describe('vatCheck', () => {
  const facts = { home: 'BE' as const, from: '2026-02-01', to: '2026-02-28', payments: [], entries: [entry({ hasDocument: false })] };
  const said = { key: 'vat_check:deduction_without_document:e1', fingerprint: '2100', reason: 'Factuur zit in de map', by: 'An', at: '2026-03-01T10:00:00.000Z' };
  it('keeps an explanation as long as the facts are the same', () => {
    expect(vatCheck(facts, [said])).toMatchObject({ open: 0, findings: [{ explanation: said, outdatedExplanation: null }] });
    expect(vatCheck({ ...facts, entries: [entry({ hasDocument: false, deductedVatCents: 100 })] }, [said])).toMatchObject({ open: 1, findings: [{ explanation: null, outdatedExplanation: said }] });
  });
  it('only gives double payments whose last payment is in the period', () => {
    const p = (id: string, date: string): CheckedPayment => ({ id, date, amountCents: -500, name: null, iban: 'BE68539007547034', reference: null, documentIds: [], booked: true, cost: true });
    expect(vatCheck({ ...facts, entries: [], payments: [p('a', '2026-01-30'), p('b', '2026-02-02')] }, []).open).toBe(1);
    expect(vatCheck({ ...facts, entries: [], payments: [p('a', '2026-02-27'), p('b', '2026-03-02')] }, []).open).toBe(0);
  });
});
