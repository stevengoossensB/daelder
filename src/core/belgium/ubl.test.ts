import { describe, expect, it } from 'vitest';
import { type UblOptions, ublBytes, ublXml } from '../../../tests/helpers/ubl';
import { proposePurchase, purchaseTotals } from '../purchase';
import { vatCodeMap } from '../vat';
import { BELGIAN_VAT_CODES } from './seed-data';
import { UblError, isSameParty, looksLikeXml, parseUbl, storedUblSchema, ublExtraction } from './ubl';

const CODES = vatCodeMap(BELGIAN_VAT_CODES);
const ACCOUNTS = { fallbackExpense: 'KOST', prepayment: 'VOORUIT' };
const read = (o: UblOptions = {}) => ublExtraction(storedUblSchema.parse({ ...parseUbl(ublBytes(o)).invoice, otherBuyer: false }));
const propose = (o: UblOptions = {}) => proposePurchase({ extraction: read(o), remembered: null, codes: CODES, accounts: ACCOUNTS, country: 'BE' });
const rows = (o: UblOptions) => propose(o).lines.map((l) => [l.vatCode, l.amountCents, l.vatCents]);
const EU = { vatId: 'DE123456789', enterprise: null, country: 'DE' };
const US = { vatId: null, enterprise: null, country: 'US' };

describe('reading a UBL file', () => {
  it('takes every field from the file', () => {
    expect(read({ items: ['Folders A5', 'Visitekaartjes'], extra: '<cac:Delivery><cbc:ActualDeliveryDate>2026-02-08</cbc:ActualDeliveryDate></cac:Delivery>' })).toMatchObject({
      documentType: 'invoice',
      supplier: { name: 'Drukkerij Voorbeeld BV', vatId: 'BE0876543270', enterpriseNumber: '0876543270', countryCode: 'BE', iban: 'BE68539007547034', kvkNumber: null },
      invoiceNumber: 'E-2026-001', invoiceDate: '2026-02-10', deliveryDate: '2026-02-08', dueDate: '2026-03-12',
      currency: 'EUR', totalCents: 12100, amountDueCents: null, customerDetailsOnDocument: true, description: 'Folders A5, Visitekaartjes',
    });
  });

  it('gives the pdf inside it, and only when it is one', () => {
    const pdf = new TextEncoder().encode('%PDF-1.4\nvoorbeeld');
    expect(parseUbl(ublBytes({ pdf })).pdf).toEqual({ filename: 'factuur.pdf', bytes: pdf });
    expect(parseUbl(ublBytes({ pdf: new TextEncoder().encode('<html>geen pdf</html>') })).pdf).toBeNull();
  });

  it('reads prefixes, a byte order mark and the Peppol envelope', () => {
    const plain = ublXml();
    const prefixed = plain.replace('<Invoice xmlns=', '<ubl:Invoice xmlns:ubl=').replace('</Invoice>', '</ubl:Invoice>');
    const wrapped = `<sh:StandardBusinessDocument xmlns:sh="urn:x"><sh:StandardBusinessDocumentHeader/>${plain.replace(/<\?xml.*\?>/, '')}</sh:StandardBusinessDocument>`;
    for (const xml of [prefixed, `\uFEFF${plain}`, wrapped]) {
      const bytes = new TextEncoder().encode(xml);
      expect(looksLikeXml(bytes)).toBe(true);
      expect(parseUbl(bytes).invoice.totalCents).toBe(12100);
    }
    expect(looksLikeXml(new TextEncoder().encode('%PDF-1.7'))).toBe(false);
  });

  it('a foreign company number is never taken for a Belgian one', () => {
    const legal = '</cbc:RegistrationName><cbc:CompanyID>0876543270</cbc:CompanyID>';
    const xml = ublXml({ supplier: { vatId: null, enterprise: null, country: 'GB' } }).replace('</cbc:RegistrationName>', legal);
    expect(parseUbl(new TextEncoder().encode(xml)).invoice.supplier.enterpriseNumber).toBeNull();
  });

  it.each<[string, string, RegExp]>([
    ['an external entity', ublXml().replace('<Invoice', '<!DOCTYPE Invoice [<!ENTITY x SYSTEM "file:///etc/passwd">]><Invoice'), /DOCTYPE/],
    ['an unknown entity', ublXml({ id: '&x;' }), /entiteit/],
    ['a broken file', ublXml().slice(0, -20), /leesbaar/],
    ['other XML', '<Document xmlns="urn:x"/>', /geen factuur/],
    ['an Invoice of another kind', '<Invoice xmlns="urn:x"/>', /geen factuur/],
    ['self-billing', ublXml({ type: '389' }), /type 389/],
    ['a credit under the root of an invoice', ublXml({ type: '381' }), /type 381/],
    ['a negative credit note', ublXml({ creditNote: true, total: '-121.00' }), /negatieve/],
    ['three decimals', ublXml({ total: '121.005' }), /totaal inclusief btw/],
    ['no VAT breakdown', ublXml({ vat: [] }), /uitsplitsing/],
    ['an impossible date', ublXml({ issueDate: '2026-02-30' }), /factuurdatum/],
    ['another currency on an amount', ublXml().replace('TaxInclusiveAmount currencyID="EUR"', 'TaxInclusiveAmount currencyID="USD"'), /andere valuta/],
    ['a file full of elements', `<Invoice>${'<a/>'.repeat(200_001)}</Invoice>`, /te groot/],
  ])('refuses %s', (_n, xml, message) => {
    expect(() => parseUbl(new TextEncoder().encode(xml))).toThrow(UblError);
    expect(() => parseUbl(new TextEncoder().encode(xml))).toThrow(message);
  });

  it('refuses a file that is not UTF-8', () => expect(() => parseUbl(new Uint8Array([0x3c, 0x61, 0xff, 0xfe]))).toThrow(/UTF-8/));
});

