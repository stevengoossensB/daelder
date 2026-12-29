import '../helpers/storage';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dropDatabase, ownerDb } from '../../src/db/admin';
import { createBackup, pruneBackups, restoreBackup, sha256, verifyBackup } from '../../src/db/backup';
import { closePools } from '../../src/db/pools';
import { bookTestAdministration } from '../../src/db/seed';
import { UnsafeDatabaseRoleError, assertSafeAppRole } from '../../src/db/tenant';
import { resetEnvForTests } from '../../src/env';
import { LocalStorage, type Storage, getStorage, storageKey } from '../../src/lib/storage';
import { type Ctx } from '../../src/services/context';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { listLedgerImports } from '../../src/services/ledger-import';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { reopenPeriod } from '../../src/services/reopen';
import { getBalanceSheet, getPeriodStatus, getVatReport, listOpenItems } from '../../src/services/reports';
import { getSalesInvoice } from '../../src/services/sales-invoices';
import { asOwner, createTenant, ownerUrl } from '../helpers/db';
import { startWith, typedInvoice } from '../helpers/opening-balance';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// PLAN.md fase 7: a backup restored into an empty database gives the same VAT report, the same
// balance sheet and the same documents (by sha256).

/** pg_dump must match the server (18); on a host with older tools, run them from the postgres:18 image. */
function ensurePgTools(): void {
  if (process.env.PG_TOOLS_DOCKER || process.env.PG_BIN_DIR) return;
  try {
    const major = Number(/(\d+)/.exec(execFileSync('pg_dump', ['--version']).toString())?.[1]);
    if (major >= 18) return;
  } catch {
    // no local pg_dump
  }
  process.env.PG_TOOLS_DOCKER = 'postgres:18';
}

const RESTORE_DATABASE = `${TEST_DATABASE}_restore`;

function restoreUrls() {
  const urls = testRoleUrls();
  const withDb = (u: string) => {
    const url = new URL(u);
    url.pathname = `/${RESTORE_DATABASE}`;
    return url.toString();
  };
  return { ...urls, ownerUrl: withDb(urls.ownerUrl), appUrl: withDb(urls.appUrl), authUrl: withDb(urls.authUrl), backupUrl: withDb(urls.backupUrl) };
}

async function pointAppAt(urls: { appUrl: string; authUrl: string }): Promise<void> {
  await closePools();
  process.env.DATABASE_APP_URL = urls.appUrl;
  process.env.DATABASE_AUTH_URL = urls.authUrl;
  resetEnvForTests();
}

async function reports(ctx: Ctx) {
  return {
    vat: await getVatReport(ctx, { year: 2026 }),
    balance: await getBalanceSheet(ctx, { date: '2026-12-31' }),
  };
}

