import { renderSVG } from 'uqr';
import { formatEnterpriseNumber, structuredCommunication } from '@/core/belgium/identifiers';
import { belgianInvoiceLabels, belgianVatNote, invoiceLabelsFor } from '@/core/belgium/invoice-language';
import { type BookkeepingCountry } from '@/core/countries';
import { type InvoiceLanguage, countryName, formatInvoiceAmount, formatInvoiceDate, formatInvoiceQuantity, formatInvoiceRate, vatCodeLabel, vatNote } from '@/core/invoice-language';
import { type LegalForm } from '@/core/legal-forms';
import { PAYMENT_LINK_QR_VERSION, paymentLinkHost, paymentLinkQrText } from '@/core/payment-link';
import { paymentQrText } from '@/core/payment-qr';
import { signedAmount } from '@/core/sales-invoice';
import { isReverseCharged } from '@/core/vat';

/** Everything printed on a sales invoice or credit note. Final invoices are rendered from their snapshot. */
export interface InvoiceView {
  language: InvoiceLanguage;
  kind: 'invoice' | 'credit_note';
  status: 'draft' | 'final';
  number: string | null;
  invoiceDate: string;
  deliveryDate: string | null;
  dueDate: string | null;
  reference: string | null;
  notes: string | null;
  /** Final invoices only (B223). */
  paymentLink?: string | null;
  seller: SellerSnapshot;
  buyer: BuyerSnapshot;
  lines: { description: string; quantityMilli: number; unit: string | null; unitPriceCents: number; lineTotalCents: number; vatRateBps: number; vatCode: string }[];
  vat: VatSnapshot;
  subtotalCents: number;
  vatCents: number;
  totalCents: number;
  logoDataUri?: string | null;
}

export interface SellerSnapshot {
  name: string;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  countryCode: string;
  kvkNumber: string | null;
  /** Only set for a Belgian seller, whose invoice differs in a few places (BE9). */
  bookkeepingCountry?: BookkeepingCountry;
  enterpriseNumber?: string | null;
  /** A company adds RPR to its number. */
  legalForm?: LegalForm;
  vatId: string | null;
  iban: string | null;
  /** Absent when not filled in, and on invoices from before B194. */
  bic?: string;
  bankName?: string;
  email: string | null;
  phone: string | null;
  invoiceFooter: string | null;
  logoDocumentId: string | null;
  /** Print a SEPA QR code (B193). Absent on every other invoice. */
  paymentQr?: true;
}

export interface BuyerSnapshot {
  companyName: string;
  attention: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  countryCode: string;
  vatId: string | null;
  kvkNumber: string | null;
  /** Only set by a Belgian seller. */
  enterpriseNumber?: string | null;
  /** Only when it is printed (B197). */
  customerNumber?: string;
}

export interface VatSnapshot {
  perCode: {
    code: string;
    name: string;
    rateBps: number;
    mechanism: 'charged' | 'reverse_charge' | 'none';
    baseCents: number;
    vatCents: number;
    note: string | null;
    /** Whether the lines show the rate, or a dash (B235). Absent on invoices made final before this was stored: those show the rate. */
    hasRate?: boolean;
  }[];
  credited: { number: string; invoiceDate: string } | null;
  /** The seller files no VAT returns: nothing about VAT is printed (B110). Absent on every other invoice. */
  withoutVat?: true;
  /** The unit of each line, in line order. Absent on invoices made final before this was stored. */
  units?: (string | null)[];
}

