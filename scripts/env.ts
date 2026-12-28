import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { identitiesFrom } from '../src/db/backup-encryption';

export function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name} (see .env.example)`);
  return v;
}

export function roleUrls() {
  return {
    superuserUrl: required('DATABASE_SUPERUSER_URL'),
    ownerUrl: required('DATABASE_OWNER_URL'),
    appUrl: required('DATABASE_APP_URL'),
    authUrl: required('DATABASE_AUTH_URL'),
    backupUrl: required('DATABASE_BACKUP_URL'),
    managementUrl: process.env.DATABASE_MANAGEMENT_URL || undefined,
  };
}

/** The secret keys for an encrypted backup, from a file or (-) from standard input, so that the key need not be on the server. */
export async function readKeyFile(file: string | undefined): Promise<string[]> {
  if (!file) return [];
  return identitiesFrom(file === '-' ? await text(process.stdin) : await readFile(file, 'utf8'));
}
