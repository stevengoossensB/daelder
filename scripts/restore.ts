import path from 'node:path';
import { parseArgs } from 'node:util';
import { restoreBackup } from '../src/db/backup';
import { LocalStorage, getStorage } from '../src/lib/storage';
import { readKeyFile, roleUrls } from './env';

// Restores a backup folder into an EMPTY database and puts the documents back into storage.
// Usage: pnpm restore --from <backup folder> [--key <file>] [--skip-damaged] [--database <name>] [--storage-dir <folder>]
// --key is the file with the secret key of an encrypted backup, or - to read it from standard input.
// --skip-damaged goes on without documents that are damaged in the backup, and lists them.
// --database restores into another database of the same cluster (to check a backup without
// touching the live one); --storage-dir writes the documents to that folder instead of the
// configured storage.
const { values } = parseArgs({ options: { from: { type: 'string' }, key: { type: 'string' }, 'skip-damaged': { type: 'boolean' }, database: { type: 'string' }, 'storage-dir': { type: 'string' } } });
if (!values.from) {
  console.error('Usage: pnpm restore --from <backup folder> [--key <file>] [--skip-damaged] [--database <name>] [--storage-dir <folder>]');
  process.exit(1);
}

const urls = roleUrls();
if (values.database) {
  const withDb = (u: string) => {
    const url = new URL(u);
    url.pathname = `/${values.database}`;
    return url.toString();
  };
  urls.ownerUrl = withDb(urls.ownerUrl);
  urls.appUrl = withDb(urls.appUrl);
  urls.authUrl = withDb(urls.authUrl);
  urls.backupUrl = withDb(urls.backupUrl);
  if (urls.managementUrl) urls.managementUrl = withDb(urls.managementUrl);
}
const storage = values['storage-dir'] ? new LocalStorage(path.resolve(values['storage-dir'])) : getStorage();
const manifest = await restoreBackup({ from: path.resolve(values.from), urls, storage, identities: await readKeyFile(values.key), skipDamaged: values['skip-damaged'] });
console.log(`Restored the backup of ${manifest.createdAt} with ${manifest.documents.length} documents.`);
for (const m of manifest.missing ?? []) console.error(`WARNING: ${m.filename} (${m.key}) was not in this backup: ${m.reason}`);
