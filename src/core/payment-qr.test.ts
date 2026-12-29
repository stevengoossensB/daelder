import { describe, expect, it } from 'vitest';
import { paymentQrText } from './payment-qr';

// EPC069-12 v3.1, section 2.2: https://www.europeanpaymentscouncil.eu/document-library/guidance-documents/quick-response-code-guidelines-enable-data-capture-initiation
const invoice = { name: 'Studio Voorbeeld', iban: 'NL91ABNA0417164300', amountCents: 123456, description: '2026-0012' };

describe('paymentQrText', () => {
  it('has the elements of the standard in their order, without a separator at the end', () => {
    expect(paymentQrText(invoice)).toBe('BCD\n002\n1\nSCT\n\nStudio Voorbeeld\nNL91ABNA0417164300\nEUR1234.56\n\n\n2026-0012');
  });

  it('puts a Belgian structured communication in its own field, instead of the description (BE63)', () => {
    expect(paymentQrText({ ...invoice, description: '', belgianCommunication: '+++020/2600/12345+++' })).toBe('BCD\n002\n1\nSCT\n\nStudio Voorbeeld\nNL91ABNA0417164300\nEUR1234.56\n\n+++020/2600/12345+++');
  });

  it('writes the amount from cents, always with two decimals and without separators', () => {
    const amount = (amountCents: number) => paymentQrText({ ...invoice, amountCents })?.split('\n')[7];
    expect(amount(1)).toBe('EUR0.01');
    expect(amount(1230)).toBe('EUR12.30');
    expect(amount(100000)).toBe('EUR1000.00');
    expect(amount(99_999_999_999)).toBe('EUR999999999.99');
  });

  it('has no code for an amount the standard does not allow', () => {
    for (const amountCents of [0, -100, 100_000_000_000, 12.5]) expect(paymentQrText({ ...invoice, amountCents })).toBeNull();
  });

  it('takes an IBAN with spaces, and has no code without a valid one', () => {
    expect(paymentQrText({ ...invoice, iban: 'nl91 abna 0417 1643 00' })?.split('\n')[6]).toBe('NL91ABNA0417164300');
    for (const iban of [null, '', 'NL92ABNA0417164300']) expect(paymentQrText({ ...invoice, iban })).toBeNull();
  });

  it('has no code for an account outside the EEA, which would need a BIC', () => {
    for (const iban of ['DE89370400440532013000', 'NO9386011117947']) expect(paymentQrText({ ...invoice, iban }), iban).not.toBeNull();
    for (const iban of ['CH9300762011623852957', 'GB29NWBK60161331926819']) expect(paymentQrText({ ...invoice, iban }), iban).toBeNull();
  });

  it('never cuts a name or description that is too long, but leaves the code out', () => {
    expect(paymentQrText({ ...invoice, name: 'a'.repeat(70) })).not.toBeNull();
    expect(paymentQrText({ ...invoice, name: 'a'.repeat(71) })).toBeNull();
    expect(paymentQrText({ ...invoice, name: '  ' })).toBeNull();
    expect(paymentQrText({ ...invoice, description: 'a'.repeat(140) })).not.toBeNull();
    expect(paymentQrText({ ...invoice, description: 'a'.repeat(141) })).toBeNull();
  });

  it('counts the limit of 331 bytes in UTF-8, not in characters', () => {
    // 70 + 140 characters fit, but not when each takes two or three bytes.
    expect(paymentQrText({ ...invoice, name: 'é'.repeat(70), description: 'é'.repeat(70) })).not.toBeNull();
    expect(paymentQrText({ ...invoice, name: 'é'.repeat(70), description: '€'.repeat(70) })).toBeNull();
  });

  it('keeps a line break in the name from shifting the elements after it', () => {
    expect(paymentQrText({ ...invoice, name: 'Studio\r\nVoorbeeld ' })?.split('\n')[5]).toBe('Studio Voorbeeld');
  });
});
