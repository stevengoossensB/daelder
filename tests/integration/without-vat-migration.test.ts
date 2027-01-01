import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dropDatabase, runMigrations } from '../../src/db/admin';
import { restoreBackup } from '../../src/db/backup';
import { LocalStorage } from '../../src/lib/storage';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { type ReleaseFixture } from '../helpers/release-fixture';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// PLAN.md fase 10: migration 0016 leaves the installation of every release as it is, with VAT returns, and
// booking VAT goes on as before. (The figures themselves: releases.test.ts and legal-form-migration.test.ts.)

const RELEASES = path.resolve(import.meta.dirname, '../fixtures/releases');
const DATABASE = `${TEST_DATABASE}_without_vat`;
const urls = inDatabase(testRoleUrls(), DATABASE);
const TABLES = ['administrations', 'journal_entries', 'journal_lines', 'sales_invoices', 'purchase_documents', 'vat_codes', 'vat_returns', 'period_locks', 'fiscal_year_closings', 'products', 'contacts'];

describe.each(['0.1.0', '0.2.0', '0.3.0'])('an installation of %s', (version) => {
  const saved = { ...process.env };
  let fixture: ReleaseFixture;
  let work: string;
  let closePools: () => Promise<void>;
  let before: Record<string, Record<string, unknown>[]>;

  async function query<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    const c = new pg.Client({ connectionString: urls.ownerUrl });
    await c.connect();
    try {
      return (await c.query<T>(text, values)).rows;
    } finally {
      await c.end();
    }
  }
  const rows = async () => {
    const out: typeof before = {};
    for (const t of TABLES) out[t] = (await query<{ row: Record<string, unknown> }>(`select to_jsonb(t) as row from ${t} t order by id`)).map((r) => r.row);
    return out;
  };

  beforeAll(async () => {
    ensurePgTools();
    fixture = JSON.parse(await readFile(path.join(RELEASES, version, 'fixture.json'), 'utf8')) as ReleaseFixture;
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-without-vat-'));
    await dropDatabase(urls.superuserUrl, DATABASE);
    await restoreBackup({ from: path.join(RELEASES, version, 'backup'), urls, storage: new LocalStorage(path.join(work, 'storage')) });
    before = await rows();
    await runMigrations(urls.ownerUrl);
    Object.assign(process.env, { DATABASE_APP_URL: urls.appUrl, DATABASE_AUTH_URL: urls.authUrl, DATABASE_OWNER_URL: urls.ownerUrl, STORAGE_DRIVER: 'local', STORAGE_DIR: path.join(work, 'storage') });
    vi.resetModules();
    ({ closePools } = await import('../../src/db/pools'));
    await closePools();
  }, 120_000);

  afterAll(async () => {
    await closePools?.();
    process.env = saved;
    await dropDatabase(urls.superuserUrl, DATABASE);
    await rm(work, { recursive: true, force: true });
  });

  it('keeps every row', async () => {
    const after = await rows();
    // 0038 gives the exempt code its text (B235).
    before.vat_codes = before.vat_codes!.map((c) => (c.code === 'VVRIJ' ? { ...c, invoice_note: 'Vrijgesteld van btw' } : c));
    for (const t of TABLES) expect(after[t], t).toMatchObject(before[t]!);
    expect(after.administrations!.map((a) => a.vat_period)).toEqual(before.administrations!.map(() => 'quarter'));
  });

  it('still books VAT, and keeps its choice', async () => {
    const ctx = { userId: fixture.userId, administrationId: fixture.administrationId, source: 'ui' as const, requestId: randomUUID() };
    const { updateAdministration } = await import('../../src/services/administration');
    const { createContact } = await import('../../src/services/contacts');
    const { uploadPurchaseDocument, updatePurchaseDocumentDraft, bookPurchaseDocument } = await import('../../src/services/purchases');
    const { mockExtractor, setExtractor } = await import('../../src/lib/extraction');
    const { pdfBytes } = await import('../helpers/purchases');
    setExtractor(mockExtractor());
    const id = async (table: string, code: string) => (await query<{ id: string }>(`select id from ${table} where administration_id = $1 and code = $2`, [ctx.administrationId, code]))[0]!.id;
    const supplier = await createContact(ctx, { companyName: 'Nieuwe leverancier', isSupplier: true });
    const d = await uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(ctx, { id: d.id, contactId: supplier.id, invoiceNumber: 'N-1', invoiceDate: '2026-11-02', lines: [{ ledgerAccountId: await id('ledger_accounts', '4200'), vatCodeId: await id('vat_codes', 'I21'), amountCents: 10000 }] });
    expect(await bookPurchaseDocument(ctx, { id: d.id })).toMatchObject({ vatCents: 2100, totalCents: 12100 });
    expect(await query(`select l.vat_rubric, sum(l.amount_cents)::text as cents from journal_lines l join journal_entries e on e.id = l.entry_id where e.purchase_document_id = $1 and l.vat_rubric is not null group by 1`, [d.id])).toEqual([{ vat_rubric: '5b', cents: '2100' }]);
    await expect(updateAdministration(ctx, { vatPeriod: 'none' })).rejects.toMatchObject({ code: 'validation' });
  });
});
