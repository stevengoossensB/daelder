import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { completeOnboarding, getAdministration, listMyAdministrations, needsOnboarding, updateAdministration } from '../../src/services/administration';
import { type Ctx, ServiceError } from '../../src/services/context';
import { getJournalEntry, listJournalEntries, postJournalEntry, reverseJournalEntry } from '../../src/services/journal';
import { createLedgerAccount, deleteLedgerAccount, getLedgerAccount, listLedgerAccounts, updateLedgerAccount } from '../../src/services/ledger-accounts';
import { createVatCode, listVatCodes, updateVatCode } from '../../src/services/vat-codes';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';

// PLAN.md fase 2: with two administrations, A sees and changes nothing of B, via every service.

let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
let bAccount: string;
let bVat: string;
let bEntry: string;

const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));
/** User A acting with B's administration id (e.g. a forged session or token claim). */
const aClaimingB = (): Ctx => ({ ...A.ctx, administrationId: B.administrationId });

async function snapshotB() {
  const tables = ['administrations', 'memberships', 'ledger_accounts', 'vat_codes', 'number_sequences', 'journal_entries', 'journal_lines', 'period_locks', 'audit_log', 'idempotency_keys'];
  const out: Record<string, unknown> = {};
  for (const t of tables) {
    const col = t === 'administrations' ? 'id' : 'administration_id';
    out[t] = (await asOwner(`select * from ${t} where ${col} = $1 order by 1`, [B.administrationId])).rows;
  }
  return out;
}

beforeAll(async () => {
  A = await createTenant('Isolatie A');
  B = await createTenant('Isolatie B');
  bAccount = await accountId(B.administrationId, '619000');
  bVat = await vatCodeId(B.administrationId, 'I21');
  const posted = await postJournalEntry(B.ctx, {
    date: '2026-06-01',
    description: 'Boeking van B',
    lines: [
      { ledgerAccountId: await accountId(B.administrationId, '550000'), amountCents: 700 },
      { ledgerAccountId: await accountId(B.administrationId, '100100'), amountCents: -700 },
    ],
  });
  bEntry = posted.id;
});

describe('A cannot read B', () => {
  it('administration', async () => {
    expect((await getAdministration(A.ctx)).id).toBe(A.administrationId);
    await expect(getAdministration(aClaimingB())).rejects.toSatisfy((e) => code(e) === 'forbidden');
    expect((await listMyAdministrations(A.userId)).map((a) => a.id)).toEqual([A.administrationId]);
  });

  it('ledger accounts', async () => {
    const ids = (await listLedgerAccounts(A.ctx, { includeArchived: true })).items.map((a) => a.id);
    expect(ids).not.toContain(bAccount);
    await expect(getLedgerAccount(A.ctx, bAccount)).rejects.toSatisfy((e) => code(e) === 'not_found');
    await expect(listLedgerAccounts(aClaimingB())).rejects.toSatisfy((e) => code(e) === 'forbidden');
  });

  it('VAT codes', async () => {
    expect((await listVatCodes(A.ctx, { includeArchived: true })).items.map((c) => c.id)).not.toContain(bVat);
    await expect(listVatCodes(aClaimingB())).rejects.toSatisfy((e) => code(e) === 'forbidden');
  });

  it('journal entries', async () => {
    await expect(getJournalEntry(A.ctx, bEntry)).rejects.toSatisfy((e) => code(e) === 'not_found');
    expect((await listJournalEntries(A.ctx)).items.map((e) => e.id)).not.toContain(bEntry);
    await expect(listJournalEntries(aClaimingB())).rejects.toSatisfy((e) => code(e) === 'forbidden');
  });
});