describe('the proposal per VAT category (BE29)', () => {
  it.each<[string, UblOptions, unknown[][], RegExp | null]>([
    ['21%', {}, [['I21', 10000, 2100]], null],
    ['12%', { vat: [['S', '12.00', '100.00', '12.00']], total: '112.00' }, [['I12', 10000, 1200]], null],
    ['6%', { vat: [['S', '6', '100', '6']], total: '106.00' }, [['I6', 10000, 600]], null],
    ['0%', { vat: [['Z', '0', '100.00', '0.00']], total: '100.00' }, [['I0', 10000, undefined]], null],
    ['exempt', { vat: [['E', '0', '100.00', '0.00']], total: '100.00' }, [['IGEEN', 10000, undefined]], null],
    ['outside VAT', { vat: [['O', null, '100.00', '0.00']], total: '100.00' }, [['IGEEN', 10000, undefined]], null],
    ['rates and an exempt amount together', { vat: [['S', '21', '100.00', '21.00'], ['S', '6', '50.00', '3.00'], ['O', null, '10.00', '0.00']], total: '184.00' }, [['I21', 10000, 2100], ['I6', 5000, 300], ['IGEEN', 1000, undefined]], null],
    ['a medecontractant', { vat: [['AE', '0', '100.00', '0.00']], total: '100.00' }, [['IVERL', 10000, undefined]], /IVERL6/],
    ['a service from another EU country', { supplier: EU, vat: [['AE', '0', '100.00', '0.00']], total: '100.00' }, [['IEUD', 10000, undefined]], /IEUG/],
    ['an intra-Community purchase', { supplier: EU, vat: [['K', '0', '100.00', '0.00']], total: '100.00' }, [['IEUG', 10000, undefined]], /IEUD/],
    ['a service from outside the EU', { supplier: US, vat: [['AE', '0', '100.00', '0.00']], total: '100.00' }, [['IBEUD', 10000, undefined]], /buiten de EU/],
    ['a foreign rate', { supplier: EU, vat: [['S', '19', '100.00', '19.00']], total: '119.00' }, [['IGEEN', 11900, undefined]], /Buitenlandse btw/],
    ['a foreign 21% as well', { supplier: { vatId: 'NL123456789B01', enterprise: null, country: 'NL' } }, [['IGEEN', 12100, undefined]], /Buitenlandse btw/],
    ['a foreign supplier with a Belgian VAT number', { supplier: { country: 'NL' } }, [['I21', 10000, 2100]], null],
    ['an intra-Community sale by a Belgian supplier', { vat: [['K', '0', '100.00', '0.00']], total: '100.00' }, [['IGEEN', 10000, undefined]], /kan niet kloppen/],
    ['a foreign supplier without VAT', { supplier: US, vat: [['O', null, '100.00', '0.00']], total: '100.00' }, [['IGEEN', 10000, undefined]], /verlegde btw/],
    ['the Canary Islands', { vat: [['L', '7', '100.00', '7.00']], total: '107.00' }, [['IGEEN', 10700, undefined]], /categorie L/],
    ['VAT on a reverse charge', { vat: [['AE', '21', '100.00', '21.00']] }, [['IGEEN', 12100, undefined]], /categorie AE/],
  ])('%s', (_n, o, lines, note) => {
    const p = propose(o);
    expect(rows(o)).toEqual(lines);
    const notes = p.warnings.filter((w) => w.code === 'check_vat_category').map((w) => w.message);
    if (note) expect(notes).toEqual([expect.stringMatching(note)]);
    else expect(p.warnings).toEqual([]);
    expect(p.warnings.some((w) => w.code === 'totals_mismatch')).toBe(false);
  });

  it('a rate that Belgium does not have is proposed without deduction', () => {
    const p = propose({ vat: [['S', '19', '100.00', '19.00']], total: '119.00' });
    expect(p.lines.map((l) => [l.vatCode, l.amountCents])).toEqual([['IGEEN', 11900]]);
    expect(p.warnings.map((w) => w.code)).toEqual(['unknown_rate']);
  });

  it.each<[string, UblOptions, unknown[][]]>([
    ['21%', {}, [['I21', -10000, -2100]]],
    ['an intra-Community purchase', { supplier: EU, vat: [['K', '0', '100.00', '0.00']], total: '100.00' }, [['IEUG', -10000, undefined]]],
  ])('a credit note is negative: %s', (_n, o, lines) => expect(rows({ ...o, creditNote: true })).toEqual(lines));

  it('a prepayment and a rounding become their own lines and the total is what must be paid', () => {
    const p = propose({ total: '121.00', prepaid: '20.00', rounding: '0.02', payable: '101.02' });
    expect(p.lines.map((l) => [l.accountId, l.description, l.amountCents])).toEqual([['KOST', 'Drukwerk', 10000], ['KOST', 'Afronding', 2], ['VOORUIT', 'Verrekende vooruitbetaling', -2000]]);
    expect(purchaseTotals(p.lines, CODES).totalCents).toBe(10102);
    expect(p.warnings.map((w) => w.code)).toEqual(['prepayment_settled']);
  });

  it('says when the lines do not add up to the total', () => expect(propose({ total: '125.00' }).warnings.map((w) => w.code)).toEqual(['totals_mismatch']));

  it('keeps what the supplier\'s account asks for, such as the limited deduction of a car', () => {
    const p = proposePurchase({ extraction: read(), remembered: { accountId: 'AUTO', vatCode: null, accountVatCode: 'I21A35' }, codes: CODES, accounts: ACCOUNTS, country: 'BE' });
    expect(p.lines.map((l) => [l.accountId, l.vatCode, l.vatCents])).toEqual([['AUTO', 'I21A35', 2100]]);
  });
});

describe('whose invoice it is', () => {
  const own = { vatId: 'BE0999999922', enterpriseNumber: '0999999922' };
  it.each([
    [{ vatId: 'BE0999999922', enterpriseNumber: null }, own, true],
    [{ vatId: null, enterpriseNumber: '0999999922' }, { vatId: 'BE0999999922', enterpriseNumber: null }, true],
    [{ vatId: 'BE0876543270', enterpriseNumber: null }, own, false],
    [{ vatId: null, enterpriseNumber: null }, own, null],
    [own, { vatId: null, enterpriseNumber: null }, null],
  ])('%o against %o: %s', (party, mine, expected) => expect(isSameParty(party, mine)).toBe(expected));
});
