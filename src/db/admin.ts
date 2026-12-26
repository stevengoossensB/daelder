import { drizzle } from 'drizzle-orm/node-postgres';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import * as schema from './schema/public';

/**
 * Database administration: bootstrap (superuser), migrations and seed (owner role).
 * Never imported by the application runtime.
 */

export interface RoleUrls {
  superuserUrl: string;
  ownerUrl: string;
  appUrl: string;
  authUrl: string;
  backupUrl: string;
}

function credentials(url: string) {
  const u = new URL(url);
  return { user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.slice(1) };
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Creates the four roles and the database. Idempotent. Roles are cluster-wide. */
export async function bootstrapDatabase(urls: RoleUrls): Promise<void> {
  const su = new pg.Client({ connectionString: urls.superuserUrl });
  await su.connect();
  try {
    // Two at the same time would change the same role; the lock goes with the connection.
    await su.query(`select pg_advisory_lock(hashtext('daelder bootstrap'))`);
    const roles: [string, string, string][] = [
      [urls.ownerUrl, 'owner', 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS'],
      [urls.appUrl, 'app', 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'],
      [urls.authUrl, 'auth', 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'],
      [urls.backupUrl, 'backup', 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS'],
    ];
    for (const [url, , attrs] of roles) {
      const { user, password } = credentials(url);
      const exists = await su.query('select 1 from pg_roles where rolname = $1', [user]);
      const verb = exists.rowCount ? 'ALTER' : 'CREATE';
      await su.query(`${verb} ROLE ${ident(user)} WITH ${attrs} PASSWORD ${literal(password)}`);
    }
    const { database, user: owner } = credentials(urls.ownerUrl);
    const db = await su.query('select 1 from pg_database where datname = $1', [database]);
    if (!db.rowCount) await su.query(`CREATE DATABASE ${ident(database)} OWNER ${ident(owner)}`);
    for (const url of [urls.appUrl, urls.authUrl, urls.backupUrl]) {
      await su.query(`GRANT CONNECT ON DATABASE ${ident(database)} TO ${ident(credentials(url).user)}`);
    }
  } finally {
    await su.end();
  }
}

export async function dropDatabase(superuserUrl: string, database: string): Promise<void> {
  const su = new pg.Client({ connectionString: superuserUrl });
  await su.connect();
  try {
    await su.query(`DROP DATABASE IF EXISTS ${ident(database)} WITH (FORCE)`);
  } finally {
    await su.end();
  }
}

const MIGRATIONS_FOLDER = path.resolve(import.meta.dirname, 'migrations');

/**
 * The Belgian migrations have their own folder and table, so that a new migration of Daelder itself never gets the
 * number or the place of a Belgian one (docs/beslissingen-belgie.md BE23). They run after those of Daelder itself.
 */
const BELGIAN_FOLDER = path.resolve(import.meta.dirname, 'migrations-belgium');
/** Another folder (the tests) stands on its own. */
const belgianFolder = (migrationsFolder: string) => (migrationsFolder === MIGRATIONS_FOLDER ? BELGIAN_FOLDER : null);

/** The Belgian migrations that some databases ran as number 0015 and 0016 of the main series, by hash. */
const FORMER_BELGIAN = new Map([
  ['ce0885cfc9d13098248252ba6f954930cee99d56736d7b0ab3ead58ffbee6d5b', '0015_belgium'],
  ['a1183e44554fd92f1e50dd0fa9737300f60a1ba3015dcdbcda0f30739793387d', '0016_belgian_bank_files'],
  // The same files with the line endings of a Windows checkout, for an image that was built there.
  ['2165981a5d939b6d2e8d65c1e1f3a52e885086fbf8020a815232fd4e0c92ebd7', '0015_belgium'],
  ['2c9a5b5017f504727ee06dab50ceae1cd5337436b703bb88a7a099a2dc7fcc31', '0016_belgian_bank_files'],
]);

/** Runs a file of the Belgian folder that is not a migration of its own: it goes with every update that needs it. */
async function runFile(client: pg.Client, folder: string, name: string): Promise<void> {
  for (const statement of (await readFile(path.join(folder, name), 'utf8')).split('--> statement-breakpoint')) await client.query(statement);
}

/** Whether there are administrations with a legal form and VAT period; a database from before 0016 has none to park. */
async function hasLegalForms(client: pg.Client): Promise<boolean> {
  const r = await client.query(`select 1 from information_schema.columns where table_schema = 'public' and table_name = 'administrations' and column_name in ('legal_form', 'vat_period')`);
  return r.rowCount === 2;
}

type MigrationsTable = '__drizzle_migrations' | '__belgium_migrations';

async function runSeries(client: pg.Client, table: MigrationsTable, folder: string): Promise<void> {
  await client.query(`create table if not exists drizzle.${table} (id serial primary key, hash text not null, created_at bigint)`);
  const last = await client.query<{ at: string | null }>(`select max(created_at)::text as at from drizzle.${table}`);
  for (const m of readMigrationFiles({ migrationsFolder: folder })) {
    if (m.folderMillis <= Number(last.rows[0]?.at ?? 0)) continue;
    for (const statement of m.sql) await client.query(statement);
    await client.query(`insert into drizzle.${table} (hash, created_at) values ($1, $2)`, [m.hash, m.folderMillis]);
  }
}

/** Runs what is pending, all in one transaction: when one migration fails, the database stays as it was. */
export async function runMigrations(ownerUrl: string, migrationsFolder = MIGRATIONS_FOLDER): Promise<void> {
  const pending = (await pendingMigrations(ownerUrl, migrationsFolder)) !== null;
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('create schema if not exists drizzle');
    const belgium = belgianFolder(migrationsFolder);
    if (belgium && (await client.query(`select 1 where to_regclass('drizzle.__drizzle_migrations') is not null`)).rowCount) {
      const former = await client.query('delete from drizzle.__drizzle_migrations where hash = any($1)', [[...FORMER_BELGIAN.keys()]]);
      if (former.rowCount) await runFile(client, belgium, 'before.sql');
    }
    // The checks of one series do not know every value of the other (BE46).
    const park = belgium !== null && pending && (await hasLegalForms(client));
    if (park) await runFile(client, belgium, 'park.sql');
    await runSeries(client, '__drizzle_migrations', migrationsFolder);
    if (belgium) await runSeries(client, '__belgium_migrations', belgium);
    if (park) await runFile(client, belgium, 'restore.sql');
    await client.query('commit');
  } finally {
    // Without a commit this rolls everything back.
    await client.end();
  }
}

/**
 * The last migration that ran and the newest one there is, or null when there is nothing to do: the
 * database is empty or up to date. Uses the same rule as drizzle: what is newer than the last one that ran.
 */
export async function pendingMigrations(ownerUrl: string, migrationsFolder = MIGRATIONS_FOLDER): Promise<{ from: string; to: string } | null> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  const state = async (table: MigrationsTable, folder: string) => {
    const journal = JSON.parse(await readFile(path.join(folder, 'meta', '_journal.json'), 'utf8')) as { entries: { when: number; tag: string }[] };
    const newest = journal.entries.at(-1);
    const exists = await client.query<{ ok: boolean }>(`select to_regclass('drizzle.${table}') is not null as ok`);
    const rows = exists.rows[0]?.ok ? (await client.query<{ hash: string; at: string }>(`select hash, created_at::text as at from drizzle.${table} order by created_at`)).rows : [];
    const former = rows.filter((r) => FORMER_BELGIAN.has(r.hash)).at(-1);
    const at = rows.findLast((r) => !FORMER_BELGIAN.has(r.hash))?.at;
    const tag = former ? FORMER_BELGIAN.get(former.hash)! : at ? (journal.entries.find((e) => e.when === Number(at))?.tag ?? at) : null;
    return { tag, newest: newest?.tag, pending: !!newest && newest.when > Number(at ?? 0) };
  };
  try {
    const main = await state('__drizzle_migrations', migrationsFolder);
    if (!main.tag) return null;
    const folder = belgianFolder(migrationsFolder);
    const belgium = folder ? await state('__belgium_migrations', folder) : null;
    if (!main.pending && !belgium?.pending) return null;
    return { from: main.pending ? main.tag : (belgium?.tag ?? main.tag), to: (belgium?.pending ? belgium.newest : main.newest)! };
  } finally {
    await client.end();
  }
}

export function ownerDb(ownerUrl: string) {
  const pool = new pg.Pool({ connectionString: ownerUrl, max: 2 });
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
