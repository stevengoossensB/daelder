/** An invented Expert/M dossier in the form that docker/expertm writes: one JSON record per line, cents, debit positive. */

export interface DossierLine {
  a: string;
  c: number;
  d?: string;
  r?: string;
  x?: string;
  cu?: string;
  cc?: number;
}

type Row = Record<string, unknown>;

export const bookingLine = (a: string, c: number, more: Partial<DossierLine> = {}): DossierLine => ({ a, c, ...more });

export class DossierBuilder {
  readonly rows: Row[] = [];
  private entries = 0;
  private lines = 0;

  constructor(header: Partial<{ company: string; vat: string; currency: string }> = {}) {
    this.rows.push({ t: 'header', format: 'daelder-expertm', version: 1, program: 'Expert/M test', currency: 'EUR', company: 'Voorbeeld BV', vat: 'BE0123456749', ...header });
  }

  add(...rows: Row[]): this {
    this.rows.push(...rows);
    return this;
  }

  /** A year with a period per month (and one extra period on the last day, as Expert/M has). */
  year(id: number, from: string, to: string, closed: boolean, opening: string | null = null): this {
    this.add({ t: 'year', id, label: from.slice(0, 4) === to.slice(0, 4) ? to.slice(0, 4) : `${from.slice(0, 4)}-${to.slice(0, 4)}`, from, to, closed, opening });
    let nr = 1;
    for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; nr++) {
      const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
      this.add({ t: 'period', y: id, nr, from: d.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) });
      d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    }
    return this.add({ t: 'period', y: id, nr, from: to, to });
  }

  entry(id: string, y: number, p: number, date: string, j: string, lines: DossierLine[], more: { nr?: string; ref?: string } = {}): this {
    this.entries++;
    this.lines += lines.length;
    return this.add({ t: 'entry', id, y, p, date, j, nr: more.nr ?? id.slice(1), ...(more.ref ? { ref: more.ref } : {}) }, ...lines.map((l) => ({ t: 'line', e: id, ...l })));
  }

  text(end = true): string {
    return [...this.rows, ...(end ? [{ t: 'end', entries: this.entries, lines: this.lines }] : [])].map((r) => JSON.stringify(r)).join('\n') + '\n';
  }
}

const ACCOUNTS: [string, string][] = [
  ['100000', 'Kapitaal'], ['140000', 'Overgedragen winst'], ['240000', 'Meubilair'], ['400000', 'Handelsdebiteuren'], ['411000', 'Terug te vorderen btw'], ['440000', 'Leveranciers'],
  ['451000', 'Te betalen btw'], ['499000', 'Wachtrekening'], ['550000', 'KBC zichtrekening'], ['550100', 'Spaarrekening'], ['580000', 'Interne overboekingen'], ['610000', 'Huur'],
  ['612000', 'Kantoorkosten'], ['654000', 'Wisselresultaten'], ['693000', 'Over te dragen winst'], ['700000', 'Omzet'], ['793000', 'Over te dragen verlies'],
];

export interface DossierOptions {
  /** How the result of a year reaches equity: by an entry on 693 (default) or only in the next opening entry. */
  result?: 'entry' | 'opening';
  vat?: string;
}

/**
 * A company with a first year of fourteen months (2022-11 to 2023), 2024, and 2025 that is not closed. At the end of 2024:
 * two invoices open (V1 from the first year half, V3 whole), one purchase invoice open (P2), a credit note not used (V4).
 */
