import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { getBudget, getBudgetAccount, listBudgetAccounts, saveBudget, startBudgetFromLastYear } from '../../src/services/budget';
import { createLedgerAccount, deleteLedgerAccount } from '../../src/services/ledger-accounts';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { getProfitAndLoss, getTrialBalance } from '../../src/services/reports';
import { createBelgianTenant } from '../helpers/belgium';
import { accountId, createTenant, inAppTransaction } from '../helpers/db';

// BE97: a budget next to the books, for both countries. All amounts are invented.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const months = (o: Record<number, number>) => Array.from({ length: 12 }, (_, i) => o[i + 1] ?? 0);
async function book(t: Tenant, date: string, debit: string, credit: string, cents: number) {
  const line = async (code: string, amountCents: number) => ({ ledgerAccountId: await accountId(t.administrationId, code), amountCents });
  const d = await createManualEntryDraft(t.ctx, { date, description: 'Beweging', lines: [await line(debit, cents), await line(credit, 0 - cents)] });
  await postManualEntry(t.ctx, { id: d.id });
}

describe.each([
  ['Belgian', () => createBelgianTenant('Budget BE'), '570000', '700000', '612300'],
  ['Dutch', () => createTenant('Budget NL'), '1190', '8000', '4500'],
] as const)('a %s administration', (_, make, cash, revenue, cost) => {
  let t: Tenant;
  const id = (code: string) => accountId(t.administrationId, code);
  beforeAll(async () => {
    t = await make();
    await book(t, '2024-03-10', cash, revenue, 30_000);
    await book(t, '2024-06-10', cost, cash, 10_001);
    await book(t, '2025-01-10', cash, revenue, 50_000);
    await book(t, '2025-08-10', cost, cash, 4_000);
  });

  it('has nothing to start from in the first year', async () => {
    const b = await getBudget(t.ctx, { year: 2024 });
    expect(b).toMatchObject({ hasBudget: false, hasLastYear: false, throughMonth: 12 });
    await expect(startBudgetFromLastYear(t.ctx, { year: 2024 })).rejects.toThrow('In 2023 staan geen omzet of kosten');
  });

  it('starts with last year, and leaves what is there', async () => {
    const before = await getTrialBalance(t.ctx, { year: 2025 });
    await saveBudget(t.ctx, { year: 2025, lines: [{ ledgerAccountId: await id(revenue), yearCents: 120_000 }] });
    const b = await startBudgetFromLastYear(t.ctx, { year: 2025, changeBps: 1_000 });
    expect(b.revenue).toMatchObject([{ code: revenue, monthCents: Array(12).fill(10_000), yearCents: 120_000, budgetCents: 120_000, actualCents: 50_000, differenceCents: -70_000, lastYearCents: 30_000 }]);
    expect(b.expenses).toMatchObject([{ code: cost, monthCents: months({ 6: 11_001 }), actualCents: 4_000, lastYearCents: 10_001 }]);
    expect(b).toMatchObject({ hasLastYear: true, lastYearComplete: false, resultTotals: { yearCents: 108_999, actualCents: 46_000 } });
    await expect(startBudgetFromLastYear(t.ctx, { year: 2025 })).rejects.toThrow('heeft al een budget');
    // A plan: the books and the reports stay as they were.
    expect(await getTrialBalance(t.ctx, { year: 2025 })).toEqual(before);
    expect((await getProfitAndLoss(t.ctx, { year: 2025 })).revenueTotalCents).toBe(50_000);
  });

  it('compares until a month, and can follow the months of last year', async () => {
    const b = await saveBudget(t.ctx, { year: 2025, lines: [{ ledgerAccountId: await id(revenue), yearCents: 60_000, spread: 'last_year' }] });
    expect(b.revenue[0]!.monthCents).toEqual(months({ 3: 60_000 }));
    expect((await getBudget(t.ctx, { year: 2025, throughMonth: 2 })).revenue[0]).toMatchObject({ budgetCents: 0, actualCents: 50_000, yearCents: 60_000 });
    await saveBudget(t.ctx, { year: 2025, lines: [{ ledgerAccountId: await id(revenue), monthCents: months({ 1: 7 }) }] });
    expect(await getBudgetAccount(t.ctx, { year: 2025, ledgerAccountId: await id(revenue) })).toMatchObject({ monthCents: months({ 1: 7 }), lastYearMonthCents: months({ 3: 30_000 }) });
    expect(await getBudgetAccount(t.ctx, { year: 2024, ledgerAccountId: await id(revenue) })).toMatchObject({ monthCents: null, lastYearMonthCents: null });
  });

  it('refuses other accounts, and an account twice', async () => {
    await expect(saveBudget(t.ctx, { year: 2025, lines: [{ ledgerAccountId: await id(cash), yearCents: 1 }] })).rejects.toThrow('kan geen budget hebben');
    const twice = { ledgerAccountId: await id(cost), yearCents: 1 };
    await expect(saveBudget(t.ctx, { year: 2025, lines: [twice, twice] })).rejects.toThrow('een keer');
    expect((await listBudgetAccounts(t.ctx)).some((a) => a.label.startsWith(cash))).toBe(false);
  });

  it('does not keep an unused account from being deleted', async () => {
    const a = await createLedgerAccount(t.ctx, { code: '749999', name: 'Proef', type: 'revenue' });
    await saveBudget(t.ctx, { year: 2025, lines: [{ ledgerAccountId: a.id, yearCents: 1_200 }] });
    await deleteLedgerAccount(t.ctx, { id: a.id });
    expect((await getBudget(t.ctx, { year: 2025 })).revenue.map((r) => r.code)).toEqual([revenue]);
  });

  it('stays inside its administration', async () => {
    const other = await createTenant('Ander budget');
    await expect(saveBudget(other.ctx, { year: 2025, lines: [{ ledgerAccountId: await id(revenue), yearCents: 1 }] })).rejects.toThrow('Rekening');
    const as = { userId: other.userId, administrationId: other.administrationId };
    expect(await inAppTransaction(as, async (c) => {
      expect((await c.query('select * from budget_months')).rows).toEqual([]);
      expect((await c.query('update budget_months set amount_cents = 1')).rowCount).toBe(0);
    })).toBeUndefined();
    const account = await id(revenue);
    expect(String(await inAppTransaction(as, async (c) => void (await c.query('insert into budget_months (administration_id, year, ledger_account_id, month, amount_cents) values ($1, 2026, $2, 1, 1)', [t.administrationId, account]))))).toMatch(/row-level security/);
    expect(String(await inAppTransaction({ userId: t.userId, administrationId: t.administrationId }, async (c) => void (await c.query('delete from budget_months'))))).toMatch(/permission denied/);
  });
});
