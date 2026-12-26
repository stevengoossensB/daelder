/**
 * Words with their place on the page, put back into lines and columns. The text layer of a PDF and OCR both give
 * loose words; what stands next to or below a label is only known from the positions.
 */

export interface PageWord {
  text: string;
  x0: number;
  x1: number;
  /** Middle of the word, counted from the top of the page. */
  y: number;
  height: number;
}

/** Words that belong together: a gap wider than a few spaces starts a new segment. */
export interface Segment {
  text: string;
  x0: number;
  x1: number;
}

export type TextLine = Segment[];

export function layoutLines(words: readonly PageWord[]): TextLine[] {
  const rows: { y: number; height: number; words: PageWord[] }[] = [];
  for (const w of [...words].filter((w) => w.text.trim() !== '').sort((a, b) => a.y - b.y)) {
    // A photo is never quite straight, so a line follows its last word instead of a fixed height.
    const row = rows.slice(-6).reverse().find((r) => Math.abs(r.y - w.y) < 0.5 * Math.min(r.height, w.height));
    if (row) {
      row.words.push(w);
      row.y = w.y;
    } else rows.push({ y: w.y, height: w.height, words: [w] });
  }
  return rows.map((row) => {
    const line: TextLine = [];
    let right: number | null = null;
    for (const w of row.words.sort((a, b) => a.x0 - b.x0)) {
      const last = line.at(-1);
      const gap = right === null ? 0 : w.x0 - right;
      if (last && gap < 1.2 * w.height) {
        // Text of a PDF can be cut inside a word.
        last.text += (gap > 0.12 * w.height ? ' ' : '') + w.text.trim();
        last.x1 = Math.max(last.x1, w.x1);
      } else line.push({ text: w.text.trim(), x0: w.x0, x1: w.x1 });
      right = Math.max(right ?? w.x1, w.x1);
    }
    return line;
  });
}

/** Plain text as lines and columns: two or more spaces separate segments, one character is one unit wide. */
export function linesOfText(text: string): TextLine[] {
  return text.split('\n').flatMap((l) => {
    const line = [...l.matchAll(/\S+(?: \S+)*/g)].map((m) => ({ text: m[0], x0: m.index, x1: m.index + m[0].length }));
    return line.length > 0 ? [line] : [];
  });
}
