import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { ownerDb } from '../src/db/admin';
import { printable } from '../src/lib/known-user';
import { getStorage } from '../src/lib/storage';
import { ServiceError } from '../src/services/context';
import { deleteAdministration, listUnfinishedDeletions, previewDeletion } from '../src/services/delete-administration';
import { listAdministrationStates } from '../src/services/read-only';
import { required } from './env';

// Deletes a whole administration for good (owner role; docs/deploy.md): shows what goes, and asks for its name.
// When it stopped halfway, the same command removes the files that are left. Without options it lists them.
const USAGE = 'Gebruik: delete-administration [--administration <id>]';

function usage(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(64);
}

function parse() {
  try {
    return parseArgs({ options: { administration: { type: 'string' } } }).values;
  } catch (e) {
    return usage(e instanceof Error ? e.message : String(e));
  }
}

const MOMENT = new Intl.DateTimeFormat('nl-NL', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Amsterdam' });
const plural = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
/** Somebody types what is on the screen, so spaces and the way an accent is stored do not matter. */
const typed = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();

async function ask(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  // Without an answer (the input ends) nothing may happen.
  const closed = new Promise<string>((resolve) => terminal.once('close', () => resolve('')));
  try {
    return await Promise.race([terminal.question(question), closed]);
  } finally {
    terminal.close();
  }
}

const id = parse().administration?.toLowerCase();
if (id !== undefined && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) usage(`Ongeldig id: ${id}`);
const { db, close } = ownerDb(required('DATABASE_OWNER_URL'));

async function list(): Promise<void> {
  const all = await listAdministrationStates(db);
  for (const a of all) console.log(`${a.id}  ${printable(a.name)}${a.since ? `  (alleen-lezen sinds ${MOMENT.format(a.since)})` : ''}`);
  if (all.length === 0) console.log('Er zijn geen administraties.');
  for (const u of await listUnfinishedDeletions(db)) console.log(`${u.id}  verwijderd op ${MOMENT.format(u.deletedAt)}, maar de bestanden misschien nog niet: voer de opdracht met dit id opnieuw uit`);
}

/** False when nothing may be deleted. */
async function confirmed(administrationId: string): Promise<boolean> {
  const p = await previewDeletion(db, getStorage(), administrationId);
  // Gone already: only its files can be left, and there is no name to ask for.
  if (!p) return true;
  console.log(`${printable(p.name)}${p.readOnlySince ? ` staat op alleen-lezen sinds ${MOMENT.format(p.readOnlySince)}` : ' is nog in gebruik: er kan nu in worden geboekt'}.\n`);
  console.log('Dit gaat voorgoed weg:');
  console.log(`- ${plural(p.journalEntries, 'boeking', 'boekingen')}, ${plural(p.salesInvoices, 'verkoopfactuur', 'verkoopfacturen')} en ${plural(p.purchaseDocuments, 'inkoopfactuur of bon', 'inkoopfacturen en bonnen')}`);
  console.log(`- ${plural(p.files, 'bestand', 'bestanden')} in de opslag`);
  console.log(`- de toegang van ${plural(p.members, 'persoon', 'personen')}, met de gekoppelde apps`);
  if (p.removedUsers > 0) console.log(`- ${plural(p.removedUsers, 'account dat', 'accounts die')} nergens anders bij ${p.removedUsers === 1 ? 'hoort' : 'horen'}, met passkeys en sessies`);
  if (p.files < p.documents) console.log(`\nLet op: de database kent ${plural(p.documents, 'document', 'documenten')}, maar in de opslag staan er minder. Controleer of dit de goede opslag is.`);
  console.log('\nEen ondernemer moet de administratie zeven jaar bewaren, in België tien jaar. Zorg dat die eerst is gedownload.');
  console.log('In oude backups blijft ze staan tot die zijn opgeruimd.\n');
  if (typed(await ask('Typ de naam van de administratie over om te verwijderen: ')) === typed(p.name)) return true;
  console.log('\nDat is niet de naam. Er is niets gewijzigd.');
  return false;
}

try {
  if (!id) await list();
  else if (!(await confirmed(id))) process.exitCode = 1;
  else {
    const r = await deleteAdministration(db, getStorage(), id);
    if (r.removedUsers === null) console.log(`Deze administratie was al verwijderd op ${MOMENT.format(r.deletedAt)}. Opgeruimd: ${plural(r.removedFiles, 'bestand', 'bestanden')}.`);
    else console.log(`\nVerwijderd op ${MOMENT.format(r.deletedAt)}, met ${plural(r.removedFiles, 'bestand', 'bestanden')} en ${plural(r.removedUsers, 'account', 'accounts')}. Id: ${id}`);
  }
} catch (e) {
  const cause = e instanceof Error && !(e instanceof ServiceError) && e.cause instanceof Error ? e.cause : e;
  console.error(`Niet gelukt: ${cause instanceof Error ? cause.message : String(cause)}`);
  if (id) console.error('Los de oorzaak op en voer dezelfde opdracht opnieuw uit. Zonder --administration zie je wat er nog staat.');
  process.exitCode = 1;
} finally {
  await close();
}
