/** Belgian bank files with invented data: no real accounts, names or statements. */

export const KBC_IBAN = 'BE68539007547034';
export const OTHER_IBAN = 'BE71096123456769';
/** A valid structured communication. */
export const OGM = '123456789002';

export interface BelgianTx {
  /** yyyy-mm-dd */
  date: string;
  amountCents: number;
  name?: string;
  iban?: string;
  text?: string;
  ogm?: string;
}

const bytes = (s: string) => new TextEncoder().encode(s);
const euro = (cents: number) => `${cents < 0 ? '-' : ''}${Math.trunc(Math.abs(cents) / 100)},${String(Math.abs(cents) % 100).padStart(2, '0')}`;
const dmy = (iso: string) => `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const ddmmyy = (iso: string) => `${iso.slice(8)}${iso.slice(5, 7)}${iso.slice(2, 4)}`;
const ogmText = (d: string) => `+++${d.slice(0, 3)}/${d.slice(3, 7)}/${d.slice(7)}+++`;

// ===== CODA: records of 128 positions, built from [first position, text] (counted from 1) =====

export function codaRecord(...fields: [number, string][]): string {
  let line = ' '.repeat(128);
  for (const [from, text] of fields) line = line.slice(0, from - 1) + text + line.slice(from - 1 + text.length);
  if (line.length !== 128) throw new Error(`record of ${line.length} positions`);
  return line;
}
const milli = (cents: number) => `${Math.abs(cents)}0`.padStart(15, '0');
const sign = (cents: number) => (cents < 0 ? '1' : '0');

export interface CodaInput {
  iban?: string;
  number: number;
  date: string;
  previousDate: string;
  openingCents: number;
  transactions: readonly BelgianTx[];
}

export function codaStatement(s: CodaInput): string[] {
  const account = `${(s.iban ?? KBC_IBAN).padEnd(34)}EUR`;
  const number = String(s.number).padStart(3, '0');
  const closing = s.openingCents + s.transactions.reduce((a, t) => a + t.amountCents, 0);
  const total = (want: string) => s.transactions.filter((t) => sign(t.amountCents) === want).reduce((a, t) => a + t.amountCents, 0);
  const body = [
    codaRecord([1, `12${number}`], [6, account], [43, sign(s.openingCents)], [44, milli(s.openingCents)], [59, ddmmyy(s.previousDate)], [65, 'VOORBEELD BV'], [126, number]),
    ...s.transactions.flatMap((t, i) => {
      const seq = `${String(i + 1).padStart(4, '0')}0000`;
      const text = (t.text ?? '').padEnd(149);
      return [
        codaRecord([1, `21${seq}`], [11, `REF${number}${seq}`], [32, sign(t.amountCents)], [33, milli(t.amountCents)], [48, ddmmyy(t.date)], [54, '00150000'], [62, t.ogm ? '1' : '0'], [63, t.ogm ? `101${t.ogm}` : text.slice(0, 53)], [116, ddmmyy(t.date)], [122, number], [125, '0'], [126, '1'], [128, '0']),
        codaRecord([1, `22${seq}`], [11, t.ogm ? '' : text.slice(53, 106)], [64, 'NOTPROVIDED'], [126, '1'], [128, '0']),
        codaRecord([1, `23${seq}`], [11, (t.iban ?? '').padEnd(34) + (t.iban ? 'EUR' : '')], [48, (t.name ?? '').slice(0, 35)], [83, t.ogm ? '' : text.slice(106)], [126, '0'], [128, '0']),
      ];
    }),
    codaRecord([1, `8${number}`], [5, account], [42, sign(closing)], [43, milli(closing)], [58, ddmmyy(s.date)], [128, '0']),
  ];
  return [
    codaRecord([1, '00000'], [6, ddmmyy(s.date)], [12, '53905'], [25, number], [35, 'VOORBEELD BV'], [61, 'KREDBEBB'], [128, '2']),
    ...body,
    codaRecord([1, '9'], [17, String(body.length).padStart(6, '0')], [23, milli(total('1'))], [38, milli(total('0'))], [128, '2']),
  ];
}

export const codaFile = (...statements: CodaInput[]) => bytes(statements.flatMap(codaStatement).join('\r\n') + '\r\n');

// ===== KBC / CBC =====

const KBC_HEADER = 'Rekeningnummer;Rubrieknaam;Naam;Munt;Afschriftnummer;Datum;Omschrijving;Valuta;Bedrag;Saldo;credit;debet;rekeningnummer tegenpartij;BIC tegenpartij;Naam tegenpartij;Adres tegenpartij;gestructureerde mededeling;Vrije mededeling';

/** Newest first, as KBC writes it. `transactions` is oldest first; `statement` is the statement number. */
export function kbcCsv(accounts: readonly { iban?: string; openingCents: number; transactions: readonly (BelgianTx & { statement?: string; description?: string })[] }[]): Uint8Array {
  const rows = accounts.flatMap((a) => {
    let balance = a.openingCents;
    return a.transactions
      .map((t) => {
        balance += t.amountCents;
        const [credit, debit] = t.amountCents > 0 ? [euro(t.amountCents), ''] : ['', euro(t.amountCents)];
        return [a.iban ?? KBC_IBAN, '', 'VOORBEELD BV', 'EUR', t.statement ?? '', dmy(t.date), t.description ?? `OVERSCHRIJVING ${t.name ?? ''}`, dmy(t.date), euro(t.amountCents), euro(balance), credit, debit, t.iban ?? '', '', t.name ?? '', '', t.ogm ? ogmText(t.ogm) : '', t.text ?? ''].join(';');
      })
      .reverse();
  });
  return bytes([KBC_HEADER, ...rows].join('\r\n') + '\r\n');
}

// ===== Belfius =====

const BELFIUS_HEADER = 'Rekening;Boekingsdatum;Rekeninguittrekselnummer;Transactienummer;Rekening tegenpartij;Naam tegenpartij bevat;Straat en nummer;Postcode en gemeente;Transactie;Valutadatum;Bedrag;Devies;BIC;Landcode;Mededelingen';

export function belfiusCsv(input: { iban?: string; balance?: string; criteria?: readonly string[]; transactions: readonly BelgianTx[] }): Uint8Array {
  const rows = input.transactions.map((t, i) => [input.iban ?? OTHER_IBAN, dmy(t.date), '00001', String(i + 1), t.iban ?? '', t.name ?? '', '', '', `OVERSCHRIJVING ${t.name ?? ''}`, dmy(t.date), euro(t.amountCents), 'EUR', '', 'BE', t.ogm ? ogmText(t.ogm) : (t.text ?? '')].join(';'));
  return bytes([...(input.criteria ?? []), `Laatste saldo;${input.balance ?? '1.000,00 EUR'}`, 'Datum/uur van het laatste saldo;30/06/2026 21:13:46', ' ;', BELFIUS_HEADER, ...rows.reverse()].join('\r\n') + '\r\n');
}

// ===== Argenta: a workbook, zipped without compression =====

function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const b of data) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

export function zipStored(files: Record<string, string>): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    local.push(head, Buffer.from(name), data);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, directory, end]));
}

const ARGENTA_HEADER = ['Rekening', 'Boekdatum', 'Valutadatum', 'Referentie', 'Beschrijving', 'Bedrag', 'Munt', 'Verrichtingsdatum', 'Rekening tegenpartij', 'Naam tegenpartij', 'Mededeling'];
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** The parts of an Argenta workbook. `amount` overrides the text of the amount cell. */
export function argentaParts(transactions: readonly (BelgianTx & { amount?: string })[], iban = 'BE68 5390 0754 7034'): Record<string, string> {
  const strings: string[] = [];
  const text = (ref: string, v: string) => {
    if (v === '') return '';
    if (!strings.includes(v)) strings.push(v);
    return `<c r="${ref}" t="s"><v>${strings.indexOf(v)}</v></c>`;
  };
  const row = (n: number, cells: string[], amount?: string) =>
    `<row r="${n}">${cells.map((v, i) => (i === 5 && amount !== undefined ? `<c r="F${n}"><v>${amount}</v></c>` : text(`${String.fromCharCode(65 + i)}${n}`, v))).join('')}</row>`;
  const rows = transactions.map((t, i) => row(i + 2, [iban, dmy(t.date), dmy(t.date), `REF-${i + 1}`, 'Overschrijving', '', 'EUR', dmy(t.date), t.iban ?? '', t.name ?? '', t.ogm ? ogmText(t.ogm) : (t.text ?? '')], t.amount ?? euro(t.amountCents).replace(',', '.')));
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${row(1, ARGENTA_HEADER)}${rows.join('')}</sheetData></worksheet>`;
  return {
    'xl/worksheets/sheet1.xml': sheet,
    'xl/sharedStrings.xml': `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((s) => `<si><t>${xml(s)}</t></si>`).join('')}</sst>`,
  };
}
export const argentaXlsx = (...args: Parameters<typeof argentaParts>) => zipStored({ '[Content_Types].xml': '<Types/>', ...argentaParts(...args) });

