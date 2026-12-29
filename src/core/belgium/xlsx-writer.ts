/**
 * Writes the parts of an Excel workbook (.xlsx, ECMA-376): text, amounts in cents and dates. There are no formulas at all, and
 * text is always an inline string, so a description that starts with "=" stays text. The caller zips the parts.
 */

export type Cell = string | { cents: number } | { date: string } | { integer: number } | null;

export interface Sheet {
  name: string;
  /** In characters, one per column. */
  widths: readonly number[];
  /** The first row is the heading: bold, and it stays in view. */
  rows: readonly (readonly Cell[])[];
}

/** What fits on one sheet and in one cell of Excel. */
export const MAX_ROWS = 1_048_576;
const MAX_TEXT = 32_767;

// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\ud800-\udfff]/gu;
const escape = (s: string) => s.replace(ILLEGAL, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** A line break counts as text here; Excel reads `_x000D_`-like codes as characters, so an underscore before one is written as a code. */
const cellText = (s: string) => escape(s.slice(0, MAX_TEXT).replace(/\r\n?/g, '\n')).replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_');

/** Exact decimal text of an amount in cents; no number with a fraction is made here. */
export function decimal(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error('An amount must be whole cents');
  const abs = String(Math.abs(cents)).padStart(3, '0');
  return `${cents < 0 ? '-' : ''}${abs.slice(0, -2)}.${abs.slice(-2)}`;
}

/** The day number of Excel: 1 is 1 January 1900, and it counts a 29 February 1900 that never was. */
export const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000 + 25_569;

function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Styles, in the order of `cellXfs` below. */
const STYLE = { text: 0, heading: 1, amount: 2, date: 3 } as const;

function cell(value: Cell, ref: string, heading: boolean): string {
  if (value === null || value === '') return '';
  if (typeof value === 'string') return `<c r="${ref}" t="inlineStr" s="${heading ? STYLE.heading : STYLE.text}"><is><t xml:space="preserve">${cellText(value)}</t></is></c>`;
  if ('cents' in value) return `<c r="${ref}" s="${STYLE.amount}"><v>${decimal(value.cents)}</v></c>`;
  if ('date' in value) return `<c r="${ref}" s="${STYLE.date}"><v>${dayNumber(value.date)}</v></c>`;
  return `<c r="${ref}"><v>${value.integer}</v></c>`;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

function sheetXml(s: Sheet): string {
  if (s.rows.length > MAX_ROWS) throw new Error(`Sheet ${s.name} has more rows than Excel allows`);
  const rows = s.rows.map((row, r) => `<row r="${r + 1}">${row.map((c, i) => cell(c, `${columnName(i)}${r + 1}`, r === 0)).join('')}</row>`);
  return `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
}

/** The files inside the .xlsx, by name. */
export function workbookParts(sheets: readonly Sheet[]): { name: string; text: string }[] {
  for (const s of sheets) if (!/^[^\\/?*[\]:]{1,31}$/.test(s.name)) throw new Error(`Invalid sheet name: ${s.name}`);
  const each = (f: (n: number, s: Sheet) => string) => sheets.map((s, i) => f(i + 1, s)).join('');
  return [
    { name: '[Content_Types].xml', text: `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>${each((n) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${TYPE}.worksheet+xml"/>`)}</Types>` },
    { name: '_rels/.rels', text: `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${DOC}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', text: `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${DOC}"><sheets>${each((n, s) => `<sheet name="${escape(s.name)}" sheetId="${n}" r:id="rId${n}"/>`)}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', text: `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${each((n) => `<Relationship Id="rId${n}" Type="${DOC}/worksheet" Target="worksheets/sheet${n}.xml"/>`)}<Relationship Id="rId${sheets.length + 1}" Type="${DOC}/styles" Target="styles.xml"/></Relationships>` },
    {
      name: 'xl/styles.xml',
      text: `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text: sheetXml(s) })),
  ];
}
