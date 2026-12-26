import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { createAssetDisposalDraft, createDepreciationDraft, createFixedAsset, deleteFixedAsset, getAssetForm, listFixedAssets } from '../../../src/services/belgium/fixed-assets';
import { closeFiscalYear } from '../../../src/services/closing';
import { deleteManualEntryDraft, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { reversePurchaseDocument } from '../../../src/services/purchases';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction } from '../../helpers/db';

// BE30: the register of fixed assets, from a booked purchase to the depreciation, the year closing and the sale.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
let A: Tenant;
let B: Tenant;
const acc = (code: string, t = A) => accountId(t.administrationId, code);
const balances = async (t: Tenant) =>
  Object.fromEntries(
    (await asOwner<{ code: string; n: number }>(`select a.code, sum(l.amount_cents)::int as n from journal_lines l join ledger_accounts a on a.id = l.ledger_account_id where l.administration_id = $1 group by a.code having sum(l.amount_cents) <> 0`, [t.administrationId])).rows.map((r) => [r.code, r.n]),
  );

beforeAll(async () => {
  A = await createBelgianTenant('Activa A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Activa B');
});

describe('the register of fixed assets', () => {
  let car: string;
  let laptop: string;

  it('takes the cost from the booked purchase, with the VAT that is not deductible', async () => {
    const bill = await bookedPurchase(A.ctx, { number: 'AUTO-1', date: '2025-07-01', accountCode: '241000', amountCents: 2_000_000, vatCode: 'I21A50' });
    const { sources, canUseFullFirstYear } = await getAssetForm(A.ctx);
    expect(canUseFullFirstYear).toBe(false);
    // 20.000,00 + half of 4.200,00 VAT.
    expect(sources).toMatchObject([{ purchaseDocumentId: bill.id, openCents: 2_210_000, date: '2025-07-01' }]);
    const a = await createFixedAsset(A.ctx, { name: 'Bestelwagen', purchaseDocumentId: bill.id, assetAccountId: await acc('241000'), inUseOn: '2025-07-01', lifeMonths: 60, residualCents: 210_000, idempotencyKey: 'car' });
    car = a.id;
    expect(a).toMatchObject({ costCents: 2_210_000, depreciationAccount: '241009 Afschrijvingen op rollend materieel', expenseAccount: '630200 Afschrijvingen op vaste activa', bookValueCents: 2_210_000 });
    // 184 of 365 days of 4.000,00.
    expect(a.schedule.map((s) => s.chargeCents)).toEqual([201_644, 400_000, 400_000, 400_000, 400_000, 198_356]);
    expect((await getAssetForm(A.ctx)).sources).toEqual([]);
    await expect(createFixedAsset(A.ctx, { name: 'Nog eens', purchaseDocumentId: bill.id, assetAccountId: await acc('241000'), inUseOn: '2025-07-01', lifeMonths: 60 })).rejects.toThrow('staat al volledig in het register');
  });

  it('one invoice can hold several assets, up to its amount', async () => {
    const bill = await bookedPurchase(A.ctx, { number: 'PC-1', date: '2025-01-01', accountCode: '240100', amountCents: 300_000 });
    const base = { purchaseDocumentId: bill.id, assetAccountId: await acc('240100'), inUseOn: '2025-01-01', rateBps: 2500 };
    laptop = (await createFixedAsset(A.ctx, { ...base, name: 'Laptop', costCents: 200_000 })).id;
    await expect(createFixedAsset(A.ctx, { ...base, name: 'Scherm', costCents: 100_001 })).rejects.toThrow('hoger dan');
    const screen = await createFixedAsset(A.ctx, { ...base, name: 'Scherm' });
    expect(screen.costCents).toBe(100_000);
    await deleteFixedAsset(A.ctx, { id: screen.id });
    expect((await getAssetForm(A.ctx)).sources).toMatchObject([{ openCents: 100_000 }]);
    await createFixedAsset(A.ctx, { ...base, name: 'Scherm' });
  });

  it('refuses what cannot be right', async () => {
    const base = { name: 'Fout', assetAccountId: await acc('230000'), inUseOn: '2025-01-01', costCents: 1000, lifeMonths: 36 };
    await expect(createFixedAsset(A.ctx, { ...base, firstYear: 'full' })).rejects.toThrow('vennootschap');
    await expect(createFixedAsset(A.ctx, { ...base, assetAccountId: await acc('230009') })).rejects.toThrow('vaste activa');
    await expect(createFixedAsset(A.ctx, { ...base, rateBps: 2000 })).rejects.toThrow('niet allebei');
    await expect(createFixedAsset(A.ctx, { ...base, inUseOn: '2023-05-01' })).rejects.toThrow('vorige boekhouding');
    await expect(createFixedAsset(A.ctx, { ...base, costCents: undefined })).rejects.toThrow('aanschafwaarde');
  });

  it('prepares one draft for the year, and counts only what is final', async () => {
    const before = await listFixedAssets(A.ctx, { year: 2025 });
    expect(before).toMatchObject({ dueCents: 201_644 + 50_000 + 25_000, draftCents: 0, yearClosed: false });
    const draft = await createDepreciationDraft(A.ctx, { year: 2025 });
    expect(draft).toMatchObject({ status: 'draft', date: '2025-12-31', description: 'Afschrijvingen 2025', debitCents: 276_644, differenceCents: 0 });
    expect(await listFixedAssets(A.ctx, { year: 2025 })).toMatchObject({ dueCents: 276_644, draftCents: 276_644 });
    await expect(createDepreciationDraft(A.ctx, { year: 2025 })).rejects.toThrow('geen afschrijving meer');
    await expect(deleteFixedAsset(A.ctx, { id: car })).rejects.toThrow('al geboekt');

    // Without its draft the depreciation is open again.
    await deleteManualEntryDraft(A.ctx, { id: draft.id });
    const again = await createDepreciationDraft(A.ctx, { year: 2025 });
    await postManualEntry(A.ctx, { id: again.id });
    const after = await listFixedAssets(A.ctx, { year: 2025 });
    expect(after).toMatchObject({ dueCents: 0, earlierYearsOpen: [] });
    expect(after.comparison.every((c) => c.differenceCents === 0)).toBe(true);
    expect(after.comparison.map((c) => [c.account.slice(0, 6), c.ledgerCents])).toEqual([['240100', 300_000], ['240109', -75_000], ['241000', 2_210_000], ['241009', -201_644]]);
    expect((await balances(A))['630200']).toBe(276_644);
  });

  it('a reversed depreciation is open again', async () => {
    const { items } = await listFixedAssets(A.ctx, { year: 2025 });
    const entry = items.find((i) => i.id === car)!.bookings[0]!.manualEntryId;
    await reverseManualEntry(A.ctx, { id: entry, date: '2025-12-31' });
    expect((await listFixedAssets(A.ctx, { year: 2025 })).dueCents).toBe(276_644);
    await postManualEntry(A.ctx, { id: (await createDepreciationDraft(A.ctx, { year: 2025 })).id });
    expect((await balances(A))['241009']).toBe(-201_644);
  });

  it('a sale leaves only the gain, and needs the earlier depreciation first', async () => {
    await expect(createAssetDisposalDraft(A.ctx, { id: laptop, kind: 'sale', date: '2027-03-01', proceedsCents: 1 })).rejects.toThrow('Boek eerst de afschrijving van 2026');
    await expect(createAssetDisposalDraft(A.ctx, { id: laptop, kind: 'scrapping', date: '2026-03-01', proceedsCents: 1 })).rejects.toThrow('brengt niets op');
    // The book value is 1.500,00; the sale brings in 1.800,00.
    const draft = await createAssetDisposalDraft(A.ctx, { id: laptop, kind: 'sale', date: '2026-03-01', proceedsCents: 180_000 });
    await expect(createAssetDisposalDraft(A.ctx, { id: laptop, kind: 'scrapping', date: '2026-03-01' })).rejects.toThrow('al een verkoop');
    await postManualEntry(A.ctx, { id: draft.id });
    expect(await balances(A)).toMatchObject({ '743000': 180_000, '741000': -30_000, '240100': 100_000, '240109': -25_000 });
    const y = await listFixedAssets(A.ctx, { year: 2026 });
    expect(y.items.find((i) => i.id === laptop)).toMatchObject({ bookValueCents: 0, disposal: { kind: 'sale', status: 'posted' } });
    // No depreciation in the year of the sale: only the van and the screen.
    expect(y.dueCents).toBe(425_000);
    expect(y.comparison.every((c) => c.differenceCents === 0)).toBe(true);
  });

  it('scrapping takes the book value as a loss', async () => {
    const screen = (await listFixedAssets(A.ctx, { year: 2026 })).items.find((i) => i.name === 'Scherm')!;
    await postManualEntry(A.ctx, { id: (await createAssetDisposalDraft(A.ctx, { id: screen.id, kind: 'scrapping', date: '2026-04-01' })).id });
    const b = await balances(A);
    expect(b['641000']).toBe(75_000);
    expect(b['240100']).toBeUndefined();
  });

  it('shows an amount on an asset account that is not in the register, and a purchase that was reversed', async () => {
    const bill = await bookedPurchase(A.ctx, { number: 'STOEL-1', date: '2026-02-01', accountCode: '240000', amountCents: 50_000 });
    const line = async () => (await listFixedAssets(A.ctx, { year: 2026 })).comparison.find((c) => c.account.startsWith('240000'));
    expect(await line()).toMatchObject({ registerCents: 0, ledgerCents: 50_000, differenceCents: 50_000 });
    const chair = await createFixedAsset(A.ctx, { name: 'Stoel', purchaseDocumentId: bill.id, assetAccountId: await acc('240000'), inUseOn: '2026-02-01', lifeMonths: 120 });
    expect((await line())!.differenceCents).toBe(0);
    await reversePurchaseDocument(A.ctx, { id: bill.id, date: '2026-02-02' });
    expect((await listFixedAssets(A.ctx, { year: 2026 })).items.find((i) => i.id === chair.id)!.purchaseReversed).toBe(true);
    expect((await line())!.differenceCents).toBe(-50_000);
  });
});

