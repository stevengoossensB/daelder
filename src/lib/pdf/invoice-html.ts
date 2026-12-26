import { formatEnterpriseNumber, structuredCommunication } from '@/core/belgium/identifiers';
import { type BookkeepingCountry } from '@/core/countries';
import { type LegalForm } from '@/core/legal-forms';
import { formatEuro } from '@/core/money';
import { formatDateNl, formatQuantity, signedAmount } from '@/core/sales-invoice';

/** Everything printed on a sales invoice or credit note. Final invoices are rendered from their snapshot. */
export interface InvoiceView {
  kind: 'invoice' | 'credit_note';
  status: 'draft' | 'final';
  number: string | null;
  invoiceDate: string;
  deliveryDate: string | null;
  dueDate: string | null;
  reference: string | null;
  notes: string | null;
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
  email: string | null;
  phone: string | null;
  invoiceFooter: string | null;
  logoDocumentId: string | null;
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
}

export interface VatSnapshot {
  perCode: { code: string; name: string; rateBps: number; mechanism: 'charged' | 'reverse_charge' | 'none'; baseCents: number; vatCents: number; note: string | null }[];
  credited: { number: string; invoiceDate: string } | null;
  /** The seller files no VAT returns: nothing about VAT is printed (B110). Absent on every other invoice. */
  withoutVat?: true;
}

