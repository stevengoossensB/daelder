import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import pg from 'pg';
import { SoftBrowser, createSoftPasskey } from '../tests/helpers/authenticator';
import { clientSql, connectMcp } from '../tests/helpers/oauth';
import { type ReleaseFixture, releaseView } from '../tests/helpers/release-fixture';

// Makes tests/fixtures/releases/<version>: a backup of an invented installation, made by the code of that
// release, for the update test (PLAN.md fase 8, B93). Every release adds its own before the version number
// goes up. The Compose file of the release goes along, for the update test with the real images. For the version you are about to release: pnpm release-fixture
// For an older one, run it in a checkout of its tag that has node_modules:
//   git worktree add <folder> v0.2.0 && ln -s "$PWD/node_modules" <folder>/node_modules
//   (cd <folder> && pnpm exec tsx <this repository>/scripts/release-fixture.ts --source .)
const { values } = parseArgs({ options: { source: { type: 'string', default: path.resolve(import.meta.dirname, '..') } } });
const root = path.resolve(import.meta.dirname, '..');
const source = path.resolve(values.source);
config({ path: path.join(root, '.env'), quiet: true });

const DATABASE = 'daelder_release_fixture';
const APP_URL = 'http://localhost:3100';
const at = (url: string | undefined) => {
  const u = new URL(url ?? '');
  u.pathname = `/${DATABASE}`;
  return u.toString();
};
const urls = {
  superuserUrl: process.env.DATABASE_SUPERUSER_URL ?? '',
  ownerUrl: at(process.env.DATABASE_OWNER_URL),
  appUrl: at(process.env.DATABASE_APP_URL),
  authUrl: at(process.env.DATABASE_AUTH_URL),
  backupUrl: at(process.env.DATABASE_BACKUP_URL),
};
const storageDir = path.join(source, 'test-storage', 'release-fixture');
Object.assign(process.env, {
  DATABASE_OWNER_URL: urls.ownerUrl, DATABASE_APP_URL: urls.appUrl, DATABASE_AUTH_URL: urls.authUrl, DATABASE_BACKUP_URL: urls.backupUrl,
  APP_URL, BETTER_AUTH_SECRET: 'invented-secret-of-the-release-fixtures-0123456789', STORAGE_DRIVER: 'local', STORAGE_DIR: storageDir, EXTRACTION_MOCK: '1',
});

