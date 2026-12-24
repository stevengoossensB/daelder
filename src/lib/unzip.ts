import { inflateRawSync } from 'node:zlib';

/** A file that unpacks to more than this is refused (zip bomb). */
const MAX_UNPACKED = 30 * 1024 * 1024;

/** The wanted text files in a zip. An unreadable or too large zip gives nothing. */
export function unzipText(bytes: Uint8Array, wanted: (name: string) => boolean): Map<string, string> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, string>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  try {
    if (end < 0) throw new Error('unreadable zip');
    let left = MAX_UNPACKED;
    let at = buf.readUInt32LE(end + 16);
    for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
      if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('unreadable zip');
      const method = buf.readUInt16LE(at + 10);
      const size = buf.readUInt32LE(at + 20);
      const nameLength = buf.readUInt16LE(at + 28);
      const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
      const local = buf.readUInt32LE(at + 42);
      at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
      if (!wanted(name)) continue;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const packed = buf.subarray(start, start + size);
      if ((method !== 0 && method !== 8) || packed.length !== size || left <= 0) throw new Error('unreadable zip');
      const data = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: left });
      left -= data.length;
      out.set(name, data.toString('utf8').replace(/^\uFEFF/, ''));
    }
  } catch {
    return new Map();
  }
  return out;
}
