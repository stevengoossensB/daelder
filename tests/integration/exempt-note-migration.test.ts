import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { dropDatabase, runMigrations } from '../../src/db/admin';
import { restoreBackup } from '../../src/db/backup';
import { LocalStorage } from '../../src/lib/storage';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// B235: 0038 gives VVRIJ its text where it has none. The installation is of 0.6.3, the last release before it.

const RELEASE = path.resolve(import.meta.dirname, '../fixtures/releases/0.6.3');
const DATABASE = `${TEST_DATABASE}_exempt`;
const urls = inDatabase(testRoleUrls(), DATABASE);
let db: pg.Client;
let work: string;

beforeAll(async () => {
  ensurePgTools();
  work = await mkdtemp(path.join(os.tmpdir(), 'daelder-exempt-'));
  await dropDatabase(urls.superuserUrl, DATABASE);
  await restoreBackup({ from: path.join(RELEASE, 'backup'), urls, storage: new LocalStorage(path.join(work, 'storage')) });
  db = new pg.Client({ connectionString: urls.ownerUrl });
  await db.connect();
}, 120_000);
afterAll(async () => {
  await db?.end();
  await dropDatabase(urls.superuserUrl, DATABASE);
  await rm(work, { recursive: true, force: true });
});

it('fills an empty text of VVRIJ, and leaves an own text and every other code alone', async () => {
  const add = async (name: string, note: string | null) => {
    const { rows } = await db.query<{ id: string }>('insert into administrations (name) values ($1) returning id', [name]);
    for (const [code, text] of [['VVRIJ', note], ['VGEEN', null]]) {
      await db.query(`insert into vat_codes (administration_id, code, name, direction, rate_bps, mechanism, invoice_note) values ($1, $2, 'x', 'sales', 0, 'none', $3)`, [rows[0]!.id, code, text]);
    }
  };
  await add('none', null);
  await add('blank', ' ');
  await add('own', 'Vrijgesteld onderwijs');
  const others = `select id, invoice_note from vat_codes where code <> 'VVRIJ' order by id`;
  const before = (await db.query(others)).rows;

  await runMigrations(urls.ownerUrl);
  const { rows } = await db.query<{ name: string; note: string }>(`select a.name, c.invoice_note as note from vat_codes c join administrations a on a.id = c.administration_id where c.code = 'VVRIJ' and a.name in ('none', 'blank', 'own') order by a.name`);
  expect(rows).toEqual([
    { name: 'blank', note: 'Vrijgesteld van btw' },
    { name: 'none', note: 'Vrijgesteld van btw' },
    { name: 'own', note: 'Vrijgesteld onderwijs' },
  ]);
  expect((await db.query(`select 1 from vat_codes where code = 'VVRIJ' and invoice_note is null`)).rowCount).toBe(0);
  expect((await db.query(others)).rows).toEqual(before);
}, 60_000);
