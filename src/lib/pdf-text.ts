import { getDocumentProxy } from 'unpdf';

const MAX_PAGES = 50;

/**
 * The text of a PDF in two readings: by position (what stands next to each other is one line) and in
 * the order of the file. An unreadable PDF gives no text.
 */
export async function pdfTexts(bytes: Uint8Array): Promise<string[]> {
  try {
    // pdf.js takes over the buffer it gets: give it a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const byPosition: string[] = [];
    let inOrder = '';
    try {
      for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
        const { items } = await (await pdf.getPage(n)).getTextContent();
        const lines: { y: number; parts: { x: number; text: string }[] }[] = [];
        for (const item of items) {
          if (!('str' in item)) continue;
          inOrder += item.str + (item.hasEOL ? '\n' : ' ');
          if (item.str.trim() === '') continue;
          const [x, y] = [item.transform[4] as number, item.transform[5] as number];
          const line = lines.find((l) => Math.abs(l.y - y) < 2.5);
          if (line) line.parts.push({ x, text: item.str });
          else lines.push({ y, parts: [{ x, text: item.str }] });
        }
        lines.sort((a, b) => b.y - a.y);
        byPosition.push(...lines.map((l) => l.parts.sort((a, b) => a.x - b.x).map((p) => p.text).join(' ')));
        inOrder += '\n';
      }
    } finally {
      await pdf.loadingTask.destroy();
    }
    return [byPosition.join('\n'), inOrder];
  } catch {
    return [];
  }
}
