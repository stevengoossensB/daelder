import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { APPEND_ONLY_TABLES, APP_PRIVILEGES } from '../../src/db/app-privileges';
import { RECORD_HISTORY } from '../../src/db/record-history';
import { UnsafeDatabaseRoleError, assertSafeAppRole } from '../../src/db/tenant';
import { appClient, asOwner, ownerUrl } from '../helpers/db';

// PLAN.md 4.3: a new table without administration_id, RLS or policy fails the suite.

const BETTER_AUTH_TABLES = [
  'accounts', 'jwks', 'oauth_access_tokens', 'oauth_client_assertions', 'oauth_client_resources', 'oauth_clients',
  'oauth_consents', 'oauth_refresh_tokens', 'oauth_resources', 'passkeys', 'sessions', 'two_factors', 'users', 'verifications',
];

describe('catalog', () => {
  it('every public table has administration_id (administrations: id), forced RLS and a policy', async () => {
    const r = await asOwner<{ table: string; has_adm: boolean; rls: boolean; forced: boolean; policies: number }>(`
      select c.relname as table,
             exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'administration_id' and not a.attisdropped) as has_adm,
             c.relrowsecurity as rls, c.relforcerowsecurity as forced,
             (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p')
       order by 1`);
    expect(r.rows.length).toBeGreaterThan(5);
    const problems = r.rows.filter((t) => !(t.has_adm || t.table === 'administrations') || !t.rls || !t.forced || t.policies === 0);
    expect(problems).toEqual([]);
  });

  it('every foreign key to a tenant table includes administration_id', async () => {
    const r = await asOwner<{ name: string; cols: string[] }>(`
      select con.conname as name,
             array(select a.attname from unnest(con.conkey) k join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k) as cols
        from pg_constraint con
        join pg_class target on target.oid = con.confrelid
        join pg_namespace tn on tn.oid = target.relnamespace
       where con.contype = 'f' and tn.nspname = 'public' and target.relname <> 'administrations'`);
    expect(r.rows.length).toBeGreaterThan(3);
    expect(r.rows.filter((fk) => !fk.cols.includes('administration_id'))).toEqual([]);
  });

  it('every tenant table has UNIQUE (administration_id, id) when it has an id', async () => {
    const r = await asOwner<{ table: string }>(`
      select c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'administrations'
         and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'id')
         and not exists (
           select 1 from pg_constraint u where u.conrelid = c.oid and u.contype = 'u'
              and array(select a.attname::text from unnest(u.conkey) k join pg_attribute a on a.attrelid = u.conrelid and a.attnum = k order by 1) = array['administration_id', 'id'])`);
    expect(r.rows).toEqual([]);
  });

  it('schema auth contains only the tables Better Auth generated', async () => {
    const r = await asOwner<{ table: string }>(`select c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'auth' and c.relkind in ('r', 'p') order by 1`);
    expect(r.rows.map((x) => x.table)).toEqual(BETTER_AUTH_TABLES);
  });

  it('the app role may only SELECT auth.users in schema auth', async () => {
    const r = await asOwner<{ table: string; privilege: string }>(`
      select c.relname as table, p.privilege_type as privilege
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) p
        join pg_roles r on r.oid = p.grantee
       where n.nspname = 'auth' and r.rolname = 'frugalbird_app'`);
    expect(r.rows).toEqual([{ table: 'users', privilege: 'SELECT' }]);
  });

  it('every policy filters on the active administration or user', async () => {
    const r = await asOwner<{ table: string; policy: string; qual: string | null; check: string | null }>(`
      select tablename as table, policyname as policy, qual, with_check as check from pg_policies where schemaname = 'public'`);
    for (const p of r.rows) {
      const exprs = [p.qual, p.check].filter((x): x is string => x !== null);
      expect(exprs.length, p.policy).toBeGreaterThan(0);
      for (const e of exprs) expect(e, `${p.table}.${p.policy}`).toMatch(/app\.current_(administration|user)_id\(\)/);
      // No escape hatch such as "... OR true".
      for (const e of exprs) expect(e, `${p.table}.${p.policy}`).not.toMatch(/\btrue\b/i);
    }
  });

  it('the app role has exactly the planned privileges on public (PLAN.md 4.1, 4.2)', async () => {
    const r = await asOwner<{ table: string; privileges: string[] }>(`
      select c.relname as table, array_agg(p.privilege_type::text order by p.privilege_type) as privileges
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join lateral aclexplode(c.relacl) p join pg_roles r on r.oid = p.grantee
       where n.nspname = 'public' and r.rolname = 'frugalbird_app' and c.relkind = 'r'
       group by c.relname order by 1`);
    const actual = Object.fromEntries(r.rows.map((x) => [x.table, x.privileges]));
    const expected = Object.fromEntries(Object.entries(APP_PRIVILEGES).map(([t, p]) => [t, [...p].sort()]));
    expect(actual).toEqual(expected);
  });

  it('the privileges spec covers every table in public and keeps the append-only tables append-only', async () => {
    const r = await asOwner<{ table: string }>(`select c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`);
    expect(Object.keys(APP_PRIVILEGES).sort()).toEqual(r.rows.map((x) => x.table));
    for (const t of APPEND_ONLY_TABLES) expect([...(APP_PRIVILEGES[t] ?? [])].sort(), t).toEqual(['INSERT', 'SELECT']);
  });

  it('keeps the earlier values of exactly the planned tables and columns (B237)', async () => {
    const tables = await asOwner<{ table: string; triggers: string[]; columns: string[] }>(`
      select c.relname as table,
             array(select pg_get_triggerdef(t.oid) || ' ' || t.tgenabled::text from pg_trigger t join pg_proc p on p.oid = t.tgfoid where t.tgrelid = c.oid and p.proname = 'record_change') as triggers,
             array(select a.attname::text from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns
        from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`);
    const planned = Object.entries(RECORD_HISTORY).sort(([a], [b]) => (a < b ? -1 : 1));
    expect(tables.rows.map((t) => [t.table, t.triggers])).toEqual(
      planned.map(([table, h]) => {
        if ('none' in h) return [table, []];
        const args = [h.key.join(','), ...h.leftOut].map((a) => `'${a}'`).join(', ');
        return [table, [`CREATE TRIGGER record_change AFTER DELETE OR UPDATE ON public.${table} FOR EACH ROW EXECUTE FUNCTION app.record_change(${args}) O`]];
      }),
    );
    for (const { table, columns } of tables.rows) {
      const h = RECORD_HISTORY[table]!;
      if ('none' in h) expect(h.none.length, table).toBeGreaterThan(10);
      else expect(columns, table).toEqual(expect.arrayContaining([...h.key, ...h.leftOut]));
    }
  });

  it('the app role has no UPDATE or DELETE on the journal and audit log', async () => {
    const r = await asOwner<{ table: string; privilege: string }>(`
      select c.relname as table, p.privilege_type as privilege
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join lateral aclexplode(c.relacl) p join pg_roles r on r.oid = p.grantee
       where n.nspname = 'public' and r.rolname = 'frugalbird_app'
         and c.relname in ('journal_entries', 'journal_lines', 'audit_log', 'period_locks')
       order by 1, 2`);
    expect(new Set(r.rows.map((x) => x.privilege))).toEqual(new Set(['INSERT', 'SELECT']));
  });
});