const esc = (s: string | null | undefined) =>
  (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

function address(p: { addressLine1: string | null; addressLine2: string | null; postalCode: string | null; city: string | null; countryCode: string }, home: string, language: InvoiceLanguage): string {
  const lines = [p.addressLine1, p.addressLine2, [p.postalCode, p.city].filter(Boolean).join('  ')];
  if (p.countryCode !== home) lines.push(countryName(language, p.countryCode));
  return lines.filter((l) => l && l.trim()).map(esc).join('<br>');
}

/** The account to pay to. Only a customer in another country needs the BIC and the name of the bank (B194). */
function account(v: InvoiceView): string {
  const s = v.seller;
  if (!s.iban) return '';
  const { colon, bank } = invoiceLabelsFor(s.bookkeepingCountry, v.language);
  const abroad = v.buyer.countryCode !== s.countryCode;
  return `<br>IBAN${colon}${esc(s.iban)}${abroad && s.bic ? `<br>BIC${colon}${esc(s.bic)}` : ''}${abroad && s.bankName ? `<br>${esc(bank)}${colon}${esc(s.bankName)}` : ''}`;
}

/** What the customer pays under. A Belgian invoice has a structured communication (BE9). */
const payUnder = (v: InvoiceView): string | null => (v.seller.bookkeepingCountry === 'BE' && v.number ? structuredCommunication(v.number) : null) ?? v.number;

/** Belgian banks read their structured communication from its own field in the code; a bank elsewhere gets it as text (BE63). */
function qrReference(v: InvoiceView, number: string): { description: string; belgianCommunication?: string } {
  const description = payUnder(v) ?? number;
  return description !== number && v.buyer.countryCode === 'BE' ? { description: '', belgianCommunication: description } : { description };
}

/** The link to pay online with its QR code next to the payment line. It takes the place of the SEPA QR code: two codes would only raise the question which one to scan. */
function paymentLink(v: InvoiceView, payLine: string): string {
  if (!v.paymentLink || v.kind !== 'invoice' || v.status !== 'final') return '';
  const t = invoiceLabelsFor(v.seller.bookkeepingCountry, v.language);
  const text = paymentLinkQrText(v.paymentLink);
  const svg = text ? renderSVG(text, { ecc: 'M', maxVersion: PAYMENT_LINK_QR_VERSION, border: 4 }) : '';
  return `<div class="qr">${svg}<p>${payLine}<br><a href="${esc(v.paymentLink)}">${esc(t.payOnline(paymentLinkHost(v.paymentLink) ?? ''))}</a>${svg ? `<br>${esc(t.payOnlineQr)}` : ''}</p></div>`;
}

/** The SEPA QR code next to the payment line, or nothing: only a final invoice has a number to pay under, and a credit note asks for no payment. */
function paymentQr(v: InvoiceView, payLine: string): string {
  if (!v.seller.paymentQr || v.kind !== 'invoice' || v.status !== 'final' || !v.number) return '';
  const text = paymentQrText({ name: v.seller.name, iban: v.seller.iban, amountCents: v.totalCents, ...qrReference(v, v.number) });
  if (!text) return '';
  // Level M and at most version 13 are fixed by the standard; four modules of white is what a scanner needs around it.
  const svg = renderSVG(text, { ecc: 'M', maxVersion: 13, border: 4 });
  return `<div class="qr">${svg}<p>${payLine}<br>${esc(invoiceLabelsFor(v.seller.bookkeepingCountry, v.language).qr)}</p></div>`;
}

/** A self-contained HTML page (no external resources) that Chromium prints to A4. */
export function renderInvoiceHtml(v: InvoiceView): string {
  const withVat = !v.vat.withoutVat;
  const belgian = v.seller.bookkeepingCountry === 'BE';
  const t = invoiceLabelsFor(v.seller.bookkeepingCountry, v.language);
  const be = belgianInvoiceLabels(v.language);
  const noteOf = (note: string | null) => (belgian ? belgianVatNote : vatNote)(v.language, note);
  const plainMoney = (cents: number) => formatInvoiceAmount(v.language, signedAmount(v.kind, cents));
  const money = (cents: number) => esc(plainMoney(cents));
  const date = (d: string) => formatInvoiceDate(v.language, d);
  const pct = (bps: number) => formatInvoiceRate(v.language, bps);
  const title = v.kind === 'credit_note' ? t.creditNote : t.invoice;
  const notes = [...new Set(v.vat.perCode.flatMap((c) => noteOf(c.note) ?? []))];
  // Belgium marks every line without VAT that has a reason, and gives the reason below.
  const rate = (l: InvoiceView['lines'][number]) => {
    const code = v.vat.perCode.find((c) => c.code === l.vatCode);
    if (belgian) return `${pct(l.vatRateBps)}${code?.note ? '*' : ''}`;
    if (code?.hasRate === false) return '-';
    return `${pct(l.vatRateBps)}${code?.hasRate === undefined && isReverseCharged(code?.note) ? ` ${t.reversed}` : ''}`;
  };
  const rows = v.lines
    .map(
      (l) => `<tr>
        <td>${esc(l.description).replace(/\n/g, '<br>')}</td>
        <td class="num">${esc(formatInvoiceQuantity(v.language, l.quantityMilli))}${l.unit ? ` ${esc(l.unit)}` : ''}</td>
        <td class="num">${esc(formatInvoiceAmount(v.language, l.unitPriceCents))}</td>
        ${withVat ? `<td class="num">${esc(rate(l))}</td>` : ''}
        <td class="num">${money(l.lineTotalCents)}</td>
      </tr>`,
    )
    .join('');
  const vatRows = v.vat.perCode
    .map(
      (c) => `<tr>
        <td>${esc(c.mechanism === 'charged' ? t.vatOver(pct(c.rateBps), plainMoney(c.baseCents)) : belgian ? be.untaxed(c.note ? '*' : '', plainMoney(c.baseCents)) : t.withoutVatOver(vatNote(v.language, c.note) ?? vatCodeLabel(v.language, c.name), plainMoney(c.baseCents)))}</td>
        <td class="num">${money(c.vatCents)}</td>
      </tr>`,
    )
    .join('');
  const s = v.seller;
  const b = v.buyer;
  const under = payUnder(v) ?? t.yourNumber;
  const payText = v.kind === 'invoice' && v.dueDate ? esc(t.pay({ amount: plainMoney(v.totalCents), date: date(v.dueDate), iban: s.iban, name: s.name, number: under })) : '';
  const payLine = belgian ? payText.replace(esc(under), (found) => `<strong>${found}</strong>`) : payText;
  const qr = paymentLink(v, payLine) || paymentQr(v, payLine);
  return `<!doctype html>
<html lang="${v.language}"><head><meta charset="utf-8"><title>${esc(title)} ${esc(v.number ?? t.draft)}</title>
<style>
  @page { size: A4; margin: 18mm 16mm 20mm; }
  * { box-sizing: border-box; }
  body { font-family: Helvetica, Arial, sans-serif; font-size: 10pt; color: #1a1a1a; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 14mm; }
  header img { max-height: 22mm; max-width: 60mm; }
  .seller { text-align: right; line-height: 1.45; }
  h1 { font-size: 20pt; font-weight: 600; margin: 0 0 6mm; }
  .parties { display: flex; justify-content: space-between; margin-bottom: 10mm; }
  .buyer { line-height: 1.45; }
  dl { display: grid; grid-template-columns: auto auto; gap: 1mm 6mm; margin: 0; }
  dt { color: #666; } dd { margin: 0; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-weight: 600; border-bottom: 1px solid #999; padding: 2mm 1mm; }
  td { padding: 2mm 1mm; border-bottom: 1px solid #e5e5e5; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }
  .totals { width: 55%; margin-left: auto; margin-top: 6mm; }
  .totals td { border: none; padding: 1mm; }
  .totals tr.total td { font-weight: 700; border-top: 1px solid #999; padding-top: 2mm; }
  .note { margin-top: 8mm; padding: 3mm; border: 1px solid #ccc; }
  .draft { position: fixed; top: 40%; left: 10%; font-size: 72pt; color: rgba(200,0,0,.12); transform: rotate(-25deg); }
  .qr { display: flex; align-items: center; gap: 4mm; margin-top: 8mm; break-inside: avoid; }
  .qr svg { width: 34mm; height: 34mm; flex: none; }
  .qr p { margin: 0; color: #555; font-size: 9pt; line-height: 1.5; }
  .qr a { color: #1a1a1a; font-weight: 600; }
  .qr + footer { margin-top: 4mm; }
  footer { margin-top: 12mm; color: #555; font-size: 9pt; line-height: 1.5; }
</style></head>
<body>
${v.status === 'draft' ? `<div class="draft">${esc(t.draft.toUpperCase())}</div>` : ''}
<header>
  <div>${v.logoDataUri ? `<img src="${esc(v.logoDataUri)}" alt="">` : ''}</div>
  <div class="seller"><strong>${esc(s.name)}</strong><br>${address(s, belgian ? 'BE' : 'NL', v.language)}${s.email ? `<br>${esc(s.email)}` : ''}${s.phone ? `<br>${esc(s.phone)}` : ''}<br>
    ${belgian ? `${esc(s.legalForm === 'company' ? be.companyRegister : be.enterpriseNumber)} ${esc(formatEnterpriseNumber(s.enterpriseNumber ?? null))}` : `KVK${t.colon}${esc(s.kvkNumber)}`}${withVat || s.vatId ? `<br>${esc(t.vatId)}${t.colon}${esc(s.vatId)}` : ''}${account(v)}</div>
</header>
<h1>${esc(title)}</h1>
<div class="parties">
  <div class="buyer"><strong>${esc(b.companyName)}</strong>${b.attention ? `<br>${esc(t.attention)} ${esc(b.attention)}` : ''}<br>${address(b, s.countryCode, v.language)}${b.vatId ? `<br>${esc(t.vatId)}${t.colon}${esc(b.vatId)}` : ''}${b.kvkNumber ? `<br>KVK${t.colon}${esc(b.kvkNumber)}` : ''}${b.enterpriseNumber ? `<br>${esc(be.enterpriseNumber)} ${esc(formatEnterpriseNumber(b.enterpriseNumber))}` : ''}</div>
  <dl>
    <dt>${esc(v.kind === 'credit_note' ? t.creditNoteNumber : t.invoiceNumber)}</dt><dd>${esc(v.number ?? `${t.draft.charAt(0).toUpperCase()}${t.draft.slice(1)}`)}</dd>
    <dt>${esc(t.invoiceDate)}</dt><dd>${esc(date(v.invoiceDate))}</dd>
    <dt>${esc(t.deliveryDate)}</dt><dd>${esc(date(v.deliveryDate ?? v.invoiceDate))}</dd>
    ${v.dueDate && v.kind === 'invoice' ? `<dt>${esc(t.dueDate)}</dt><dd>${esc(date(v.dueDate))}</dd>` : ''}
    ${b.customerNumber ? `<dt>${esc(t.customerNumber)}</dt><dd>${esc(b.customerNumber)}</dd>` : ''}
    ${v.reference ? `<dt>${esc(t.reference)}</dt><dd>${esc(v.reference)}</dd>` : ''}
  </dl>
</div>
${v.vat.credited ? `<p>${esc(t.credits(v.vat.credited.number, date(v.vat.credited.invoiceDate)))}</p>` : ''}
<table>
  <thead><tr><th>${esc(t.description)}</th><th class="num">${esc(t.quantity)}</th><th class="num">${esc(t.unitPrice)}</th>${withVat ? `<th class="num">${esc(t.vat)}</th><th class="num">${esc(t.amountExclVat)}</th>` : `<th class="num">${esc(t.amount)}</th>`}</tr></thead>
  <tbody>${rows}</tbody>
</table>
<table class="totals">
  ${withVat ? `<tr><td>${esc(t.totalExclVat)}</td><td class="num">${money(v.subtotalCents)}</td></tr>
  ${vatRows}` : ''}
  <tr class="total"><td>${esc(v.kind === 'credit_note' ? t.totalCredited : t.total)}</td><td class="num">${money(v.totalCents)}</td></tr>
</table>
${notes.length ? `<div class="note">${notes.map((n) => (belgian ? `* ${esc(n)}` : `<strong>${esc(n)}</strong>`)).join('<br>')}${(belgian ? b.vatId : notes.some(isReverseCharged)) ? `<br>${esc(t.buyerVatId)}${t.colon}${esc(b.vatId)}<br>${esc(t.sellerVatId)}${t.colon}${esc(s.vatId)}` : ''}</div>` : ''}
${v.notes ? `<p>${esc(v.notes).replace(/\n/g, '<br>')}</p>` : ''}
${qr}
<footer>
  ${payLine && !qr ? `${payLine}<br>` : ''}
  ${s.invoiceFooter ? esc(s.invoiceFooter).replace(/\n/g, '<br>') : ''}
</footer>
</body></html>`;
}
