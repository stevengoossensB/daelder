
import { type Grid, GRIDS } from '@/core/belgium/grids';
import { GRID_LABELS, type VatPeriodStatus } from '@/core/belgium/vat-report';
import type { ResultWords } from '@/core/legal-form-profiles';
import { formatEuro } from '@/core/money';
import { type AccountAmount, type BalanceSheet, type PeriodStatus, type ProfitAndLoss, RUBRIC_LABELS, type ResultAllocation } from '@/core/reports';
import { formatDateNl } from '@/core/sales-invoice';
import { type OutsideReturn } from '@/core/split-quarter';
import { type Rubric } from '@/core/vat';
import { type OpenCorrections } from '@/core/vat-correction';

interface BelgianVatColumn {
  label: string;
  period: { from: string };
  grids: Record<Grid, number>;
  dueCents: number;
  deductibleCents: number;
  totalCents: number;
}

type CapitalAmounts = Record<'openingCents' | 'depositsCents' | 'withdrawalsCents' | 'incomeTaxCents' | 'otherCents' | 'profitShareCents' | 'closingCents', number>;
interface PartnerCapitalPrint {
  yearClosed: boolean;
  partners: (CapitalAmounts & { name: string; profitSharePercentage: string; proposedShareCents: number | null })[];
  totals: CapitalAmounts;
  undividedResultCents: number;
}

/** Everything printed on the year overview (SPEC.md 9): profit and loss, balance sheet, VAT per quarter with the supplements. */
export interface YearOverviewView {
  year: number;
  /** What the report of income and costs is called for the legal form. */
  result: ResultWords;
  administrationName: string;
  generatedOn: string;
  profitAndLoss: ProfitAndLoss;
  balanceSheet: BalanceSheet;
  /** Empty when the administration files no VAT returns; then the page about VAT is left out. */
  vatQuarters: { quarter: number; rubrics: Record<Rubric, { baseCents: number; vatCents: number }>; due5aCents: number; input5bCents: number; totalCents: number; correctionsTotalCents: number; hasCorrections: boolean; importedTotalCents: number; hasImported: boolean; outsideReturn: OutsideReturn | null }[];
  /** Belgian administration: VAT per period, by grid. Then `vatQuarters` is empty. */
  vatPeriods?: BelgianVatColumn[];
  supplements: { year: number; quarter: number; supplementNo: number; payableCents: number; filedOn: string | null }[];
  /** `netVatCents` is over the corrections of the year; `onQuarter` over all that is open on the corrected quarter. */
  openCorrections: { year: number; quarter: number; netVatCents: number; entries: readonly unknown[]; onQuarter: OpenCorrections }[];
  /** The same for the corrections on the quarters of the year with a VAT date after it. */
  laterCorrections: YearOverviewView['openCorrections'];
  periodStatus: PeriodStatus & { vatPeriods?: VatPeriodStatus[] };
  /** Only in a vof or maatschap. */
  partnerCapital?: PartnerCapitalPrint;
}

