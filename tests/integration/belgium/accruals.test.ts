import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAccrualDraft, deleteAccrualDraft, getAccrualSource, listAccruals, postAccrual, reverseAccrual } from '../../../src/services/belgium/accruals';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { getBelgianVatReport } from '../../../src/services/belgium/reports';
import { closeFiscalYear } from '../../../src/services/closing';
import { deleteManualEntryDraft, getManualEntry, postManualEntry, reverseManualEntry, updateManualEntryDraft } from '../../../src/services/manual-entries';
import { deletePurchaseDocumentDraft, reversePurchaseDocument } from '../../../src/services/purchases';
import { belgianCustomer, bookedPurchase, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { asOwner, createTenant, inAppTransaction } from '../../helpers/db';
import { finalInvoice } from '../../helpers/sales';

// BE31: a part of a booking goes to another year with two entries that belong together.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
let A: Tenant;
let B: Tenant;
let bill: Awaited<ReturnType<typeof bookedPurchase>>;

/** Balances per account at the end of a day. */
async function at(date: string, t = A) {
  const r = await asOwner<{ code: string; n: number }>(
    `select a.code, sum(l.amount_cents)::int as n from journal_entries e join journal_lines l on l.entry_id = e.id join ledger_accounts a on a.id = l.ledger_account_id where e.administration_id = $1 and e.date <= $2 group by 1 having sum(l.amount_cents) <> 0`,
    [t.administrationId, date],
  );
  return Object.fromEntries(r.rows.map((x) => [x.code, x.n]));
}
const count = async () => (await asOwner<{ n: number }>(`select count(*)::int as n from manual_entries where administration_id = $1`, [A.administrationId])).rows[0]!.n;

beforeAll(async () => {
  A = await createBelgianTenant('Overlopend A');
  B = await createBelgianTenant('Overlopend B');
  await completeBelgianSeller(A.ctx);
  // 1.200,00 + the half of 252,00 VAT that is not deductible.
  bill = await bookedPurchase(A.ctx, { number: 'LEASE-1', date: '2025-12-01', accountCode: '614100', amountCents: 120_000, vatCode: 'I21A50' });
});

describe('an amount over two years', () => {
  it('moves the part of the next year, without deductible VAT, and leaves the VAT boxes alone', async () => {
    const source = await getAccrualSource(A.ctx, bill.journalEntryId!);
    expect(source.accounts).toMatchObject([{ code: '614100', bookedCents: 132_600, openCents: 132_600 }]);
    const vat = async () => [await getBelgianVatReport(A.ctx, { year: 2025 }), await getBelgianVatReport(A.ctx, { year: 2026 })].map((r) => r.grids);
    const before = await vat();
    // December 2025 to November 2026: 334 of 365 days are in 2026.
    const a = await createAccrualDraft(A.ctx, { journalEntryId: source.journalEntryId, direction: 'next', period: { from: '2025-12-01', to: '2026-11-30' }, idempotencyKey: 'lease' });
    expect(a).toMatchObject({ year: 2025, amountCents: 121_338, status: 'draft', account: '614100 Autokosten', sourceReversed: false });
    expect(await at('2026-12-31')).toMatchObject({ '614100': 132_600 });
    await postAccrual(A.ctx, { id: a.id });
    expect(await at('2025-12-31')).toMatchObject({ '614100': 11_262, '490000': 121_338 });
    const after = await at('2026-12-31');
    expect([after['614100'], after['490000']]).toEqual([132_600, undefined]);
    expect(await vat()).toEqual(before);
    await expect(createAccrualDraft(A.ctx, { journalEntryId: source.journalEntryId, direction: 'next', amountCents: 11_263 })).rejects.toThrow('hoger');
  });

  it('keeps the two entries together', async () => {
    const [a] = (await listAccruals(A.ctx, { year: 2025 })).items;
    await expect(reverseManualEntry(A.ctx, { id: a!.firstManualEntryId, date: '2025-12-31' })).rejects.toThrow('hoort bij een andere');
    await reverseAccrual(A.ctx, { id: a!.id });
    expect(await at('2025-12-31')).toMatchObject({ '614100': 132_600 });
    expect((await listAccruals(A.ctx, { year: 2025 })).items[0]!.status).toBe('reversed');

    const n = await count();
    const again = await createAccrualDraft(A.ctx, { journalEntryId: a!.source.journalEntryId, direction: 'next', amountCents: 132_600 });
    expect((await getManualEntry(A.ctx, again.secondManualEntryId)).warnings.map((w) => w.code)).toContain('accrual_pair');
    for (const id of [again.firstManualEntryId, again.secondManualEntryId]) {
      await expect(postManualEntry(A.ctx, { id })).rejects.toThrow('hoort bij een andere');
      await expect(updateManualEntryDraft(A.ctx, { id, date: '2025-12-30' })).rejects.toThrow('hoort bij een andere');
      await expect(deleteManualEntryDraft(A.ctx, { id })).rejects.toThrow('hoort bij een andere');
    }
    expect(await count()).toBe(n + 2);
    await deleteAccrualDraft(A.ctx, { id: again.id });
    expect(await count()).toBe(n);
  });

  it('moves income, and a part to the year before the booking', async () => {
    const customer = await belgianCustomer(A.ctx, { vatId: 'BE0876543270' });
    const early = await finalInvoice(A.ctx, customer.id, { invoiceDate: '2025-12-20', amountCents: 50_000 });
    await postAccrual(A.ctx, { id: (await createAccrualDraft(A.ctx, { journalEntryId: early.journalEntryId!, direction: 'next', amountCents: 30_000 })).id });
    const late = await finalInvoice(A.ctx, customer.id, { invoiceDate: '2026-01-05', amountCents: 40_000 });
    await postAccrual(A.ctx, { id: (await createAccrualDraft(A.ctx, { journalEntryId: late.journalEntryId!, direction: 'previous', amountCents: 25_000 })).id });
    const water = await bookedPurchase(A.ctx, { number: 'WATER-1', date: '2026-01-15', accountCode: '612500', amountCents: 9_000 });
    const cost = await createAccrualDraft(A.ctx, { journalEntryId: water.journalEntryId!, direction: 'previous', period: { from: '2025-12-17', to: '2026-01-15' } });
    expect(cost).toMatchObject({ year: 2025, amountCents: 4_500 });
    await postAccrual(A.ctx, { id: cost.id });
    // Income 500 - 300 + 250; cost 45 for December.
    expect(await at('2025-12-31')).toMatchObject({ '700000': -45_000, '493000': -30_000, '491000': 25_000, '612500': 4_500, '492000': -4_500 });
    const y = await at('2026-12-31');
    expect([y['700000'], y['493000'], y['491000'], y['612500'], y['492000']]).toEqual([-90_000, undefined, undefined, 9_000, undefined]);
  });

  it('warns when the source is reversed later, and does not make such a draft final', async () => {
    const doc = await bookedPurchase(A.ctx, { number: 'TV-1', date: '2025-11-01', accountCode: '612200', amountCents: 10_000 });
    const a = await createAccrualDraft(A.ctx, { journalEntryId: doc.journalEntryId!, direction: 'next', amountCents: 5_000 });
    const replacement = await reversePurchaseDocument(A.ctx, { id: doc.id, date: '2025-11-02' });
    await deletePurchaseDocumentDraft(A.ctx, { id: replacement.id });
    expect((await listAccruals(A.ctx, { year: 2025 })).items.find((x) => x.id === a.id)!.sourceReversed).toBe(true);
    await expect(postAccrual(A.ctx, { id: a.id })).rejects.toThrow('tegengeboekt of gecrediteerd');
    await expect(createAccrualDraft(A.ctx, { journalEntryId: doc.journalEntryId!, direction: 'next', amountCents: 1 })).rejects.toThrow('tegengeboekt of gecrediteerd');
    await deleteAccrualDraft(A.ctx, { id: a.id });
  });

  it('a closed year refuses the entry and its reversal', async () => {
    await closeVatPeriod(A.ctx, { year: 2025, quarter: 4 });
    const open = await createAccrualDraft(A.ctx, { journalEntryId: bill.journalEntryId!, direction: 'next', amountCents: 100 });
    await closeFiscalYear(A.ctx, { year: 2025 });
    await expect(postAccrual(A.ctx, { id: open.id })).rejects.toThrow(/afgesloten/);
    await expect(createAccrualDraft(A.ctx, { journalEntryId: bill.journalEntryId!, direction: 'next', amountCents: 100 })).rejects.toThrow('Boekjaar 2025 is afgesloten');
    const posted = (await listAccruals(A.ctx, { year: 2025 })).items.find((x) => x.status === 'posted')!;
    await expect(reverseAccrual(A.ctx, { id: posted.id })).rejects.toThrow('Boekjaar 2025 is afgesloten');
  });
});

describe('isolation', () => {
  it('B sees and changes nothing of A, and a Dutch administration has no accruals', async () => {
    const { items } = await listAccruals(A.ctx, { year: 2025 });
    expect((await listAccruals(B.ctx, { year: 2025 })).items).toEqual([]);
    for (const act of [postAccrual, reverseAccrual, deleteAccrualDraft]) await expect(act(B.ctx, { id: items[0]!.id })).rejects.toMatchObject({ code: 'not_found' });
    await expect(getAccrualSource(B.ctx, bill.journalEntryId!)).rejects.toMatchObject({ code: 'not_found' });
    await expect(listAccruals({ ...B.ctx, administrationId: A.administrationId }, { year: 2025 })).rejects.toMatchObject({ code: 'forbidden' });
    await inAppTransaction(B, async (c) => expect((await c.query('select * from accruals where administration_id = $1', [A.administrationId])).rows).toEqual([]));
    await expect(listAccruals((await createTenant('Overlopend NL')).ctx, { year: 2025 })).rejects.toThrow('Belgische');
  });
});
