import { generateBackupKey } from '../src/db/backup-encryption';

// Makes a key for encrypted backups. The key file goes to standard output, to keep somewhere else than the server;
// what to fill in on the server goes to standard error. Nothing is stored here.
// Usage: pnpm -s backup-key > daelder-backup-key.txt

const { recipient, file } = await generateBackupKey();
process.stdout.write(file);
console.error(`
Keep the key file in two places that are not this server. Without it nobody can open the backups, also not you.
On the server, put this in .env and run \`docker compose up -d\`:

BACKUP_ENCRYPT_TO=${recipient}`);
