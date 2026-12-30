import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * A minimal zip writer (PKWARE APPNOTE 6.3, no zip64): deflate when it helps, otherwise store.
 * UTF-8 names (flag bit 11). Enough for exports of a small administration; larger archives are refused.
 */

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  /** Modification time; defaults to 1980-01-01 so the same content gives the same bytes. */
  modifiedAt?: Date;
}

const MAX = 0xffffffff;

function dosDateTime(d: Date | undefined): { time: number; date: number } {
  if (!d || d.getUTCFullYear() < 1980) return { time: 0, date: (0 << 9) | (1 << 5) | 1 };
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

export function createZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length >= 0xffff) throw new Error('Too many files for a zip without zip64');
  const names = new Set<string>();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    if (!e.name || e.name.startsWith('/') || e.name.split('/').includes('..')) throw new Error(`Invalid zip entry name: ${e.name}`);
    if (names.has(e.name)) throw new Error(`Duplicate zip entry name: ${e.name}`);
    names.add(e.name);
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.from(e.data.buffer, e.data.byteOffset, e.data.byteLength);
    const deflated = deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    if (raw.length > MAX || body.length > MAX || offset > MAX) throw new Error('Export too large for a zip without zip64');
    const crc = crc32(raw) >>> 0;
    const { time, date } = dosDateTime(e.modifiedAt);
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    // extra length, comment length, disk number, internal and external attributes: 0
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  if (offset > MAX || cd.length > MAX) throw new Error('Export too large for a zip without zip64');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

// ===== Reading =====

/** A zip that cannot be read. The message is shown to the user. */
export class ZipError extends Error {}

const DAMAGED = 'Het zip-bestand is beschadigd of niet compleet. Download het opnieuw.';
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;

export function isZip(bytes: Uint8Array): boolean {
  // An empty zip has only the record at the end.
  return bytes[0] === 0x50 && bytes[1] === 0x4b && ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6));
}

export interface ReadZipOptions {
  /** Counts every entry, also those that are not wanted. */
  maxFiles: number;
  /** Unpacked, all wanted files together. */
  maxBytes: number;
  wanted: (name: string) => boolean;
}

/**
 * Unpacks the wanted files of a zip somebody uploaded, in the order of its directory. Nothing is trusted: sizes
 * are checked against the real ones while unpacking, so a small file cannot fill the memory (B217). No zip64, no
 * password, no zip in a zip.
 */
export function readZip(bytes: Uint8Array, { maxFiles, maxBytes, wanted }: ReadZipOptions): { name: string; data: Uint8Array }[] {
  try {
    return unpack(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), maxFiles, maxBytes, wanted);
  } catch (e) {
    if (e instanceof ZipError) throw e;
    // Reading past the end, or data that does not unpack.
    if (e instanceof RangeError || (e instanceof Error && 'code' in e)) throw new ZipError(DAMAGED);
    throw e;
  }
}

function unpack(buf: Buffer, maxFiles: number, maxBytes: number, wanted: (name: string) => boolean): { name: string; data: Uint8Array }[] {
  // The end record is the last 22 bytes plus a comment of at most 64 KB.
  const end = findEnd(buf);
  const count = buf.readUInt16LE(end + 10);
  if (count > maxFiles) throw new ZipError(`Het zip-bestand bevat meer dan ${maxFiles.toLocaleString('nl-NL')} bestanden.`);
  let at = buf.readUInt32LE(end + 16);
  let total = 0;
  const files: { name: string; data: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== CENTRAL) throw new ZipError(DAMAGED);
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const next = at + 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (next > end) throw new ZipError(DAMAGED);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    at = next;
    if (!wanted(name)) continue;
    if (flags & 1) throw new ZipError('Het zip-bestand heeft een wachtwoord. Pak het eerst uit en kies dan de bestanden die erin zitten.');
    total += size;
    if (total > maxBytes) throw new ZipError('Het zip-bestand is uitgepakt te groot. Download een kortere periode.');
    if (buf.readUInt32LE(local) !== LOCAL) throw new ZipError(DAMAGED);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + packed > buf.length) throw new ZipError(DAMAGED);
    const body = buf.subarray(start, start + packed);
    if (method !== 0 && method !== 8) throw new ZipError('Het zip-bestand is op een manier ingepakt die Daelder niet kan lezen. Pak het eerst uit en kies dan de bestanden die erin zitten.');
    // One byte more than promised is already an error, so a lie about the size unpacks nothing more.
    const data = method === 8 ? inflateRawSync(body, { maxOutputLength: Math.max(size, 1) }) : body;
    if (data.length !== size || crc32(data) >>> 0 !== crc) throw new ZipError(DAMAGED);
    files.push({ name, data: new Uint8Array(data) });
  }
  return files;
}

function findEnd(buf: Buffer): number {
  for (let at = buf.length - 22; at >= Math.max(0, buf.length - 22 - 0xffff); at--) {
    if (buf.readUInt32LE(at) === END && at + 22 + buf.readUInt16LE(at + 20) === buf.length) return at;
  }
  throw new ZipError(DAMAGED);
}
