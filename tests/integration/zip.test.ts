import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ZipError, createZip, isZip, readZip } from '../../src/lib/zip';

// Reading a zip that somebody uploads (B217): what is not wanted is not unpacked, and a small zip cannot
// fill the memory.
const text = (s: string) => new TextEncoder().encode(s);
const LIMITS = { maxFiles: 10, maxBytes: 1000 };
const read = (bytes: Uint8Array, limits = LIMITS) => readZip(bytes, { ...limits, wanted: (n) => n.endsWith('.xml') });

describe('readZip', () => {
  it('reads back what createZip writes, only the wanted files', () => {
    const zip = createZip([{ name: 'a.xml', data: text('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') }, { name: 'map/b.xml', data: text('é') }, { name: 'c.pdf', data: text('x'.repeat(5000)) }]);
    expect(isZip(zip)).toBe(true);
    expect(read(zip).map((f) => [f.name, new TextDecoder().decode(f.data)])).toEqual([['a.xml', 'a'.repeat(40)], ['map/b.xml', 'é']]);
  });

  it('is not a zip', () => {
    for (const bytes of [text(''), text('PK'), text('<Document/>')]) expect(isZip(bytes)).toBe(false);
    expect(isZip(createZip([]))).toBe(true);
    expect(read(createZip([]))).toEqual([]);
  });

  it('refuses a zip that is cut off or damaged', () => {
    const zip = createZip([{ name: 'a.xml', data: text('hello hello hello hello') }]);
    expect(() => read(zip.slice(0, zip.length - 10))).toThrow(ZipError);
    for (let i = 0; i < zip.length; i++) {
      const bad = zip.slice();
      bad[i] = bad[i]! ^ 0xff;
      // Any single byte changed: the same content, nothing at all, or a ZipError. Never another error or other content.
      let files: { data: Uint8Array }[] = [];
      try {
        files = read(bad);
      } catch (e) {
        expect(e).toBeInstanceOf(ZipError);
      }
      for (const f of files) expect(new TextDecoder().decode(f.data)).toBe('hello hello hello hello');
    }
  });

  it('refuses too many files, too much data and a size that is a lie', () => {
    const many = createZip(Array.from({ length: 11 }, (_, i) => ({ name: `${i}.xml`, data: text('x') })));
    expect(() => read(many)).toThrow(/meer dan 10 bestanden/);
    const big = createZip([{ name: 'a.xml', data: new Uint8Array(600) }, { name: 'b.xml', data: new Uint8Array(600) }]);
    expect(() => read(big)).toThrow(/te groot/);
    // The directory says 10 bytes, the data unpacks to a megabyte.
    const bomb = Buffer.from(createZip([{ name: 'a.xml', data: new Uint8Array(1_000_000) }]));
    const central = bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bomb.writeUInt32LE(10, central + 24);
    expect(() => read(new Uint8Array(bomb))).toThrow(ZipError);
  });

  it('refuses a zip with a password', () => {
    const zip = Buffer.from(createZip([{ name: 'a.xml', data: text('x') }]));
    const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt16LE(zip.readUInt16LE(central + 8) | 1, central + 8);
    expect(() => read(new Uint8Array(zip))).toThrow(/wachtwoord/);
  });

  it('reads sizes from the directory when the file header has none (written as a stream)', () => {
    const data = text('stream stream stream stream');
    const body = deflateRawSync(data);
    const name = Buffer.from('s.xml');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(name.length, 26);
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data) >>> 0, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(46 + name.length, 12);
    end.writeUInt32LE(30 + name.length + body.length + 16, 16);
    const zip = new Uint8Array(Buffer.concat([local, name, body, descriptor, central, name, end]));
    expect(new TextDecoder().decode(read(zip)[0]!.data)).toBe('stream stream stream stream');
  });
});