describe('a sole proprietorship and a closed year', () => {
  it('may take a whole first year, goes on from earlier books and refuses a closed year', async () => {
    const C = await createBelgianTenant('Activa C');
    await bookedPurchase(C.ctx, { number: 'KOST-1', date: '2025-02-01', accountCode: '612000', amountCents: 1000 });
    const base = { assetAccountId: await acc('230000', C), lifeMonths: 36 };
    const old = await createFixedAsset(C.ctx, { ...base, name: 'Machine', costCents: 90_000, inUseOn: '2024-03-01', openingDepreciatedCents: 30_000, openingYear: 2024 });
    expect(old.schedule.map((s) => [s.year, s.chargeCents])).toEqual([[2025, 30_000], [2026, 30_000]]);
    await createFixedAsset(C.ctx, { ...base, name: 'Pers', costCents: 60_000, inUseOn: '2025-10-01', firstYear: 'full' });
    expect((await listFixedAssets(C.ctx, { year: 2025 })).dueCents).toBe(50_000);
    for (const quarter of [1, 2, 3, 4]) await closeVatPeriod(C.ctx, { year: 2025, quarter });
    await closeFiscalYear(C.ctx, { year: 2025 });
    expect(await listFixedAssets(C.ctx, { year: 2026 })).toMatchObject({ yearClosed: false, earlierYearsOpen: [{ year: 2025, amountCents: 50_000 }] });
    await expect(createDepreciationDraft(C.ctx, { year: 2025 })).rejects.toThrow('Boekjaar 2025 is afgesloten');
  });
});

