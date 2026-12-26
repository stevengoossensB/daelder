import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { createFixedAsset } from '../../src/services/belgium/fixed-assets';
import { createManualEntryDraft, deleteManualEntryDraft } from '../../src/services/manual-entries';
import { type YearCheckView, explainFinding, getYearCheck, withdrawExplanation } from '../../src/services/year-check';
import { ingCsv } from '../helpers/bank';
import { bookedPurchase, createBelgianTenant } from '../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';

// BE32: the yearly check, for a Belgian and a Dutch administration. The year 2025 is over.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const IBAN = 'NL13TEST0123456789';
const keys = (c: YearCheckView) => c.steps.flatMap((s) => s.findings.filter((f) => !f.explanation).map((f) => f.key.replace(/:[0-9a-f-]{36}/, '')));
const finding = (c: YearCheckView, key: string) => c.steps.flatMap((s) => s.findings).find((f) => f.key.startsWith(key))!;
const check = (t: Tenant) => getYearCheck(t.ctx, { year: 2025 });

let BE: Tenant;
let NL: Tenant;

async function importTxs(t: Tenant, txs: Parameters<typeof ingCsv>[1], opening: number) {
  const { bankAccountId } = await importBankFile(t.ctx, { filename: 'ing.csv', bytes: ingCsv(IBAN, txs, opening) });
  return (await listBankTransactions(t.ctx, { bankAccountId, status: 'unprocessed', limit: 100 })).items;
}

const suspense = (t: Tenant) => asOwner<{ id: string }>(`select id from ledger_accounts where administration_id = $1 and system_role = 'suspense'`, [t.administrationId]);
const toSuspense = async (t: Tenant, id: string) => bookBankTransaction(t.ctx, { id, booking: { type: 'direct', ledgerAccountId: (await suspense(t)).rows[0]!.id } });

beforeAll(async () => {
  BE = await createBelgianTenant('Controle BE');
  NL = await createTenant('Controle NL');
});

describe('a Belgian year', () => {
  it('starts empty, and shows the bank, the documents and the accounts that need work', async () => {
    expect(await check(BE)).toMatchObject({ next: 'close' });
    const txs = await importTxs(BE, [{ date: '2025-01-10', amountCents: -5000, name: 'Winkel' }, { date: '2025-01-11', amountCents: -300, name: 'Bank' }, { date: '2025-01-12', amountCents: 700 }, { date: '2025-01-13', amountCents: -900 }], 100_000);
    // The second file starts 4,00 lower than where the first one ended.
    await importTxs(BE, [{ date: '2025-03-01', amountCents: 100 }], 94_100);
    let c = await check(BE);
    expect(c.next).toBe('bank');
    expect(finding(c, 'bank_unprocessed')).toMatchObject({ severity: 'todo', message: expect.stringContaining('5 transacties zijn') });
    expect(finding(c, 'bank_months').message).toContain('februari, april, mei');
    expect(finding(c, 'bank_gap')).toMatchObject({ fingerprint: '-400' });

    const tx = (amount: number) => txs.find((t) => t.amountCents === amount)!.id;
    const direct = async (id: string, code: string) => bookBankTransaction(BE.ctx, { id, booking: { type: 'direct', ledgerAccountId: await accountId(BE.administrationId, code), vatCodeId: await vatCodeId(BE.administrationId, 'IGEEN') } });
    await direct(tx(-5000), '612000');
    await direct(tx(-300), '657000');
    await toSuspense(BE, tx(700));
    await bookBankTransaction(BE.ctx, { id: tx(-900), booking: { type: 'transfer' } });
    c = await check(BE);
    // The bank costs have no document of their own.
    expect(finding(c, 'without_document')).toMatchObject({ fingerprint: '1:5000' });
    expect(finding(c, 'suspense')).toMatchObject({ fingerprint: '-700' });
    expect(finding(c, 'transfers')).toMatchObject({ fingerprint: '900' });
    expect(keys(c).filter((k) => k.startsWith('vat'))).toEqual(['vat:2025-03-31', 'vat:2025-06-30', 'vat:2025-09-30', 'vat:2025-12-31']);
  });

  it('an explanation has a reason and a name, and lapses when the facts change', async () => {
    const f = finding(await check(BE), 'suspense');
    const input = { year: 2025, key: f.key, fingerprint: f.fingerprint, reason: 'Waarborg, komt terug in 2026' };
    const c = await explainFinding(BE.ctx, input);
    expect(finding(c, 'suspense').explanation).toMatchObject({ reason: input.reason, by: 'Controle BE' });
    expect(keys(c)).not.toContain('suspense');
    await expect(explainFinding(BE.ctx, { ...input, fingerprint: '1' })).rejects.toThrow('intussen veranderd');
    const todo = finding(c, 'bank_unprocessed');
    await expect(explainFinding(BE.ctx, { ...input, key: todo.key, fingerprint: todo.fingerprint })).rejects.toThrow('los je op');

    const last = (await listBankTransactions(BE.ctx, { status: 'unprocessed', limit: 10 })).items[0]!;
    await toSuspense(BE, last.id);
    expect(finding(await check(BE), 'suspense')).toMatchObject({ fingerprint: '-800', explanation: null, outdatedExplanation: { reason: input.reason } });
    expect(finding(await withdrawExplanation(BE.ctx, { year: 2025, key: f.key }), 'suspense').outdatedExplanation).toBeNull();
  });

  it('includes the fixed assets and drafts of the end of the year', async () => {
    const bill = await bookedPurchase(BE.ctx, { number: 'JC-1', date: '2025-07-01', accountCode: '240100', amountCents: 100_000 });
    expect(finding(await check(BE), 'asset_register').message).toContain('240100');
    await createFixedAsset(BE.ctx, { name: 'Server', purchaseDocumentId: bill.id, assetAccountId: await accountId(BE.administrationId, '240100'), inUseOn: '2025-07-01', lifeMonths: 36 });
    const c = await check(BE);
    expect(keys(c)).toContain('depreciation');
    expect(keys(c)).not.toContain('asset_register');
  });
});

