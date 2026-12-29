import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client, paginateListObjectsV2 } from '@aws-sdk/client-s3';
import { storageEnv } from '@/env';

/**
 * Document storage. Keys always start with `adm/{administration_id}/` (also a database check on
 * documents.storage_key). Local folder for development, S3-compatible storage in production.
 */
export interface Storage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array>;
}

/** For deleting a whole administration (src/services/delete-administration.ts). The app itself never removes a file. */
export interface ErasableStorage extends Storage {
  /** Everything under `adm/{administration_id}/`, also files the database does not know. */
  listAdministration(administrationId: string): Promise<string[]>;
  /** Removes all of it. After an error a second call removes the rest. */
  eraseAdministration(administrationId: string): Promise<void>;
}

const KEY = /^adm\/[0-9a-f-]{36}\/[a-z_]+\/[0-9a-f]{64}(\.[a-z0-9]{1,8})?$/;

export function assertStorageKey(key: string): void {
  if (!KEY.test(key)) throw new Error(`Invalid storage key: ${key}`);
}

export function storageKey(administrationId: string, kind: string, sha256: string, extension?: string): string {
  const key = `adm/${administrationId}/${kind}/${sha256}${extension ? `.${extension}` : ''}`;
  assertStorageKey(key);
  return key;
}

const ADMINISTRATION = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Checked strictly: anything else as an id could point at the files of every administration. */
function administrationPrefix(administrationId: string): string {
  if (!ADMINISTRATION.test(administrationId)) throw new Error(`Invalid administration id: ${administrationId}`);
  return `adm/${administrationId}/`;
}

export class LocalStorage implements ErasableStorage {
  constructor(private readonly root: string) {}

  private file(key: string): string {
    assertStorageKey(key);
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Key escapes the storage root');
    return full;
  }

  async put(key: string, bytes: Uint8Array, _contentType?: string): Promise<void> {
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    // Write to a temp file of its own and rename, so a reader never sees half a file and two writers do not meet.
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, bytes);
    await rename(tmp, file);
  }

  async get(key: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.file(key)));
  }

  async listAdministration(administrationId: string): Promise<string[]> {
    const prefix = administrationPrefix(administrationId);
    try {
      const entries = await readdir(path.resolve(this.root, prefix), { recursive: true, withFileTypes: true });
      return entries.filter((e) => !e.isDirectory()).map((e) => path.relative(path.resolve(this.root), path.join(e.parentPath, e.name)).split(path.sep).join('/'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  async eraseAdministration(administrationId: string): Promise<void> {
    await rm(path.resolve(this.root, administrationPrefix(administrationId)), { recursive: true, force: true });
  }
}

export class S3Storage implements ErasableStorage {
  private readonly client: S3Client;

  constructor(
    private readonly bucket: string,
    options: { endpoint?: string; region: string; accessKeyId: string; secretAccessKey: string; forcePathStyle?: boolean },
  ) {
    this.client = new S3Client({
      region: options.region,
      endpoint: options.endpoint,
      forcePathStyle: options.forcePathStyle ?? !!options.endpoint,
      credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
    });
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    assertStorageKey(key);
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: contentType }));
  }

  async get(key: string): Promise<Uint8Array> {
    assertStorageKey(key);
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!res.Body) throw new Error(`Empty object ${key}`);
    return res.Body.transformToByteArray();
  }

  async listAdministration(administrationId: string): Promise<string[]> {
    const Prefix = administrationPrefix(administrationId);
    const keys: string[] = [];
    for await (const page of paginateListObjectsV2({ client: this.client }, { Bucket: this.bucket, Prefix })) {
      for (const o of page.Contents ?? []) if (o.Key?.startsWith(Prefix)) keys.push(o.Key);
    }
    return keys;
  }

  /** One by one, ten at a time: not every S3-compatible storage takes a list of keys to delete. */
  async eraseAdministration(administrationId: string): Promise<void> {
    const keys = await this.listAdministration(administrationId);
    for (let i = 0; i < keys.length; i += 10) {
      await Promise.all(keys.slice(i, i + 10).map((Key) => this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key }))));
    }
  }
}

let cached: ErasableStorage | undefined;

export function getStorage(): ErasableStorage {
  if (cached) return cached;
  const e = storageEnv();
  if (e.STORAGE_DRIVER === 's3') {
    if (!e.S3_BUCKET || !e.S3_ACCESS_KEY_ID || !e.S3_SECRET_ACCESS_KEY) throw new Error('S3 storage needs S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
    cached = new S3Storage(e.S3_BUCKET, { endpoint: e.S3_ENDPOINT, region: e.S3_REGION, accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY });
  } else {
    cached = new LocalStorage(path.resolve(e.STORAGE_DIR));
  }
  return cached;
}
