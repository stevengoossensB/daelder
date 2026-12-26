import { describe, expect, it } from 'vitest';
import { type FeeIdentity, feeSlip, isNationalNumber, paidFee } from './fee-slips';

const person: FeeIdentity = { kind: 'individual', name: 'Peeters', firstName: 'An', street: 'Kerkstraat', number: '1', box: '', postalCode: '9000', city: 'Gent', country: 'BE', nationalNumber: '85073003328', enterpriseNumber: null };

describe('fee slips', () => {
  it('checks a national number, also after 2000', () => {
    expect(isNationalNumber('85073003328')).toBe(true);
    expect(isNationalNumber('85073003329')).toBe(false);
    // 97 - (2000000000 + 010101001) mod 97 for somebody born in 2001
    const base = '010101001';
    const check = String(97 - (Number(`2${base}`) % 97)).padStart(2, '0');
    expect(isNationalNumber(base + check)).toBe(true);
    expect(isNationalNumber('8507300332')).toBe(false);
  });

  it('takes the fee part without VAT out of a payment', () => {
    // 1.210,00 paid of an invoice with 800,00 fees and 200,00 other costs, VAT 210,00
    expect(paidFee({ paidCents: 121_000, totalCents: 121_000, feeCents: 80_000 })).toBe(80_000);
    expect(paidFee({ paidCents: 60_500, totalCents: 121_000, feeCents: 80_000 })).toBe(40_000);
    expect(paidFee({ paidCents: -12_100, totalCents: -12_100, feeCents: -10_000 })).toBe(-10_000);
    expect(paidFee({ paidCents: 1, totalCents: 0, feeCents: 0 })).toBe(0);
  });

  it('needs no slip for what is invoiced, nor up to 250 euro', () => {
    const base = { invoicedCents: 500_000, otherCents: 25_000, decision: null, identity: person };
    expect(feeSlip(base)).toMatchObject({ needed: false, amountCents: 25_000, ready: true });
    expect(feeSlip({ ...base, otherCents: 25_001 })).toMatchObject({ needed: true, feeCents: 25_001, commissionCents: 0, totalCents: 25_001, ready: false, missing: ['Bevestig dat deze fiche nodig is.'] });
    const all = feeSlip({ ...base, decision: { slip: 'all', box: 'commission', benefitCents: 100, expenseCents: 50, reason: 'x' } });
    expect(all).toMatchObject({ needed: true, commissionCents: 525_000, feeCents: 0, totalCents: 525_150, ready: true });
    expect(feeSlip({ ...base, otherCents: 90_000, decision: { slip: 'none', box: 'fee', benefitCents: 0, expenseCents: 0, reason: 'x' } })).toMatchObject({ needed: false, ready: true });
    expect(feeSlip({ ...base, invoicedCents: 0, otherCents: -5 })).toMatchObject({ needed: false, amountCents: 0 });
  });

  it('is not ready without a complete identity', () => {
    const decision = { slip: 'auto', box: 'fee', benefitCents: 0, expenseCents: 0, reason: '' } as const;
    const base = { invoicedCents: 0, otherCents: 100_000, decision };
    expect(feeSlip({ ...base, identity: null }).missing).toEqual(['Vul in wie de begunstigde is.']);
    expect(feeSlip({ ...base, identity: { ...person, nationalNumber: null, street: '' } }).missing).toEqual(['Vul het volledige adres in.', 'Vul het rijksregisternummer of het ondernemingsnummer in.']);
    expect(feeSlip({ ...base, identity: { ...person, nationalNumber: null, country: 'CH' } }).ready).toBe(true);
    expect(feeSlip({ ...base, identity: { ...person, kind: 'company', firstName: '' } }).missing).toEqual(['Vul het ondernemingsnummer in.']);
  });
});
