import { readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { PhotoError, heicToJpeg, prepareForExtraction } from '../../src/lib/images';

// What is sent to the API: a pdf untouched, a photo upright and at most 2000 px.

const photo = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#888' } });
const size = async (bytes: Uint8Array) => {
  const { width, height, format, orientation } = await sharp(bytes).metadata();
  return { width, height, format, orientation };
};

describe('preparing a document for the extraction', () => {
  it('leaves a pdf as it is', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4');
    const out = await prepareForExtraction(bytes, 'application/pdf');
    expect(out.bytes).toBe(bytes);
    expect(out.mimeType).toBe('application/pdf');
  });

  it('sends a pdf without the byte order mark in front of it', async () => {
    const out = await prepareForExtraction(new TextEncoder().encode('\uFEFF%PDF-1.4'), 'application/pdf');
    expect(new Uint8Array(out.bytes)).toEqual(new TextEncoder().encode('%PDF-1.4'));
    expect(out.mimeType).toBe('application/pdf');
  });

  it('leaves a small photo as it is, up to and including 2000 px', async () => {
    const bytes = new Uint8Array(await photo(2000, 1000).png().toBuffer());
    const out = await prepareForExtraction(bytes, 'image/png');
    expect(out.bytes).toBe(bytes);
    expect(out.mimeType).toBe('image/png');
  });

  it.each([
    [4000, 1000, 2000, 500],
    [1000, 4000, 500, 2000],
  ])('scales %i x %i down to a jpeg of %i x %i', async (w, h, width, height) => {
    const out = await prepareForExtraction(new Uint8Array(await photo(w, h).png().toBuffer()), 'image/png');
    expect(out.mimeType).toBe('image/jpeg');
    expect(await size(out.bytes)).toMatchObject({ width, height, format: 'jpeg' });
  });

  it('turns a large photo upright', async () => {
    const sideways = new Uint8Array(await photo(4000, 1000).jpeg().withMetadata({ orientation: 6 }).toBuffer());
    const out = await prepareForExtraction(sideways, 'image/jpeg');
    expect(await size(out.bytes)).toEqual({ width: 500, height: 2000, format: 'jpeg', orientation: undefined });
  });
});

describe('a HEIC photo', () => {
  // One colour, 64 x 48, made with sips.
  const heic = () => new Uint8Array(readFileSync(path.resolve(import.meta.dirname, '../fixtures/images/small.heic')));
  /** The same file, saying that it is another size. */
  const claiming = (width: number, height: number) => {
    const bytes = Buffer.from(heic());
    const at = bytes.indexOf('ispe');
    bytes.writeUInt32BE(width, at + 8);
    bytes.writeUInt32BE(height, at + 12);
    return new Uint8Array(bytes);
  };

  it('is converted to jpeg', async () => {
    const jpeg = await heicToJpeg(heic());
    expect(await size(jpeg)).toMatchObject({ width: 64, height: 48, format: 'jpeg' });
    const { data } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
    // #cc8844
    for (const [i, value] of [0xcc, 0x88, 0x44].entries()) expect(Math.abs(data[i]! - value)).toBeLessThan(6);
  });

  it('of more than 50 megapixels is refused before anything is decoded', async () => {
    await expect(heicToJpeg(claiming(11_600, 8_700))).rejects.toThrow(/te groot.*50 megapixel/);
    await expect(heicToJpeg(claiming(0xffffffff, 0xffffffff))).rejects.toThrow(PhotoError);
  });

  it('that is damaged, says something wrong about its size or takes too long gives an error for the user', async () => {
    await expect(heicToJpeg(claiming(8000, 6000))).rejects.toThrow(/niet te lezen/);
    await expect(heicToJpeg(heic().subarray(0, 520))).rejects.toThrow(/niet te lezen/);
    await expect(heicToJpeg(new Uint8Array([1, 2, 3]))).rejects.toThrow(/niet te lezen/);
    await expect(heicToJpeg(heic(), 0)).rejects.toThrow(/niet te lezen/);
  });
});
