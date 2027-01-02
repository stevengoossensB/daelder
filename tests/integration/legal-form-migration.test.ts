import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dropDatabase, ownerDb, pendingMigrations, runMigrations } from '../../src/db/admin';
import { restoreBackup } from '../../src/db/backup';
import { LocalStorage } from '../../src/lib/storage';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { type ReleaseFixture, releaseView } from '../helpers/release-fixture';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// PLAN.md fase 9: the installation of every release, with an equity account of the owner's own and with
// bookings although the setup was never finished, gives exactly the same figures after migration 0015. The
// bookings are added with SQL in the schema of that release, before the migration.

const RELEASES = path.resolve(import.meta.dirname, '../fixtures/releases');
// Later releases have 0015 in their own schema, so there is nothing to compare.
const versions = ['0.1.0', '0.2.0', '0.3.0'];
const DATABASE = `${TEST_DATABASE}_legal_form`;
const urls = inDatabase(testRoleUrls(), DATABASE);

it('covers every release from before 0015', async () => {
  const older: string[] = [];
  for (const v of await readdir(RELEASES)) if ((JSON.parse(await readFile(path.join(RELEASES, v, 'fixture.json'), 'utf8')) as ReleaseFixture).migration < '0015') older.push(v);
  expect(older.sort()).toEqual(versions);
});

