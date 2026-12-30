import { createRequire } from 'node:module';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { withoutBom } from '@/core/file-type';
import { heicPixels } from '@/core/heic-size';

/** HEIC photos (iPhone) become JPEG with the original kept; large photos are scaled down for the API. */

/** A phone makes photos of at most 48 megapixels in HEIC. That one already takes 600 MB while it is converted. */
export const MAX_HEIC_PIXELS = 50_000_000;
const HEIC_TIME_LIMIT_MS = 30_000;

/** Why a photo cannot be used, for whoever uploaded it. */
export class PhotoError extends Error {}

// Plain JavaScript in a string, for the same reason as in pdf-text.ts.
const HEIC_PROGRAM = `
const { parentPort, workerData } = require('node:worker_threads');
require(workerData.convert)({ buffer: workerData.bytes, format: 'JPEG', quality: 0.9 }).then(
  (jpeg) => { const bytes = new Uint8Array(jpeg); parentPort.postMessage({ bytes }); },
  () => parentPort.postMessage({}),
);
`;

let heicConvert: string | null = null;

/** In a thread of its own: it takes a second or more of pure work, and one process serves everybody. */
export async function heicToJpeg(bytes: Uint8Array, timeLimitMs = HEIC_TIME_LIMIT_MS): Promise<Uint8Array> {
  const pixels = heicPixels(bytes);
  if (pixels === null) throw new PhotoError('Deze foto is niet te lezen. Sla hem op als jpeg en upload hem opnieuw.');
  if (pixels > MAX_HEIC_PIXELS) throw new PhotoError(`Deze foto is te groot: een heic-foto mag hooguit ${MAX_HEIC_PIXELS / 1e6} megapixel zijn. Maak hem kleiner of sla hem op als jpeg.`);
  heicConvert ??= createRequire(path.join(process.cwd(), 'package.json')).resolve('heic-convert');
  const worker = new Worker(HEIC_PROGRAM, { eval: true, workerData: { bytes: new Uint8Array(bytes), convert: heicConvert }, env: {}, stdout: true, stderr: true });
  let timer: NodeJS.Timeout | undefined;
  try {
    const jpeg = await new Promise<Uint8Array | null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeLimitMs);
      worker.on('message', (m: { bytes?: Uint8Array }) => resolve(m.bytes ?? null));
      worker.on('error', () => resolve(null));
      worker.on('exit', () => resolve(null));
    });
    if (!jpeg) throw new PhotoError('Deze foto is niet te lezen. Sla hem op als jpeg en upload hem opnieuw.');
    return jpeg;
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

/** The longest side the extraction needs; larger photos only cost tokens. */
const MAX_SIDE = 2000;

/** Bytes and type to send to the extractor: PDFs as they are (without a byte order mark), images rotated upright and at most 2000 px. */
export async function prepareForExtraction(bytes: Uint8Array, mimeType: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (mimeType === 'application/pdf') return { bytes: withoutBom(bytes), mimeType };
  const image = sharp(bytes).rotate();
  const meta = await image.metadata();
  if ((meta.width ?? 0) <= MAX_SIDE && (meta.height ?? 0) <= MAX_SIDE && mimeType !== 'image/heic') return { bytes, mimeType };
  const out = await image.resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  return { bytes: new Uint8Array(out), mimeType: 'image/jpeg' };
}
