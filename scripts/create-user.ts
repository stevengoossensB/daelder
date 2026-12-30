import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { ownerDb } from '../src/db/admin';
import { UNNAMED_ADMINISTRATION } from '../src/core/seed-data';
import { createAdministration } from '../src/db/seed';
import { findKnownUser, needsChoice, printable, removeWaysIn, vouchFor } from '../src/lib/known-user';
import { oneTimeLink } from '../src/lib/one-time-link';
import { createRegistrationToken } from '../src/lib/registration-tokens';
import { required } from './env';

// Creates a user (owner role) with an administration of their own, and prints a one-time link to register
// the first passkey. The company name and the legal form are asked in the app after the first sign-in; the
// equity accounts follow from that choice, so nothing can be booked before it. --administration adds
// another administration with that name; for a user who has one already, leaving it out only makes a new link.
// An account that came from an invitation has an address nobody checked. For a new link to it you choose what
// happens to its passkeys: --remove-passkeys (also ends its password, sessions and connected apps) or --keep-passkeys.
// Usage: pnpm create-user --email jij@example.nl --name "Jouw Naam" [--administration "Bedrijfsnaam"]
const { values } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' }, administration: { type: 'string' }, 'remove-passkeys': { type: 'boolean' }, 'keep-passkeys': { type: 'boolean' } },
});
if (!values.email || !values.name || (values['remove-passkeys'] && values['keep-passkeys'])) {
  console.error('Usage: pnpm create-user --email <email> --name <name> [--administration <name>] [--remove-passkeys | --keep-passkeys]');
  process.exit(1);
}

const ownerUrl = required('DATABASE_OWNER_URL');
const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
try {
  const existing = await findKnownUser(client, values.email.trim());
  if (existing && needsChoice(existing) && !values['remove-passkeys'] && !values['keep-passkeys']) {
    console.error(
      // The names were chosen by whoever may be the stranger: never send them to the terminal as they are.
      `${printable(values.email)} already has an account, made with an invitation: ${printable(existing.name)}, ${existing.passkeys} passkey(s)${existing.password ? ' and a password' : ''}, access to: ${existing.administrations.map(printable).join(', ') || 'nothing'}.\n` +
        'Nobody checked that this address belongs to whoever made it. Run this again with\n' +
        '  --remove-passkeys  if you are not sure: only the new link gives access, the old passkeys, password, sessions and connected apps stop working\n' +
        '  --keep-passkeys    if you know that the passkeys and the password are of this person',
    );
    process.exit(1);
  }
  if (existing && values['remove-passkeys']) await removeWaysIn(client, existing.id);
  else if (existing?.passkeys === 0 && !existing.password) await vouchFor(client, existing.id);
  const userId = existing?.id ?? `usr_${randomUUID()}`;
  if (!existing) {
    await client.query(
      'insert into auth.users (id, name, email, email_verified, created_at, updated_at) values ($1, $2, $3, true, now(), now())',
      [userId, values.name, values.email.trim().toLowerCase()],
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
  console.log(`Registration link (valid 24 hours, single use):\n${oneTimeLink(required('APP_URL'), '/registreren', token)}`);
} finally {
  await client.end();
}
