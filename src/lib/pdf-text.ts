import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { TextItem } from '@/core/purchase-text';

/**
 * The text in a pdf with its place on the page, for src/core/purchase-text.ts. PDF.js runs in its own thread with a
 * limit on time and memory: a pdf from outside can be made to keep a program busy, and one process serves everybody.
 */

const TIME_LIMIT_MS = 10_000;
/** The first and last pages: totals are at the start or the end, also of a long invoice. */
const PAGES_AT_EACH_END = 10;
const MAX_ITEMS = 40_000;

// Plain JavaScript in a string, because a bundler does not follow a worker file into the standalone server.
const PROGRAM = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const { getDocumentProxy } = await import(workerData.unpdf);
  const pdf = await getDocumentProxy(workerData.bytes, { isEvalSupported: false, verbosity: 0, stopAtErrors: false });
  const items = [];
  for (let page = 1; page <= pdf.numPages; page++) {
    if (page > workerData.ends && page <= pdf.numPages - workerData.ends) continue;
    const content = await (await pdf.getPage(page)).getTextContent();
    for (const i of content.items) {
      if (typeof i.str !== 'string' || i.str.trim() === '') continue;
      const [a, b, , , x, y] = i.transform;
      // Text on its side, such as a line of terms along the edge, would end up between the other lines.
      if (Math.abs(b) > Math.abs(a) * 0.1) continue;
      items.push({ page, x, y, width: i.width, height: i.height, text: i.str.slice(0, 400) });
      // Too much for an invoice: a part could have another total than the whole.
      if (items.length > workerData.maxItems) return [];
    }
  }
  return items;
})().then((items) => parentPort.postMessage({ items }), (e) => parentPort.postMessage({ error: String(e && e.message) }));
`;

let unpdfUrl: string | null = null;
function unpdf(): string {
  unpdfUrl ??= pathToFileURL(createRequire(path.join(process.cwd(), 'package.json')).resolve('unpdf')).href;
  return unpdfUrl;
}

/** Empty when there is no text in the pdf, or when it cannot be read (damaged, with a password, too much work). */
export async function pdfTextItems(bytes: Uint8Array, timeLimitMs = TIME_LIMIT_MS): Promise<TextItem[]> {
  const worker = new Worker(PROGRAM, {
    eval: true,
    workerData: { bytes: new Uint8Array(bytes), unpdf: unpdf(), ends: PAGES_AT_EACH_END, maxItems: MAX_ITEMS },
    resourceLimits: { maxOldGenerationSizeMb: 256 },
    env: {},
    stdout: true,
    stderr: true,
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<TextItem[]>((resolve) => {
      timer = setTimeout(() => resolve([]), timeLimitMs);
      worker.on('message', (m: { items?: TextItem[] }) => resolve(m.items ?? []));
      worker.on('error', () => resolve([]));
      worker.on('exit', () => resolve([]));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
