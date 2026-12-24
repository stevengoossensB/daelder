import { formatEuro } from '@/core/money';
import { type AccountAmount, type BalanceSheet, type PeriodStatus, type ProfitAndLoss, GRID_LABELS } from '@/core/reports';
import { formatDateNl } from '@/core/sales-invoice';
import { type Grid, GRIDS } from '@/core/vat-report';

/** Everything printed on the year overview (SPEC.md 9): profit and loss, balance sheet, VAT per period. */
export interface YearOverviewView {
  year: number;
  administrationName: string;
  generatedOn: string;
  profitAndLoss: ProfitAndLoss;
  balanceSheet: BalanceSheet;
  vatPeriods: { label: string; period: { from: string }; grids: Record<Grid, number>; dueCents: number; deductibleCents: number; totalCents: number }[];
  periodStatus: PeriodStatus;
}

const esc = (s: string | null | undefined) =>
  (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const eur = (cents: number) => esc(formatEuro(cents));

function accountRows(rows: readonly AccountAmount[]): string {
  if (rows.length === 0) return '<tr><td colspan="2" class="muted">Geen boekingen</td></tr>';
  return rows.map((r) => `<tr><td>${esc(r.code)} ${esc(r.name)}</td><td class="num">${eur(r.amountCents)}</td></tr>`).join('');
}

type VatColumn = YearOverviewView['vatPeriods'][number];

/** The grids with an amount in this year, in the order of the form, then the totals. */
function vatRowsOf(columns: readonly VatColumn[]): [string, (c: VatColumn) => number][] {
  return [
    ...GRIDS.filter((g) => columns.some((c) => c.grids[g] !== 0)).map((g): [string, (c: VatColumn) => number] => [`${g} ${GRID_LABELS[g]}`, (c) => c.grids[g]]),
    ['XX Verschuldigde btw', (c) => c.dueCents],
    ['YY Aftrekbare btw', (c) => c.deductibleCents],
    ['Te betalen (71), negatief is terug te krijgen (72)', (c) => c.totalCents],
  ];
}

/** At most this many periods in one table, so that twelve months fit on the page. */
const VAT_COLUMNS = 4;

/** A self-contained HTML page (no external resources) that Chromium prints to A4. */
export function renderYearOverviewHtml(v: YearOverviewView): string {
  const pl = v.profitAndLoss;
  const b = v.balanceSheet;
  const status = (c: VatColumn) => {
    const p = v.periodStatus.periods.find((x) => x.start === c.period.from);
    return p?.fullLocked ? 'afgesloten (jaar)' : p?.vatLocked ? 'aangifte afgesloten' : 'open';
  };
  const rows = vatRowsOf(v.vatPeriods);
  const vatTable = (columns: readonly VatColumn[], last: boolean) => `
<table>
  <tr><th>Rooster</th>${columns.map((c) => `<th class="num">${esc(c.label)}</th>`).join('')}${last ? '<th class="num">Jaar</th>' : ''}</tr>
  ${rows
    .map(
      ([label, pick]) =>
        `<tr><td>${esc(label)}</td>${columns.map((c) => `<td class="num">${eur(pick(c))}</td>`).join('')}${last ? `<td class="num">${eur(v.vatPeriods.reduce((a, c) => a + pick(c), 0))}</td>` : ''}</tr>`,
    )
    .join('')}
  <tr><td class="muted">Status</td>${columns.map((c) => `<td class="num muted">${esc(status(c))}</td>`).join('')}${last ? '<td></td>' : ''}</tr>
</table>`;
  const vatTables: string[] = [];
  for (let i = 0; i < v.vatPeriods.length; i += VAT_COLUMNS) vatTables.push(vatTable(v.vatPeriods.slice(i, i + VAT_COLUMNS), i + VAT_COLUMNS >= v.vatPeriods.length));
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
  .vat { page-break-before: always; }
  .vat table { margin-bottom: 6mm; }
  .note { margin-top: 4mm; color: #555; font-size: 8.5pt; }
</style></head>
<body>
<h1>Jaaroverzicht ${v.year}</h1>
<p class="sub">${esc(v.administrationName)} · gemaakt op ${esc(formatDateNl(v.generatedOn))}${v.periodStatus.yearClosed ? ' · boekjaar afgesloten' : ' · boekjaar niet afgesloten'}</p>

<h2>Winst-en-verliesrekening ${esc(formatDateNl(pl.period.from))} t/m ${esc(formatDateNl(pl.period.to))}</h2>
<table>
  <tr><th>Omzet</th><th class="num">Bedrag</th></tr>
  ${accountRows(pl.revenue)}
  <tr class="total"><td>Totaal omzet</td><td class="num">${eur(pl.revenueTotalCents)}</td></tr>
</table>
<table>
  <tr><th>Kosten</th><th class="num">Bedrag</th></tr>
  ${accountRows(pl.expenses)}
  <tr class="total"><td>Totaal kosten</td><td class="num">${eur(pl.expenseTotalCents)}</td></tr>
</table>
<table><tr class="total"><td>Resultaat</td><td class="num">${eur(pl.resultCents)}</td></tr></table>

<h2>Balans per ${esc(formatDateNl(b.date))}</h2>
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

<div class="vat">
<h2>Btw per aangifteperiode (op btw-datum)</h2>
${vatTables.join('\n')}
<p class="note">Alleen roosters met een bedrag staan in de tabel.</p>
</div>
</body></html>`;
}