export function exampleDossier(o: DossierOptions = {}): DossierBuilder {
  const d = new DossierBuilder(o.vat ? { vat: o.vat } : {});
  const byEntry = o.result !== 'opening';
  d.year(1, '2022-11-01', '2023-12-31', true).year(2, '2024-01-01', '2024-12-31', true, 'M10').year(3, '2025-01-01', '2025-12-31', false, 'M20');
  d.add(...ACCOUNTS.map(([code, name]) => ({ t: 'account', code, name })));
  d.add(
    { t: 'journal', id: 'A', name: 'Aankopen', kind: 'purchase' }, { t: 'journal', id: 'V', name: 'Verkopen', kind: 'sales' },
    { t: 'journal', id: 'K', name: 'KBC', kind: 'bank', iban: 'BE68 5390 0754 7034', account: '550000', currency: 'EUR' },
    { t: 'journal', id: 'D', name: 'Diversen', kind: 'general' }, { t: 'journal', id: 'O', name: 'Opening', kind: 'opening' },
    { t: 'relation', id: 'C1', name: 'Bakkerij Janssens', street: 'Kerkstraat 1', postal: '9000', city: 'Gent', country: 'BE', vatCountry: 'BE', vat: '0403.170.701', email: 'info@bakkerij.example' },
    { t: 'relation', id: 'C2', name: 'Atelier Zuid', city: 'Antwerpen', country: 'BE' },
    { t: 'relation', id: 'S1', name: 'Kantoorhuis', city: 'Leuven', country: 'BE' },
    { t: 'relation', id: 'S9', name: 'Nooit gebruikt', country: 'BE' },
    { t: 'doc', id: 'S1', rel: 'C1', nr: '2023001', ref: '2023-01', date: '2023-03-10', due: '2023-04-09', total: 121000, vat: 21000, open: 21000 },
    { t: 'doc', id: 'S2', rel: 'C2', nr: '2023002', date: '2023-06-01', total: 60500, vat: 10500, open: 0 },
    { t: 'doc', id: 'S3', rel: 'C2', nr: '2024001', date: '2024-05-02', due: '2024-06-01', total: 242000, vat: 42000, open: 0 },
    { t: 'doc', id: 'S4', rel: 'C1', nr: '2024002', date: '2024-08-01', total: -12100, vat: -2100, open: -12100 },
    { t: 'doc', id: 'P1', rel: 'S1', nr: '1', ref: 'KH-77', date: '2022-11-20', total: -36300, vat: -6300, open: 0 },
    { t: 'doc', id: 'P2', rel: 'S1', nr: '1', ref: 'KH-91', date: '2024-01-15', total: -48400, vat: -8400, open: -48400 },
  );
  const l = bookingLine;
  // First year: revenue 1500.00, costs 300.00.
  d.entry('M1', 1, 1, '2022-11-01', 'D', [l('550000', 1000000), l('100000', -1000000)], { ref: 'Oprichting' });
  d.entry('P1', 1, 1, '2022-11-20', 'A', [l('612000', 30000), l('411000', 6300), l('440000', -36300, { d: 'P1', r: 'S1' })]);
  d.entry('S1', 1, 5, '2023-03-10', 'V', [l('400000', 121000, { d: 'S1', r: 'C1' }), l('700000', -100000), l('451000', -21000)]);
  d.entry('S2', 1, 8, '2023-06-01', 'V', [l('400000', 60500, { d: 'S2', r: 'C2' }), l('700000', -50000), l('451000', -10500)]);
  d.entry('B1', 1, 9, '2023-07-31', 'K', [l('550000', 124200), l('400000', -100000, { d: 'S1', r: 'C1' }), l('400000', -60500, { d: 'S2', r: 'C2' }), l('440000', 36300, { d: 'P1', r: 'S1', cu: 'CHF', cc: 34000 })]);
  if (byEntry) d.entry('M2', 1, 15, '2023-12-31', 'D', [l('693000', 120000), l('140000', -120000)], { ref: 'Resultaatverwerking' });
  // Second year: revenue 1900.00, costs 400.00. P2 is dated in January and booked in February.
  d.entry('M10', 2, 0, '2024-01-01', 'O', [l('550000', 1124200), l('400000', 21000), l('411000', 6300), l('451000', -31500), l('100000', -1000000), l('140000', -120000)]);
  d.entry('P2', 2, 2, '2024-01-15', 'A', [l('612000', 40000), l('411000', 8400), l('440000', -48400, { d: 'P2', r: 'S1' })]);
  d.entry('S3', 2, 5, '2024-05-02', 'V', [l('400000', 242000, { d: 'S3', r: 'C2' }), l('700000', -200000), l('451000', -42000)]);
  d.entry('S4', 2, 8, '2024-08-01', 'V', [l('400000', -12100, { d: 'S4', r: 'C1' }), l('700000', 10000), l('451000', 2100)]);
  if (byEntry) d.entry('M11', 2, 13, '2024-12-31', 'D', [l('693000', 150000), l('140000', -150000)], { ref: 'Resultaatverwerking' });
  // Third year: S3 is paid.
  d.entry('M20', 3, 0, '2025-01-01', 'O', [l('550000', 1124200), l('400000', 250900), l('411000', 14700), l('440000', -48400), l('451000', -71400), l('100000', -1000000), l('140000', -270000)]);
  d.entry('B2', 3, 1, '2025-01-10', 'K', [l('550000', 242000), l('400000', -242000, { d: 'S3', r: 'C2' })]);
  d.add({ t: 'vat', period: 202401, date: '2024-04-20', final: true, due: 10000, refund: 0 }, { t: 'skipped', what: 'assets', n: 2 }, { t: 'skipped', what: 'analytical', n: 0 });
  return d;
}
