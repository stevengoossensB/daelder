import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    // Only the flat rate for cars is new (BE27), once for each Belgian administration.
    expect({ ...after, vat_codes: after.vat_codes!.filter((c) => !added.includes(c as never)) }).toEqual(before);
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
