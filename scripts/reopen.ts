import { parseArgs } from 'node:util';
import { sql } from 'drizzle-orm';
import { parseVatPeriodCode } from '../src/core/periods';
import { ownerDb } from '../src/db/admin';
import { requireRecentBackup } from '../src/db/backup';
import { ServiceError } from '../src/services/context';
import { type ReopenReport, type ReopenTarget, reopenPeriod } from '../src/services/reopen';
import { required } from './env';

// Reopens a closed fiscal year or VAT period (owner role; docs/deploy.md, docs/voorstel-heropenen.md).
// Without --confirm it only shows what would happen. With --confirm it needs a backup of at most an hour old.
const USAGE = `Gebruik: reopen --administration <id> (--year <jaar> | --period <jaar>-Q<1-4> of <jaar>-<maand> [--not-filed]) --email <eigenaar> --reason "<reden>" [--confirm]`;
const MAX_BACKUP_AGE_MS = 3_600_000;

function usage(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(64);
}

function parse() {
  try {
    return parseArgs({
      options: {
        administration: { type: 'string' },
        year: { type: 'string' },
        period: { type: 'string' },
        email: { type: 'string' },
        reason: { type: 'string' },
        'not-filed': { type: 'boolean' },
        confirm: { type: 'boolean' },
      },
    }).values;
  } catch (e) {
    return usage(e instanceof Error ? e.message : String(e));
  }
}

function parseTarget(year: string | undefined, code: string | undefined): ReopenTarget {
  if ((year === undefined) === (code === undefined)) usage('Geef --year of --period op, niet allebei.');
  if (year !== undefined) return /^2\d{3}$/.test(year) ? { kind: 'year', year: Number(year) } : usage(`Ongeldig jaar: ${year}`);
  const period = parseVatPeriodCode(code!);
  return period ? { kind: 'vat', period } : usage(`Ongeldige periode: ${code}. Schrijf bijvoorbeeld 2026-Q1 of 2026-05.`);
}

/** Integer cents as money, without floating point. */
function money(cents: number): string {
  const abs = BigInt(Math.abs(cents));
  const euros = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${cents < 0 ? '-' : ''}${euros},${(abs % 100n).toString().padStart(2, '0')}`;
}
const date = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

function print(r: ReopenReport): void {
  console.log(`${r.label}, afgesloten op ${date(r.closedAt)}.`);
  if (r.reversal) console.log(`Boeking ${r.reversal.reversesEntryNo} (afsluitpost) wordt tegengeboekt op ${date(r.reversal.date)}.`);
  else console.log('Deze afsluiting heeft geen afsluitpost; er is niets tegen te boeken.');
  if (r.accounts.length > 0) {
    console.log('\nSaldo aan het eind van de periode (debet positief), ervoor en erna:');
    for (const a of r.accounts) console.log(`  ${a.code} ${a.name.padEnd(42)} ${money(a.beforeCents).padStart(14)} ${money(a.afterCents).padStart(14)}`);
  }
  if (r.settlementEntries.length > 0) {
    console.log('\nLet op: na deze periode staan deze boekingen op Btw-rekening. Is de btw van deze periode erbij, dan is de aangifte al gedaan:');
    for (const s of r.settlementEntries) console.log(`  ${date(s.date)}  boeking ${s.entryNo}  ${money(s.amountCents)}  ${s.description}`);
  }
  console.log('');
  for (const n of r.notes) console.log(`- ${n}`);
}

const values = parse();
const target = parseTarget(values.year, values.period);
if (!values.administration && values.email) {
  // The id is not shown in the app, so list the administrations this user owns.
  const { db, close } = ownerDb(required('DATABASE_OWNER_URL'));
  const own = await db
    .execute<{ id: string; name: string }>(
      sql`select a.id, a.name from administrations a join memberships m on m.administration_id = a.id and m.role = 'owner' join auth.users u on u.id = m.user_id where lower(u.email) = lower(${values.email}) order by a.name`,
    )
    .finally(close);
  usage(`Kies een administratie met --administration <id>:\n${own.rows.map((a) => `  ${a.id}  ${a.name}`).join('\n') || `  (${values.email} is van geen enkele administratie eigenaar)`}`);
}
if (!values.administration || !values.email || !values.reason) usage('--administration, --email en --reason zijn verplicht.');
const confirm = values.confirm === true;
const { db, close } = ownerDb(required('DATABASE_OWNER_URL'));
try {
  if (confirm) console.log(`Backup gevonden: ${await requireRecentBackup(required('BACKUP_DIR'), MAX_BACKUP_AGE_MS)}`);
  const report = await reopenPeriod(db, { administrationId: values.administration, email: values.email, reason: values.reason, target, notFiled: values['not-filed'] }, { confirm });
  print(report);
  console.log(confirm ? `\n${report.label} is heropend.` : '\nEr is niets gewijzigd. Voer dezelfde opdracht uit met --confirm om te heropenen.');
} catch (e) {
  // A database error is wrapped by Drizzle with the whole query; its cause holds the actual message.
  const cause = e instanceof Error && !(e instanceof ServiceError) && e.cause instanceof Error ? e.cause : e;
  console.error(`Niet heropend: ${cause instanceof Error ? cause.message : String(cause)}`);
  process.exitCode = 1;
} finally {
  await close();
}