// ===== Belfius credit card statement (pdf) =====

export const CARD_LINES = [
  'Belfius Bank NV',
  'UITGAVENSTAAT',
  'Klantenreferentie 1234567890',
  'Afsluitingsdatum 25/01/2026',
  'Datum van debet 05/02/2026',
  'Transacties van 26/12/2025 tot 25/01/2026',
  'Transacties - Kaartnummer 4000 00XX XXXX 1234 - TEST HOUDER',
  '28/12 29/12 WINKEL EEN BRUSSEL BE 17,43 EUR -',
  '10/01 11/01 WINKEL TWEE DUBLIN IE 1.011,77 EUR -',
  'Totaal 1.029,20 EUR -',
];

/** A PDF of one page. The words of a line are separate texts, written column by column. */
export function pdfOf(lines: readonly string[]): Uint8Array {
  const words = lines.flatMap((l, i) => l.split(' ').map((w, k) => ({ w, x: 40 + l.split(' ').slice(0, k).join(' ').length * 5 + (k ? 5 : 0), y: 800 - i * 16 })));
  const content = words.sort((a, b) => a.x - b.x).map((p) => `BT /F1 8 Tf 1 0 0 1 ${p.x} ${p.y} Tm (${p.w}) Tj ET`).join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return bytes(out);
}
