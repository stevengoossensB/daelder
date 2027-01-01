import '../helpers/storage';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_PRIVILEGES } from '../../src/db/app-privileges';
import { closePools } from '../../src/db/pools';
import { hashInvitationToken, resolveInvitation } from '../../src/lib/invitations';
import { getAdministration, needsOnboarding, updateAdministration } from '../../src/services/administration';
import { listAuditLog } from '../../src/services/audit-log';
import { createContact, listContacts } from '../../src/services/contacts';
import { readDocument } from '../../src/services/documents';
import { requestExport } from '../../src/services/export';
import { postJournalEntry } from '../../src/services/journal';
import { acceptInvitation, changeMemberRole, getMyRights, inviteMember, listMembers, removeMember, revokeInvitation } from '../../src/services/members';
import { type Action, PERMISSIONS, READ_ONLY_ACTIONS, READ_ONLY_REFUSAL, ROLES, can, canNow } from '../../src/services/permissions';
import { extractPurchaseDocument, uploadPurchaseDocument } from '../../src/services/purchases';
import { getBalanceSheet, searchJournalEntries } from '../../src/services/reports';
import { mutate } from '../../src/services/run';
import { getSalesInvoicePdf } from '../../src/services/sales-invoices';
import { accountId, appClient, asOwner, createTenant, createUser, inAppTransaction, ownerUrl, forgetInvoicePdfs } from '../helpers/db';
import { addPerson, createSession, roleOf, tenantWithRoles, tokenOf } from '../helpers/members';
import { extractorAnswers, answer, pdfBytes } from '../helpers/purchases';
import { switchReadOnly } from '../helpers/read-only';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';
import { readZip } from '../helpers/zip';

// SPEC.md point 14, PLAN.md phase 16: nothing changes in a read-only administration, whoever asks and however.

const REFUSED = { code: 'forbidden', message: READ_ONLY_REFUSAL };
/** Tables without the trigger, on purpose: the state itself and what is left of a deletion (the app may not write them), what an export also writes, and the history of master data, which taking away access also writes. */
const WITHOUT_TRIGGER = ['audit_log', 'deleted_administrations', 'idempotency_keys', 'read_only_administrations', 'record_changes'];

let T: Awaited<ReturnType<typeof tenantWithRoles>>;
let invoiceId: string;
let since: Date;

beforeAll(async () => {
  T = await tenantWithRoles('Stilgezet BV');
  const { ctx } = T.people.owner;
  await completeSeller(ctx);
  invoiceId = (await finalInvoice(ctx, (await dutchCustomer(ctx)).id)).id;
  extractorAnswers(answer());
  // Never opened, so the first one to open it in the read-only administration keeps it.
  await forgetInvoicePdfs(T.administrationId);
  since = (await switchReadOnly(T.administrationId, true)).since!;
});
afterAll(() => closePools());

const context = () => ({ userId: T.people.owner.userId, administrationId: T.administrationId });
const contact = () => ({ companyName: `Klant ${randomUUID().slice(0, 8)}` });

describe('the catalog', () => {
  it('has the trigger on every table in public, except the ones named here', async () => {
    const r = await asOwner<{ table: string; def: string | null; enabled: string | null }>(`
      select c.relname as table, pg_get_triggerdef(t.oid) as def, t.tgenabled as enabled
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        left join pg_trigger t on t.tgrelid = c.oid and t.tgname = 'a_read_only'
       where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`);
    expect(r.rows.filter((t) => !t.def).map((t) => t.table)).toEqual(WITHOUT_TRIGGER);
    const byRow: Record<string, string> = {
      documents: `BEFORE INSERT ON public.documents FOR EACH ROW WHEN ((new.kind <> ALL (ARRAY['export'::text, 'sales_pdf'::text]))) EXECUTE FUNCTION app.refuse_read_only_row()`,
      memberships: 'BEFORE INSERT OR UPDATE ON public.memberships FOR EACH ROW EXECUTE FUNCTION app.refuse_read_only_row()',
      invitations: 'BEFORE INSERT ON public.invitations FOR EACH ROW EXECUTE FUNCTION app.refuse_read_only_row()',
    };
    for (const t of r.rows) {
      if (!t.def) continue;
      expect(t.enabled, t.table).toBe('O');
      expect(t.def).toBe(`CREATE TRIGGER a_read_only ${byRow[t.table] ?? `BEFORE INSERT OR DELETE OR UPDATE ON public.${t.table} FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_read_only()`}`);
    }
  });
});

