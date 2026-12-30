import { COMPANY_FORMS, MODEL_LABELS } from '@/core/belgium/annual-accounts';
import { CONSOLIDATION } from '@/core/belgium/annual-accounts-full';
import { FULL_LINE_TABLES, FULL_TEXTS } from '@/core/belgium/nbb-full';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import type { AnnualAccountsView } from '@/services/belgium/annual-accounts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const SECTIONS = { assets: 'Balans: activa', liabilities: 'Balans: passiva', income: 'Resultatenrekening', appropriation: 'Resultaatverwerking' } as const;
const TOTALS = new Set(['20/58', '10/49', '10/15', '17/49', '21/28', '29/58', '9900', '9901', '9903', '9904', '9905', '9906', '14']);

const number = (type: string, n: number) => (type.startsWith('am') ? formatEuro(n) : type === 'dec1' ? `${Math.trunc(n / 10)},${n % 10}` : String(n));

/** The notes of the full model that have a value (BE111). */
function fullNotesHtml(v: AnnualAccountsView): string {
  if (!v.full) return '';
  const { full } = v.input;
  const sections = [...new Set(v.full.notes.map((n) => n.section))].map((id) => {
    const notes = v.full!.notes.filter((n) => n.section === id);
    const row = (n: (typeof notes)[number]) => {
      const start = n.code.endsWith('P');
      const [now, before] = start ? [null, n.current] : [n.current, n.prior];
      return `<tr><td>${n.heading ? `<span class="muted">${esc(n.heading)}: </span>` : ''}${esc(n.label)}</td><td class="muted">${esc(n.code)}</td><td class="num">${now === null ? '' : esc(number(n.type, now))}</td><td class="num">${before === null ? '' : esc(number(n.type, before))}</td></tr>`;
    };
    return `<h3>${esc(`${id} ${notes[0]!.title}`)}</h3><table><tr><th>Rubriek</th><th>Code</th><th class="num">${v.year}</th><th class="num">${v.year - 1}</th></tr>${notes.map(row).join('')}</table>`;
  });
  const lines = FULL_LINE_TABLES.filter((t) => full.lines[t.id]?.length).map((t) => `<h3>${esc(`${t.section} ${t.label}`)}</h3><table>${full.lines[t.id]!.map((l) => `<tr><td>${esc(l.title)}</td><td class="num">${t.shares ? `${l.shares} aandelen` : ''}</td><td class="num">${esc(formatEuro(l.amountCents))}</td><td class="num">${t.prior ? esc(formatEuro(l.priorCents)) : ''}</td></tr>`).join('')}</table>`);
  const texts = FULL_TEXTS.filter((t) => full.texts[t.id]).map((t) => `<h3>${esc(`${t.section} ${t.label}`)}</h3><p class="text">${esc(full.texts[t.id]!)}</p>`);
  const percentage = (bps: number) => `${Math.trunc(bps / 100)},${String(bps % 100).padStart(2, '0')}%`;
  const held = full.participations.length
    ? `<h3>6.5.1 Deelnemingen</h3><table><tr><th>Onderneming</th><th>Aandelen</th><th class="num">Rechtstreeks</th><th class="num">Via dochters</th><th class="num">Eigen vermogen</th><th class="num">Nettoresultaat</th></tr>${full.participations
        .map((p) => {
          const money = (cents: number) => (p.accountsOn ? esc(formatEuro(cents).replace('EUR', p.currency)) : '');
          return `<tr><td>${esc(p.name)}<br><span class="sub">${esc(`${p.street} ${p.number}, ${p.postalCode} ${p.city}, ${p.country}${p.enterpriseNumber ? `, ${p.enterpriseNumber}` : ''}`)}</span></td><td>${p.shares} ${esc(p.kind)}</td><td class="num">${percentage(p.directBps)}</td><td class="num">${percentage(p.subsidiariesBps)}</td><td class="num">${money(p.equityCents)}</td><td class="num">${money(p.resultCents)}</td></tr>`;
        })
        .join('')}</table>`
    : '';
  const group = full.consolidation === 'none' ? '' : `<h3>6.18.1 Geconsolideerde jaarrekening</h3><p>${CONSOLIDATION[full.consolidation].label}</p>`;
  return `<h2>Toelichting</h2>${sections.join('')}${held}${lines.join('')}${texts.join('')}${group}`;
}

