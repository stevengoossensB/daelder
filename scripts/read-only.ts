import { parseArgs } from 'node:util';
import { ownerDb } from '../src/db/admin';
import { printable } from '../src/lib/known-user';
import { ServiceError } from '../src/services/context';
import { listAdministrationStates, setReadOnly } from '../src/services/read-only';
import { required } from './env';

// Puts a whole administration on read-only, or back (owner role; docs/deploy.md). Everybody with access can still
// look, export and download; the database refuses every other change. Without --administration it lists them.
const USAGE = 'Gebruik: read-only [--administration <id> (--on | --off)]';

function usage(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(64);
}

function parse() {
  try {
    return parseArgs({ options: { administration: { type: 'string' }, on: { type: 'boolean' }, off: { type: 'boolean' } } }).values;
  } catch (e) {
    return usage(e instanceof Error ? e.message : String(e));
  }
}

const MOMENT = new Intl.DateTimeFormat('nl-NL', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Amsterdam' });

const { administration, on, off } = parse();
if (administration ? on === off : on || off) usage('Geef --administration <id> op met --on of --off, of niets voor een overzicht.');
if (administration && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(administration)) usage(`Ongeldig id: ${administration}`);
const { db, close } = ownerDb(required('DATABASE_OWNER_URL'));
try {
  if (!administration) {
    const all = await listAdministrationStates(db);
    for (const a of all) console.log(`${a.id}  ${printable(a.name)}${a.since ? `  (alleen-lezen sinds ${MOMENT.format(a.since)})` : ''}`);
    if (all.length === 0) console.log('Er zijn geen administraties.');
  } else {
    const r = await setReadOnly(db, administration, on === true);
    const state = r.since ? `staat op alleen-lezen sinds ${MOMENT.format(r.since)}` : 'kan weer worden gewijzigd';
    console.log(`${printable(r.name)} ${state}.${r.changed ? '' : ' Dat was al zo; er is niets gewijzigd.'}`);
  }
} catch (e) {
  const cause = e instanceof Error && !(e instanceof ServiceError) && e.cause instanceof Error ? e.cause : e;
  console.error(`Niet gelukt: ${cause instanceof Error ? cause.message : String(cause)}`);
  process.exitCode = 1;
} finally {
  await close();
}
