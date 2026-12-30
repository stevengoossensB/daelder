/** Invented e-invoices in UBL 2.1, laid out like Peppol BIS Billing 3. */

export interface UblOptions {
  creditNote?: boolean;
  type?: string;
  id?: string;
  issueDate?: string;
  extra?: string;
  supplier?: { name?: string; vatId?: string | null; enterprise?: string | null; country?: string };
  buyer?: { name?: string; vatId?: string | null };
  currency?: string;
  /** Category, rate, base and VAT as text, the way the file states them. */
  vat?: [category: string, percent: string | null, base: string, vat: string][];
  total?: string;
  payable?: string;
  prepaid?: string;
  rounding?: string;
  pdf?: Uint8Array | null;
  items?: string[];
  iban?: string;
  paymentId?: string;
}

export const UBL_SUPPLIER = { name: 'Drukkerij Voorbeeld BV', vatId: 'BE0876543270', enterprise: '0876543270', country: 'BE' };

export function ublXml(o: UblOptions = {}): string {
  const root = o.creditNote ? 'CreditNote' : 'Invoice';
  const s = { ...UBL_SUPPLIER, ...o.supplier };
  const b = { name: 'Frugal Test Eenmanszaak', vatId: 'BE0999999922', ...o.buyer };
  const cur = o.currency ?? 'EUR';
  const vat = o.vat ?? [['S', '21', '100.00', '21.00']];
  const money = (name: string, v: string) => `<cbc:${name} currencyID="${cur}">${v}</cbc:${name}>`;
  const total = o.total ?? '121.00';
  const party = (p: { name: string; vatId: string | null; enterprise?: string | null; country: string }) => `<cac:Party>
      ${p.enterprise ? `<cbc:EndpointID schemeID="0208">${p.enterprise}</cbc:EndpointID>` : ''}
      <cac:PostalAddress><cbc:StreetName>Voorbeeldstraat 1</cbc:StreetName><cbc:CityName>Gent</cbc:CityName><cac:Country><cbc:IdentificationCode>${p.country}</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
      ${p.vatId ? `<cac:PartyTaxScheme><cbc:CompanyID>${p.vatId}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : ''}
      <cac:PartyLegalEntity><cbc:RegistrationName>${p.name}</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID>
  <cbc:ID>${o.id ?? 'E-2026-001'}</cbc:ID>
  <cbc:IssueDate>${o.issueDate ?? '2026-02-10'}</cbc:IssueDate>
  ${o.creditNote ? '' : '<cbc:DueDate>2026-03-12</cbc:DueDate>'}
  <cbc:${root}TypeCode>${o.type ?? (o.creditNote ? '381' : '380')}</cbc:${root}TypeCode>
  <cbc:DocumentCurrencyCode>${cur}</cbc:DocumentCurrencyCode>
  ${o.pdf ? `<cac:AdditionalDocumentReference><cbc:ID>pdf</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="factuur.pdf">${Buffer.from(o.pdf).toString('base64')}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>` : ''}
  <cac:AccountingSupplierParty>${party(s)}</cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>${party({ ...b, country: 'BE' })}</cac:AccountingCustomerParty>
  ${o.extra ?? ''}
  <cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode>${o.paymentId ? `<cbc:PaymentID>${o.paymentId}</cbc:PaymentID>` : ''}<cac:PayeeFinancialAccount><cbc:ID>${o.iban ?? 'BE68 5390 0754 7034'}</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>
  <cac:TaxTotal>${money('TaxAmount', '0.00')}
    ${vat.map(([c, p, base, v]) => `<cac:TaxSubtotal>${money('TaxableAmount', base)}${money('TaxAmount', v)}<cac:TaxCategory><cbc:ID>${c}</cbc:ID>${p === null ? '' : `<cbc:Percent>${p}</cbc:Percent>`}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`).join('\n    ')}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>${money('TaxInclusiveAmount', total)}${o.prepaid ? money('PrepaidAmount', o.prepaid) : ''}${o.rounding ? money('PayableRoundingAmount', o.rounding) : ''}${money('PayableAmount', o.payable ?? total)}</cac:LegalMonetaryTotal>
  ${(o.items ?? ['Drukwerk']).map((n, i) => `<cac:${root}Line><cbc:ID>${i + 1}</cbc:ID><cac:Item><cbc:Name>${n}</cbc:Name></cac:Item></cac:${root}Line>`).join('')}
</${root}>`;
}

export const ublBytes = (o: UblOptions = {}): Uint8Array<ArrayBuffer> => new TextEncoder().encode(ublXml(o));