const esc = (s: string | null | undefined) =>
  (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const eur = (cents: number) => esc(formatEuro(cents));

function accountRows(rows: readonly AccountAmount[]): string {
  if (rows.length === 0) return '<tr><td colspan="2" class="muted">Geen boekingen</td></tr>';
  return rows.map((r) => `<tr><td>${esc(r.code)} ${esc(r.name)}</td><td class="num">${eur(r.amountCents)}</td></tr>`).join('');
}

/** One result line; for a bv the result before tax, the corporate income tax and the result after it. */
function resultTable(pl: ProfitAndLoss): string {
  if (pl.resultBeforeTaxCents === undefined) return `<table><tr class="total"><td>Resultaat</td><td class="num">${eur(pl.resultCents)}</td></tr></table>`;
  return `<table>
  <tr class="total"><td>Resultaat voor belasting</td><td class="num">${eur(pl.resultBeforeTaxCents)}</td></tr>
  <tr><td>Vennootschapsbelasting</td><td class="num">${eur(pl.corporateIncomeTaxCents ?? 0)}</td></tr>
  <tr class="total"><td>Resultaat na belasting</td><td class="num">${eur(pl.resultCents)}</td></tr>
</table>`;
}

/** Where the result of a stichting or vereniging went (B170). */
function allocationTable(a: ResultAllocation, resultCents: number): string {
  return `<table>
  <tr><th>Bestemming van het saldo</th><th class="num">Bedrag</th></tr>
  ${a.accounts.map((r) => `<tr><td>${esc(r.code)} ${esc(r.name)}</td><td class="num">${eur(r.amountCents)}</td></tr>`).join('')}
  ${a.pendingCents !== 0 ? `<tr><td>Nog niet bestemd</td><td class="num">${eur(a.pendingCents)}</td></tr>` : ''}
  ${a.earlierYearsCents !== 0 ? `<tr><td>Af: saldo van eerdere jaren</td><td class="num">${eur(-a.earlierYearsCents)}</td></tr>` : ''}
  <tr class="total"><td>Totaal bestemd en nog te bestemmen</td><td class="num">${eur(resultCents)}</td></tr>
</table>`;
}

/** A row per partner: with nine partners the columns stay readable. */
function capitalTable(c: PartnerCapitalPrint, year: number): string {
  const columns: [string, keyof CapitalAmounts][] = [
    ['1 januari', 'openingCents'],
    ['Gestort', 'depositsCents'],
    ['Opgenomen', 'withdrawalsCents'],
    ['Inkomsten&shy;belasting', 'incomeTaxCents'],
    ...(c.partners.some((p) => p.otherCents !== 0) ? [['Overig', 'otherCents'] as [string, keyof CapitalAmounts]] : []),
    ['Aandeel resultaat', 'profitShareCents'],
    ['31 december', 'closingCents'],
  ];
  const row = (label: string, a: CapitalAmounts, total = false) => `<tr${total ? ' class="total"' : ''}><td>${label}</td>${columns.map(([, key]) => `<td class="num">${eur(a[key])}</td>`).join('')}</tr>`;
  const proposal = c.partners.map((p) => `${esc(p.name)} ${eur(p.proposedShareCents ?? 0)}`).join(', ');
  return `<h2>Kapitaal per vennoot ${year}</h2>
<table class="capital">
  <tr><th>Vennoot</th>${columns.map(([label]) => `<th class="num">${label}</th>`).join('')}</tr>
  ${c.partners.map((p) => row(`${esc(p.name)} (${esc(p.profitSharePercentage)}%)`, p)).join('')}
  ${row('Totaal', c.totals, true)}
</table>
${c.yearClosed ? '' : `<p class="note">Het resultaat van ${eur(c.undividedResultCents)} is nog niet verdeeld. Voorstel op percentage: ${proposal}.</p>`}`;
}

/** VAT rows of the return: [label, picker] in the order of the form. */
const VAT_ROWS: [string, (q: YearOverviewView['vatQuarters'][number]) => number][] = [
  ...(['1a', '1b', '1e', '2a', '3b', '4a', '4b'] as const).flatMap((r): [string, (q: YearOverviewView['vatQuarters'][number]) => number][] => {
    const base: [string, (q: YearOverviewView['vatQuarters'][number]) => number] = [`${r} ${RUBRIC_LABELS[r]}: omzet`, (q) => q.rubrics[r].baseCents];
    const vat: [string, (q: YearOverviewView['vatQuarters'][number]) => number] = [`${r} btw`, (q) => q.rubrics[r].vatCents];
    return r === '1e' || r === '3b' ? [base] : [base, vat];
  }),
  [`5a ${RUBRIC_LABELS['5a']}`, (q) => q.due5aCents],
  [`5b ${RUBRIC_LABELS['5b']}`, (q) => q.input5bCents],
  [RUBRIC_LABELS.total, (q) => q.totalCents],
];

/** The grids with an amount in this year, in the order of the form, then the totals. */
function vatRowsOf(columns: readonly BelgianVatColumn[]): [string, (c: BelgianVatColumn) => number][] {
  return [
    ...GRIDS.filter((g) => columns.some((c) => c.grids[g] !== 0)).map((g): [string, (c: BelgianVatColumn) => number] => [`${g} ${GRID_LABELS[g]}`, (c) => c.grids[g]]),
    ['XX Verschuldigde btw', (c) => c.dueCents],
    ['YY Aftrekbare btw', (c) => c.deductibleCents],
    ['Te betalen (71), negatief is terug te krijgen (72)', (c) => c.totalCents],
  ];
}

/** At most this many periods in one table, so that twelve months fit on the page. */
const VAT_COLUMNS = 4;

/** The Belgian VAT section: a table per four periods. */
function belgianVatSection(v: YearOverviewView, periods: readonly BelgianVatColumn[]): string {
  const status = (c: BelgianVatColumn) => {
    const p = v.periodStatus.vatPeriods?.find((x) => x.start === c.period.from);
    return p?.fullLocked ? 'afgesloten (jaar)' : p?.vatLocked ? 'aangifte afgesloten' : 'open';
  };
  const rows = vatRowsOf(periods);
  const vatTable = (columns: readonly BelgianVatColumn[], last: boolean) => `
<table>
  <tr><th>Rooster</th>${columns.map((c) => `<th class="num">${esc(c.label)}</th>`).join('')}${last ? '<th class="num">Jaar</th>' : ''}</tr>
  ${rows
    .map(
      ([label, pick]) =>
        `<tr><td>${esc(label)}</td>${columns.map((c) => `<td class="num">${eur(pick(c))}</td>`).join('')}${last ? `<td class="num">${eur(periods.reduce((a, c) => a + pick(c), 0))}</td>` : ''}</tr>`,
    )
    .join('')}
  <tr><td class="muted">Status</td>${columns.map((c) => `<td class="num muted">${esc(status(c))}</td>`).join('')}${last ? '<td></td>' : ''}</tr>
</table>`;
  const vatTables: string[] = [];
  for (let i = 0; i < periods.length; i += VAT_COLUMNS) vatTables.push(vatTable(periods.slice(i, i + VAT_COLUMNS), i + VAT_COLUMNS >= periods.length));
  return `<h2>Btw per aangifteperiode (op btw-datum)</h2>
${vatTables.join('\n')}
<p class="note">Alleen roosters met een bedrag staan in de tabel.</p>`;
}

const quarterName = (q: { year: number; quarter: number }) => `kwartaal ${q.quarter} van ${q.year}`;
const toPayOrBack = (cents: number) => (cents === 0 ? eur(0) : `${eur(Math.abs(cents))} ${cents > 0 ? 'te betalen' : 'terug'}`);

/** The supplements over the quarters of the year, a line each: they are in none of the quarters (B256). */
function supplementTable(supplements: YearOverviewView['supplements']): string {
  if (supplements.length === 0) return '';
  const row = (s: YearOverviewView['supplements'][number]) =>
    `<tr><td>Suppletie ${s.supplementNo} over ${quarterName(s)}</td><td>${s.filedOn ? `ingediend op ${esc(formatDateNl(s.filedOn))}` : 'nog geen indieningsdatum'}</td><td class="num">${toPayOrBack(s.payableCents)}</td></tr>`;
  return `<h3>Suppleties</h3>
<table class="supplements">${supplements.map(row).join('')}</table>
<p class="note">Een suppletie zit niet in de bedragen per kwartaal. Het bedrag is het verschil met wat eerder is aangegeven, in hele euro's.</p>`;
}

/** The corrections that are in no return or supplement yet (B256). */
function openCorrectionsTable(open: YearOverviewView['openCorrections'], heading: string, note: string): string {
  if (open.length === 0) return '';
  const what = ({ verdict, joinsQuarter, supplementDueDate }: OpenCorrections) => {
    if (verdict === 'supplement') return `suppletie nodig, uiterlijk ${esc(formatDateNl(supplementDueDate!))}`;
    return verdict === 'may_join' ? `kan mee in de aangifte over ${quarterName(joinsQuarter!)}` : 'verandert geen bedrag in een aangifte';
  };
  return `<h3>${heading}</h3>
<table class="open-corrections">${open.map((c) => `<tr><td>Op ${quarterName(c)} (${c.entries.length} ${c.entries.length === 1 ? 'boeking' : 'boekingen'})</td><td>${what(c.onQuarter)}</td><td class="num">${toPayOrBack(c.netVatCents)}</td></tr>`).join('')}</table>
<p class="note">${note}</p>`;
}

/** After the last day to correct a quarter: what to ask before declaring anything (B250). */
function termNotes(open: YearOverviewView['openCorrections']): string {
  return [...new Set(open.flatMap((c) => c.onQuarter.termNotice ?? []))].map((text) => `\n<p class="note">${esc(text)}</p>`).join('');
}

/** A self-contained HTML page (no external resources) that Chromium prints to A4. */
export function renderYearOverviewHtml(v: YearOverviewView): string {
  const pl = v.profitAndLoss;
  const b = v.balanceSheet;
  const status = (q: number) => {
    const s = v.periodStatus.quarters[q - 1];
    if (s?.state === 'imported') return 'geïmporteerd';
    return s?.fullLocked ? 'afgesloten (jaar)' : s?.vatLocked ? 'aangifte afgesloten' : s?.state === 'before_start' ? 'voor de start' : 'open';
  };
  const vatHead = v.vatQuarters.map((q) => `<th class="num">K${q.quarter}</th>`).join('');
  const vatRows = VAT_ROWS.map(([label, pick]) => {
    const cells = v.vatQuarters.map((q) => `<td class="num">${eur(pick(q))}</td>`).join('');
    const year = v.vatQuarters.reduce((a, q) => a + pick(q), 0);
    return `<tr><td>${esc(label)}</td>${cells}<td class="num">${eur(year)}</td></tr>`;
  }).join('');
  /** A part of the totals above it, shown when it has an amount in any rubric, also when its VAT adds up to zero. */
  const partRow = (label: string, shown: boolean, pick: (q: YearOverviewView['vatQuarters'][number]) => number) =>
    shown
      ? `<tr><td class="muted">${label}</td>${v.vatQuarters.map((q) => `<td class="num muted">${eur(pick(q))}</td>`).join('')}<td class="num muted">${eur(v.vatQuarters.reduce((a, q) => a + pick(q), 0))}</td></tr>`
      : '';
  const correctionsRow = partRow('Waarvan correcties op eerdere kwartalen', v.vatQuarters.some((q) => q.hasCorrections), (q) => q.correctionsTotalCents);
  const importedRow = partRow('Waarvan uit de auditfile', v.vatQuarters.some((q) => q.hasImported), (q) => q.importedTotalCents);
  // Of a quarter that was imported in part: which days are not in its return.
  const split = v.vatQuarters.filter((q) => q.outsideReturn?.reason === 'imported');
  const importedNotes = split.map((q) => `\n<p class="note">Kwartaal ${q.quarter}: ${esc(q.outsideReturn!.message)}</p>`).join('');
  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><title>Jaaroverzicht ${v.year}</title>
<style>
  @page { size: A4; margin: 16mm 14mm 18mm; }
  * { box-sizing: border-box; }
  body { font-family: Helvetica, Arial, sans-serif; font-size: 9.5pt; color: #1a1a1a; margin: 0; }
  h1 { font-size: 18pt; font-weight: 600; margin: 0 0 2mm; }
  h2 { font-size: 12pt; font-weight: 600; margin: 9mm 0 3mm; }
  h3 { font-size: 10pt; font-weight: 600; margin: 4mm 0 2mm; }
  .sub { color: #555; margin: 0 0 6mm; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-weight: 600; border-bottom: 1px solid #999; padding: 1.5mm 1mm; }
  td { padding: 1.2mm 1mm; border-bottom: 1px solid #eee; vertical-align: top; }
  tr.total td { font-weight: 700; border-top: 1px solid #999; border-bottom: none; }
  .num { text-align: right; white-space: nowrap; }
  .muted { color: #777; }
  .cols { display: flex; gap: 8mm; }
  .cols > div { flex: 1; }
  .capital { font-size: 8.5pt; page-break-inside: avoid; }
  .capital th.num { white-space: normal; }
  .vat { page-break-before: always; }
  .vat table + table { margin-top: 6mm; }
  .note { margin-top: 4mm; color: #555; font-size: 8.5pt; }
</style></head>
<body>
<h1>Jaaroverzicht ${v.year}</h1>
<p class="sub">${esc(v.administrationName)} · gemaakt op ${esc(formatDateNl(v.generatedOn))}${v.periodStatus.yearClosed ? ' · boekjaar afgesloten' : ' · boekjaar niet afgesloten'}</p>

<h2>${esc(v.result.statement)} ${esc(formatDateNl(pl.period.from))} t/m ${esc(formatDateNl(pl.period.to))}</h2>
<table>
  <tr><th>${esc(v.result.revenue)}</th><th class="num">Bedrag</th></tr>
  ${accountRows(pl.revenue)}
  <tr class="total"><td>Totaal ${esc(v.result.revenue.toLowerCase())}</td><td class="num">${eur(pl.revenueTotalCents)}</td></tr>
</table>
<table>
  <tr><th>${esc(v.result.expenses)}</th><th class="num">Bedrag</th></tr>
  ${accountRows(pl.expenses)}
  <tr class="total"><td>Totaal ${esc(v.result.expenses.toLowerCase())}</td><td class="num">${eur(pl.expenseTotalCents)}</td></tr>
</table>
${resultTable(pl)}
${pl.allocation ? allocationTable(pl.allocation, pl.resultCents) : ''}

<h2>Balans per ${esc(formatDateNl(b.date))}</h2>
${b.beforeAppropriation ? '<p>Deze balans is van voor de resultaatbestemming.</p>' : ''}
<div class="cols">
  <div>
    <h3>Activa</h3>
    <table>${accountRows(b.assets)}<tr class="total"><td>Totaal activa</td><td class="num">${eur(b.assetsCents)}</td></tr></table>
  </div>
  <div>
    <h3>Passiva</h3>
    <table>
      ${accountRows(b.equity)}
      ${b.priorYearsResultCents !== 0 ? `<tr><td>Resultaat eerdere boekjaren (niet afgesloten)</td><td class="num">${eur(b.priorYearsResultCents)}</td></tr>` : ''}
      <tr><td>Resultaat lopend boekjaar</td><td class="num">${eur(b.currentYearResultCents)}</td></tr>
      ${accountRows(b.liabilities)}
      <tr class="total"><td>Totaal passiva</td><td class="num">${eur(b.liabilitiesAndEquityCents)}</td></tr>
    </table>
  </div>
</div>
${b.balanced ? '' : '<p class="note">Let op: de balans is niet in evenwicht.</p>'}
${v.partnerCapital ? capitalTable(v.partnerCapital, v.year) : ''}

${v.vatPeriods ? `<div class="vat">${belgianVatSection(v, v.vatPeriods)}</div>` : v.vatQuarters.length === 0 ? '' : `<div class="vat">
<h2>Btw per kwartaal (exacte bedragen, op btw-datum)</h2>
<table>
  <tr><th>Rubriek</th>${vatHead}<th class="num">Jaar</th></tr>
  ${vatRows}
  ${correctionsRow}
  ${importedRow}
  <tr><td class="muted">Status</td>${v.vatQuarters.map((q) => `<td class="num muted">${esc(status(q.quarter))}</td>`).join('')}<td></td></tr>
</table>
<p class="note">De aangifte zelf rondt af op hele euro's (B9); dit overzicht toont de exacte bedragen uit de administratie. Rubrieken 1c, 1d, 3a en 3c worden niet ondersteund.</p>${importedNotes}
${supplementTable(v.supplements)}
${openCorrectionsTable(v.openCorrections, 'Correcties die nog niet zijn aangegeven', 'Deze correcties zitten niet in de bedragen per kwartaal.')}
${openCorrectionsTable(v.laterCorrections, `Later geboekt op kwartalen van ${v.year}, nog niet aangegeven`, `Deze correcties hebben een btw-datum na ${v.year}. Ze zijn hier alleen ter informatie en tellen in geen btw-bedrag van dit overzicht mee.`)}${termNotes([...v.openCorrections, ...v.laterCorrections])}
</div>`}
</body></html>`;
}
