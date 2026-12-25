import { BankFileError } from '../bank-statement';
import { XmlError, type XmlElement, child, children, parseXml } from '../xml';

/**
 * A small reader for the cell values of an Excel workbook (.xlsx): a zip with XML. Only what a bank
 * export needs: text and numbers as written in the file, no formulas, styles or dates. A number stays
 * text, so an amount never passes through a float here.
 */

const unreadable = () => new BankFileError('Het Excel-bestand is niet leesbaar.');

/** The parts of the workbook that hold cell values. The caller unpacks them: that is no pure function. */
export const isWorkbookPart = (name: string) => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/[^/]+\.xml$/.test(name);

/** The text of a shared or inline string: directly, or in pieces with their own format. */
function textOf(el: XmlElement | undefined): string {
  if (!el) return '';
  return el.children.map((c) => (c.name === 't' ? c.text : c.name === 'r' ? textOf(c) : '')).join('');
}

function columnOf(ref: string | undefined, fallback: number): number {
  const letters = /^[A-Z]{1,3}/.exec(ref ?? '')?.[0];
  return letters ? [...letters].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1 : fallback;
}

/** The rows of every sheet as text; an empty cell is ''. */
export function readXlsx(files: ReadonlyMap<string, string>): string[][][] {
  try {
    const shared = files.has('xl/sharedStrings.xml') ? children(parseXml(files.get('xl/sharedStrings.xml')!), 'si').map(textOf) : [];
    return [...files]
      .filter(([name]) => name !== 'xl/sharedStrings.xml')
      .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
      .map(([, xml]) => {
        const data = child(parseXml(xml), 'sheetData');
        return (data ? children(data, 'row') : []).map((row) => {
          const cells: string[] = [];
          for (const c of children(row, 'c')) {
            const at = columnOf(c.attributes.r, cells.length);
            while (cells.length < at) cells.push('');
            const value = child(c, 'v')?.text ?? '';
            cells[at] = c.attributes.t === 's' ? (shared[Number(value)] ?? '') : c.attributes.t === 'inlineStr' ? textOf(child(c, 'is')) : value;
          }
          return cells;
        });
      });
  } catch (e) {
    if (e instanceof XmlError) throw unreadable();
    throw e;
  }
}
