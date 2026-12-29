import { describe, expect, it } from 'vitest';
import { detectUploadType } from './file-type';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)).concat(new Array(16).fill(0)));

describe('detectUploadType', () => {
  it.each([
    ['application/pdf', bytes('%PDF-1.7')],
    ['application/pdf', bytes([0xef, 0xbb, 0xbf], '%PDF-1.4')],
    ['image/jpeg', bytes([0xff, 0xd8, 0xff, 0xe0])],
    ['image/png', bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a])],
    ['image/webp', bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 ')],
    ['image/heic', bytes([0, 0, 0, 0x18], 'ftypheic')],
    ['image/heic', bytes([0, 0, 0, 0x18], 'ftypmif1')],
    ['application/xml', bytes('<?xml version="1.0" encoding="UTF-8"?>')],
    ['application/xml', bytes([0xef, 0xbb, 0xbf], '<?xml version="1.0"?>')],
    ['application/xml', bytes('\n<ubl:Invoice xmlns:ubl="x">')],
  ])('%s', (type, b) => expect(detectUploadType(b)).toBe(type));

  it('refuses everything else, whatever the name says', () => {
    expect(detectUploadType(bytes('<html><body>'))).toBeNull();
    expect(detectUploadType(bytes([0, 0, 0, 0x18], 'ftypisom'))).toBeNull();
    expect(detectUploadType(bytes([0xef, 0xbb, 0xbf], '<html><body>'))).toBeNull();
    expect(detectUploadType(bytes('text before %PDF-1.4'))).toBeNull();
    expect(detectUploadType(new Uint8Array([0x25, 0x50]))).toBeNull();
  });
});
