import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { heicToJpeg, prepareForExtraction } from '../../src/lib/images';

// What is sent to the API: a pdf untouched, a photo upright and at most 2000 px. No HEVC encoder is
// available to make a HEIC file here, so only the call to the converter is checked.
const { convert } = vi.hoisted(() => ({ convert: vi.fn() }));
vi.mock('heic-convert', () => ({ default: convert }));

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

it('a HEIC photo is converted to jpeg', async () => {
  convert.mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff]).buffer);
  const heic = new Uint8Array([1, 2, 3]);
  expect(await heicToJpeg(heic)).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
  expect(convert).toHaveBeenCalledWith(expect.objectContaining({ buffer: heic, format: 'JPEG' }));
});