const load = <T>(file: string) => import(pathToFileURL(path.join(source, file)).href) as Promise<T>;
const { version } = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8')) as { version: string };
const journal = JSON.parse(await readFile(path.join(source, 'src/db/migrations/meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };

const admin = await load<typeof import('../src/db/admin')>('src/db/admin.ts');
await rm(storageDir, { recursive: true, force: true });
await admin.dropDatabase(urls.superuserUrl, DATABASE);
await admin.bootstrapDatabase(urls);
await admin.runMigrations(urls.ownerUrl);

const owner = new pg.Client({ connectionString: urls.ownerUrl });
await owner.connect();
try {
  const { createAdministration } = await load<typeof import('../src/db/seed')>('src/db/seed.ts');
  const userId = `usr_${randomUUID()}`;
  await owner.query(`insert into auth.users (id, name, email, email_verified, created_at, updated_at) values ($1, 'Robin Verzonnen', 'robin@example.test', true, now(), now())`, [userId]);
  const { db, close } = admin.ownerDb(urls.ownerUrl);
  const administrationId = await db.transaction((tx) => createAdministration(tx, { name: 'Verzonnen Fietsen', ownerUserId: userId }));
  await close();
  await owner.query('update administrations set onboarded_at = now() where id = $1', [administrationId]);
  const ctx = { userId, administrationId, source: 'ui' as const, requestId: randomUUID() };
  const id = async (table: 'ledger_accounts' | 'vat_codes', code: string) => (await owner.query<{ id: string }>(`select id from ${table} where administration_id = $1 and code = $2`, [administrationId, code])).rows[0]!.id;

  // Bookings: invoices, a receipt, bank transactions and manual entries in a closed and an open year.
  const sales = await load<typeof import('../tests/helpers/sales')>('tests/helpers/sales.ts');
  const { uploadPurchaseDocument, updatePurchaseDocumentDraft, bookPurchaseDocument } = await load<typeof import('../src/services/purchases')>('src/services/purchases.ts');
  const { pdfBytes } = await load<typeof import('../tests/helpers/purchases')>('tests/helpers/purchases.ts');
  const { ingCsv } = await load<typeof import('../tests/helpers/bank')>('tests/helpers/bank.ts');
  const bank = await load<typeof import('../src/services/bank')>('src/services/bank.ts');
  const manual = await load<typeof import('../src/services/manual-entries')>('src/services/manual-entries.ts');
  const closing = await load<typeof import('../src/services/closing')>('src/services/closing.ts');
  const reports = await load<typeof import('../src/services/reports')>('src/services/reports.ts');

  await sales.completeSeller(ctx, 'Verzonnen Fietsen');
  const customer = await sales.dutchCustomer(ctx);
  const german = await sales.germanCustomer(ctx);
  const entry = async (date: string, description: string, debit: string, credit: string, amountCents: number) => {
    const d = await manual.createManualEntryDraft(ctx, { date, description, lines: [{ ledgerAccountId: await id('ledger_accounts', debit), amountCents }, { ledgerAccountId: await id('ledger_accounts', credit), amountCents: -amountCents }] });
    await manual.postManualEntry(ctx, { id: d.id });
  };
  await entry('2025-03-10', 'Startkapitaal', '0100', '0510', 500000);
  await entry('2025-06-30', 'Omzet', '0510', '8000', 123456);
  await sales.finalInvoice(ctx, customer.id, { invoiceDate: '2026-02-10', amountCents: 123450 });
  await sales.finalInvoice(ctx, customer.id, { invoiceDate: '2026-05-20', amountCents: 9999 });
  await sales.finalInvoice(ctx, german.id, { invoiceDate: '2026-05-21', amountCents: 80000, deliveryDate: '2026-05-21', code: 'VEUD' });
  await sales.draft(ctx, customer.id, { invoiceDate: '2026-11-01' });
  const receipt = await uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdfBytes('release fixture') });
  await updatePurchaseDocumentDraft(ctx, { id: receipt.id, invoiceDate: '2026-04-02', newSupplier: { companyName: 'Verzonnen Leverancier' } });
  await bookPurchaseDocument(ctx, { id: receipt.id });
  await bank.importBankFile(ctx, {
    filename: 'ing.csv',
    bytes: ingCsv('NL61TEST0001234567', [
      { date: '2026-03-05', amountCents: -2500, name: 'Bank', description: 'Kosten' },
      { date: '2026-04-05', amountCents: -1250, name: 'Kantoorwinkel', description: 'Papier' },
      { date: '2026-04-06', amountCents: 149375, name: 'Klant BV', iban: 'NL02TEST0123456789', description: 'Betaling factuur' },
    ]),
  });
  const cost = (await bank.listBankTransactions(ctx)).items.find((t) => t.amountCents === -2500)!;
  await bank.bookBankTransaction(ctx, { id: cost.id, booking: { type: 'direct', ledgerAccountId: await id('ledger_accounts', '4520') } });
  for (const quarter of [1, 2, 3, 4]) await closing.closeVatQuarter(ctx, { year: 2025, quarter });
  await closing.closeFiscalYear(ctx, { year: 2025 });
  await closing.closeVatQuarter(ctx, { year: 2026, quarter: 1 });
  await uploadPurchaseDocument(ctx, { filename: 'nog-te-boeken.pdf', bytes: pdfBytes('release fixture draft'), extract: false });

  // A passkey and an MCP connection, through the release's own sign-in and OAuth endpoints.
  const { getAuth } = await load<typeof import('../src/lib/auth')>('src/lib/auth.ts');
  const { createRegistrationToken } = await load<typeof import('../src/lib/registration-tokens')>('src/lib/registration-tokens.ts');
  const send = ((url: URL, init: RequestInit) => getAuth().handler(new Request(url, init))) as typeof fetch;
  const browser = new SoftBrowser(APP_URL, APP_URL, {}, send);
  const passkey = createSoftPasskey();
  const ok = async (res: Response) => {
    if (res.status >= 400) throw new Error(`${res.status}: ${await res.text()}`);
    return res;
  };
  await ok(await browser.register(passkey, await createRegistrationToken(owner, userId)));
  await ok(await browser.signIn(passkey));
  const clientId = 'https://client.example.test/release-fixture.json';
  await owner.query(clientSql(clientId, `${APP_URL}/mcp`));
  const tokens = await connectMcp(browser, clientId);
  await owner.query(`update auth.oauth_refresh_tokens set expires_at = '2099-01-01'`);
  // Only what an installation keeps: no sign-ins or half-finished flows.
  await owner.query('delete from auth.sessions');
  await owner.query('delete from auth.verifications');

  const { createBackup } = await load<typeof import('../src/db/backup')>('src/db/backup.ts');
  const { getStorage } = await load<typeof import('../src/lib/storage')>('src/lib/storage.ts');
  const target = path.join(root, 'tests/fixtures/releases', version);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  const backup = await createBackup({ backupUrl: urls.backupUrl, storage: getStorage(), dir: target });
  await rename(backup.path, path.join(target, 'backup'));
  const fixture: ReleaseFixture = {
    version, migration: journal.entries.at(-1)!.tag, appUrl: APP_URL, authSecret: process.env.BETTER_AUTH_SECRET ?? '', userId, administrationId, passkey,
    mcp: { clientId, refreshToken: tokens.refresh_token },
    expected: await releaseView(ctx, { ...reports, ...closing }),
  };
  await copyFile(path.join(source, 'deploy/docker-compose.yml'), path.join(target, 'docker-compose.yml'));
  await writeFile(path.join(target, 'fixture.json'), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`Wrote ${path.relative(root, target)} (${backup.manifest.documents.length} documents)`);
} finally {
  await owner.end();
  const { closePools } = await load<typeof import('../src/db/pools')>('src/db/pools.ts');
  await closePools();
  await admin.dropDatabase(urls.superuserUrl, DATABASE);
  await rm(storageDir, { recursive: true, force: true });
}
process.exit(0);
