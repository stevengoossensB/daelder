import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dropDatabase, pendingMigrations, runMigrations } from '../../../src/db/admin';
import { restoreBackup } from '../../../src/db/backup';
import { LocalStorage } from '../../../src/lib/storage';
import { ensurePgTools, inDatabase } from '../../helpers/pg-tools';
import { TEST_DATABASE, testRoleUrls } from '../../helpers/urls';

// BE23: a database that ran the Belgian migrations when they were still 0015 and 0016 of the main series gets
// Daelder's own 0015 and later, and the bookings, closed periods and choices of a Belgian administration stay.

const FIXTURES = path.resolve(import.meta.dirname, '../../fixtures');
const DATABASE = `${TEST_DATABASE}_belgium_upgrade`;
const urls = inDatabase(testRoleUrls(), DATABASE);
const FORMER = [['0015_belgium', 1794430489000], ['0016_belgian_bank_files', 1794430490000]] as const;
const [COMPANY, SOLE] = ['01a2b000-0000-7000-8000-000000000001', '01a2b000-0000-7000-8000-000000000002'];
/** Accounts that later Belgian migrations add to every Belgian administration (BE30). */
const NEW_ACCOUNTS = ['211009', '491000', '580100', '641000', '655000', '741000'];
/** Lines from before 0049: the new column stays empty on them. */
const withCustomerVatId = (lines: readonly unknown[]) => lines.map((l) => ({ row: { ...(l as { row: object }).row, customer_vat_id: null } }));
const TABLES = ['journal_entries', 'journal_lines', 'vat_codes', 'vat_returns', 'fiscal_year_closings', 'period_locks', 'contacts'];

