import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { dropDatabase, runMigrations } from '../../src/db/admin';
import { restoreBackup } from '../../src/db/backup';
import { LocalStorage } from '../../src/lib/storage';
import { storePassword } from '../../src/lib/ways-in';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// PLAN.md fase 18: 0026 on an installation of 0.5.0. That its passkey still signs in is in releases.test.ts.

const RELEASE = path.resolve(import.meta.dirname, '../fixtures/releases/0.5.0');
const urls = inDatabase(testRoleUrls(), `${TEST_DATABASE}_sign_in`);
let db: pg.Client;
let work: string;

beforeAll(async () => {
  ensurePgTools();
  work = await mkdtemp(path.join(os.tmpdir(), 'daelder-sign-in-'));
  await dropDatabase(urls.superuserUrl, `${TEST_DATABASE}_sign_in`);
  await restoreBackup({ from: path.join(RELEASE, 'backup'), urls, storage: new LocalStorage(path.join(work, 'storage')) });
  db = new pg.Client({ connectionString: urls.ownerUrl });
  await db.connect();
}, 120_000);
afterAll(async () => {
  await db?.end();
  await dropDatabase(urls.superuserUrl, `${TEST_DATABASE}_sign_in`);
  await rm(work, { recursive: true, force: true });
});

it('writes addresses in lower case, except one that is there twice, and changes nothing else', async () => {
  const fixture = JSON.parse(await readFile(path.join(RELEASE, 'fixture.json'), 'utf8')) as { migration: string };
  expect(fixture.migration < '0026').toBe(true);
  const add = (id: string, email: string) => db.query(`insert into auth.users (id, name, email, email_verified, created_at, updated_at) values ($1, 'x', $2, true, now(), now())`, [id, email]);
  await add('groot', 'Groot@Example.test');
  await add('dubbel-1', 'Dubbel@example.test');
  await add('dubbel-2', 'dubbel@example.test');
  const kept = async () => (await db.query(`select (select jsonb_agg(p order by id) from auth.passkeys p) as passkeys, (select jsonb_agg(m order by user_id) from memberships m) as members, (select jsonb_agg(to_jsonb(i) - 'mailed' order by id) from invitations i) as invitations`)).rows[0];
  const before = await kept();
  await runMigrations(urls.ownerUrl);
  expect(await kept()).toEqual(before);
  const users = await db.query(`select id, email, two_factor_enabled as code from auth.users where id in ('groot', 'dubbel-1', 'dubbel-2') order by id`);
  expect(users.rows).toEqual([
    { id: 'dubbel-1', email: 'Dubbel@example.test', code: false },
    { id: 'dubbel-2', email: 'dubbel@example.test', code: false },
    { id: 'groot', email: 'groot@example.test', code: false },
  ]);
  // Better Auth would find the other one with this address, so this account gets no password (B189).
  expect(await storePassword(db, 'dubbel-1', 'x')).toBe(false);
  expect((await db.query('select 1 from auth.accounts')).rowCount).toBe(0);
  expect(await storePassword(db, 'dubbel-2', 'x')).toBe(true);
}, 60_000);