describe('isolation', () => {
  it('B sees and changes nothing of A, and a Dutch administration has no register', async () => {
    const { items } = await listFixedAssets(A.ctx, { year: 2026 });
    expect((await listFixedAssets(B.ctx, { year: 2026 })).items).toEqual([]);
    await expect(createAssetDisposalDraft(B.ctx, { id: items[0]!.id, kind: 'scrapping', date: '2026-05-01' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(deleteFixedAsset(B.ctx, { id: items[0]!.id })).rejects.toMatchObject({ code: 'not_found' });
    await expect(createFixedAsset(B.ctx, { name: 'Van A', assetAccountId: await acc('230000'), costCents: 1000, inUseOn: '2026-01-01', lifeMonths: 36 })).rejects.toThrow('vaste activa');
    await expect(listFixedAssets({ ...B.ctx, administrationId: A.administrationId }, { year: 2026 })).rejects.toMatchObject({ code: 'forbidden' });
    for (const table of ['fixed_assets', 'fixed_asset_bookings']) {
      await inAppTransaction(B, async (c) => expect((await c.query(`select * from ${table} where administration_id = $1`, [A.administrationId])).rows).toEqual([]));
    }
    const NL = await createTenant('Activa NL');
    await expect(listFixedAssets(NL.ctx, { year: 2026 })).rejects.toThrow('Belgische');
  });
});
