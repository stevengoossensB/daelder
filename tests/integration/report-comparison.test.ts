import '../helpers/storage';
import { describe, expect, it } from 'vitest';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { getBalanceSheet, getProfitAndLoss } from '../../src/services/reports';
import { createBelgianTenant } from '../helpers/belgium';
import { accountId, createTenant } from '../helpers/db';

// BE96: the year before next to profit and loss and the balance sheet, for both countries.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
async function book(t: Tenant, date: string, debit: string, credit: string, cents: number) {
  const line = async (code: string, amountCents: number) => ({ ledgerAccountId: await accountId(t.administrationId, code), amountCents });
  const d = await createManualEntryDraft(t.ctx, { date, description: 'Beweging', lines: [await line(debit, cents), await line(credit, 0 - cents)] });
  await postManualEntry(t.ctx, { id: d.id });
}

describe.each([
  ['Belgian', () => createBelgianTenant('Vergelijking BE'), '570000', '700000', '612300'],
  ['Dutch', () => createTenant('Vergelijking NL'), '1190', '8000', '4500'],
] as const)('a %s administration', (_, make, cash, revenue, cost) => {
  it('shows last year from the second year on, and nothing extra without the question', async () => {
    const t = await make();
    await book(t, '2024-05-10', cash, revenue, 30_000);
    await book(t, '2025-04-10', cash, revenue, 50_000);
    await book(t, '2025-08-10', cost, cash, 10_000);

    expect(await getProfitAndLoss(t.ctx, { year: 2025 })).not.toHaveProperty('comparison');
    expect((await getProfitAndLoss(t.ctx, { year: 2024, compare: true })).comparison).toBeNull();
    const year = (await getProfitAndLoss(t.ctx, { year: 2025, compare: true })).comparison!;
    expect(year).toMatchObject({ period: { from: '2024-01-01', to: '2024-12-31' }, complete: false, revenueTotalCents: 30_000, expenseTotalCents: 0, resultCents: 30_000 });
    expect(year.revenue).toMatchObject([{ code: revenue, amountCents: 50_000, previousCents: 30_000, differenceCents: 20_000 }]);
    expect(year.expenses).toMatchObject([{ code: cost, amountCents: 10_000, previousCents: 0, differenceCents: 10_000 }]);
    expect((await getProfitAndLoss(t.ctx, { year: 2025, quarter: 3, compare: true })).comparison).toMatchObject({ period: { from: '2024-07-01', to: '2024-09-30' }, complete: true, revenueTotalCents: 0 });

    expect(await getBalanceSheet(t.ctx, { date: '2025-12-31' })).not.toHaveProperty('comparison');
    expect((await getBalanceSheet(t.ctx, { date: '2024-12-31', compare: true })).comparison).toBeNull();
    const balance = (await getBalanceSheet(t.ctx, { date: '2025-12-31', compare: true })).comparison!;
    expect(balance).toMatchObject({ date: '2024-12-31', assetsCents: 30_000, currentYearResultCents: 30_000, liabilitiesAndEquityCents: 30_000 });
    expect(balance.assets).toMatchObject([{ code: cash, amountCents: 70_000, previousCents: 30_000, differenceCents: 40_000 }]);
  });
});