describe('app role', () => {
  it('has no BYPASSRLS, is no superuser and owns nothing', async () => {
    const c = await appClient();
    try {
      const r = await c.query<{ rolsuper: boolean; rolbypassrls: boolean; owned: number }>(`
        select rolsuper, rolbypassrls, (select count(*)::int from pg_class where relowner = r.oid) as owned
          from pg_roles r where rolname = current_user`);
      expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, owned: 0 });
    } finally {
      await c.end();
    }
  });

  it('the start check passes for the app role', async () => {
    await expect(assertSafeAppRole()).resolves.toBeUndefined();
  });

  it('the start check refuses a role with BYPASSRLS that owns tables', async () => {
    const pool = new pg.Pool({ connectionString: ownerUrl(), max: 1 });
    try {
      await expect(assertSafeAppRole(pool)).rejects.toThrow(UnsafeDatabaseRoleError);
    } finally {
      await pool.end();
    }
  });

  it('a query without context sees zero rows', async () => {
    const c = await appClient();
    try {
      for (const table of ['administrations', 'memberships', 'ledger_accounts', 'vat_codes', 'journal_entries', 'journal_lines', 'audit_log', 'period_locks', 'idempotency_keys', 'number_sequences']) {
        const r = await c.query<{ n: number }>(`select count(*)::int as n from ${table}`);
        expect(r.rows[0]?.n, table).toBe(0);
      }
    } finally {
      await c.end();
    }
  });
});

describe('membership lookup functions', () => {
  it('the app role cannot probe memberships of other users', async () => {
    const c = await appClient();
    try {
      await expect(c.query(`select app.user_has_membership('someone', '01900000-0000-7000-8000-000000000001')`)).rejects.toThrow(/permission denied/);
    } finally {
      await c.end();
    }
  });
});