describe('backup and restore', () => {
  let work: string;
  const original = testRoleUrls();

  beforeAll(async () => {
    ensurePgTools();
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-backup-'));
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
  });

  afterAll(async () => {
    await pointAppAt(original);
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
    await rm(work, { recursive: true, force: true });
  });

  it('restores into an empty database with identical VAT report, balance sheet and documents', async () => {
    const { ctx, administrationId } = await createTenant('Backup BV');
    const { db, close } = ownerDb(ownerUrl());
    try {
      await db.transaction((tx) => bookTestAdministration(tx, administrationId));
    } finally {
      await close();
    }
    const bytes = new Uint8Array(randomBytes(4096));
    const hash = sha256(bytes);
    const key = storageKey(administrationId, 'export', hash, 'zip');
    await getStorage().put(key, bytes, 'application/zip');
    await asOwner(
      `insert into documents (administration_id, storage_key, original_filename, mime_type, size_bytes, sha256, kind, uploaded_via)
       values ($1, $2, 'export.zip', 'application/zip', $3, $4, 'export', 'system')`,
      [administrationId, key, bytes.byteLength, hash],
    );

    const before = await reports(ctx);
    // The comparison only means something when there is something to compare.
    expect(before.vat.due5aCents).not.toBe(0);
    expect(before.balance.assets.length).toBeGreaterThan(0);

    const backup = await createBackup({ backupUrl: original.backupUrl, storage: getStorage(), dir: path.join(work, 'backups') });
    expect(backup.manifest.documents).toContainEqual({ key, sha256: hash, bytes: bytes.byteLength, mimeType: 'application/zip' });
    await verifyBackup(backup.path);

    const restoredStorage = new LocalStorage(path.join(work, 'restored-storage'));
    const urls = restoreUrls();
    await restoreBackup({ from: backup.path, urls, storage: restoredStorage });

    await pointAppAt(urls);
    await expect(assertSafeAppRole()).resolves.toBeUndefined();
    const after = await reports(ctx);
    expect(after).toEqual(before);

    for (const d of backup.manifest.documents) {
      expect(sha256(await restoredStorage.get(d.key))).toBe(d.sha256);
    }
    await pointAppAt(original);
  });

  it('refuses to restore into a database that is not empty', async () => {
    const backups = path.join(work, 'backups');
    const [name] = (await readdir(backups)).filter((n) => n.startsWith('daelder-'));
    await expect(
      restoreBackup({ from: path.join(backups, name!), urls: restoreUrls(), storage: new LocalStorage(path.join(work, 'again')) }),
    ).rejects.toThrow(/not empty/);
  });

  it('refuses a backup whose dump was changed', async () => {
    const backups = path.join(work, 'backups');
    const [name] = (await readdir(backups)).filter((n) => n.startsWith('daelder-'));
    const copy = path.join(work, 'tampered');
    await mkdir(copy);
    execFileSync('cp', ['-R', path.join(backups, name!) + '/.', copy]);
    const dump = await readFile(path.join(copy, 'database.dump'));
    const last = dump.length - 1;
    dump.writeUInt8(dump.readUInt8(last) ^ 0xff, last);
    await writeFile(path.join(copy, 'database.dump'), dump);
    await expect(verifyBackup(copy)).rejects.toThrow(/does not match/);
  });

  it('a restore that stops halfway leaves the database empty and can be run again', async () => {
    const backups = path.join(work, 'backups');
    const [name] = (await readdir(backups)).filter((n) => n.startsWith('daelder-'));
    const from = path.join(backups, name!);
    const urls = restoreUrls();
    await pointAppAt(original);
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
    const storage = new LocalStorage(path.join(work, 'halfway'));
    const full: Storage = { get: (key) => storage.get(key), put: () => Promise.reject(new Error('disk full')) };
    await expect(restoreBackup({ from, urls, storage: full })).rejects.toThrow('disk full');
    const manifest = await restoreBackup({ from, urls, storage });
    for (const d of manifest.documents) expect(sha256(await storage.get(d.key))).toBe(d.sha256);
  });

  it('a missing or damaged document is reported and does not stop the backup', async () => {
    const { administrationId } = await createTenant('Backup zonder bon');
    const add = async (name: string) => {
      const bytes = new Uint8Array(randomBytes(64));
      const key = storageKey(administrationId, 'export', sha256(bytes), 'zip');
      await getStorage().put(key, bytes, 'application/zip');
      await asOwner(
        `insert into documents (administration_id, storage_key, original_filename, mime_type, size_bytes, sha256, kind, uploaded_via)
         values ($1, $2, $3, 'application/zip', 64, $4, 'export', 'system')`,
        [administrationId, key, name, sha256(bytes)],
      );
      return key;
    };
    const [good, lost, damaged] = [await add('goed.zip'), await add('weg.zip'), await add('kapot.zip')];
    const real = getStorage();
    const storage: Storage = {
      put: (...a) => real.put(...a),
      get: (key) => (key === lost ? Promise.reject(new Error('no such file')) : key === damaged ? Promise.resolve(new Uint8Array([1])) : real.get(key)),
    };
    const { path: from, manifest } = await createBackup({ backupUrl: original.backupUrl, storage, dir: path.join(work, 'missing') });
    // Only of this administration: other test files delete theirs, with the files, while this backup runs.
    const missing = manifest.missing?.filter((m) => m.key.includes(administrationId));
    expect(missing?.map((m) => m.filename).sort()).toEqual(['kapot.zip', 'weg.zip']);
    expect(manifest.documents.map((d) => d.key)).toContain(good);
    expect(manifest.documents.map((d) => d.key)).not.toContain(damaged);
    await expect(verifyBackup(from)).resolves.toEqual(manifest);
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
    await expect(restoreBackup({ from, urls: restoreUrls(), storage: new LocalStorage(path.join(work, 'missing-storage')) })).resolves.toEqual(manifest);
  });

  it('keeps the newest backup with every document, also when newer ones miss a document', async () => {
    const dir = path.join(work, 'prune-missing');
    for (const [day, missing] of [['01', []], ['02', []], ['03', [{}]], ['04', [{}]]] as const) {
      const folder = path.join(dir, `daelder-2026-01-${day}T00-00-00Z`);
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ missing }));
    }
    expect(await pruneBackups(dir, 1)).toEqual(['daelder-2026-01-01T00-00-00Z', 'daelder-2026-01-03T00-00-00Z']);
  });

  it('keeps only the newest backups', async () => {
    const dir = path.join(work, 'prune');
    // The app was called Frugalbird first: the date decides, not the prefix.
    for (const n of ['frugalbird-2026-01-01T00-00-00Z', 'frugalbird-2026-01-02T00-00-00Z', 'daelder-2026-01-03T00-00-00Z', 'unrelated']) {
      await mkdir(path.join(dir, n), { recursive: true });
    }
    expect(await pruneBackups(dir, 2)).toEqual(['frugalbird-2026-01-01T00-00-00Z']);
    expect((await readdir(dir)).sort()).toEqual(['daelder-2026-01-03T00-00-00Z', 'frugalbird-2026-01-02T00-00-00Z', 'unrelated']);
  });
});

