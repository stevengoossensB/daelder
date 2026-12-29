import convert from 'heic-convert';
import sharp from 'sharp';
import { withoutBom } from '@/core/file-type';

/** HEIC photos (iPhone) become JPEG with the original kept; large photos are scaled down for the API. */

export async function heicToJpeg(bytes: Uint8Array): Promise<Uint8Array> {
  const jpeg = await convert({ buffer: bytes, format: 'JPEG', quality: 0.9 });
  return new Uint8Array(jpeg);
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