describe('the database, asked by the app role itself', () => {
  const statements = Object.entries(APP_PRIVILEGES)
    .filter(([table]) => !WITHOUT_TRIGGER.includes(table) && table !== 'documents')
    .flatMap(([table, privileges]): [string, string][] => {
      const column = table === 'administrations' ? 'name' : 'administration_id';
      return privileges.flatMap((p): [string, string][] =>
        p === 'INSERT' ? [[`${p} ${table}`, `insert into ${table} select * from ${table} where false`]]
        : p === 'UPDATE' ? [[`${p} ${table}`, `update ${table} set ${column} = ${column} where false`]]
        : p === 'DELETE' ? [[`${p} ${table}`, `delete from ${table} where false`]]
        : [],
      );
    });

  it.each(statements)('refuses %s, and takes it in another administration', async (_name, statement) => {
    const refused = await inAppTransaction(context(), async (c) => void (await c.query(statement)));
    expect(refused).toMatchObject({ code: '42501', message: `Administration ${T.administrationId} is read-only` });
    const other = await createdOnce();
    expect(await inAppTransaction({ userId: other.userId, administrationId: other.administrationId }, async (c) => void (await c.query(statement)))).toBeUndefined();
  });

  let other: ReturnType<typeof createTenant> | undefined;
  const createdOnce = () => (other ??= createTenant('Gewoon BV'));

  it('refuses every kind of document except an export and the pdf of an invoice', async () => {
    const insert = (kind: string) =>
      inAppTransaction(context(), async (c) => {
        const id = randomUUID();
        await c.query(
          `insert into documents (administration_id, storage_key, original_filename, mime_type, size_bytes, sha256, kind, uploaded_via)
           values ($1, $2, 'x', 'application/pdf', 1, encode(sha256($3::bytea), 'hex'), $4, 'ui')`,
          [T.administrationId, `test/${id}`, id, kind],
        );
        throw new Error('stored');
      });
    const kinds = await asOwner<{ def: string }>(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'documents_kind_check'`);
    const all = [...kinds.rows[0]!.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]!);
    expect(all).toEqual(expect.arrayContaining(['export', 'sales_pdf', 'logo']));
    for (const kind of all) {
      const e = await insert(kind);
      if (kind === 'export' || kind === 'sales_pdf') expect(e?.message, kind).not.toContain('read-only');
      else expect(e?.message, kind).toBe(`Administration ${T.administrationId} is read-only`);
    }
  });

  it('does not let the app role or the auth role change the state', async () => {
    for (const statement of ['delete from read_only_administrations', `update read_only_administrations set since = now()`, `insert into read_only_administrations (administration_id) values (app.current_administration_id())`]) {
      expect(await inAppTransaction(context(), async (c) => void (await c.query(statement)))).toMatchObject({ code: '42501', message: expect.stringContaining('permission denied') });
    }
    const auth = new pg.Client({ connectionString: process.env.DATABASE_AUTH_URL });
    await auth.connect();
    try {
      await expect(auth.query('select * from public.read_only_administrations')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await auth.end();
    }
  });

  it('shows the state of the active administration only', async () => {
    const o = await createTenant('Andere BV');
    let rows: unknown[] = [];
    await inAppTransaction({ userId: o.userId, administrationId: o.administrationId }, async (c) => void (rows = (await c.query('select * from read_only_administrations')).rows));
    expect(rows).toEqual([]);
    const c = await appClient();
    try {
      expect((await c.query('select * from read_only_administrations')).rows).toEqual([]);
    } finally {
      await c.end();
    }
  });
});

describe('the services', () => {
  it('leave exactly four actions, for whoever has the role for them', () => {
    expect([...READ_ONLY_ACTIONS].sort()).toEqual(['export.request', 'member.remove', 'member.revoke_invitation', 'sales_invoice.store_pdf']);
    for (const role of ROLES) for (const action of Object.keys(PERMISSIONS) as Action[]) {
      expect(canNow({ role, readOnly: false }, action)).toBe(can(role, action));
      expect(canNow({ role, readOnly: true }, action)).toBe(can(role, action) && READ_ONLY_ACTIONS.includes(action));
    }
  });

  // roles.test.ts proves that every service asks `mutate` or `requirePermission` for its action first.
  it.each(Object.keys(PERMISSIONS) as Action[])('%s', async (action) => {
    let ran = false;
    const call = mutate(T.people.owner.ctx, { action, entityType: 'test', input: {} }, async () => ((ran = true), { result: 'done' }));
    if (READ_ONLY_ACTIONS.includes(action)) await expect(call).resolves.toBe('done');
    else await expect(call).rejects.toMatchObject(REFUSED);
    expect(ran).toBe(READ_ONLY_ACTIONS.includes(action));
  });

  it('refuse before anything is stored or read out for money', async () => {
    const { ctx } = T.people.owner;
    await expect(uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdfBytes() })).rejects.toMatchObject(REFUSED);
    await expect(extractPurchaseDocument(ctx, { id: randomUUID() })).rejects.toMatchObject(REFUSED);
    await expect(createContact(ctx, contact())).rejects.toMatchObject(REFUSED);
    await expect(updateAdministration(ctx, { city: 'Gouda' })).rejects.toMatchObject(REFUSED);
  });

  it('tell somebody whose role is too low about the role', async () => {
    await expect(createContact(T.people.viewer.ctx, contact())).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('de rol Klaarzetten') });
  });

  it('say since when, and only then', async () => {
    const { ctx } = T.people.viewer;
    expect((await getAdministration(ctx)).readOnlySince).toBe(since.toISOString());
    expect(await getMyRights(ctx)).toEqual({ role: 'viewer', readOnlySince: since.toISOString() });
    expect(await getAdministration((await createTenant('Open BV')).ctx)).not.toHaveProperty('readOnlySince');
  });

  it('do not send the owner to a setup that cannot be saved', async () => {
    const n = await createTenant('Niet ingericht');
    await asOwner('update administrations set onboarded_at = null where id = $1', [n.administrationId]);
    expect(await needsOnboarding(n.ctx)).toBe(true);
    await switchReadOnly(n.administrationId, true);
    expect(await needsOnboarding(n.ctx)).toBe(false);
  });
});

describe('what stays possible', () => {
  it.each(ROLES)('looking, exporting and downloading as %s', async (role) => {
    const { ctx } = T.people[role];
    expect((await listContacts(ctx)).items.length).toBeGreaterThan(0);
    expect((await searchJournalEntries(ctx)).items.length).toBeGreaterThan(0);
    expect((await getBalanceSheet(ctx, { date: '2026-12-31' })).date).toBe('2026-12-31');
    const pdf = await getSalesInvoicePdf(ctx, invoiceId);
    expect(pdf.documentId).not.toBeNull();
    for (const kind of ['tables_csv', 'documents_zip'] as const) {
      const made = await requestExport(ctx, { kind });
      const files = readZip(Buffer.from((await readDocument(ctx, made.id)).bytes));
      expect([...files.keys()].length).toBeGreaterThan(0);
    }
  });

  it('taking access away, but not giving it', async () => {
    const P = await tenantWithRoles('Toegang BV');
    const { ctx, session } = P.people.owner;
    const invited = `${randomUUID()}@example.test`;
    const open = await inviteMember(ctx, session, { name: 'Nieuw', email: invited, role: 'viewer' });
    const knownUser = await createUser('Bekend');
    const known = await inviteMember(ctx, session, { name: 'Bekend', email: `${knownUser}@example.test`, role: 'viewer' });
    expect(await resolveInvitation(tokenOf(open.url))).not.toBeNull();
    await switchReadOnly(P.administrationId, true);

    await expect(inviteMember(ctx, session, { name: 'Laat', email: 'laat@example.test', role: 'viewer' })).rejects.toMatchObject(REFUSED);
    await expect(changeMemberRole(ctx, session, { userId: P.people.viewer.userId, role: 'owner' })).rejects.toMatchObject(REFUSED);
    // The links open nothing, and going around the page does not help.
    expect(await resolveInvitation(tokenOf(open.url))).toBeNull();
    await expect(acceptInvitation(await createSession(knownUser), { token: tokenOf(known.url) })).rejects.toMatchObject(REFUSED);
    expect(await roleOf(P.administrationId, knownUser)).toBeUndefined();
    const auth = new pg.Client({ connectionString: process.env.DATABASE_AUTH_URL });
    await auth.connect();
    try {
      await expect(auth.query('select app.register_invited_user($1, $2)', [hashInvitationToken(tokenOf(open.url)), `usr_${randomUUID()}`])).rejects.toThrow(/is read-only/);
    } finally {
      await auth.end();
    }
    expect((await asOwner('select 1 from auth.users where email = $1', [invited])).rowCount).toBe(0);
    // The functions that change access, called by the app role without the services.
    for (const [sql, values] of [
      [`select app.create_invitation($1, 'Om', 'om@example.test', 'viewer', $2)`, [session.token, 'a'.repeat(64)]],
      [`select app.change_member_role($1, $2, 'owner')`, [session.token, P.people.viewer.userId]],
    ] as const) {
      expect(await inAppTransaction({ userId: ctx.userId, administrationId: P.administrationId }, async (c) => void (await c.query(sql, [...values])))).toMatchObject({ code: '42501', message: `Administration ${P.administrationId} is read-only` });
    }

    await revokeInvitation(ctx, session, { id: open.id });
    await removeMember(ctx, session, { userId: P.people.bookkeeper.userId });
    const left = await listMembers(ctx);
    expect(left.invitations.map((i) => i.id)).toEqual([known.id]);
    expect(left.members.map((m) => m.userId)).not.toContain(P.people.bookkeeper.userId);

    // Once it is over, the link that was left works again.
    await switchReadOnly(P.administrationId, false);
    expect(await acceptInvitation(await createSession(knownUser), { token: tokenOf(known.url) })).toEqual({ administrationId: P.administrationId });
    expect(await roleOf(P.administrationId, knownUser)).toBe('viewer');
  });
});

describe('switching', () => {
  it('changes nothing in another administration of the same user, and back is back', async () => {
    const a = await createTenant('Aan en uit A');
    const b = await createTenant('Aan en uit B');
    await asOwner(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'owner')`, [b.administrationId, a.userId]);
    const first = await switchReadOnly(a.administrationId, true);
    expect(first).toMatchObject({ name: 'Aan en uit A', changed: true });
    await createContact({ ...a.ctx, administrationId: b.administrationId }, contact());
    await expect(createContact(a.ctx, contact())).rejects.toMatchObject(REFUSED);
    // Again: the moment stays, because deleting counts from it.
    expect(await switchReadOnly(a.administrationId, true)).toEqual({ ...first, changed: false });
    expect(await switchReadOnly(a.administrationId, false)).toMatchObject({ since: null, changed: true });
    expect(await switchReadOnly(a.administrationId, false)).toMatchObject({ since: null, changed: false });
    await createContact(a.ctx, contact());
    const log = (await listAuditLog(a.ctx)).items.filter((i) => i.action.startsWith('administration.read_only'));
    expect(log.map((i) => [i.description, i.source, i.actorName])).toEqual([
      ['Alleen-lezen opgeheven', 'system', null],
      ['Administratie op alleen-lezen gezet', 'system', null],
    ]);
    await expect(switchReadOnly(randomUUID(), true)).rejects.toMatchObject({ code: 'not_found' });
  });

  const waiting = async () => {
    for (let i = 0; i < 100; i++) {
      const r = await asOwner(`select 1 from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`);
      if (r.rowCount) return;
      await new Promise((done) => setTimeout(done, 50));
    }
    throw new Error('nobody waits');
  };

  it('waits for a booking that is busy, which then goes in as a whole', async () => {
    const t = await createTenant('Tegelijk 1');
    const c = await appClient();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [t.userId, t.administrationId]);
      await c.query(`insert into contacts (administration_id, company_name) values ($1, 'Eerste')`, [t.administrationId]);
      let switched = false;
      const change = switchReadOnly(t.administrationId, true).then((r) => ((switched = true), r));
      await waiting();
      await c.query(`insert into contacts (administration_id, company_name) values ($1, 'Tweede')`, [t.administrationId]);
      expect(switched).toBe(false);
      await c.query('commit');
      expect((await change).changed).toBe(true);
    } finally {
      await c.end();
    }
    expect((await listContacts(t.ctx)).items).toHaveLength(2);
    await expect(createContact(t.ctx, contact())).rejects.toMatchObject(REFUSED);
  });

  it('refuses a booking that waited for it, and keeps nothing of it', async () => {
    const t = await createTenant('Tegelijk 2');
    const lines = [{ ledgerAccountId: await accountId(t.administrationId, '1000'), amountCents: 100 }, { ledgerAccountId: await accountId(t.administrationId, '4900'), amountCents: -100 }];
    const c = new pg.Client({ connectionString: ownerUrl() });
    await c.connect();
    try {
      await c.query('begin');
      await c.query('select pg_advisory_xact_lock(app.read_only_lock_key($1))', [t.administrationId]);
      await c.query('insert into read_only_administrations (administration_id) values ($1)', [t.administrationId]);
      // The service does not see it yet; only the trigger can refuse.
      const booking = postJournalEntry(t.ctx, { date: '2026-06-01', description: 'Te laat', lines }).then(() => null, (e: unknown) => e);
      await waiting();
      await c.query('commit');
      expect(await booking).toMatchObject(REFUSED);
    } finally {
      await c.end();
    }
    expect((await searchJournalEntries(t.ctx)).items).toEqual([]);
    expect((await asOwner('select 1 from audit_log where administration_id = $1 and action = $2', [t.administrationId, 'journal_entry.post'])).rowCount).toBe(0);
  });

  it('two at the same time give one moment and one line in the log', async () => {
    const t = await createTenant('Dubbel');
    const both = await Promise.all([switchReadOnly(t.administrationId, true), switchReadOnly(t.administrationId, true)]);
    expect(both.map((r) => r.changed).sort()).toEqual([false, true]);
    expect(both[0]!.since).toEqual(both[1]!.since);
    expect((await asOwner(`select 1 from audit_log where administration_id = $1 and action = 'administration.read_only_on'`, [t.administrationId])).rowCount).toBe(1);
  });
});

