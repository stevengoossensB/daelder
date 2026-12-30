/** Small CAMT.053 files with invented statements, such as banks give per day. */

export interface CamtTx {
  date: string;
  amountCents: number;
  name?: string;
  iban?: string;
  description?: string;
}

export interface CamtStatement {
  account: string;
  from: string;
  to?: string;
  openingCents: number;
  txs?: readonly CamtTx[];
}

const euro = (cents: number) => `${Math.trunc(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;
const sign = (cents: number) => (cents < 0 ? 'DBIT' : 'CRDT');
const balance = (code: string, cents: number, date: string) =>
  `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${euro(cents)}</Amt><CdtDbtInd>${sign(cents)}</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;

export const closingCents = (s: CamtStatement) => (s.txs ?? []).reduce((a, t) => a + t.amountCents, s.openingCents);

function statement(s: CamtStatement, index: number): string {
  const to = s.to ?? s.from;
  const entries = (s.txs ?? []).map((t) => {
    const party = t.amountCents > 0 ? 'Dbtr' : 'Cdtr';
    const related = `<RltdPties><${party}><Nm>${t.name ?? 'Tegenpartij'}</Nm></${party}>${t.iban ? `<${party}Acct><Id><IBAN>${t.iban}</IBAN></Id></${party}Acct>` : ''}</RltdPties>`;
    return `<Ntry><Amt Ccy="EUR">${euro(t.amountCents)}</Amt><CdtDbtInd>${sign(t.amountCents)}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${t.date}</Dt></BookgDt><ValDt><Dt>${t.date}</Dt></ValDt><NtryDtls><TxDtls>${related}<RmtInf><Ustrd>${t.description ?? 'Betaling'}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
  });
  return (
    `<Stmt><Id>S${index}</Id><CreDtTm>${to}T23:00:00</CreDtTm><FrToDt><FrDtTm>${s.from}T00:00:00</FrDtTm><ToDtTm>${to}T23:59:59</ToDtTm></FrToDt>` +
    `<Acct><Id><IBAN>${s.account}</IBAN></Id><Ccy>EUR</Ccy></Acct>${balance('OPBD', s.openingCents, s.from)}${balance('CLBD', closingCents(s), to)}${entries.join('')}</Stmt>`
  );
}

export function camtXml(statements: readonly CamtStatement[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-12-01T00:00:00</CreDtTm></GrpHdr>${statements.map(statement).join('')}</BkToCstmrStmt></Document>`;
}

export const camtBytes = (...statements: CamtStatement[]) => new TextEncoder().encode(camtXml(statements));

/** One file per day with one transaction each, as in the zip of some banks. */
export function dailyFiles(account: string, openingCents: number, days: readonly CamtTx[]): { name: string; data: Uint8Array }[] {
  let opening = openingCents;
  return days.map((t) => {
    const s = { account, from: t.date, openingCents: opening, txs: [t] };
    opening = closingCents(s);
    return { name: `CAMT053_${account}_${t.date}.xml`, data: camtBytes(s) };
  });
}
