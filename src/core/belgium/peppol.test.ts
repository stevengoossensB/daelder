import { describe, expect, it } from 'vitest';
import { ublXml } from '../../../tests/helpers/ubl';
import { billingService, companyOf, eInvoiceAddresses, isSameEInvoice, shownPeppolStatus } from './peppol';

const INVOICE = 'busdox-docid-qns::urn:oasis:names:specification:ubl:schema:xsd:Invoice-2::Invoice##urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0::2.1';
const CREDIT = INVOICE.replace('Invoice-2::Invoice', 'CreditNote-2::CreditNote');
const PROCESS = 'cenbii-procid-ubl::urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';

describe('billingService', () => {
  it('gives the identifiers for the kind of document', () => {
    const services = [{ documentType: CREDIT, process: PROCESS }, { documentType: INVOICE, process: PROCESS }];
    expect(billingService(services, 'invoice')).toEqual({ documentType: INVOICE, processType: PROCESS });
    expect(billingService(services, 'credit_note')).toEqual({ documentType: CREDIT, processType: PROCESS });
  });

  it('takes the identifiers with or without their scheme, and always sends them with it', () => {
    const bare = [{ documentType: INVOICE.slice('busdox-docid-qns::'.length), process: PROCESS.slice('cenbii-procid-ubl::'.length) }];
    expect(billingService(bare, 'invoice')).toEqual({ documentType: INVOICE, processType: PROCESS });
  });

  it('is null for who receives something else only', () => {
    expect(billingService([{ documentType: CREDIT, process: PROCESS }], 'invoice')).toBeNull();
    expect(billingService([{ documentType: INVOICE, process: 'cenbii-procid-ubl::urn:fdc:peppol.eu:2017:poacc:selfbilling:01:1.0' }], 'invoice')).toBeNull();
    expect(billingService([], 'invoice')).toBeNull();
  });
});

describe('companyOf', () => {
  it.each([
    ['0208:0999999922', '0999999922'],
    ['iso6523-actorid-upis::0208:0999999922', '0999999922'],
    ['9925:be0999999922', '0999999922'],
    ['9925:BE0999999922', '0999999922'],
    ['0106:12345678', null],
    ['9925:TIGRON', null],
    ['', null],
  ])('%s', (id, number) => expect(companyOf(id)).toBe(number));
});

describe('the addresses in an e-invoice', () => {
  const xml = ublXml({ id: 'F-1' }).replace('</cac:AccountingCustomerParty>', '</cac:AccountingCustomerParty>');
  it('are read from the endpoints', () => {
    const withBuyer = xml.replace(/(<cac:AccountingCustomerParty>\s*<cac:Party>)/, '$1<cbc:EndpointID schemeID="0208">0999999922</cbc:EndpointID>');
    expect(eInvoiceAddresses(withBuyer)).toEqual({ sender: '0208:0876543270', recipient: '0208:0999999922' });
  });
  it('are refused when one is missing', () => {
    expect(() => eInvoiceAddresses(xml)).toThrow(/adres/);
  });
});

describe('isSameEInvoice', () => {
  const a = ublXml({ id: 'F-1', issueDate: '2026-02-01' });
  it('looks at the kind, number, date and seller', () => {
    expect(isSameEInvoice(a, a.replace(/>\s+</g, '><'))).toBe(true);
    expect(isSameEInvoice(a, ublXml({ id: 'F-2', issueDate: '2026-02-01' }))).toBe(false);
    expect(isSameEInvoice(a, ublXml({ id: 'F-1', issueDate: '2026-02-02' }))).toBe(false);
    expect(isSameEInvoice(a, ublXml({ id: 'F-1', issueDate: '2026-02-01', creditNote: true }))).toBe(false);
    expect(isSameEInvoice(a, ublXml({ id: 'F-1', issueDate: '2026-02-01', supplier: { enterprise: '0123456749' } }))).toBe(false);
  });
  it('is null when the other one cannot be read, because then nobody knows', () => {
    expect(isSameEInvoice(a, 'geen xml')).toBeNull();
  });
});

it('a message that stays "sending" was interrupted', () => {
  const now = new Date('2026-12-29T12:00:00Z');
  expect(shownPeppolStatus('sending', new Date('2026-12-29T11:58:00Z'), now)).toBe('sending');
  expect(shownPeppolStatus('sending', new Date('2026-12-29T11:50:00Z'), now)).toBe('unknown');
  expect(shownPeppolStatus('sent', new Date('2020-01-01T00:00:00Z'), now)).toBe('sent');
});
