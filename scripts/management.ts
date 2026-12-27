import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { assertSafeManagementRole } from '../src/db/admin';
import { assertManagementKey, createManagementServer } from '../src/lib/management-server';
import { getStorage } from '../src/lib/storage';
import { createManagement } from '../src/services/management';
import packageJson from '../package.json' with { type: 'json' };
import { required } from './env';

// The management link (SPEC.md point 15, docs/beheerkoppeling.md): a server for another program on the same
// computer, apart from the app. Off unless you start it, and it does not start without a key of 32 bytes.
// It only listens on this computer, unless MANAGEMENT_HOST says otherwise (in Compose: the internal network).
// Usage: pnpm management
const key = assertManagementKey(process.env.MANAGEMENT_KEY);
const databaseUrl = required('DATABASE_MANAGEMENT_URL');
// pg would show the whole text, with the password, in its error.
if (!URL.canParse(databaseUrl)) throw new Error('DATABASE_MANAGEMENT_URL is not a valid URL. Letters and digits are fine in its password, other characters must be percent-encoded');
const db = new pg.Pool({ connectionString: databaseUrl, max: 5 });
// A connection that breaks while nobody uses it is replaced by the next one.
db.on('error', () => console.error('A connection to the database was lost.'));
await assertSafeManagementRole(db);

const server = createManagementServer({ key, management: createManagement({ db, storage: getStorage(), appUrl: required('APP_URL'), version: packageJson.version }) });
server.listen(Number(process.env.MANAGEMENT_PORT ?? 3001), process.env.MANAGEMENT_HOST ?? '127.0.0.1', () => {
  const { address, port } = server.address() as AddressInfo;
  console.log(`The management link listens on ${address}:${port}.`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close(() => void db.end()));