describe('a Dutch year', () => {
  it('has the same steps without the Belgian registers', async () => {
    const txs = await importTxs(NL, [{ date: '2025-11-03', amountCents: -2500 }], 50_000);
    await toSuspense(NL, txs[0]!.id);
    const draft = await createManualEntryDraft(NL.ctx, { date: '2025-12-31', description: 'Nog af te werken', lines: [{ ledgerAccountId: await accountId(NL.administrationId, '4900'), amountCents: 100 }, { ledgerAccountId: await accountId(NL.administrationId, '4930'), amountCents: -100 }] });
    const c = await check(NL);
    expect(keys(c)).toEqual(['bank_months', 'suspense', 'draft_manual_entries', 'vat:2025-12-31', 'close_year']);
    expect(finding(c, 'bank_months').fingerprint).toBe('12');
    await deleteManualEntryDraft(NL.ctx, { id: draft.id });
    expect(keys(await check(NL))).not.toContain('draft_manual_entries');
    // The running year does not have to be closed yet.
    const now = await getYearCheck(NL.ctx, { year: Number(today().slice(0, 4)) });
    expect(now.steps.find((s) => s.step === 'close')!.findings.map((f) => f.key)).not.toContain('close_year');
  });
});

describe('isolation', () => {
  it('one administration does not see or explain the findings of another', async () => {
    const f = finding(await check(BE), 'suspense');
    await explainFinding(BE.ctx, { year: 2025, key: f.key, fingerprint: f.fingerprint, reason: 'Alleen van BE' });
    expect(finding(await check(NL), 'suspense').explanation).toBeNull();
    await withdrawExplanation(NL.ctx, { year: 2025, key: f.key });
    expect(finding(await check(BE), 'suspense').explanation).not.toBeNull();
    await expect(getYearCheck({ ...NL.ctx, administrationId: BE.administrationId }, { year: 2025 })).rejects.toMatchObject({ code: 'forbidden' });
    await inAppTransaction(NL, async (c) => expect((await c.query('select * from year_check_explanations where administration_id = $1', [BE.administrationId])).rows).toEqual([]));
  });
});
