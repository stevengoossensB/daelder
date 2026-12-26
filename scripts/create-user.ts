import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { ownerDb } from '../src/db/admin';
import { UNNAMED_ADMINISTRATION } from '../src/core/seed-data';
import { createAdministration } from '../src/db/seed';
import { createRegistrationToken } from '../src/lib/registration-tokens';
import { required } from './env';

// Creates a user (owner role) with an administration of their own, and prints a one-time link to register
// the first passkey. The company name and the legal form are asked in the app after the first sign-in; the
// equity accounts follow from that choice, so nothing can be booked before it. --administration adds
// another administration with that name; for a user who has one already, leaving it out only makes a new link.
// Usage: pnpm create-user --email jij@example.nl --name "Jouw Naam" [--administration "Bedrijfsnaam"]
const { values } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' }, administration: { type: 'string' } },
});
if (!values.email || !values.name) {
  console.error('Usage: pnpm create-user --email <email> --name <name> [--administration <name>]');
  process.exit(1);
}

const ownerUrl = required('DATABASE_OWNER_URL');
const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
try {
  const existing = await client.query<{ id: string }>('select id from auth.users where email = $1', [values.email]);
  const userId = existing.rows[0]?.id ?? `usr_${randomUUID()}`;
  if (!existing.rows[0]) {
    await client.query(
      'insert into auth.users (id, name, email, email_verified, created_at, updated_at) values ($1, $2, $3, true, now(), now())',
      [userId, values.name, values.email],
    );
  }
  const member = await client.query('select 1 from memberships where user_id = $1 limit 1', [userId]);
  const administration = values.administration ?? (member.rows[0] ? undefined : UNNAMED_ADMINISTRATION);
  if (administration) {
    const { db, close } = ownerDb(ownerUrl);
    try {
      const id = await db.transaction((tx) => createAdministration(tx, { name: administration, ownerUserId: userId, legalForm: null }));
      console.log(`Administration "${administration}" created: ${id}`);
    } finally {
      await close();
    }
  }
  const token = await createRegistrationToken(client, userId);
  console.log(`Passkey registration link (valid 24 hours, single use):\n${required('APP_URL')}/registreren?token=${token}`);
} finally {
  await client.end();
}
