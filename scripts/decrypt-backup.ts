import { rmSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { decryptBackup } from '../src/db/backup';
import { readKeyFile } from './env';

// Makes a readable copy of an encrypted backup, for example to go back to a version that does not know encryption.
// Choose a folder outside BACKUP_DIR: that one may be copied elsewhere.
// Usage: pnpm decrypt-backup --from <backup folder> --to <new folder> --key <file, or - for standard input>
const { values } = parseArgs({ options: { from: { type: 'string' }, to: { type: 'string' }, key: { type: 'string' } } });
if (!values.from || !values.to || !values.key) {
  console.error('Usage: pnpm decrypt-backup --from <backup folder> --to <new folder> --key <file, or - for standard input>');
  process.exit(1);
}
const to = path.resolve(values.to);
// Readable books: nothing of them stays when this is interrupted.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    rmSync(`${to}.partial`, { recursive: true, force: true });
    process.exit(1);
  });
}
const manifest = await decryptBackup({ from: path.resolve(values.from), to, identities: await readKeyFile(values.key) });
console.log(`Readable copy of the backup of ${manifest.createdAt} written to ${to}. Remove it when you are done: it is not encrypted, and is not cleaned up.`);