describe.each(versions)('an installation of %s', (version) => {
  const saved = { ...process.env };
  let fixture: ReleaseFixture;
  let work: string;
  let closePools: () => Promise<void>;
  let services: typeof import('../../src/services/closing') & typeof import('../../src/services/reports');
  let before: { figures: unknown; view: unknown; accounts: unknown[] };

  async function query<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    const c = new pg.Client({ connectionString: urls.ownerUrl });
    await c.connect();
    try {
      return (await c.query<T>(text, values)).rows;
    } finally {
      await c.end();
    }
  }
  const ctx = () => ({ userId: fixture.userId, administrationId: fixture.administrationId, source: 'ui' as const, requestId: randomUUID() });
  const account = async (code: string) => (await query<{ id: string }>('select id from ledger_accounts where administration_id = $1 and code = $2', [fixture.administrationId, code]))[0]!.id;
  const accounts = () => query('select id, code, name, type, system_role, archived_at from ledger_accounts order by id');

  /** Straight from the journal, so without any code of the app: balances, result, VAT, and the closed periods. */
  const figures = async () => ({
    balances: await query(`select a.code, y.year, sum(l.amount_cents)::text as cents from (values (2025), (2026)) y(year), journal_lines l join journal_entries e on e.id = l.entry_id join ledger_accounts a on a.id = l.ledger_account_id where e.date <= make_date(y.year, 12, 31) group by 1, 2 order by 1, 2`),
    result: await query(`select a.code, extract(year from e.date)::int as year, sum(l.amount_cents)::text as cents from journal_lines l join journal_entries e on e.id = l.entry_id join ledger_accounts a on a.id = l.ledger_account_id where a.type in ('revenue', 'expense') and e.source_type <> 'year_close' group by 1, 2 order by 1, 2`),
    vat: await query(`select date_trunc('quarter', e.vat_date)::date::text as quarter, l.vat_rubric, l.vat_component, sum(l.amount_cents)::text as cents from journal_lines l join journal_entries e on e.id = l.entry_id where l.vat_rubric is not null group by 1, 2, 3 order by 1, 2, 3`),
    entries: await query('select to_jsonb(e) as row from journal_entries e order by id'),
    // Without the column of 0049, which is empty for every line from before it.
    lines: await query(`select to_jsonb(l) - 'customer_vat_id' as row from journal_lines l order by id`),
    closings: await query('select to_jsonb(c) as row from fiscal_year_closings c order by id'),
    // Without the columns of 0042, which say of every return that it is not a supplement.
    returns: await query(`select to_jsonb(r) - '{kind,prior_payable_cents,supplement_no}'::text[] as row from vat_returns r order by id`),
    locks: await query('select to_jsonb(p) as row from period_locks p order by id'),
  });

  /** A booking of 2026 in the schema of the release, numbered as the app does it. */
  async function addEntry(lines: [string, number][]) {
    const c = new pg.Client({ connectionString: urls.ownerUrl });
    await c.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.administration_id', $1, true), set_config('app.user_id', $2, true)`, [fixture.administrationId, fixture.userId]);
      const no = await c.query<{ n: string }>(`update number_sequences set next_value = next_value + 1 where administration_id = $1 and kind = 'journal_entry' returning (next_value - 1)::text as n`, [fixture.administrationId]);
      const e = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, $2, '2026-04-01', '2026-04-01', 'Vermogen', 'manual', 'system') returning id`, [fixture.administrationId, no.rows[0]!.n]);
      for (const [i, [code, cents]] of lines.entries()) await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, $3, (select id from ledger_accounts where administration_id = $1 and code = $4), $5)`, [fixture.administrationId, e.rows[0]!.id, i + 1, code, cents]);
      await c.query('commit');
    } finally {
      await c.end();
    }
  }

  beforeAll(async () => {
    ensurePgTools();
    fixture = JSON.parse(await readFile(path.join(RELEASES, version, 'fixture.json'), 'utf8')) as ReleaseFixture;
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-legal-form-'));
    await dropDatabase(urls.superuserUrl, DATABASE);
    await restoreBackup({ from: path.join(RELEASES, version, 'backup'), urls, storage: new LocalStorage(path.join(work, 'storage')) });
    await query(`insert into ledger_accounts (administration_id, code, name, type) values ($1, '0540', 'Eigen reserve', 'equity')`, [fixture.administrationId]);
    await query('update administrations set onboarded_at = null where id = $1', [fixture.administrationId]);
    await addEntry([['0100', 12345], ['0540', -12345]]);
    await addEntry([['0520', 6789], ['0100', -6789]]);

    Object.assign(process.env, { DATABASE_APP_URL: urls.appUrl, DATABASE_AUTH_URL: urls.authUrl, DATABASE_OWNER_URL: urls.ownerUrl, STORAGE_DRIVER: 'local', STORAGE_DIR: path.join(work, 'storage') });
    vi.resetModules();
    ({ closePools } = await import('../../src/db/pools'));
    await closePools();
    services = { ...(await import('../../src/services/closing')), ...(await import('../../src/services/reports')) };
    // The services do read the country, which the Belgian migration adds after these (docs/beslissingen-belgie.md BE23).
    await query(`alter table administrations add column bookkeeping_country text not null default 'NL', add column enterprise_number text`);
    // The reports read no column of 0015, so the same code answers before and after the migration. Only the
    // list of year closings does; for that the answer of the release itself is in the fixture.
    // Every service does ask whether the administration is read-only (0023), so that table is there, empty, until the migrations.
    await query('create table read_only_administrations (administration_id uuid, since timestamptz)');
    await query('grant select on read_only_administrations to frugalbird_app');
    // The services ask for the kind of a return (0042).
    await query(`alter table vat_returns add column kind text not null default 'return', add column prior_payable_cents bigint, add column supplement_no integer`);
    // They leave corrections on a closed quarter out of a return (0042), so that table is there too, empty.
    await query('create table vat_corrections (administration_id uuid, entry_id uuid, period_start date, rubric_3b_period_start date, declared_in_vat_return_id uuid)');
    await query('grant select on vat_corrections to frugalbird_app');
    // And from which day each of them can go along (0048).
    await query(`create function app.vat_correction_counts_from(uuid, uuid) returns date language sql as 'select null::date'`);
    await query('grant execute on function app.vat_correction_counts_from(uuid, uuid) to frugalbird_app');
    // The ICP list asks for the VAT id that a line keeps (0049).
    await query('alter table journal_lines add column customer_vat_id text');
    const closings = (fixture.expected as { closings: Awaited<ReturnType<typeof services.listFiscalYearClosings>> }).closings;
    before = { figures: await figures(), view: await releaseView(ctx(), { ...services, listFiscalYearClosings: async () => closings }), accounts: await accounts() };
    await query('drop table read_only_administrations');
    await query('drop function app.vat_correction_counts_from(uuid, uuid)');
    await query('drop table vat_corrections');
    await query('alter table journal_lines drop column customer_vat_id');
    await query('alter table vat_returns drop column kind, drop column prior_payable_cents, drop column supplement_no');
    expect((await pendingMigrations(urls.ownerUrl))?.from).toBe(fixture.migration);
    await runMigrations(urls.ownerUrl);
  }, 120_000);

  afterAll(async () => {
    await closePools?.();
    process.env = saved;
    await dropDatabase(urls.superuserUrl, DATABASE);
    await rm(work, { recursive: true, force: true });
  });

  it('has exactly the same balance, result, VAT, closed periods and accounts', async () => {
    expect(await figures()).toEqual(before.figures);
    expect(await query(`select 1 from vat_returns where kind <> 'return' or prior_payable_cents is not null`)).toEqual([]);
    const { closings, ...view } = (await releaseView(ctx(), services)) as Record<string, object>;
    const { closings: closingsBefore, ...viewBefore } = before.view as Record<string, object>;
    expect(view).toEqual(viewBefore);
    expect(closings).toMatchObject(closingsBefore!); // 0.3.0 added a field to it
    expect(await accounts()).toEqual(before.accounts);
    // 2025 is untouched by the added bookings: what the release itself answered.
    const expected = fixture.expected as Record<string, object>;
    for (const key of ['balance 2025', 'result 2025', 'vat 2025']) expect((before.view as Record<string, object>)[key]).toMatchObject(expected[key]!);
  });

  it('has a property that follows the old rule, also for the own account', async () => {
    const wrong = await query(`select code from ledger_accounts where closes_at_year_end is distinct from (type in ('revenue', 'expense') or (type = 'equity' and coalesce(system_role, '') <> 'equity'))`);
    expect(wrong).toEqual([]);
    expect(await query(`select code from ledger_accounts where administration_id = $1 and type = 'equity' and closes_at_year_end order by code`, [fixture.administrationId])).toEqual(['0510', '0520', '0530', '0540'].map((code) => ({ code })));
  });

  it('keeps booking without the setup, and finishing it changes no account', async () => {
    const { postJournalEntry } = await import('../../src/services/journal');
    const { completeOnboarding } = await import('../../src/services/administration');
    const posted = await postJournalEntry(ctx(), { date: '2026-05-01', description: 'Privé', lines: [{ ledgerAccountId: await account('0520'), amountCents: 100 }, { ledgerAccountId: await account('0100'), amountCents: -100 }] });
    expect(posted.entryNo).toBeGreaterThan(0);
    await completeOnboarding(ctx(), { legalForm: 'sole_proprietorship' });
    expect(await accounts()).toEqual(before.accounts);
  });

  it('reopening 2025 and closing it again gives the closing entry of the release; an own equity account closes too', async () => {
    const { reopenPeriod } = await import('../../src/services/reopen');
    const { postJournalEntry } = await import('../../src/services/journal');
    const [{ email }] = (await query<{ email: string }>('select email from auth.users where id = $1', [fixture.userId])) as [{ email: string }];
    const reopen = async () => {
      const { db, close } = ownerDb(urls.ownerUrl);
      try {
        await reopenPeriod(db, { administrationId: fixture.administrationId, email, reason: 'Test', target: { kind: 'year', year: 2025 } }, { confirm: true });
      } finally {
        await close();
      }
    };
    const closingLines = (id: string) => query(`select l.line_no, a.code, l.amount_cents::text as cents, l.description from journal_lines l join ledger_accounts a on a.id = l.ledger_account_id where l.entry_id = $1 order by l.line_no`, [id]);
    // The release left a draft receipt, and drafts keep a year open.
    const purchases = await import('../../src/services/purchases');
    for (const d of (await purchases.listPurchaseDocuments(ctx())).items) if (d.status === 'draft') await purchases.deletePurchaseDocumentDraft(ctx(), { id: d.id });
    const first = (await services.listFiscalYearClosings(ctx())).items.find((c) => c.year === 2025)!;
    const sheet = await services.getBalanceSheet(ctx(), { date: '2025-12-31' });

    await reopen();
    const again = await services.closeFiscalYear(ctx(), { year: 2025 });
    expect(await closingLines(again.journalEntryId!)).toEqual(await closingLines(first.journalEntryId!));
    expect([again.resultCents, again.privateCents]).toEqual([first.resultCents, first.privateCents]);
    expect(await services.getBalanceSheet(ctx(), { date: '2025-12-31' })).toEqual(sheet);

    await reopen();
    await postJournalEntry(ctx(), { date: '2025-12-30', description: 'Reserve', lines: [{ ledgerAccountId: await account('0100'), amountCents: 700 }, { ledgerAccountId: await account('0540'), amountCents: -700 }] });
    const own = await services.closeFiscalYear(ctx(), { year: 2025 });
    expect(own.privateCents).toBe(first.privateCents - 700);
    expect((await services.getBalanceSheet(ctx(), { date: '2025-12-31' })).balances).toEqual({ ...sheet.balances, '0100': (sheet.balances['0100'] ?? 0) + 700, '0500': (sheet.balances['0500'] ?? 0) - 700 });
  });
});