const esc = (s: string | null | undefined) =>
  (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

const COUNTRY_NAMES: Record<string, string> = { NL: 'Nederland', BE: 'België', DE: 'Duitsland', FR: 'Frankrijk', LU: 'Luxemburg', AT: 'Oostenrijk', ES: 'Spanje', IT: 'Italië', IE: 'Ierland', DK: 'Denemarken', SE: 'Zweden', PL: 'Polen', PT: 'Portugal', FI: 'Finland' };

function address(p: { addressLine1: string | null; addressLine2: string | null; postalCode: string | null; city: string | null; countryCode: string }, home: string): string {
  const lines = [p.addressLine1, p.addressLine2, [p.postalCode, p.city].filter(Boolean).join('  ')];
  if (p.countryCode !== home) lines.push(COUNTRY_NAMES[p.countryCode] ?? p.countryCode);
  return lines.filter((l) => l && l.trim()).map(esc).join('<br>');
}

const pct = (bps: number) => `${(bps / 100).toLocaleString('nl-NL', { maximumFractionDigits: 2 })}%`;

/** A self-contained HTML page (no external resources) that Chromium prints to A4. */
export function renderInvoiceHtml(v: InvoiceView): string {
  const withVat = !v.vat.withoutVat;
  const money = (cents: number) => esc(formatEuro(signedAmount(v.kind, cents)));
  const belgian = v.seller.bookkeepingCountry === 'BE';
  const vatIdLabel = belgian ? 'Btw-nummer' : 'Btw-id';
  const title = v.kind === 'credit_note' ? (belgian ? 'Creditnota' : 'Creditfactuur') : 'Factuur';
  const reverse = v.vat.perCode.filter((c) => c.note);
  const notes = [...new Set(reverse.map((c) => c.note))];
  const rows = v.lines
    .map(
      (l) => `<tr>
        <td>${esc(l.description).replace(/\n/g, '<br>')}</td>
        <td class="num">${esc(formatQuantity(l.quantityMilli))}${l.unit ? ` ${esc(l.unit)}` : ''}</td>
        <td class="num">${esc(formatEuro(l.unitPriceCents))}</td>
        ${withVat ? `<td class="num">${esc(pct(l.vatRateBps))}${v.vat.perCode.find((c) => c.code === l.vatCode)?.note ? (belgian ? '*' : ' verlegd') : ''}</td>` : ''}
        <td class="num">${money(l.lineTotalCents)}</td>
      </tr>`,
    )
    .join('');
  const vatRows = v.vat.perCode
    .map(
      (c) => `<tr>
        <td>${c.mechanism === 'charged' ? `Btw ${esc(pct(c.rateBps))} over ${money(c.baseCents)}` : belgian ? `Zonder btw${c.note ? '*' : ''} over ${money(c.baseCents)}` : `${esc(c.note ?? c.name)}: ${money(c.baseCents)} excl. btw`}</td>
        <td class="num">${money(c.vatCents)}</td>
      </tr>`,
    )
    .join('');
  const s = v.seller;
  const b = v.buyer;
  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><title>${esc(title)} ${esc(v.number ?? 'concept')}</title>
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
  footer { margin-top: 12mm; color: #555; font-size: 9pt; line-height: 1.5; }
</style></head>
<body>
${v.status === 'draft' ? '<div class="draft">CONCEPT</div>' : ''}
<header>
  <div>${v.logoDataUri ? `<img src="${esc(v.logoDataUri)}" alt="">` : ''}</div>
  <div class="seller"><strong>${esc(s.name)}</strong><br>${address(s, belgian ? 'BE' : 'NL')}${s.email ? `<br>${esc(s.email)}` : ''}${s.phone ? `<br>${esc(s.phone)}` : ''}<br>
    ${belgian ? `${s.legalForm === 'company' ? 'RPR' : 'Ondernemingsnr.'} ${esc(formatEnterpriseNumber(s.enterpriseNumber ?? null))}` : `KVK: ${esc(s.kvkNumber)}`}${withVat || s.vatId ? `<br>${vatIdLabel}: ${esc(s.vatId)}` : ''}${s.iban ? `<br>IBAN: ${esc(s.iban)}` : ''}</div>
</header>
<h1>${esc(title)}</h1>
<div class="parties">
  <div class="buyer"><strong>${esc(b.companyName)}</strong>${b.attention ? `<br>t.a.v. ${esc(b.attention)}` : ''}<br>${address(b, s.countryCode)}${b.vatId ? `<br>${vatIdLabel}: ${esc(b.vatId)}` : ''}${b.kvkNumber ? `<br>KVK: ${esc(b.kvkNumber)}` : ''}${b.enterpriseNumber ? `<br>Ondernemingsnr. ${esc(formatEnterpriseNumber(b.enterpriseNumber))}` : ''}</div>
  <dl>
    <dt>${esc(title)}nummer</dt><dd>${esc(v.number ?? 'Concept')}</dd>
    <dt>Factuurdatum</dt><dd>${esc(formatDateNl(v.invoiceDate))}</dd>
    <dt>Leverdatum</dt><dd>${esc(formatDateNl(v.deliveryDate ?? v.invoiceDate))}</dd>
    ${v.dueDate && v.kind === 'invoice' ? `<dt>Vervaldatum</dt><dd>${esc(formatDateNl(v.dueDate))}</dd>` : ''}
    ${v.reference ? `<dt>Referentie</dt><dd>${esc(v.reference)}</dd>` : ''}
  </dl>
</div>
${v.vat.credited ? `<p>Creditering van factuur ${esc(v.vat.credited.number)} van ${esc(formatDateNl(v.vat.credited.invoiceDate))}.</p>` : ''}
<table>
  <thead><tr><th>Omschrijving</th><th class="num">Aantal</th><th class="num">Prijs per eenheid</th>${withVat ? '<th class="num">Btw</th><th class="num">Bedrag excl. btw</th>' : '<th class="num">Bedrag</th>'}</tr></thead>
  <tbody>${rows}</tbody>
</table>
<table class="totals">
  ${withVat ? `<tr><td>Totaal excl. btw</td><td class="num">${money(v.subtotalCents)}</td></tr>
  ${vatRows}` : ''}
  <tr class="total"><td>Totaal${v.kind === 'credit_note' ? ' te crediteren' : ''}</td><td class="num">${money(v.totalCents)}</td></tr>
</table>
${notes.length ? `<div class="note">${notes.map((n) => (belgian ? `* ${esc(n)}` : `<strong>${esc(n)}</strong>`)).join('<br>')}<br>${vatIdLabel} afnemer: ${esc(b.vatId)}<br>${vatIdLabel} leverancier: ${esc(s.vatId)}</div>` : ''}
${v.notes ? `<p>${esc(v.notes).replace(/\n/g, '<br>')}</p>` : ''}
<footer>
  ${v.kind === 'invoice' && v.dueDate ? `Graag betaling van ${money(v.totalCents)} voor ${esc(formatDateNl(v.dueDate))}${s.iban ? ` op ${esc(s.iban)} t.n.v. ${esc(s.name)}` : ''}, ${belgian ? `met als mededeling <strong>${esc((v.number && structuredCommunication(v.number)) || (v.number ?? 'het factuurnummer'))}</strong>` : `onder vermelding van ${esc(v.number ?? 'het factuurnummer')}`}.<br>` : ''}
  ${s.invoiceFooter ? esc(s.invoiceFooter).replace(/\n/g, '<br>') : ''}
</footer>
</body></html>`;
}
