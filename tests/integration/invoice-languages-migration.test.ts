import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { dropDatabase, runMigrations } from '../../src/db/admin';
import { restoreBackup } from '../../src/db/backup';
import { LocalStorage } from '../../src/lib/storage';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// B215: 0033 keeps English on for whoever uses it, and moves the English footer.

const RELEASE = path.resolve(import.meta.dirname, '../fixtures/releases/0.5.0');
const MIGRATIONS = path.resolve(import.meta.dirname, '../../src/db/migrations');
const DATABASE = `${TEST_DATABASE}_languages`;
const urls = inDatabase(testRoleUrls(), DATABASE);
let db: pg.Client;
let work: string;

beforeAll(async () => {
  ensurePgTools();
  work = await mkdtemp(path.join(os.tmpdir(), 'daelder-languages-'));
  await dropDatabase(urls.superuserUrl, DATABASE);
  await restoreBackup({ from: path.join(RELEASE, 'backup'), urls, storage: new LocalStorage(path.join(work, 'storage')) });
  // Everything before 0033, in the order of the journal: 0031 came later than its number says.
  const before = path.join(work, 'migrations');
  await cp(MIGRATIONS, before, { recursive: true });
  const file = path.join(before, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(file, 'utf8')) as { entries: { tag: string }[] };
  await writeFile(file, JSON.stringify({ ...journal, entries: journal.entries.slice(0, journal.entries.findIndex((e) => e.tag.startsWith('0033'))) }));
  await runMigrations(urls.ownerUrl, before);
  db = new pg.Client({ connectionString: urls.ownerUrl });
  await db.connect();
}, 120_000);
afterAll(async () => {
  await db?.end();
  await dropDatabase(urls.superuserUrl, DATABASE);
  await rm(work, { recursive: true, force: true });
});

it('turns English on only where it is used', async () => {
  const add = async (name: string, footer: string | null = null) => (await db.query<{ id: string }>('insert into administrations (name, invoice_footer, invoice_footer_en) values ($1, $2, $3) returning id', [name, 'Bedankt', footer])).rows[0]!.id;
  await add('footer', 'Thanks "all"');
  const contact = (administration: string, language: string) => db.query<{ id: string }>(`insert into contacts (administration_id, company_name, language) values ($1, 'x', $2) returning id`, [administration, language]);
  const customer = await add('customer');
  await contact(customer, 'en');
  // One that is read-only is moved along as well.
  await db.query('insert into read_only_administrations (administration_id) values ($1)', [customer]);
  const invoiced = await add('invoice');
  await db.query(`insert into sales_invoices (administration_id, kind, contact_id, invoice_date, language) values ($1, 'invoice', $2, '2026-01-01', 'en')`, [invoiced, (await contact(invoiced, 'nl')).rows[0]!.id]);
  await db.query(`insert into invoice_email_texts (administration_id, kind, language, subject, body) values ($1, 'invoice', 'en', 'x', 'x')`, [await add('mail text')]);
  await contact(await add('dutch'), 'nl');

  await runMigrations(urls.ownerUrl);
  const { rows } = await db.query(`select name, invoice_languages as languages, invoice_footers as footers, invoice_footer as footer from administrations where name in ('footer', 'customer', 'invoice', 'mail text', 'dutch') order by name`);
  expect(rows).toEqual([
    { name: 'customer', languages: ['en'], footers: {}, footer: 'Bedankt' },
    { name: 'dutch', languages: [], footers: {}, footer: 'Bedankt' },
    { name: 'footer', languages: ['en'], footers: { en: 'Thanks "all"' }, footer: 'Bedankt' },
    { name: 'invoice', languages: ['en'], footers: {}, footer: 'Bedankt' },
    { name: 'mail text', languages: ['en'], footers: {}, footer: 'Bedankt' },
  ]);
  // Whoever was there keeps only Dutch.
  expect((await db.query(`select 1 from administrations where invoice_languages <> '{}'`)).rowCount).toBe(4);
}, 60_000);
