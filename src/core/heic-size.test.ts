import { describe, expect, it } from 'vitest';
import { heicPixels } from './heic-size';

const ispe = (width: number, height: number) => {
  const b = new Uint8Array(20);
  const v = new DataView(b.buffer);
  v.setUint32(0, 20);
  b.set(new TextEncoder().encode('ispe'), 4);
  v.setUint32(12, width);
  v.setUint32(16, height);
  return b;
};
const file = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((p) => [...p]));

describe('heicPixels', () => {
  it('gives the largest picture: a photo from a phone is made of tiles', () => {
    expect(heicPixels(file(new TextEncoder().encode('ftypheic ii'), ispe(512, 512), ispe(4032, 3024), ispe(320, 240)))).toBe(4032 * 3024);
    expect(heicPixels(file(ispe(0xffffffff, 0xffffffff)))).toBeGreaterThan(1e19);
  });

  it('gives nothing without a size, or with half of one', () => {
    expect(heicPixels(new Uint8Array())).toBeNull();
    expect(heicPixels(new TextEncoder().encode('ftypheic'))).toBeNull();
    expect(heicPixels(ispe(4032, 3024).subarray(0, 19))).toBeNull();
  });

  it('also reads a part of a larger buffer', () => {
    expect(heicPixels(file(new Uint8Array(7), ispe(10, 20)).subarray(5))).toBe(200);
  });
});
