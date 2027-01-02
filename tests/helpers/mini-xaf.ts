/**
 * A small hand-made XAF 4.0 auditfile for integration tests (no data from fixtures/). Lines are
 * [account, signed cents (debit positive), custSupID?]. Accounts: 1300 Debiteuren, 1600 Crediteuren,
 * 0500 Kapitaal, 8000 Omzet, 4000 Kosten. With `vat` also 1500 and 1400 for VAT to pay and to receive, and the codes
 * BTW1 (21% on sales) and BTW2 (services to the EU, rubric 3b) for a fourth item on a line; a line on 1500 or 1400 without it has no rubric.
 */
export interface MiniTx {
  date: string;
  lines: [account: string, cents: number, custSup?: string, vatCode?: 'BTW1' | 'BTW2'][];
  /** jrnTp of a journal of its own for this type; without it the entry is in the memo journal. */
  journalType?: string;
  period?: number;
}

export function miniXaf(opts: { year?: number; startDate?: string; endDate?: string; opening?: [string, number][]; vat?: boolean; txs: MiniTx[] }): Uint8Array {
  const year = opts.year ?? 2025;
  const startDate = opts.startDate ?? `${year}-01-01`;
  const endDate = opts.endDate ?? `${year}-12-31`;
  const money = (c: number) => `${Math.trunc(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;
  const amount = (c: number) => `<amnt>${money(c)}</amnt><amntTp>${c < 0 ? 'C' : 'D'}</amntTp>`;
  const all = opts.txs.flatMap((t) => t.lines.map((l) => l[1]));
  const debit = all.filter((c) => c > 0).reduce((a, c) => a + c, 0);
  const accounts = [
    ['1300', 'Debiteuren', 'B', 'BVorDebHad'],
    ['1600', 'Crediteuren', 'B', 'BSchCreHac'],
    ['0500', 'Kapitaal', 'B', 'BEivKapOnd'],
    ['8000', 'Omzet', 'P', 'WOmzNooNdo'],
    ['4000', 'Kosten', 'P', 'WBedAlkOal'],
    ...(opts.vat ? [['1500', 'Te betalen btw', 'B', 'BSchBepBtwOlo'], ['1400', 'Te vorderen btw', 'B', 'BSchBepBtwVoo']] : []),
  ];
  const vatCodes = opts.vat ? `<vatCodes><vatCode><vatID>BTW1</vatID><vatDesc>21% btw [NL/1a]</vatDesc><vatToPayAccID>1500</vatToPayAccID><vatToClaimAccID>1400</vatToClaimAccID></vatCode>${opts.txs.some((t) => t.lines.some((l) => l[3] === 'BTW2')) ? '<vatCode><vatID>BTW2</vatID><vatDesc>Diensten binnen EU, btw verlegd [NL/3b]</vatDesc><vatToPayAccID>1500</vatToPayAccID><vatToClaimAccID>1400</vatToClaimAccID></vatCode>' : ''}</vatCodes>` : '';
  const transaction = (t: MiniTx, i: number) =>
    `<transaction><nr>${i + 1}</nr>${t.period === undefined ? '' : `<periodNumber>${t.period}</periodNumber>`}<trDt>${t.date}</trDt>${t.lines.map((l, j) => `<trLine><nr>${j + 1}</nr><accID>${l[0]}</accID><desc>doc ${i + 1}</desc>${amount(l[1])}${l[2] ? `<custSupID>${l[2]}</custSupID>` : ''}${l[3] ? `<vat><vatID>${l[3]}</vatID><vatPerc>${l[3] === 'BTW1' ? '21.000' : '0.000'}</vatPerc></vat>` : ''}</trLine>`).join('')}</transaction>`;
  const inJournal = (type: string | undefined) => opts.txs.map((t, i) => (t.journalType === type ? transaction(t, i) : '')).join('');
  const types = [...new Set(opts.txs.flatMap((t) => t.journalType ?? []))];
  const xml = `<auditfile xmlns="http://www.odb.belastingdienst.nl/Belastingdienst/BCPP/1.1/structures/XmlauditfileXAF_4.0">
<header><fiscalYear>${year}</fiscalYear><startDate>${startDate}</startDate><endDate>${endDate}</endDate><curCode>EUR</curCode></header>
<company><companyName>Test</companyName>
<customersSuppliers><customerSupplier><custSupID>A</custSupID><custSupName>Klant A</custSupName></customerSupplier></customersSuppliers>
<generalLedger>${accounts.map(([id, d, tp, rgs]) => `<ledgerAccount><accID>${id}</accID><accDesc>${d}</accDesc><accTp>${tp}</accTp><RGScode>${rgs}</RGScode></ledgerAccount>`).join('')}</generalLedger>${vatCodes}
${opts.opening ? `<openingBalance>${opts.opening.map(([a, c], i) => `<obLine><nr>${i + 1}</nr><accID>${a}</accID>${amount(c)}</obLine>`).join('')}</openingBalance>` : ''}
<transactions><linesCount>${all.length}</linesCount><totalDebit>${money(debit)}</totalDebit><totalCredit>${money(debit)}</totalCredit>
<journal><jrnID>M</jrnID><desc>Memo</desc>${inJournal(undefined)}</journal>${types.map((type) => `<journal><jrnID>T-${type}</jrnID><jrnTp>${type}</jrnTp>${inJournal(type)}</journal>`).join('')}</transactions></company></auditfile>`;
  return new TextEncoder().encode(xml);
}
