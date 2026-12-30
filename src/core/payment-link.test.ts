import { describe, expect, it } from 'vitest';
import { MAX_PAYMENT_LINK, fillPaymentLink, hasPaymentAmount, normalizePaymentLink, paymentLinkErrors, paymentLinkHost, paymentLinkQrText, printedPaymentLink } from './payment-link';

const values = { totalCents: 123456, number: '2026-0042' };

describe('fillPaymentLink', () => {
  it('fills in the amount with a point, the amount in cents and the number', () => {
    expect(fillPaymentLink('https://pay.example/i?amount={bedrag}&cents={bedrag_centen}&ref={factuurnummer}', values)).toBe('https://pay.example/i?amount=1234.56&cents=123456&ref=2026-0042');
  });

  it.each([
    [5, '0.05'],
    [50, '0.50'],
    [100, '1.00'],
    [99_999_999_999, '999999999.99'],
  ])('writes %i cents as %s', (totalCents, text) => {
    expect(fillPaymentLink('https://pay.example/{bedrag}', { ...values, totalCents })).toBe(`https://pay.example/${text}`);
  });

  it('encodes a value, so that a number can never change the address', () => {
    expect(fillPaymentLink('https://pay.example/{factuurnummer}?ref={factuurnummer}', { ...values, number: 'F 26/0042&x=1#a' })).toBe(
      'https://pay.example/F%2026%2F0042%26x%3D1%23a?ref=F%2026%2F0042%26x%3D1%23a',
    );
  });

  it('fills in the kind of link BTCPay Server takes, and leaves one of Mollie alone', () => {
    const btcpay = 'https://pay.example.com/api/v1/invoices?storeId=ABC&price={bedrag}&currency=EUR&orderId={factuurnummer}';
    expect(paymentLinkErrors(btcpay)).toEqual([]);
    expect(fillPaymentLink(btcpay, values)).toBe('https://pay.example.com/api/v1/invoices?storeId=ABC&price=1234.56&currency=EUR&orderId=2026-0042');
    const mollie = 'https://payment-links.mollie.com/payment/abc123XYZ';
    expect(paymentLinkErrors(mollie)).toEqual([]);
    expect(fillPaymentLink(mollie, values)).toBe(mollie);
  });

  it('leaves a link without fields as it is', () => {
    expect(fillPaymentLink('https://pay.example/r/abc?x=%20y', values)).toBe('https://pay.example/r/abc?x=%20y');
  });
});

describe('normalizePaymentLink', () => {
  it('drops the spaces around it and gives back the braces a browser encoded', () => {
    expect(normalizePaymentLink('  https://pay.example/?a=%7Bbedrag%7D&b=%7bfactuurnummer%7d ')).toBe('https://pay.example/?a={bedrag}&b={factuurnummer}');
  });

  it('gives back a field with a typing error too, so that it is refused', () => {
    expect(paymentLinkErrors(normalizePaymentLink('https://pay.example/?a=%7Btotaal%7D&b=%7BBedrag%7D')).join(' ')).toContain('{totaal}, {Bedrag}');
    // Braces that belong to the link itself.
    expect(normalizePaymentLink('https://pay.example/?a=%7B%22x%22:1%7D')).toBe('https://pay.example/?a=%7B%22x%22:1%7D');
  });
});

