import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { type PageWord } from '@/core/document-layout';

/**
 * OCR on this computer with Tesseract; pages of a PDF become images with Poppler. Both are programs in the Docker
 * image and run as their own process, with a time limit, because the files come from outside.
 */

const run = promisify(execFile);
const TIMEOUT_MS = 60_000;
/** The totals are on the last page, the supplier on the first. */
const FIRST_PAGES = 3;
const LAST_PAGES = 2;
/** The longest side of a page: about 300 dots per inch on A4. */
const MAX_SIDE = 3500;
const MIN_SIDE = 1800;
const WANTED = ['nld', 'fra', 'eng', 'deu'];

export class OcrError extends Error {}

async function program(name: string, args: string[]): Promise<string> {
  try {
    // One thread per page: reading an invoice must not slow down the rest of the app.
    const { stdout } = await run(name, args, { timeout: TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 50 * 1024 * 1024, env: { PATH: process.env.PATH, TESSDATA_PREFIX: process.env.TESSDATA_PREFIX, OMP_THREAD_LIMIT: '1' } as unknown as NodeJS.ProcessEnv });
    return stdout;
  } catch (e) {
    const { code, killed } = e as { code?: unknown; killed?: boolean };
    if (code === 'ENOENT') throw new OcrError(`OCR is hier niet geïnstalleerd (${name} ontbreekt)`);
    throw new OcrError(killed ? 'OCR duurde te lang' : 'OCR kon dit bestand niet lezen');
  }
}

let languages: Promise<string> | null = null;

/** The installed languages out of those of Belgium and the Netherlands, and English. */
function installedLanguages(): Promise<string> {
  languages ??= program('tesseract', ['--list-langs']).then((out) => {
    const found = out.split('\n').map((l) => l.trim());
    const langs = WANTED.filter((l) => found.includes(l));
    if (langs.length === 0) throw new OcrError('OCR heeft hier geen taalbestanden');
    return langs.join('+');
  });
  languages.catch(() => (languages = null));
  return languages;
}

/** The words in the TSV output of Tesseract; words it is very unsure about are noise from logos and lines. */
export function wordsOfTsv(tsv: string): PageWord[] {
  return tsv.split('\n').slice(1).flatMap((row) => {
    const c = row.split('\t');
    if (c[0] !== '5' || Number(c[10]) < 20 || !c[11]?.trim()) return [];
    const [left, top, width, height] = c.slice(6, 10).map(Number) as [number, number, number, number];
    return [{ text: c[11].trim(), x0: left, x1: left + width, y: top + height / 2, height }];
  });
}

/** A small mark such as a comma or a dash must not decide what a line is: give words the usual height of the page. */
function evenHeights(words: PageWord[]): PageWord[] {
  const heights = words.map((w) => w.height).sort((a, b) => a - b);
  const usual = heights[Math.floor(heights.length / 2)] ?? 0;
  return words.map((w) => ({ ...w, height: Math.max(w.height, usual) }));
}

let queue: Promise<unknown> = Promise.resolve();

/** The words of a PDF, JPEG, PNG or WebP, per page. One document at a time. */
export function ocrWords(bytes: Uint8Array, mimeType: string): Promise<PageWord[][]> {
  const turn = queue.then(() => readPages(bytes, mimeType));
  queue = turn.catch(() => undefined);
  return turn;
}

async function readPages(bytes: Uint8Array, mimeType: string): Promise<PageWord[][]> {
  const langs = await installedLanguages();
  const dir = await mkdtemp(path.join(tmpdir(), 'daelder-ocr-'));
  try {
    if (mimeType === 'application/pdf') {
      const pdf = path.join(dir, 'in.pdf');
      await writeFile(pdf, bytes);
      const pages = Number(/^Pages:\s+(\d+)/m.exec(await program('pdfinfo', [pdf]))?.[1] ?? 1);
      const wanted = [...new Set([...Array(pages).keys()].map((i) => i + 1).filter((n) => n <= FIRST_PAGES || n > pages - LAST_PAGES))];
      for (const n of wanted) await program('pdftoppm', ['-f', String(n), '-l', String(n), '-scale-to', String(MAX_SIDE), '-gray', '-png', pdf, path.join(dir, `page-${String(n).padStart(5, '0')}`)]);
    } else {
      const image = sharp(bytes).rotate().flatten({ background: '#ffffff' }).grayscale().normalise();
      const { width = 0, height = 0 } = await sharp(bytes).metadata();
      const side = Math.min(MAX_SIDE, Math.max(MIN_SIDE, width, height));
      await image.resize({ width: side, height: side, fit: 'inside' }).png().toFile(path.join(dir, 'page-1.png'));
    }
    const images = (await readdir(dir)).filter((f) => f.endsWith('.png')).sort();
    const out: PageWord[][] = [];
    for (const f of images) {
      const base = path.join(dir, f.slice(0, -4));
      await program('tesseract', [path.join(dir, f), base, '-l', langs, '--psm', '3', 'tsv']);
      out.push(evenHeights(wordsOfTsv(await readFile(`${base}.tsv`, 'utf8'))));
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
