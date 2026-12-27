import { randomUUID } from 'node:crypto';
import { type ExtractionAnswer } from '../../src/core/purchase';
import { MOCK_ANSWER, mockExtractor, setExtractor } from '../../src/lib/extraction';

/** A small valid-looking PDF; `tag` makes the bytes (and so the sha256) unique. Invented content. */
export function pdfBytes(tag: string = randomUUID()): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`%PDF-1.4\n% ${tag}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`);
}

/** The mock answer with overrides (invented supplier data, never from fixtures/). */
export function answer(overrides: Partial<ExtractionAnswer> = {}): ExtractionAnswer {
  return { ...structuredClone(MOCK_ANSWER), ...overrides };
}

/** Every following extraction returns `raw` (anything, also invalid answers). */
export function extractorAnswers(raw: unknown): void {
  setExtractor(mockExtractor(raw));
}

/** Every following extraction fails with this error. */
export function extractorFails(message: string): void {
  setExtractor({
    model: 'mock',
    promptVersion: 'test',
    async extract() {
      throw new Error(message);
    },
  });
}

/**
 * A real one-page PDF with this text, for reading without AI. A new column starts after two or more spaces, at its
 * place in the line. ASCII only. Invented content.
 */
export function textPdf(text: string, tag: string = randomUUID()): Uint8Array<ArrayBuffer> {
  const draw = text.split('\n').flatMap((line, row) =>
    [...line.matchAll(/\S+(?: \S+)*/g)].map((m) => `1 0 0 1 ${40 + m.index * 7} ${790 - row * 14} Tm (${m[0].replace(/[\\()]/g, '\\$&')}) Tj`),
  );
  const stream = `BT /F1 9 Tf\n${draw.join('\n')}\nET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = `%PDF-1.4\n% ${tag}\n`;
  const offsets = objects.map((o, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

/** The text of an invoice for EUR 121,00 with 21% VAT; `number` keeps documents apart. */
export const invoiceText = (number: string, supplier = 'Voorbeeld Hosting B.V.', vatId = 'NL000099998B57') => `${supplier}
KVK 12345678     Btw-id ${vatId}
Factuurnummer    Factuurdatum    Vervaldatum
${number.padEnd(17)}02-03-2026      16-03-2026
Hosting maart                  100,00
Subtotaal                      100,00
Btw 21%                        21,00
Totaal incl. btw               121,00`;

/** An e-invoice (UBL) for EUR 121,00 with 21% VAT, with a pdf inside when given. */
export function ublInvoice(number: string, options: { pdf?: Uint8Array; vatId?: string; supplier?: string } = {}): Uint8Array<ArrayBuffer> {
  const pdf = options.pdf
    ? `<cac:AdditionalDocumentReference><cbc:ID>1</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="factuur.pdf">${Buffer.from(options.pdf).toString('base64')}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`
    : '';
  return new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
<cbc:ID>${number}</cbc:ID><cbc:IssueDate>2026-03-02</cbc:IssueDate><cbc:DueDate>2026-03-16</cbc:DueDate><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>${pdf}
<cac:AccountingSupplierParty><cac:Party><cac:PartyName><cbc:Name>${options.supplier ?? 'Voorbeeld Hosting B.V.'}</cbc:Name></cac:PartyName><cac:PostalAddress><cac:Country><cbc:IdentificationCode>NL</cbc:IdentificationCode></cac:Country></cac:PostalAddress><cac:PartyTaxScheme><cbc:CompanyID>${options.vatId ?? 'NL000099998B57'}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme></cac:Party></cac:AccountingSupplierParty>
<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">21.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">100.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">21.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>
<cac:LegalMonetaryTotal><cbc:TaxInclusiveAmount currencyID="EUR">121.00</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">121.00</cbc:PayableAmount></cac:LegalMonetaryTotal>
<cac:InvoiceLine><cac:Item><cbc:Name>Hosting maart</cbc:Name></cac:Item></cac:InvoiceLine>
</Invoice>`);
}