describe.each([
  ['', '\n'],
  [', from an image built on Windows', '\r\n'],
])('a database from before the Belgian migrations had their own series (BE23)%s', (_, eol) => {
  let work: string;
  let client: pg.Client;
  let before: Record<string, unknown[]>;

  const rows = async (text: string, values: unknown[] = []) => (await client.query(text, values)).rows as Record<string, unknown>[];
  async function content(): Promise<Record<string, unknown[]>> {
    const out: Record<string, unknown[]> = {};
    for (const t of TABLES) out[t] = await rows(`select to_jsonb(x) as row from ${t} x order by id`);
    return out;
  }

  /** An administration with one booking, in the schema of 0015_belgium. */
  async function addBelgian(id: string, legalForm: string, vatPeriod: string, accounts: [code: string, type: string, role: string | null, cents: number][]) {
    await client.query('begin');
    await client.query(`select set_config('app.administration_id', $1, true)`, [id]);
    await client.query(`insert into administrations (id, name, country_code, bookkeeping_country, legal_form, vat_period, enterprise_number, onboarded_at) values ($1, 'Voorbeeld', 'BE', 'BE', $2, $3, '0123456749', now())`, [id, legalForm, vatPeriod]);
    for (const [code, type, role] of accounts) await client.query('insert into ledger_accounts (administration_id, code, name, type, system_role) values ($1, $2, $2, $3, $4)', [id, code, type, role]);
    await client.query(`insert into vat_codes (administration_id, code, name, rate_bps, mechanism, direction, base_rubric, deduction_rubric, deductible_bps) values ($1, 'I21A50', 'Auto', 2100, 'charged', 'purchase', 'IN', '59', 5000)`, [id]);
    const [entry] = await rows(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 1, '2026-02-01', '2026-02-01', 'Kosten', 'manual', 'system') returning id`, [id]);
    for (const [i, [code, , , cents]] of accounts.filter((a) => a[3] !== 0).entries()) {
      await client.query('insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, $3, (select id from ledger_accounts where administration_id = $1 and code = $4), $5)', [id, entry!.id, i + 1, code, cents]);
    }
    await client.query('commit');
  }

  beforeAll(async () => {
    ensurePgTools();
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-belgium-'));
    await dropDatabase(urls.superuserUrl, DATABASE);
    // 0.3.0 has 0014, the last migration before the Belgian ones.
    await restoreBackup({ from: path.join(FIXTURES, 'releases/0.3.0/backup'), urls, storage: new LocalStorage(path.join(work, 'storage')) });
    client = new pg.Client({ connectionString: urls.ownerUrl });
    await client.connect();
    for (const [tag, when] of FORMER) {
      const sql = (await readFile(path.join(FIXTURES, 'belgie/migrations', `${tag}.sql`), 'utf8')).replaceAll('\n', eol);
      await client.query('begin');
      for (const statement of sql.split('--> statement-breakpoint')) await client.query(statement);
      await client.query('insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)', [createHash('sha256').update(sql).digest('hex'), when]);
      await client.query('commit');
    }
    await addBelgian(COMPANY!, 'company', 'month', [['100000', 'equity', null, 0], ['140000', 'equity', 'equity', 0], ['489100', 'liability', 'private_deposits', -5000], ['610000', 'expense', null, 5000]]);
    await addBelgian(SOLE!, 'sole_proprietorship', 'quarter', [['100000', 'equity', 'equity', 0], ['100100', 'equity', 'private_deposits', -7500], ['610000', 'expense', null, 7500]]);
    before = await content();
    expect(await pendingMigrations(urls.ownerUrl)).toMatchObject({ from: '0016_belgian_bank_files' });
    await runMigrations(urls.ownerUrl);
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await dropDatabase(urls.superuserUrl, DATABASE);
    if (work) await rm(work, { recursive: true, force: true });
  });

  it('is up to date, and running again changes nothing', async () => {
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    await runMigrations(urls.ownerUrl);
    expect(await rows(`select to_regclass('app.belgium_upgrade')::text as t`)).toEqual([{ t: null }]);
  });

  it('keeps every booking, VAT code, closed period and contact', async () => {
    const after = await content();
    const added = (after.vat_codes as { row: { code: string } }[]).filter((c) => c.row.code === 'I21A35');
    // Later versions of Daelder gave every contact a language and room for a customer number (B196, B197).
    const contacts = before.contacts!.map((c) => ({ row: { ...(c as { row: object }).row, language: 'nl', customer_number: null } }));
    // And returns their kind (B252), and the code for exempt sales its text on the invoice (B235).
    const vatReturns = before.vat_returns!.map((r) => ({ row: { ...(r as { row: object }).row, kind: 'return', prior_payable_cents: null, supplement_no: null } }));
    const vatCodes = (before.vat_codes as { row: { code: string; invoice_note: string | null } }[]).map(({ row }) => ({ row: row.code === 'VVRIJ' && !row.invoice_note ? { ...row, invoice_note: 'Vrijgesteld van btw' } : row }));
    // Only the flat rate for cars is new (BE27), once for each Belgian administration.
    expect({ ...after, vat_codes: after.vat_codes!.filter((c) => !added.includes(c as never)) }).toEqual({ ...before, contacts, journal_lines: withCustomerVatId(before.journal_lines!), vat_returns: vatReturns, vat_codes: vatCodes });
    expect(added.map((c) => c.row)).toEqual([COMPANY, SOLE].map((id) => expect.objectContaining({ administration_id: id, name: 'Aankoop 21%, btw 35% aftrekbaar (auto, forfait)', deductible_bps: 3500, base_rubric: 'IN', deduction_rubric: '59', archived_at: null })));
  });

  it('keeps the country, legal form and VAT period of every administration', async () => {
    expect(await rows('select bookkeeping_country as country, legal_form as form, vat_period as period, enterprise_number as number from administrations order by country, form')).toEqual([
      { country: 'BE', form: 'company', period: 'month', number: '0123456749' },
      { country: 'BE', form: 'sole_proprietorship', period: 'quarter', number: '0123456749' },
      { country: 'NL', form: 'sole_proprietorship', period: 'quarter', number: null },
    ]);
  });

  it('gives the accounts their role and their place in the year closing', async () => {
    const accounts = (id: string) => rows('select code, system_role as role, closes_at_year_end as closes from ledger_accounts where administration_id = $1 and code <> all($2) order by code', [id, NEW_ACCOUNTS]);
    const added = await rows('select l.code, l.closes_at_year_end as closes, a.bookkeeping_country as country from ledger_accounts l join administrations a on a.id = l.administration_id where l.code = any($1) order by l.administration_id, l.code', [NEW_ACCOUNTS]);
    expect(added).toEqual([COMPANY, SOLE].flatMap(() => NEW_ACCOUNTS.map((code) => ({ code, closes: code >= '6', country: 'BE' }))));
    expect(await accounts(COMPANY!)).toEqual([
      { code: '100000', role: null, closes: false },
      { code: '140000', role: 'equity', closes: false },
      { code: '489100', role: 'shareholder_current_account', closes: false },
      { code: '610000', role: null, closes: true },
    ]);
    expect(await accounts(SOLE!)).toEqual([
      { code: '100000', role: 'equity', closes: false },
      { code: '100100', role: 'private_deposits', closes: true },
      { code: '610000', role: null, closes: true },
    ]);
  });
});

// BE46: a check of Daelder's own series does not know the Belgian values, and the first Belgian migration does not
// know a legal form that came later. Neither may stop the update, or change what somebody chose.
describe('an update with legal forms that only one of the two series knows (BE46)', () => {
  const MIGRATIONS = path.resolve(import.meta.dirname, '../../../src/db');
  const [VOF, UNFINISHED] = ['01a2b000-0000-7000-8000-000000000003', '01a2b000-0000-7000-8000-000000000004'];
  let work: string;
  let client: pg.Client;
  const rows = async (text: string, values: unknown[] = []) => (await client.query(text, values)).rows as Record<string, unknown>[];
  const forms = () => rows(`select legal_form as form, vat_period as period, onboarded_at is not null as done from administrations where id = any($1) order by id`, [[COMPANY, SOLE, VOF, UNFINISHED]]);
  const schema = async (database: string) => {
    const c = new pg.Client({ connectionString: inDatabase(testRoleUrls(), database).ownerUrl });
    await c.connect();
    try {
      return (await c.query(`select conrelid::regclass::text as on_table, conname, pg_get_constraintdef(oid) as definition from pg_constraint where connamespace = 'public'::regnamespace
        union all
        select tgrelid::regclass::text, tgname::text, pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'public'::regnamespace and not tgisinternal
        order by 1, 2, 3`)).rows;
    } finally {
      await c.end();
    }
  };

  beforeEach(async () => {
    ensurePgTools();
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-belgium-'));
    await dropDatabase(urls.superuserUrl, DATABASE);
    // 0.4.0 has 0017, the last migration before the roles and the vof.
    await restoreBackup({ from: path.join(FIXTURES, 'releases/0.4.0/backup'), urls, storage: new LocalStorage(path.join(work, 'storage')) });
    client = new pg.Client({ connectionString: urls.ownerUrl });
    await client.connect();
  }, 120_000);
  afterEach(async () => {
    await client?.end();
    await dropDatabase(urls.superuserUrl, DATABASE);
    if (work) await rm(work, { recursive: true, force: true });
  });

  it('keeps a Belgian company with monthly returns, and its bookings', async () => {
    // The Belgian migrations up to 0012, as they ran on 0017.
    await client.query('create table drizzle.__belgium_migrations (id serial primary key, hash text not null, created_at bigint)');
    for (const m of readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, 'migrations-belgium') }).slice(0, 13)) {
      await client.query('begin');
      for (const statement of m.sql) await client.query(statement);
      await client.query('insert into drizzle.__belgium_migrations (hash, created_at) values ($1, $2)', [m.hash, m.folderMillis]);
      await client.query('commit');
    }
    await client.query(`insert into administrations (id, name, country_code, bookkeeping_country, legal_form, vat_period, onboarded_at) values
      ($1, 'Vennootschap', 'BE', 'BE', 'company', 'month', now()), ($2, 'Eenmanszaak', 'BE', 'BE', 'sole_proprietorship', 'month', now()), ($3, 'Nieuw', 'BE', 'BE', 'company', 'quarter', null)`, [COMPANY, SOLE, UNFINISHED]);
    await client.query(`insert into ledger_accounts (administration_id, code, name, type, system_role, closes_at_year_end) values ($1, '140000', 'Overgedragen winst', 'equity', 'equity', false)`, [COMPANY]);
    await client.query(`insert into ledger_accounts (administration_id, code, name, type, closes_at_year_end) values ($1, '610000', 'Kosten', 'expense', true), ($1, '550000', 'Bank', 'asset', false)`, [COMPANY]);
    await client.query('begin');
    await client.query(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 1, '2026-02-01', '2026-02-01', 'Kosten', 'manual', 'system')`, [COMPANY]);
    await client.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents)
      select a.administration_id, (select id from journal_entries where administration_id = $1), row_number() over (order by a.code desc), a.id, case a.type when 'expense' then 5000 else -5000 end from ledger_accounts a where a.administration_id = $1 and a.type <> 'equity'`, [COMPANY]);
    await client.query('commit');
    const books = () => rows(`select to_jsonb(l) as row from journal_lines l order by l.id`);
    const [before, accounts] = [await books(), await rows('select id, code, system_role from ledger_accounts order by id')];

    await runMigrations(urls.ownerUrl);
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    expect(await forms()).toEqual([
      { form: 'company', period: 'month', done: true },
      { form: 'sole_proprietorship', period: 'month', done: true },
      { form: 'company', period: 'quarter', done: false },
    ]);
    expect(await books()).toEqual(withCustomerVatId(before));
    expect(await rows('select id, code, system_role from ledger_accounts order by id')).toEqual(accounts);
    expect(await rows(`select to_regclass('app.parked_administrations')::text as t`)).toEqual([{ t: null }]);
    // The same checks as in a database that had both series from the start.
    expect(await schema(DATABASE)).toEqual(await schema(TEST_DATABASE));
  }, 120_000);

  it('keeps a Belgian company and a vof of the version before the stichting', async () => {
    // Daelder's own series up to 0020 and the Belgian one up to 0013, as in the fork before 0.5.0.
    for (const [folder, table, from, to] of [['migrations', '__drizzle_migrations', 18, 21], ['migrations-belgium', '__belgium_migrations', 0, 14]] as const) {
      await client.query(`create table if not exists drizzle.${table} (id serial primary key, hash text not null, created_at bigint)`);
      for (const m of readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, folder) }).slice(from, to)) {
        await client.query('begin');
        for (const statement of m.sql) await client.query(statement);
        await client.query(`insert into drizzle.${table} (hash, created_at) values ($1, $2)`, [m.hash, m.folderMillis]);
        await client.query('commit');
      }
    }
    await client.query('begin');
    await client.query('alter table administrations disable trigger user');
    await client.query(`insert into administrations (id, name, country_code, bookkeeping_country, legal_form, vat_period, onboarded_at) values
      ($1, 'Vennootschap', 'BE', 'BE', 'company', 'month', now()), ($2, 'Vof', 'NL', 'NL', 'partnership', 'none', now())`, [COMPANY, VOF]);
    await client.query('alter table administrations enable trigger user');
    await client.query('commit');

    await runMigrations(urls.ownerUrl);
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    expect(await forms()).toEqual([
      { form: 'company', period: 'month', done: true },
      { form: 'partnership', period: 'none', done: true },
    ]);
    expect(await schema(DATABASE)).toEqual(await schema(TEST_DATABASE));
  }, 120_000);

  it('keeps an import from Expert/M when Daelder gets the opening balance (BE71)', async () => {
    // Both series as in the fork before the opening balance: everything but 0031 (the last one) and the Belgian ones after 0020.
    const all = readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, 'migrations') });
    const opening = all.findIndex((m) => m.sql.join().includes('ledger_imports_source_check'));
    for (const [folder, table, from, to] of [['migrations', '__drizzle_migrations', 18, opening], ['migrations-belgium', '__belgium_migrations', 0, 21]] as const) {
      await client.query(`create table if not exists drizzle.${table} (id serial primary key, hash text not null, created_at bigint)`);
      for (const m of readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, folder) }).slice(from, to)) {
        await client.query('begin');
        for (const statement of m.sql) await client.query(statement);
        await client.query(`insert into drizzle.${table} (hash, created_at) values ($1, $2)`, [m.hash, m.folderMillis]);
        await client.query('commit');
      }
    }
    await client.query('begin');
    for (const t of ['administrations', 'documents', 'ledger_imports']) await client.query(`alter table ${t} disable trigger user`);
    await client.query(`insert into administrations (id, name, country_code, bookkeeping_country, legal_form, vat_period, onboarded_at) values ($1, 'Vennootschap', 'BE', 'BE', 'company', 'month', now())`, [COMPANY]);
    await client.query(`insert into documents (administration_id, storage_key, original_filename, mime_type, size_bytes, sha256, kind, uploaded_via) values ($1::uuid, 'adm/' || $1::text || '/x', 'dossier.bak', 'application/octet-stream', 1, repeat('a', 64), 'ledger_file', 'ui')`, [COMPANY]);
    await client.query(`insert into ledger_imports (administration_id, document_id, format, fiscal_year, period_start, period_end, account_mapping, vat_code_mapping, entry_count, created_by_user_id, created_via)
      select administration_id, id, 'expertm_1', 2025, '2023-01-01', '2025-12-31', '{}', '{}', 3, 'someone', 'ui' from documents where administration_id = $1`, [COMPANY]);
    for (const t of ['administrations', 'documents', 'ledger_imports']) await client.query(`alter table ${t} enable trigger user`);
    await client.query('commit');
    const imports = () => rows('select to_jsonb(i) as row from ledger_imports i');
    const before = await imports();
    expect(before).toHaveLength(1);

    await runMigrations(urls.ownerUrl);
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    expect(await imports()).toEqual(before);
    expect(await rows(`select to_regclass('app.parked_ledger_imports')::text as t`)).toEqual([{ t: null }]);
    expect(await schema(DATABASE)).toEqual(await schema(TEST_DATABASE));
  }, 120_000);

  it('keeps a CODA import when Daelder gets the CSV of bunq (BE115)', async () => {
    // Both series as in the fork before 0.6.3.
    const all = readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, 'migrations') });
    const bunq = all.findIndex((m) => m.sql.join().includes('bunq_csv'));
    const formats = readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, 'migrations-belgium') }).findIndex((m) => m.sql.join().includes('bunq_csv'));
    for (const [folder, table, from, to] of [['migrations', '__drizzle_migrations', 18, bunq], ['migrations-belgium', '__belgium_migrations', 0, formats]] as const) {
      await client.query(`create table if not exists drizzle.${table} (id serial primary key, hash text not null, created_at bigint)`);
      for (const m of readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, folder) }).slice(from, to)) {
        await client.query('begin');
        for (const statement of m.sql) await client.query(statement);
        await client.query(`insert into drizzle.${table} (hash, created_at) values ($1, $2)`, [m.hash, m.folderMillis]);
        await client.query('commit');
      }
    }
    await client.query('begin');
    const tables = ['administrations', 'ledger_accounts', 'documents', 'bank_accounts', 'bank_imports'];
    for (const t of tables) await client.query(`alter table ${t} disable trigger user`);
    await client.query(`insert into administrations (id, name, country_code, bookkeeping_country, legal_form, vat_period, onboarded_at) values ($1, 'Vennootschap', 'BE', 'BE', 'company', 'month', now())`, [COMPANY]);
    await client.query(`insert into ledger_accounts (administration_id, code, name, type, closes_at_year_end) values ($1, '550000', 'Bank', 'asset', false)`, [COMPANY]);
    await client.query(`insert into documents (administration_id, storage_key, original_filename, mime_type, size_bytes, sha256, kind, uploaded_via) values ($1::uuid, 'adm/' || $1::text || '/x', 'bank.cod', 'text/plain', 1, repeat('a', 64), 'bank_file', 'ui')`, [COMPANY]);
    await client.query(`insert into bank_accounts (administration_id, name, iban, ledger_account_id) select administration_id, 'Zichtrekening', 'BE68539007547034', id from ledger_accounts where administration_id = $1`, [COMPANY]);
    for (const format of ['coda', 'pleo', 'camt053']) {
      await client.query(`insert into bank_imports (administration_id, bank_account_id, document_id, format, period_start, period_end, parsed_count, inserted_count, duplicate_count, skipped_count, created_by_user_id, created_via)
        select b.administration_id, b.id, d.id, $2, '2026-01-01', '2026-01-31', 0, 0, 0, 0, 'someone', 'ui' from bank_accounts b join documents d on d.administration_id = b.administration_id where b.administration_id = $1`, [COMPANY, format]);
    }
    for (const t of tables) await client.query(`alter table ${t} enable trigger user`);
    await client.query('commit');
    const imports = () => rows('select to_jsonb(i) as row from bank_imports i order by id');
    const before = await imports();
    expect(before.length).toBeGreaterThanOrEqual(3);

    await runMigrations(urls.ownerUrl);
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    expect(await imports()).toEqual(before);
    expect(await rows(`select to_regclass('app.parked_bank_imports')::text as t`)).toEqual([{ t: null }]);
    expect(await schema(DATABASE)).toEqual(await schema(TEST_DATABASE));
  }, 120_000);

  it('keeps the files of Peppol and of a VAT correction when Daelder gets documents with a booking (BE116)', async () => {
    // Both series as in the fork before 0040_entry_documents.sql.
    const all = readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, 'migrations') });
    const attachments = all.findIndex((m) => m.sql.join().includes('CREATE TABLE "entry_documents"'));
    const belgian = readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, 'migrations-belgium') }).findIndex((m) => m.sql.join().includes("'attachment'"));
    for (const [folder, table, from, to] of [['migrations', '__drizzle_migrations', 18, attachments], ['migrations-belgium', '__belgium_migrations', 0, belgian]] as const) {
      await client.query(`create table if not exists drizzle.${table} (id serial primary key, hash text not null, created_at bigint)`);
      for (const m of readMigrationFiles({ migrationsFolder: path.join(MIGRATIONS, folder) }).slice(from, to)) {
        await client.query('begin');
        for (const statement of m.sql) await client.query(statement);
        await client.query(`insert into drizzle.${table} (hash, created_at) values ($1, $2)`, [m.hash, m.folderMillis]);
        await client.query('commit');
      }
    }
    await client.query('begin');
    for (const t of ['administrations', 'documents']) await client.query(`alter table ${t} disable trigger user`);
    await client.query(`insert into administrations (id, name, country_code, bookkeeping_country, legal_form, vat_period, onboarded_at) values ($1, 'Vennootschap', 'BE', 'BE', 'company', 'month', now())`, [COMPANY]);
    for (const [n, kind] of ['peppol', 'vat_correction', 'purchase'].entries()) {
      await client.query(`insert into documents (administration_id, storage_key, original_filename, mime_type, size_bytes, sha256, kind, uploaded_via) values ($1::uuid, 'adm/' || $1::text || '/' || $2::text, 'stuk.pdf', 'application/pdf', 1, repeat($2::text, 64), $3, 'ui')`, [COMPANY, String(n), kind]);
    }
    for (const t of ['administrations', 'documents']) await client.query(`alter table ${t} enable trigger user`);
    await client.query('commit');
    const documents = () => rows('select to_jsonb(d) as row from documents d order by id');
    const before = await documents();
    expect(before.length).toBeGreaterThanOrEqual(3);

    await runMigrations(urls.ownerUrl);
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    expect(await documents()).toEqual(before);
    expect(await rows(`select to_regclass('app.parked_documents')::text as t`)).toEqual([{ t: null }]);
    expect(await schema(DATABASE)).toEqual(await schema(TEST_DATABASE));
  }, 120_000);

  it('keeps a vof of an installation without the Belgian migrations', async () => {
    // Another folder than that of the app: Daelder's own series alone.
    await cp(path.join(MIGRATIONS, 'migrations'), path.join(work, 'migrations'), { recursive: true });
    await runMigrations(urls.ownerUrl, path.join(work, 'migrations'));
    expect(await rows(`select to_regclass('drizzle.__belgium_migrations')::text as t`)).toEqual([{ t: null }]);
    await client.query('begin');
    await client.query('alter table administrations disable trigger user');
    await client.query(`insert into administrations (id, name, legal_form, vat_period, onboarded_at) values ($1, 'Vof', 'partnership', 'none', now())`, [VOF]);
    await client.query('alter table administrations enable trigger user');
    await client.query('commit');

    await runMigrations(urls.ownerUrl);
    expect(await forms()).toEqual([{ form: 'partnership', period: 'none', done: true }]);
    expect(await rows(`select bookkeeping_country as country from administrations where id = $1`, [VOF])).toEqual([{ country: 'NL' }]);
    expect(await schema(DATABASE)).toEqual(await schema(TEST_DATABASE));
  }, 120_000);
});