/** The readable version of the annual accounts (BE34): the same figures as the file for the National Bank. */
export function renderAnnualAccountsHtml(v: AnnualAccountsView): string {
  const { input } = v;
  const place = (a: { street: string; number: string; postalCode: string; city: string }) => esc(`${a.street} ${a.number}, ${a.postalCode} ${a.city}`);
  const section = (key: keyof typeof SECTIONS) => {
    const rows = v.rubrics.filter((r) => r.section === key);
    if (rows.length === 0) return '';
    return `<h2>${SECTIONS[key]}</h2><table><tr><th>Rubriek</th><th>Code</th><th class="num">${v.year}</th><th class="num">${v.year - 1}</th></tr>${rows
      .map((r) => `<tr${TOTALS.has(r.code) ? ' class="total"' : ''}><td>${esc(r.label)}</td><td class="muted">${esc(r.code)}</td><td class="num">${esc(formatEuro(r.currentCents))}</td><td class="num">${v.prior ? esc(formatEuro(r.priorCents)) : ''}</td></tr>`)
      .join('')}</table>`;
  };
  const text = (title: string, s: string) => (s.trim() ? `<h2>${title}</h2><p class="text">${esc(s.trim())}</p>` : '');
  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><title>Jaarrekening ${v.year}</title>
<style>
  @page { size: A4; margin: 16mm 14mm 18mm; }
  body { font-family: Helvetica, Arial, sans-serif; font-size: 9.5pt; color: #1a1a1a; margin: 0; }
  h1 { font-size: 18pt; font-weight: 600; margin: 0 0 2mm; }
  h2 { font-size: 12pt; font-weight: 600; margin: 9mm 0 3mm; break-after: avoid; }
  h3 { font-size: 10pt; font-weight: 600; margin: 4mm 0 2mm; break-after: avoid; }
  table { width: 100%; border-collapse: collapse; }
  tr { break-inside: avoid; }
  th { text-align: left; font-weight: 600; border-bottom: 1px solid #999; padding: 1.5mm 1mm; }
  td { padding: 1.2mm 1mm; border-bottom: 1px solid #eee; vertical-align: top; }
  tr.total td { font-weight: 700; }
  .num { text-align: right; white-space: nowrap; }
  .muted { color: #666; white-space: nowrap; }
  .sub { color: #555; margin: 0 0 1mm; }
  .draft { border: 1px solid #999; padding: 3mm; margin: 5mm 0; }
  .text { white-space: pre-wrap; }
</style></head>
<body>
<h1>Jaarrekening ${v.year}</h1>
<p class="sub">${esc(v.name)}, ${COMPANY_FORMS[input.legalForm].label}${v.enterpriseNumber ? `, ondernemingsnummer ${esc(v.enterpriseNumber)}` : ''}</p>
<p class="sub">${place(input.address)}${input.court ? ` · Ondernemingsrechtbank ${esc(input.court)}` : ''}</p>
<p class="sub">Boekjaar van 1 januari tot 31 december ${v.year} · ${MODEL_LABELS[input.modelSize].toLowerCase()} · bedragen in euro</p>
${input.approvedOn ? `<p class="sub">Algemene vergadering van ${esc(formatDateNl(input.approvedOn))}</p>` : ''}
${v.missing.length ? '<p class="draft"><strong>Voorlopig.</strong> Deze jaarrekening is nog niet volledig en kan zo niet worden neergelegd.</p>' : ''}
${input.directors.length ? `<h2>Bestuurders</h2><table>${input.directors.map((d) => `<tr><td>${esc(`${d.firstName} ${d.lastName}`)}</td><td>${esc(d.function)}</td><td>${place(d)}</td></tr>`).join('')}</table>` : ''}
${section('assets')}
${section('liabilities')}
${section('income')}
${section('appropriation')}
${v.notes.length ? '<h2>Toelichting: vaste activa</h2>' : ''}
${v.notes.map((n) => `<h3>${esc(n.title)}</h3><table>${n.rubrics.filter((r) => r.cents !== 0).map((r) => `<tr><td>${esc(r.label)}</td><td class="muted">${esc(r.code)}</td><td class="num">${esc(formatEuro(r.cents))}</td></tr>`).join('')}</table>`).join('')}
${fullNotesHtml(v)}
${input.modelSize !== 'full' && input.debtOverFiveYearsCents ? `<h2>Toelichting: schulden</h2><p>Van de schulden op meer dan één jaar vervalt ${esc(formatEuro(input.debtOverFiveYearsCents))} na meer dan vijf jaar.</p>` : ''}
${text('Waarderingsregels', input.valuationRules)}
${text('Andere inlichtingen', input.otherInformation)}
</body></html>`;
}