describe('a reopened period survives a restore', () => {
  const original = testRoleUrls();
  let work: string;
  beforeAll(async () => {
    ensurePgTools();
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-backup-reopened-'));
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
  });
  afterAll(async () => {
    await pointAppAt(original);
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
    await rm(work, { recursive: true, force: true });
  });

  it('keeps the released lock, the history and the reports, and can be reopened once more', async () => {
    const { ctx, administrationId, userId } = await createTenant('Heropend BV');
    const account = async (code: string) => (await asOwner<{ id: string }>('select id from ledger_accounts where administration_id = $1 and code = $2', [administrationId, code])).rows[0]!.id;
    const d = await createManualEntryDraft(ctx, { date: '2024-02-01', description: 'Omzet', lines: [{ ledgerAccountId: await account('0510'), amountCents: 5000 }, { ledgerAccountId: await account('8000'), amountCents: -5000 }] });
    await postManualEntry(ctx, { id: d.id });
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(ctx, { year: 2024, quarter });
    await closeFiscalYear(ctx, { year: 2024 });
    const reopen = async (url: string) => {
      const { db, close } = ownerDb(url);
      try {
        await reopenPeriod(db, { administrationId, email: `${userId}@example.test`, reason: 'Test', target: { kind: 'year', year: 2024 } }, { confirm: true });
      } finally {
        await close();
      }
    };
    await reopen(ownerUrl());
    await closeFiscalYear(ctx, { year: 2024 });
    const view = async () => ({ status: await getPeriodStatus(ctx, { year: 2024 }), balance: await getBalanceSheet(ctx, { date: '2024-12-31' }) });
    const before = await view();
    expect(before.status).toMatchObject({ yearClosed: {}, reopenings: [{ kind: 'year' }] });

    const backup = await createBackup({ backupUrl: original.backupUrl, storage: getStorage(), dir: work });
    const urls = restoreUrls();
    await restoreBackup({ from: backup.path, urls, storage: new LocalStorage(path.join(work, 'storage')) });
    await pointAppAt(urls);
    expect(await view()).toEqual(before);
    await reopen(urls.ownerUrl);
    const after = await getPeriodStatus(ctx, { year: 2024 });
    expect(after.yearClosed).toBeNull();
    expect(after.reopenings).toHaveLength(2);
  });
});

describe('a bookkeeping that began with an opening balance survives a restore', () => {
  const original = testRoleUrls();
  let work: string;
  beforeAll(async () => {
    ensurePgTools();
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-backup-opening-'));
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
  });
  afterAll(async () => {
    await pointAppAt(original);
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
    await rm(work, { recursive: true, force: true });
  });

  it('keeps the balances and the open invoices, and is still fixed', async () => {
    const { ctx } = await createTenant('Beginbalans BV');
    await startWith(ctx, 2025, { '1000': 50000, '1100': 36000, '1600': -12100, '0500': -73900 }, { sales: [typedInvoice('V-1', 36000)], purchases: [typedInvoice('I-1', 12100, { contactName: 'Leverancier' })] });
    const view = async () => ({ balance: await getBalanceSheet(ctx, { date: '2025-01-01' }), open: await listOpenItems(ctx, { date: '2025-01-01' }), imports: (await listLedgerImports(ctx)).items, vat: await getVatReport(ctx, { year: 2025 }) });
    const before = await view();
    expect(before.open.items).toHaveLength(2);

    const backup = await createBackup({ backupUrl: original.backupUrl, storage: getStorage(), dir: work });
    await restoreBackup({ from: backup.path, urls: restoreUrls(), storage: new LocalStorage(path.join(work, 'storage')) });
    await pointAppAt(restoreUrls());
    expect(await view()).toEqual(before);

    await expect(startWith(ctx, 2025, { '1000': 100, '0500': -100 })).rejects.toThrow();
    const invoice = before.open.items.find((i) => i.kind === 'sales_invoice')!;
    expect(await getSalesInvoice(ctx, invoice.documentId!)).toMatchObject({ number: 'V-1', openCents: 36000, isImported: true });
  });
});

describe('start check', () => {
  it('refuses the backup role: BYPASSRLS without owning tables', async () => {
    const pool = new pg.Pool({ connectionString: testRoleUrls().backupUrl, max: 1 });
    try {
      await expect(assertSafeAppRole(pool)).rejects.toThrow(UnsafeDatabaseRoleError);
    } finally {
      await pool.end();
    }
  });
});
