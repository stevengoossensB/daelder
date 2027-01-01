import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools } from '../../src/db/pools';
import { RECORD_HISTORY } from '../../src/db/record-history';
import { completeOnboarding, updateAdministration } from '../../src/services/administration';
import { type AuditLogItem, listAuditLog } from '../../src/services/audit-log';
import { createContact, updateContact } from '../../src/services/contacts';
import { type Ctx } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { requestExport } from '../../src/services/export';
import { createLedgerAccount, deleteLedgerAccount } from '../../src/services/ledger-accounts';
import { changeMemberRole, removeMember } from '../../src/services/members';
import { listPartners, updatePartners } from '../../src/services/partners';
import { createProduct, updateProduct } from '../../src/services/products';
import { MAX_CHANGES } from '../../src/services/record-changes';
import { numberExisting, setRecordNumbering } from '../../src/services/record-numbers';
import { accountId, asOwner, createTenant, inAppTransaction, ownerUrl, vatCodeId } from '../helpers/db';
import { addPerson, createSession } from '../helpers/members';
import { TWO_PARTNERS, createPartnership } from '../helpers/partnership';
import { switchReadOnly } from '../helpers/read-only';
import { parseCsv, readZip } from '../helpers/zip';

// B237: the database keeps the earlier values of master data, whoever or whatever changes them.

interface HistoryRow { table_name: string; record_id: string; operation: string; old_values: Record<string, unknown>; new_values: Record<string, unknown> | null; changed_by_user_id: string | null }
const historyOf = async (administrationId: string) =>
  (await asOwner<HistoryRow>('select table_name, record_id, operation, old_values, new_values, changed_by_user_id from record_changes where administration_id = $1 order by id', [administrationId])).rows;
const latest = async (ctx: Ctx): Promise<AuditLogItem> => (await listAuditLog(ctx, { limit: 1 })).items[0]!;
const insert = async (text: string, values: unknown[]) => (await asOwner<{ id: string }>(`${text} returning id::text`, values)).rows[0]!.id;

afterAll(() => closePools());