describe('A cannot change B', () => {
  it('nothing of B changes, whatever A tries', async () => {
    const before = await snapshotB();
    const attempts: [string, () => Promise<unknown>, string][] = [
      ['updateAdministration with B claimed', () => updateAdministration(aClaimingB(), { city: 'Hacked' }), 'forbidden'],
      ['needsOnboarding with B claimed', () => needsOnboarding(aClaimingB()), 'forbidden'],
      ['completeOnboarding with B claimed', () => completeOnboarding(aClaimingB(), { legalForm: 'sole_proprietorship', city: 'Hacked' }), 'forbidden'],
      ['updateLedgerAccount of B', () => updateLedgerAccount(A.ctx, { id: bAccount, name: 'Hacked' }), 'not_found'],
      ['deleteLedgerAccount of B', () => deleteLedgerAccount(A.ctx, { id: bAccount }), 'not_found'],
      ['createLedgerAccount with B claimed', () => createLedgerAccount(aClaimingB(), { code: '4999', name: 'Hacked', type: 'expense' }), 'forbidden'],
      ['updateVatCode of B', () => updateVatCode(A.ctx, { id: bVat, name: 'Hacked' }), 'not_found'],
      ['createVatCode with B claimed', () => createVatCode(aClaimingB(), { code: 'HACK', name: 'x', direction: 'purchase', rateBps: 0, mechanism: 'none' }), 'forbidden'],
      ['reverseJournalEntry of B', () => reverseJournalEntry(A.ctx, { entryId: bEntry, date: '2026-06-02' }), 'not_found'],
      [
        'postJournalEntry in A on accounts of B',
        async () =>
          postJournalEntry(A.ctx, {
            date: '2026-06-02',
            description: 'Hacked',
            lines: [
              { ledgerAccountId: bAccount, amountCents: 1 },
              { ledgerAccountId: await accountId(A.administrationId, '550000'), amountCents: -1 },
            ],
          }),
        'validation',
      ],
      [
        'postJournalEntry with B claimed',
        () => postJournalEntry(aClaimingB(), { date: '2026-06-02', description: 'Hacked', lines: [{ ledgerAccountId: bAccount, amountCents: 1 }, { ledgerAccountId: bAccount, amountCents: -1 }] }),
        'forbidden',
      ],
      ['updateLedgerAccount in A with default VAT code of B', async () => updateLedgerAccount(A.ctx, { id: await accountId(A.administrationId, '619000'), defaultVatCodeId: bVat }), 'validation'],
    ];
    for (const [name, attempt, expected] of attempts) {
      await expect(attempt(), name).rejects.toSatisfy((e) => code(e) === expected);
    }
    expect(await snapshotB()).toEqual(before);
  });

  it('a user without any membership gets nothing', async () => {
    const stranger: Ctx = { userId: `user_${randomUUID()}`, administrationId: B.administrationId, source: 'ui', requestId: randomUUID() };
    await expect(getAdministration(stranger)).rejects.toSatisfy((e) => code(e) === 'forbidden');
    expect(await listMyAdministrations(stranger.userId)).toEqual([]);
  });
});

describe('as the app role with context A, every table shows nothing of B (M7)', () => {
  it('for every table in public (derived from the catalog)', async () => {
    const tables = (
      await asOwner<{ table: string }>(`select c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`)
    ).rows.map((r) => r.table);
    expect(tables.length).toBeGreaterThanOrEqual(10);
    for (const table of tables) {
      const column = table === 'administrations' ? 'id' : 'administration_id';
      let seen = -1;
      const err = await inAppTransaction({ userId: A.userId, administrationId: A.administrationId }, async (c) => {
        const r = await c.query<{ n: number }>(`select count(*)::int as n from ${table} where ${column} = $1`, [B.administrationId]);
        seen = r.rows[0]?.n ?? -1;
        const upd = await c.query(`update ${table} set ${column} = ${column} where ${column} = $1`, [B.administrationId]).catch((e: Error) => e);
        if (!(upd instanceof Error)) expect(upd.rowCount, `${table} update`).toBe(0);
      });
      expect(err, table).toBeUndefined();
      expect(seen, table).toBe(0);
    }
  });

  it('the same idempotency key in A and B are independent', async () => {
    const a = await createLedgerAccount(A.ctx, { code: '4290', name: 'Sleutel A', type: 'expense', idempotencyKey: 'shared-key' });
    const b = await createLedgerAccount(B.ctx, { code: '4290', name: 'Sleutel B', type: 'expense', idempotencyKey: 'shared-key' });
    expect(a.id).not.toBe(b.id);
    expect(b.name).toBe('Sleutel B');
  });
});
