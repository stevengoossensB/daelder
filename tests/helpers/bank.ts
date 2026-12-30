import { readFileSync } from 'node:fs';
import path from 'node:path';

/** The anonymised bank test files (made by scripts/anonymize-fixtures.ts). Never fixtures/. */
const DIR = path.resolve(import.meta.dirname, '../fixtures/bank');
export const CAMT_FIXTURE = readFileSync(path.join(DIR, 'ing-camt053.xml'));
export const CSV_FIXTURE = readFileSync(path.join(DIR, 'ing.csv'));
/** Invented, six transactions of NL13TEST0123456789. */
export const BUNQ_FIXTURE = readFileSync(path.join(DIR, 'bunq.csv'));
export const FIXTURE_IBAN = 'NL61TEST0001234567';

const HEADER = '"Date";"Name / Description";"Account";"Counterparty";"Code";"Debit/credit";"Amount (EUR)";"Transaction type";"Notifications";"Resulting balance";"Tag"';

/** The fixture CSV with only the data rows that pass `keep` (index in the newest-first file). */
export function csvFixtureRows(keep: (index: number) => boolean): Uint8Array {
  const [header, ...rows] = CSV_FIXTURE.toString('utf8').trimEnd().split('\r\n');
  return new TextEncoder().encode([header, ...rows.filter((_, i) => keep(i))].join('\r\n') + '\r\n');
}

export interface CsvTx {
  date: string;
  amountCents: number;
  name?: string;
  iban?: string;
  description?: string;
}

const euro = (cents: number) => `${Math.trunc(Math.abs(cents) / 100)},${String(Math.abs(cents) % 100).padStart(2, '0')}`;
const signedEuro = (cents: number) => `${cents < 0 ? '-' : ''}${euro(cents)}`;

/** An ING CSV with invented transactions (oldest first in `txs`), written newest first like ING does. */
export function ingCsv(account: string, txs: readonly CsvTx[], openingCents = 100000): Uint8Array {
  let balance = openingCents;
  const rows = txs.map((t) => {
    balance += t.amountCents;
    const notes = `Name: ${t.name ?? ''} Description: ${t.description ?? ''} IBAN: ${t.iban ?? ''} Value date: ${t.date.slice(8, 10)}/${t.date.slice(5, 7)}/${t.date.slice(0, 4)}`;
    const fields = [t.date.replace(/-/g, ''), t.name ?? '', account, t.iban ?? '', t.amountCents > 0 ? 'OV' : 'GT', t.amountCents > 0 ? 'Credit' : 'Debit', euro(t.amountCents), 'Transfer', notes, signedEuro(balance), ''];
    return fields.map((f) => `"${f}"`).join(';');
  });
  return new TextEncoder().encode([HEADER, ...rows.reverse()].join('\r\n') + '\r\n');
}