describe('the database', () => {
  let ctx: Ctx;
  let a: string;
  /** Per table: which row, a change of one or more columns, and whether a row of it can be deleted at all. */
  let rows: Record<string, { where: string; id: string; set: Record<string, unknown>; deletable: boolean }>;

  beforeAll(async () => {
    ctx = await createPartnership(TWO_PARTNERS);
    a = ctx.administrationId;
    const [v21, revenue] = [await vatCodeId(a, 'V21'), await accountId(a, '8000')];
    const contact = await insert('insert into contacts (administration_id, company_name) values ($1, $2)', [a, 'Klant']);
    const free = await insert(`insert into ledger_accounts (administration_id, code, name, type, closes_at_year_end) values ($1, '4990', 'Vrij', 'expense', true)`, [a]);
    const code = await insert(`insert into vat_codes (administration_id, code, name, direction, rate_bps, mechanism) values ($1, 'VRIJ', 'Vrij', 'sales', 0, 'none')`, [a]);
    const bank = await insert(`insert into ledger_accounts (administration_id, code, name, type, closes_at_year_end) values ($1, '1099', 'Bank', 'asset', false)`, [a]);
    const person = await addPerson(a, 'viewer');
    await asOwner(`insert into reminder_texts (administration_id, kind, language, subject, body) values ($1, 'first', 'nl', 'Oud', 'Tekst')`, [a]);
    await asOwner(`insert into invoice_email_texts (administration_id, kind, language, subject, body) values ($1, 'invoice', 'nl', 'Oud', 'Tekst')`, [a]);
    const byId = (id: string, set: Record<string, unknown>, deletable = true) => ({ where: `id = '${id}'`, id, set, deletable });
    rows = {
      administrations: byId(a, { city: 'Gouda', payment_qr: true }, false),
      ledger_accounts: byId(free, { name: 'Anders', archived_at: '2026-01-02T03:04:05+00:00' }),
      vat_codes: byId(code, { name: 'Anders', invoice_note: 'Vrij' }),
      partners: byId((await asOwner<{ id: string }>('select id from partners where administration_id = $1 limit 1', [a])).rows[0]!.id, { name: 'Anders' }, false),
      contact_ibans: byId(await insert(`insert into contact_ibans (administration_id, contact_id, iban) values ($1, $2, 'NL02XBNK0000000001')`, [a, contact]), { iban: 'NL02XBNK0000000002' }),
      contacts: byId(contact, { company_name: 'Klant BV', email: 'klant@example.test' }),
      products: byId(await insert(`insert into products (administration_id, name, unit_price_cents, vat_code_id, revenue_account_id) values ($1, 'Uur', 100, $2, $3)`, [a, v21, revenue]), { unit_price_cents: 250 }),
      bank_accounts: byId(await insert(`insert into bank_accounts (administration_id, iban, name, ledger_account_id) values ($1, 'NL13TEST0000000001', 'Betaalrekening', $2)`, [a, bank]), { name: 'Zakelijk', update_reminder: 'off' }),
      booking_rules: byId(await insert(`insert into booking_rules (administration_id, name, match_field, match_operator, match_value, action, ledger_account_id) values ($1, 'Regel', 'description', 'contains', 'x', 'book', $2)`, [a, revenue]), { match_value: 'y', is_active: false }),
      memberships: { where: `administration_id = '${a}' and user_id = '${person.userId}'`, id: person.userId, set: { role: 'preparer' }, deletable: true },
      invoice_email_texts: { where: `administration_id = '${a}' and kind = 'invoice' and language = 'nl'`, id: 'invoice/nl', set: { subject: 'Nieuw' }, deletable: true },
      // Of the Belgian series (docs/beslissingen-belgie.md BE116)
      cars: byId(await insert(`insert into cars (administration_id, name, fuel, co2, ordered_on, in_use_from, created_by_user_id) values ($1, 'Wagen', 'diesel', 110, '2026-01-02', '2026-02-01', 'someone')`, [a]), { co2: 120 }),
      reminder_settings: byId(await insert(`insert into reminder_settings (administration_id, first_days, next_days, updated_by_user_id) values ($1, 7, 14, 'someone')`, [a]), { first_days: 10 }),
      reminder_texts: { where: `administration_id = '${a}' and kind = 'first' and language = 'nl'`, id: 'first/nl', set: { subject: 'Nieuw' }, deletable: true },
    };
  });

  const masterTables = Object.entries(RECORD_HISTORY).flatMap(([table, h]) => ('key' in h ? [[table, h] as const] : []));
  const rowOf = async (table: string) => (await asOwner<{ row: Record<string, unknown> }>(`select to_jsonb(t) as row from ${table} t where ${rows[table]!.where}`)).rows[0]!.row;
  const recorded = async (table: string) => (await historyOf(a)).filter((h) => h.table_name === table && h.record_id === rows[table]!.id);

  it.each(masterTables)('%s: an update keeps exactly the changed columns, and one of a left-out column nothing', async (table, history) => {
    const { where, set, id } = rows[table]!;
    const before = await rowOf(table);
    const earlier = (await recorded(table)).length;
    for (const column of history.leftOut) await asOwner(`update ${table} set ${column} = ${column === 'confirmed_through' ? `'2026-01-31'` : `'2020-01-01T00:00:00Z'`} where ${where}`);
    // The same values again are no change either.
    await asOwner(`update ${table} set ${Object.keys(set).map((c) => `${c} = ${c}`).join(', ')} where ${where}`);
    expect(await recorded(table)).toHaveLength(earlier);
    await asOwner(`update ${table} set ${Object.keys(set).map((c, n) => `${c} = $${n + 1}`).join(', ')} where ${where}`, Object.values(set));
    expect((await recorded(table)).slice(earlier)).toEqual([
      { table_name: table, record_id: id, operation: 'update', old_values: Object.fromEntries(Object.keys(set).map((c) => [c, before[c]])), new_values: set, changed_by_user_id: null },
    ]);
  });

  it('a delete keeps the whole row, in the order in which the rows can go', async () => {
    for (const [table, { where, id }] of Object.entries(rows).filter(([, r]) => r.deletable)) {
      const before = await rowOf(table);
      await asOwner(`delete from ${table} where ${where}`);
      expect((await recorded(table)).at(-1), table).toEqual({ table_name: table, record_id: id, operation: 'delete', old_values: before, new_values: null, changed_by_user_id: null });
    }
  });

  it('a new row is not recorded', async () => {
    const T = await createTenant('Alleen nieuw');
    await createContact(T.ctx, { companyName: 'Nieuw' });
    expect(await historyOf(T.administrationId)).toEqual([]);
    expect((await listAuditLog(T.ctx)).items.map((i) => [i.action, i.changes, i.changeCount])).toEqual([['contact.create', [], 0]]);
  });

  it('nobody writes, changes or deletes history: not the app role, and a row stays as it is for the owner too', async () => {
    const T = await createTenant('Vaste historie');
    await updateAdministration(T.ctx, { city: 'Gouda' });
    const context = { userId: T.userId, administrationId: T.administrationId };
    for (const statement of [
      `insert into record_changes (administration_id, table_name, record_id, operation, old_values) values ('${T.administrationId}', 'contacts', 'x', 'delete', '{}')`,
      `update record_changes set old_values = '{}'`,
      'delete from record_changes',
    ]) {
      expect(await inAppTransaction(context, async (c) => void (await c.query(statement))), statement).toMatchObject({ code: '42501', message: expect.stringContaining('permission denied') });
    }
    await expect(asOwner(`update record_changes set old_values = '{}' where administration_id = $1`, [T.administrationId])).rejects.toMatchObject({ code: '23001' });
    await expect(asOwner('delete from record_changes where administration_id = $1', [T.administrationId])).rejects.toMatchObject({ code: '23001' });
    expect(await historyOf(T.administrationId)).toHaveLength(1);
  });

  it('shows the app role the history of its own administration only', async () => {
    const [A, B] = [await createTenant('Historie A'), await createTenant('Historie B')];
    await updateAdministration(A.ctx, { city: 'Gouda' });
    await updateAdministration(B.ctx, { city: 'Geheim van B' });
    let seen: { administration_id: string }[] = [];
    await inAppTransaction({ userId: A.userId, administrationId: A.administrationId }, async (c) => void (seen = (await c.query('select administration_id from record_changes')).rows));
    expect(seen).toEqual([{ administration_id: A.administrationId }]);
    await inAppTransaction({ userId: A.userId }, async (c) => void (seen = (await c.query('select administration_id from record_changes')).rows));
    expect(seen).toEqual([]);
    expect(JSON.stringify(await listAuditLog(A.ctx))).not.toContain('Geheim van B');
    await expect(listAuditLog({ ...A.ctx, administrationId: B.administrationId })).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('a change without an audit row of its own', () => {
  it('gets one line in the log, however much changed in the transaction', async () => {
    const T = await createTenant('Buiten de app om');
    const ids = [];
    for (const companyName of ['Een', 'Twee']) ids.push((await createContact(T.ctx, { companyName, city: 'Oud' })).id);
    await asOwner(`update contacts set city = 'Nieuw' where administration_id = $1`, [T.administrationId]);
    const { items } = await listAuditLog(T.ctx);
    expect(items.map((i) => i.action)).toEqual(['master_data.change', 'contact.create', 'contact.create']);
    expect(items[0]).toMatchObject({ source: 'system', actorName: null, description: 'Gegevens gewijzigd buiten de app om', changeCount: 2 });
    expect(items[0]!.changes.map((c) => [c.record, c.fields]).sort()).toEqual([
      ['Contact Een', [{ column: 'city', name: 'Plaats', oldValue: 'Oud', newValue: 'Nieuw' }]],
      ['Contact Twee', [{ column: 'city', name: 'Plaats', oldValue: 'Oud', newValue: 'Nieuw' }]],
    ]);
  });

  it('names the user that the app role had set', async () => {
    const T = await createTenant('App zonder regel');
    expect(await inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => void (await c.query(`update administrations set city = 'Gouda'`)))).toBeUndefined();
    expect(await latest(T.ctx)).toMatchObject({ action: 'master_data.change', source: 'system', actorName: 'App zonder regel' });
    expect(await historyOf(T.administrationId)).toMatchObject([{ changed_by_user_id: T.userId }]);
  });

  it('is gone with the rest when the transaction fails', async () => {
    const T = await createTenant('Teruggedraaid');
    await inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => {
      await c.query(`update administrations set city = 'Gouda'`);
      throw new Error('stop');
    });
    expect(await historyOf(T.administrationId)).toEqual([]);
    expect((await listAuditLog(T.ctx)).items).toEqual([]);
  });

  it('does not stop an administration from being changed and deleted in one transaction', async () => {
    const T = await createTenant('Gewijzigd en weg');
    await switchReadOnly(T.administrationId, true);
    const c = new pg.Client({ connectionString: ownerUrl() });
    await c.connect();
    await c.query('begin');
    await c.query(`update administrations set city = 'Gouda' where id = $1`, [T.administrationId]);
    await c.query('select app.delete_administration($1)', [T.administrationId]);
    await c.query('commit');
    await c.end();
    expect(await historyOf(T.administrationId)).toEqual([]);
    expect((await asOwner('select 1 from audit_log where administration_id = $1', [T.administrationId])).rowCount).toBe(0);
  });
});

describe('in "Wie deed wat"', () => {
  it('a service gives its own line the old and the new values, in words', async () => {
    const T = await createTenant('In woorden');
    const refs = { vatCodeId: await vatCodeId(T.administrationId, 'V21'), revenueAccountId: await accountId(T.administrationId, '8000') };
    const product = await createProduct(T.ctx, { name: 'Uur', unitPriceCents: 123456, ...refs });
    await updateProduct(T.ctx, { id: product.id, unitPriceCents: 130000, vatCodeId: await vatCodeId(T.administrationId, 'V9'), description: 'Advies', archived: true });
    const item = await latest(T.ctx);
    expect(item).toMatchObject({ action: 'product.update', source: 'ui', actorName: 'In woorden', changeCount: 1 });
    const vat = Object.fromEntries((await asOwner<{ code: string; name: string }>('select code, name from vat_codes where administration_id = $1', [T.administrationId])).rows.map((r) => [r.code, `${r.code} ${r.name}`]));
    expect(item.changes).toEqual([
      {
        table: 'products', recordId: product.id, record: 'Product Uur', operation: 'update',
        fields: [
          { column: 'description', name: 'Omschrijving', oldValue: 'leeg', newValue: 'Advies' },
          { column: 'unit_price_cents', name: 'Prijs', oldValue: 'EUR 1.234,56', newValue: 'EUR 1.300,00' },
          { column: 'vat_code_id', name: 'Btw-code', oldValue: vat.V21, newValue: vat.V9 },
          { column: 'archived_at', name: 'Gearchiveerd', oldValue: 'nee', newValue: 'ja' },
        ],
      },
    ]);
  });

  it('a deleted record keeps its name, also where another change refers to it', async () => {
    const T = await createTenant('Verwijderd');
    const account = await createLedgerAccount(T.ctx, { code: '4995', name: 'Proef', type: 'expense' });
    const contact = await createContact(T.ctx, { companyName: 'Leverancier', isSupplier: true, defaultExpenseAccountId: account.id });
    await updateContact(T.ctx, { id: contact.id, defaultExpenseAccountId: null });
    await deleteLedgerAccount(T.ctx, { id: account.id });
    const [deleted, updated] = (await listAuditLog(T.ctx, { limit: 2 })).items;
    expect(updated!.changes[0]!.fields).toEqual([{ column: 'default_expense_account_id', name: 'Standaard kostenrekening', oldValue: '4995 Proef', newValue: 'leeg' }]);
    expect(deleted!.changes).toEqual([
      {
        table: 'ledger_accounts', recordId: account.id, record: 'Grootboekrekening 4995 Proef', operation: 'delete',
        fields: [
          { column: 'code', name: 'Code', oldValue: '4995', newValue: null },
          { column: 'name', name: 'Naam', oldValue: 'Proef', newValue: null },
          { column: 'type', name: 'Type', oldValue: 'Kosten', newValue: null },
          { column: 'closes_at_year_end', name: 'Gaat bij de jaarafsluiting naar 0', oldValue: 'ja', newValue: null },
        ],
      },
    ]);
  });

  it('settings per language and a logo are readable or just changed', async () => {
    const T = await createTenant('Instellingen');
    await updateAdministration(T.ctx, { invoiceLanguages: ['en', 'de'], invoiceFooters: { en: 'Thanks' }, bookkeepingStartDate: '2026-01-01' });
    expect((await latest(T.ctx)).changes[0]!.fields).toEqual([
      { column: 'bookkeeping_start_date', name: 'Start van de boekhouding', oldValue: 'leeg', newValue: '01-01-2026' },
      { column: 'invoice_languages', name: 'Extra factuurtalen', oldValue: 'leeg', newValue: 'Engels, Duits' },
      { column: 'invoice_footers', name: 'Factuurvoettekst per taal', oldValue: 'leeg', newValue: 'Engels: Thanks' },
    ]);
    await asOwner('update administrations set logo_document_id = $2 where id = $1', [T.administrationId, randomUUID()]);
    expect((await latest(T.ctx)).changes[0]!.fields).toEqual([{ column: 'logo_document_id', name: 'Logo', oldValue: 'leeg', newValue: null }]);
  });

  it('side effects are in it: numbering everybody, and the accounts of another legal form', async () => {
    const T = await createTenant('Bijwerkingen');
    for (let n = 0; n <= MAX_CHANGES; n++) await createContact(T.ctx, { companyName: `Klant ${n}` });
    await setRecordNumbering(T.ctx, { kind: 'customer', enabled: true, prefix: 'K', start: '001' });
    await numberExisting(T.ctx, { kind: 'customer' });
    const numbered = await latest(T.ctx);
    expect(numbered).toMatchObject({ action: 'administration.number_existing', changeCount: MAX_CHANGES + 1 });
    expect(numbered.changes).toHaveLength(MAX_CHANGES);
    expect(numbered.changes.find((c) => c.record === 'Contact Klant 0')!.fields).toEqual([{ column: 'customer_number', name: 'Klantnummer', oldValue: 'leeg', newValue: 'K001' }]);

    await completeOnboarding(T.ctx, { legalForm: 'private_limited' });
    const onboarded = await latest(T.ctx);
    expect(onboarded).toMatchObject({ action: 'administration.onboard' });
    const fields = onboarded.changes.flatMap((c) => c.fields.map((f) => [c.table, f.name, f.oldValue, f.newValue]));
    expect(fields).toContainEqual(['administrations', 'Rechtsvorm', 'Eenmanszaak', 'Bv']);
    expect(onboarded.changes.some((c) => c.table === 'ledger_accounts')).toBe(true);
  });

  it('partners that swap names are one change each, without the name in between', async () => {
    const ctx = await createPartnership(TWO_PARTNERS);
    const [anna, bram] = (await listPartners(ctx)).items;
    await updatePartners(ctx, { partners: [{ id: anna!.id, name: bram!.name, profitSharePpm: 500000 }, { id: bram!.id, name: anna!.name, profitSharePpm: 500000 }] });
    const { changes } = await latest(ctx);
    expect(changes.filter((c) => c.table === 'partners').map((c) => c.fields.map((f) => [f.name, f.oldValue, f.newValue]))).toEqual([
      [['Naam', anna!.name, bram!.name], ['Winstpercentage', '60%', '50%']],
      [['Naam', bram!.name, anna!.name], ['Winstpercentage', '40%', '50%']],
    ]);
    expect(changes.some((c) => c.table === 'ledger_accounts')).toBe(true);
    expect(JSON.stringify(changes)).not.toContain('~');
  });

  it('a role and taking away access, also in a read-only administration', async () => {
    const T = await createTenant('Toegang');
    const person = await addPerson(T.administrationId, 'viewer', 'Bea');
    const session = await createSession(T.userId, { administrationId: T.administrationId });
    await changeMemberRole(T.ctx, session, { userId: person.userId, role: 'preparer' });
    expect((await latest(T.ctx)).changes).toEqual([{ table: 'memberships', recordId: person.userId, record: 'Toegang van Bea', operation: 'update', fields: [{ column: 'role', name: 'Rol', oldValue: 'Alleen lezen', newValue: 'Klaarzetten' }] }]);
    await switchReadOnly(T.administrationId, true);
    await removeMember(T.ctx, session, { userId: person.userId });
    expect(await latest(T.ctx)).toMatchObject({ action: 'member.remove', changes: [{ operation: 'delete', fields: [{ name: 'Rol', oldValue: 'Klaarzetten', newValue: null }] }] });
  });

  it('needs the same moment too: a restored database counts its transactions again', async () => {
    const T = await createTenant('Teruggezet');
    await updateAdministration(T.ctx, { city: 'Gouda' });
    await asOwner(`insert into audit_log (administration_id, occurred_at, created_xact, source, action, entity_type) select administration_id, occurred_at - interval '1 day', created_xact, 'system', 'test', 'test' from audit_log where administration_id = $1`, [T.administrationId]);
    // And a row from before the history.
    await asOwner(`insert into audit_log (administration_id, created_xact, source, action, entity_type) values ($1, null, 'system', 'old', 'test')`, [T.administrationId]);
    expect((await listAuditLog(T.ctx)).items.map((i) => [i.action, i.changeCount])).toEqual([['old', 0], ['test', 0], ['administration.update', 1]]);
  });

  it('the export has the history as a table of its own', async () => {
    const T = await createTenant('Export van historie');
    const contact = await createContact(T.ctx, { companyName: 'Klant', city: 'Utrecht' });
    await updateContact(T.ctx, { id: contact.id, city: 'Gouda' });
    const files = readZip((await readDocument(T.ctx, (await requestExport(T.ctx, { kind: 'tables_csv' })).id)).bytes);
    const { header, rows } = parseCsv(files.get('record_changes.csv')!.toString('utf8'));
    const cell = (name: string) => rows[0]![header.indexOf(name)];
    expect(rows).toHaveLength(1);
    expect([cell('table_name'), cell('record_id'), JSON.parse(cell('old_values')!), JSON.parse(cell('new_values')!)]).toEqual(['contacts', contact.id, { city: 'Utrecht' }, { city: 'Gouda' }]);
    expect(files.get('tabellen.csv')!.toString('utf8')).toContain('record_changes.csv');
  });
});