describe('scripts/read-only.ts', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  async function script(...args: string[]): Promise<{ code: number; out: string }> {
    try {
      const r = await promisify(execFile)(path.join(root, 'node_modules/.bin/tsx'), ['scripts/read-only.ts', ...args], { cwd: root, env: { ...process.env, DATABASE_OWNER_URL: ownerUrl() } });
      return { code: 0, out: r.stdout + r.stderr };
    } catch (e) {
      const x = e as { code: number; stdout: string; stderr: string };
      return { code: x.code, out: x.stdout + x.stderr };
    }
  }

  it('lists, switches on and off, and says when nothing changed', async () => {
    const t = await createTenant('Script BV');
    await addPerson(t.administrationId, 'viewer');
    const target = ['--administration', t.administrationId];
    const [list, on, again] = [await script(), await script(...target, '--on'), await script(...target, '--on')];
    expect(list).toMatchObject({ code: 0, out: expect.stringContaining(`${t.administrationId}  "Script BV"\n`) });
    expect(on).toMatchObject({ code: 0, out: expect.stringContaining('"Script BV" staat op alleen-lezen sinds') });
    expect(again.out).toContain('Dat was al zo');
    expect((await getMyRights(t.ctx)).readOnlySince).not.toBeNull();
    expect((await script()).out).toMatch(new RegExp(`${t.administrationId} {2}"Script BV" {2}\\(alleen-lezen sinds`));
    expect(await script(...target, '--off')).toMatchObject({ code: 0, out: expect.stringContaining('kan weer worden gewijzigd') });
    expect((await getMyRights(t.ctx)).readOnlySince).toBeNull();
  });

  it('refuses half a question', async () => {
    const id = randomUUID();
    const results = await Promise.all([script('--on'), script('--administration', id), script('--administration', id, '--on', '--off'), script('--administration', 'x', '--on'), script('--uit')]);
    expect(results.map((r) => r.code)).toEqual([64, 64, 64, 64, 64]);
    expect(await script('--administration', id, '--on')).toMatchObject({ code: 1, out: expect.stringContaining('niet gevonden') });
  });
});
