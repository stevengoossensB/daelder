import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { createCurrencyAccount, createCurrencyMovement, createCurrencyValuation, listCurrencyAccounts, setCurrencyStatement } from '../../../src/services/belgium/currency';
import { bookPurchaseDocument, getPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../../src/services/purchases';
import { getManualEntry, postManualEntry } from '../../../src/services/manual-entries';
import { createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../../helpers/db';
import { ublBytes } from '../../helpers/ubl';

// BE39: accounts and loans in a foreign currency beside the journal in euro.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
let bank: string;

const codes = async (entry: string) => {
  const e = await getManualEntry(A.ctx, entry);
  const r = await asOwner<{ id: string; code: string }>('select id, code from ledger_accounts where administration_id = $1', [A.administrationId]);
  return Object.fromEntries(e.lines.map((l) => [r.rows.find((x) => x.id === l.ledgerAccountId)!.code, l.amountCents]));
};
const last = async (year = 2026) => (await listCurrencyAccounts(A.ctx, { year })).accounts.find((a) => a.id === bank)!.movements.at(-1)!;

beforeAll(async () => {
  A = await createBelgianTenant('Valuta A');
  B = await createBelgianTenant('Valuta B');
  bank = (await createCurrencyAccount(A.ctx, { name: 'Dollarrekening', kind: 'bank', currency: 'USD' })).id;
});

describe('foreign currency', () => {
  it('books a conversion, a payment and a purchase with the realised difference apart', async () => {
    const base = { accountId: bank, foreignCents: 100_000 };
    await expect(createCurrencyMovement(A.ctx, { ...base, date: '2026-01-05', description: 'Te vroeg', direction: 'out', counterpart: { type: 'transfer' }, euroCents: 1 })).rejects.toThrow('nog niets');
    await expect(createCurrencyMovement(A.ctx, { ...base, date: '2026-01-05', description: 'Zonder koers', direction: 'in', counterpart: { type: 'transfer' } })).rejects.toThrow('koers met haar bron');
    let v = await createCurrencyMovement(A.ctx, { ...base, date: '2026-01-05', description: 'Omwisseling', direction: 'in', counterpart: { type: 'transfer' }, euroCents: 90_000 });
    expect(v.accounts[0]).toMatchObject({ ledgerAccount: '550501 Dollarrekening (USD)', foreignCents: 100_000, costCents: 90_000 });
    const first = v.accounts[0]!.movements[0]!;
    expect(await codes(first.manualEntryId!)).toEqual({ '550501': 90_000, '580000': -90_000 });
    await postManualEntry(A.ctx, { id: first.manualEntryId! });

    // 250,00 USD at 1,25 is 200,00; it cost 225,00
    v = await createCurrencyMovement(A.ctx, { accountId: bank, date: '2026-02-01', description: 'Software', direction: 'out', foreignCents: 25_000, counterpart: { type: 'account', ledgerAccountId: await accountId(A.administrationId, '612300') }, rate: { rateE6: 1_250_000, source: 'ECB' } });
    const software = await last();
    expect(software).toMatchObject({ euroCents: -22_500, realisedCents: 2_500, rateSource: 'ECB' });
    expect(await codes(software.manualEntryId!)).toEqual({ '550501': -22_500, '612300': 20_000, '654000': 2_500 });
    await postManualEntry(A.ctx, { id: software.manualEntryId! });
    await expect(createCurrencyMovement(A.ctx, { ...base, date: '2026-01-31', description: 'Achteraf', direction: 'in', counterpart: { type: 'transfer' }, euroCents: 1 })).rejects.toThrow('volgorde van datum');
    await expect(createCurrencyMovement(A.ctx, { ...base, date: '2026-03-01', description: 'Te veel', direction: 'out', counterpart: { type: 'transfer' }, euroCents: 1 })).rejects.toThrow('meer dan');

    const doc = await uploadPurchaseDocument(A.ctx, { filename: 'factuur.xml', bytes: ublBytes({ id: 'US-1', issueDate: '2026-03-01', buyer: { vatId: null } }) });
    await updatePurchaseDocumentDraft(A.ctx, { id: doc.id, newSupplier: { companyName: 'Example Inc', countryCode: 'US' }, currency: 'USD', fxRateE6: 1_000_000, dueDate: '2026-03-31', description: 'Dienst', lines: [{ description: 'Dienst', ledgerAccountId: await accountId(A.administrationId, '612300'), vatCodeId: await vatCodeId(A.administrationId, 'IGEEN'), amountCents: 25_000, foreignAmountCents: 25_000 }] });
    await bookPurchaseDocument(A.ctx, { id: doc.id });
    await createCurrencyMovement(A.ctx, { accountId: bank, date: '2026-03-20', description: 'Betaling US-1', direction: 'out', foreignCents: 25_000, counterpart: { type: 'purchase', purchaseDocumentId: doc.id } });
    const paid = await last();
    expect(await codes(paid.manualEntryId!)).toEqual({ '550501': -22_500, '440000': 25_000, '654000': -2_500 });
    await postManualEntry(A.ctx, { id: paid.manualEntryId! });
    expect(await getPurchaseDocument(A.ctx, doc.id)).toMatchObject({ paid: true });
    v = await setCurrencyStatement(A.ctx, { accountId: bank, date: '2026-03-31', foreignCents: 50_000 });
    expect(v.accounts[0]!.statement).toMatchObject({ differenceCents: 0 });
    expect(v).toMatchObject({ realisedCents: 0, warnings: [] });
    expect((await setCurrencyStatement(A.ctx, { accountId: bank, date: '2026-03-31', foreignCents: 50_001 })).warnings[0]).toContain('afschrift');
  });

  it('values all accounts in one currency together, and takes it back on 1 January', async () => {
    const loan = (await createCurrencyAccount(A.ctx, { name: 'Dollarlening', kind: 'loan', currency: 'USD' })).id;
    await createCurrencyMovement(A.ctx, { accountId: loan, date: '2026-06-01', description: 'Geleend', direction: 'out', foreignCents: 10_000, counterpart: { type: 'transfer' }, rate: { rateE6: 1_000_000, source: 'ECB' } });
    // 500,00 USD cost 450,00 and is worth 400,00; the loan of 100,00 is worth 80,00 instead of 100,00
    let v = await createCurrencyValuation(A.ctx, { year: 2026, currency: 'USD', rate: { rateE6: 1_250_000, source: 'ECB 31-12' } });
    expect(v.valuations).toEqual([{ currency: 'USD', rateE6: 1_250_000, rateSource: 'ECB 31-12', status: 'draft', netCents: -3_000 }]);
    const booked = await last();
    expect(await codes(booked.manualEntryId!)).toEqual({ '550501': -5_000, '173501': 2_000, '655000': 3_000 });
    const back = await last(2027);
    expect(back.date).toBe('2027-01-01');
    expect(await codes(back.manualEntryId!)).toEqual({ '550501': 5_000, '173501': -2_000, '655000': -3_000 });
    await expect(createCurrencyValuation(A.ctx, { year: 2026, currency: 'USD', rate: { rateE6: 1, source: 'ECB' } })).rejects.toMatchObject({ code: 'conflict' });
    v = await listCurrencyAccounts(A.ctx, { year: 2026 });
    expect(v.accounts.map((a) => [a.foreignCents, a.costCents])).toEqual([[50_000, 45_000], [-10_000, -10_000]]);

    // A gain waits on the balance sheet.
    const chf = (await createCurrencyAccount(A.ctx, { name: 'Frankrekening', kind: 'bank', currency: 'CHF' })).id;
    await createCurrencyMovement(A.ctx, { accountId: chf, date: '2026-05-01', description: 'Omwisseling', direction: 'in', foreignCents: 10_000, counterpart: { type: 'transfer' }, euroCents: 9_000 });
    v = await createCurrencyValuation(A.ctx, { year: 2026, currency: 'CHF', rate: { rateE6: 1_000_000, source: 'ECB' } });
    const gain = v.accounts.find((a) => a.id === chf)!.movements.at(-1)!;
    expect(await codes(gain.manualEntryId!)).toEqual({ [v.accounts.find((a) => a.id === chf)!.ledgerAccount.slice(0, 6)]: 1_000, '493000': -1_000 });
  });

  it('starts from a balance that is already in the books, and stays within one administration', async () => {
    await expect(createCurrencyAccount(A.ctx, { name: 'Oud', kind: 'bank', currency: 'USD', opening: { date: '2025-12-31', foreignCents: 1, euroCents: 1 } })).rejects.toThrow('Kies de rekening');
    await expect(createCurrencyAccount(A.ctx, { name: 'Fout', kind: 'loan', currency: 'USD', ledgerAccountId: await accountId(A.administrationId, '570000') })).rejects.toThrow('vrije rekening');
    const id = (await createCurrencyAccount(A.ctx, { name: 'Dollarkas', kind: 'bank', currency: 'USD', ledgerAccountId: await accountId(A.administrationId, '570000'), opening: { date: '2025-12-31', foreignCents: 1_000, euroCents: 900 } })).id;
    const v = await listCurrencyAccounts(A.ctx, { year: 2025 });
    expect(v.accounts.find((a) => a.id === id)).toMatchObject({ foreignCents: 1_000, costCents: 900, ledgerDifferenceCents: -900 });
    await expect(createCurrencyMovement(B.ctx, { accountId: bank, date: '2026-07-01', description: 'Niet van mij', direction: 'in', foreignCents: 1, counterpart: { type: 'transfer' }, euroCents: 1 })).rejects.toMatchObject({ code: 'not_found' });
    await expect(setCurrencyStatement(B.ctx, { accountId: bank, date: '2026-07-01', foreignCents: 1 })).rejects.toMatchObject({ code: 'not_found' });
    expect((await listCurrencyAccounts(B.ctx, { year: 2026 })).accounts).toEqual([]);
    for (const [table, values] of [['currency_accounts', `(administration_id, name, kind, currency, ledger_account_id, created_by_user_id) values ($1, 'x', 'bank', 'USD', $2, $3)`], ['currency_movements', `(administration_id, currency_account_id, kind, date, description, foreign_cents, euro_cents, created_by_user_id) values ($1, $2, 'opening', '2026-01-01', 'x', 1, 1, $3)`]] as const) {
      await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
        expect((await c.query(`select * from ${table}`)).rows).toEqual([]);
        await expect(c.query(`insert into ${table} ${values}`, [A.administrationId, bank, A.userId])).rejects.toThrow(/row-level security/);
      });
    }
  });
});