describe('paymentLinkErrors', () => {
  it.each([
    'https://pay.example/r/abc',
    'https://pay.example',
    'HTTPS://pay.example/x',
    'https://btcpay.example:8443/api/v1/invoices?storeId=a&price={bedrag}&currency=EUR&orderId={factuurnummer}',
    'https://pay.example/x#{bedrag_centen}',
  ])('accepts %s', (link) => {
    expect(paymentLinkErrors(link)).toEqual([]);
  });

  it.each([
    ['http://pay.example/x', 'https://'],
    ['pay.example/x', 'https://'],
    ['javascript:alert(1)', 'https://'],
    ['https:/pay.example/x', 'https://'],
    ['https:\\\\pay.example', 'https://'],
    ['https://', 'geen geldig adres'],
    ['https://pay example/x', 'spatie'],
    ['https://pay.example/x\ny', 'spatie'],
    ['https://pay.example/\u200bx', 'spatie'],
    ['https://user:secret@pay.example/', 'gebruikersnaam'],
    ['https://pay.example@evil.example/', 'gebruikersnaam'],
    ['https://{factuurnummer}.example/', 'voor de eerste /'],
    ['https://pay.example{bedrag}/', 'voor de eerste /'],
    ['https://localhost/x', 'geen geldig adres'],
    ['https://localhost./x', 'geen geldig adres'],
    ['https://192.168.1.1/x', 'geen geldig adres'],
    ['https://0x7f.1/x', 'geen geldig adres'],
    ['https://2130706433/x', 'geen geldig adres'],
    ['https://[::1]/x', 'geen geldig adres'],
    ['https:///pay.example/x', 'geen geldig adres'],
    ['https:///{factuurnummer}.example/x', 'geen geldig adres'],
    ['https:///{bedrag}/x', 'geen geldig adres'],
  ])('refuses %j', (link, message) => {
    expect(paymentLinkErrors(link).join(' ')).toContain(message);
  });

  it('names a field that does not exist, also with capitals or one brace missing', () => {
    expect(paymentLinkErrors('https://pay.example/?a={totaal}&b={Bedrag}').join(' ')).toContain('{totaal}, {Bedrag}');
    expect(paymentLinkErrors('https://pay.example/?a={bedrag').join(' ')).toContain('accolade');
    expect(paymentLinkErrors('https://pay.example/?a=bedrag}').join(' ')).toContain('accolade');
  });

  it('has a longest length', () => {
    const start = 'https://pay.example/';
    expect(paymentLinkErrors(start + 'a'.repeat(MAX_PAYMENT_LINK - start.length))).toEqual([]);
    expect(paymentLinkErrors(start + 'a'.repeat(MAX_PAYMENT_LINK - start.length + 1)).join(' ')).toContain('1000 tekens');
  });
});

describe('printedPaymentLink', () => {
  const invoice = { kind: 'invoice', pasted: null, fixed: 'https://fixed.example/{bedrag}', totalCents: 12100, number: '1' } as const;
  it('is the fixed link, or the pasted one when there is one', () => {
    expect(printedPaymentLink(invoice)).toBe('https://fixed.example/121.00');
    expect(printedPaymentLink({ ...invoice, pasted: 'https://pasted.example/' })).toBe('https://pasted.example/');
    expect(printedPaymentLink({ ...invoice, fixed: null })).toBeNull();
  });

  it('is not there when there is nothing to pay', () => {
    expect(printedPaymentLink({ ...invoice, totalCents: 0 })).toBeNull();
    expect(printedPaymentLink({ ...invoice, totalCents: -1 })).toBeNull();
    expect(printedPaymentLink({ ...invoice, kind: 'credit_note' })).toBeNull();
  });
});

describe('paymentLinkHost', () => {
  it('is what the browser goes to, also with fields in the link', () => {
    expect(paymentLinkHost('https://Pay.Example:8443/x?a={bedrag}')).toBe('pay.example:8443');
  });

  it('shows look-alike letters for what they are', () => {
    expect(paymentLinkHost('https://\u0440ay.example/')).toMatch(/^xn--[a-z0-9-]+\.example$/);
  });

  it('is null for what is no link', () => {
    expect(paymentLinkHost('bank')).toBeNull();
  });
});

describe('hasPaymentAmount', () => {
  it('knows whether the amount comes in the link', () => {
    expect(['https://a.example/{bedrag}', 'https://a.example/{bedrag_centen}', 'https://a.example/{factuurnummer}', 'https://a.example/bedrag'].map(hasPaymentAmount)).toEqual([true, true, false, false]);
  });
});

describe('paymentLinkQrText', () => {
  it('is the link, unless a phone could not read the code from paper', () => {
    expect(paymentLinkQrText('https://pay.example/x')).toBe('https://pay.example/x');
    expect(paymentLinkQrText(`https://pay.example/${'a'.repeat(392)}`)).not.toBeNull();
    expect(paymentLinkQrText(`https://pay.example/${'a'.repeat(393)}`)).toBeNull();
  });
});
