import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeFiscalYear } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { type ManualEntry, postManualEntry } from '../../src/services/manual-entries';
import { type DashboardView, type PeriodStatusView, type getBalanceSheet, type getProfitAndLoss } from '../../src/services/reports';
import holding from '../fixtures/verwacht/bv-holding.json';
import operating from '../fixtures/verwacht/bv-werkmaatschappij.json';
import { accountId, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { HOLDING, OPERATING, bookPrivateLimitedYear, closeQuarters, createPrivateLimited, decisionArgs } from '../helpers/private-limited';
import { signAccessToken } from '../helpers/tokens';
import { callTool } from '../helpers/without-vat';

// PLAN.md fase 11: two bv's from the setup to the appropriation of the result, through a real MCP client,
// compared with outcomes worked out by hand (tests/fixtures/verwacht/bv-*.json).

type BalanceSheetView = Awaited<ReturnType<typeof getBalanceSheet>>;
type ProfitAndLoss = Awaited<ReturnType<typeof getProfitAndLoss>>;

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(() => server?.close());

async function connect(ctx: Pick<Ctx, 'userId' | 'administrationId'>, scope = 'read write'): Promise<Client> {
  const token = await signAccessToken({ userId: ctx.userId, administrationId: ctx.administrationId, scope });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}
const amounts = (rows: { code: string; amountCents: number }[]) => Object.fromEntries(rows.map((r) => [r.code, r.amountCents]));
const error = async (client: Client, args: Record<string, unknown>) => {
  const r = await client.callTool({ name: 'create_result_appropriation_draft', arguments: args });
  return r.isError ? JSON.stringify(r.content) : null;
};

describe.each([
  ['werkmaatschappij', OPERATING, operating],
  ['holding', HOLDING, holding],
] as const)('the %s', (_, spec, expected) => {
  let ctx: Ctx;
  let client: Client;
  const sheet = (date: string) => callTool<BalanceSheetView>(client, 'get_balance_sheet', { date });

  beforeAll(async () => {
    ctx = await createPrivateLimited(spec);
    client = await connect(ctx);
  });
  afterAll(() => client?.close());

  it.each([2024, 2025] as const)('has the result and the balance of %i worked out by hand, before and after closing', async (year) => {
    const e = expected[`${year}`];
    await bookPrivateLimitedYear(ctx, client, spec, year);
    // The worked out balance is after the VAT returns; before them the VAT is still on both sides.
    await closeQuarters(ctx, spec, year);
    if (year === 2025) {
      // The decision about 2024 is taken during 2025.
      const draft = await callTool<ManualEntry>(client, 'create_result_appropriation_draft', await decisionArgs(ctx, spec, 2024));
      expect(draft).toMatchObject({ status: 'draft', date: '2025-05-15', differenceCents: 0, journalEntryId: null });
      expect((await sheet('2025-06-30')).beforeAppropriation).toBe(true);
      await postManualEntry(ctx, { id: draft.id });
      expect((await sheet('2025-06-30')).beforeAppropriation).toBe(false);
      // The balance sheet of the year itself stays as it was.
      expect(await sheet('2024-12-31')).toMatchObject({ beforeAppropriation: true, assetsCents: expected['2024'].assetsCents });
    }
    const result = async () => {
      const pl = await callTool<ProfitAndLoss>(client, 'get_profit_and_loss', { year });
      return { ...pl, revenue: amounts(pl.revenue), expenses: amounts(pl.expenses) };
    };
    const figures = { revenue: e.revenue, expenses: e.expenses, revenueTotalCents: e.revenueTotalCents, expenseTotalCents: e.expenseTotalCents, resultBeforeTaxCents: e.resultBeforeTaxCents, corporateIncomeTaxCents: e.corporateIncomeTaxCents, resultCents: e.resultCents };
    expect(await result()).toEqual({ period: { from: `${year}-01-01`, to: `${year}-12-31` }, ...figures });
    const before = await sheet(`${year}-12-31`);
    const totals = { assetsCents: e.assetsCents, liabilitiesAndEquityCents: e.assetsCents, balanced: true, beforeAppropriation: true };
    expect(before).toMatchObject({ ...totals, currentYearResultCents: e.resultCents, priorYearsResultCents: 0 });
    expect([amounts(before.assets), amounts(before.liabilities), amounts(before.equity)]).toEqual([e.assets, e.liabilities, e.equityBeforeClosing]);

    expect(await closeFiscalYear(ctx, { year })).toMatchObject({ year, resultCents: e.resultCents, privateCents: 0, priorYearsResultCents: 0 });
    const after = await sheet(`${year}-12-31`);
    expect(after).toMatchObject({ ...totals, resultCents: 0 });
    expect([amounts(after.assets), amounts(after.liabilities), amounts(after.equity)]).toEqual([e.assets, e.liabilities, e.equityAfterClosing]);
    expect(await result()).toMatchObject(figures);
  }, 120_000);

  it('shows a year next to the one before (BE96)', async () => {
    const pl = await callTool<ProfitAndLoss & { comparison: Record<string, unknown> }>(client, 'get_profit_and_loss', { year: 2025, compare_with_last_year: true });
    const { resultCents, resultBeforeTaxCents, corporateIncomeTaxCents, revenueTotalCents } = expected['2024'];
    expect(pl.comparison).toMatchObject({ period: { from: '2024-01-01', to: '2024-12-31' }, complete: true, resultCents, resultBeforeTaxCents, corporateIncomeTaxCents, revenueTotalCents });
    const b = await callTool<{ comparison: Record<string, unknown> }>(client, 'get_balance_sheet', { date: '2025-12-31', compare_with_last_year: true });
    expect(b.comparison).toMatchObject({ date: '2024-12-31', assetsCents: expected['2024'].assetsCents });
  });

  it('appropriates the result of 2025 in 2026', async () => {
    const e = expected.afterLastAppropriation;
    const args = await decisionArgs(ctx, spec, 2025);
    const draft = await callTool<ManualEntry>(client, 'create_result_appropriation_draft', args);
    // The same key gives the same draft; another key is refused while the draft is open.
    expect((await callTool<ManualEntry>(client, 'create_result_appropriation_draft', args)).id).toBe(draft.id);
    expect(await error(client, { ...args, idempotency_key: 'bv-again' })).toContain('Er staat al een memoriaalconcept');
    await postManualEntry(ctx, { id: draft.id });
    const b = await sheet(e.date);
    expect(b).toMatchObject({ assetsCents: e.assetsCents, liabilitiesAndEquityCents: e.assetsCents, balanced: true, beforeAppropriation: false, resultCents: 0 });
    expect([amounts(b.assets), amounts(b.liabilities), amounts(b.equity)]).toEqual([e.assets, e.liabilities, e.equity]);
    expect(await error(client, { ...args, idempotency_key: 'bv-empty', dividend_with_tax_cents: 0 })).toContain('Er is geen resultaat om te bestemmen');
  });

  it('gives the terms for the accounts, and the notice only before the appropriation', async () => {
    expect((await callTool<PeriodStatusView>(client, 'get_period_status', { year: 2025 })).annualAccounts).toEqual({ prepareBy: '2026-05-31', adoptBy: '2026-07-31', fileBy: '2026-08-08', fileByAllDirectorsWithoutExtension: '2026-06-08', fileByAllDirectors: '2026-11-08', latestFileBy: '2026-12-31' });
    const codes = async (date: string) => (await callTool<DashboardView>(client, 'get_dashboard', { date })).notices!.map((n) => n.code);
    expect(await codes('2026-02-01')).toEqual(['annual_accounts']);
    expect(await codes('2026-06-01')).toEqual([]);
    // 2024 is appropriated on 15 May 2025, so the notice is about 2025 after that.
    const message = async (date: string) => (await callTool<DashboardView>(client, 'get_dashboard', { date })).notices![0]!.message;
    expect(await message('2025-02-01')).toMatch(/^Het resultaat van 2024 is nog niet bestemd\. Zonder uitstel moet de jaarrekening uiterlijk 31 juli 2025 /);
    expect(await message('2026-02-01')).toMatch(/^Het resultaat van 2025 is nog niet bestemd\. Zonder uitstel moet de jaarrekening uiterlijk 31 juli 2026 /);
  });
});

describe('the notice of get_dashboard about the annual accounts (B249)', () => {
  it('names the oldest year that is open, and says that its terms are over', async () => {
    const ctx = await createPrivateLimited({ name: 'Twee jaren open', vatPeriod: 'none' });
    const client = await connect(ctx);
    for (const year of [2024, 2025]) {
      const draft = await callTool<ManualEntry>(client, 'create_manual_entry_draft', { date: `${year}-06-01`, description: 'Winst', lines: [{ ledger_account_id: await accountId(ctx.administrationId, '1000'), amount_cents: 100000 }, { ledger_account_id: await accountId(ctx.administrationId, '8900'), amount_cents: -100000 }], idempotency_key: `n-${year}` });
      await postManualEntry(ctx, { id: draft.id });
      await closeFiscalYear(ctx, { year });
    }
    const { notices } = await callTool<DashboardView>(client, 'get_dashboard', { date: '2026-02-01' });
    expect(notices).toEqual([{ code: 'annual_accounts', message: expect.stringMatching(/^Het resultaat van 2024 is nog niet bestemd\. Dat van 2025 ook niet\. De termijnen voor de jaarrekening van 2024 zijn voorbij\. .*31 juli 2025.*8 juni 2025.*8 november 2025.*31 december 2025/) }]);
    await client.close();
  });
});

describe('create_result_appropriation_draft', () => {
  it('needs the write scope, a bv, a closed year and a date after it', async () => {
    const sole = await createTenant('Eenmanszaak zonder bestemming');
    const c1 = await connect(sole);
    expect(await error(c1, { year: 2025, date: '2026-05-01', idempotency_key: 'a' })).toContain('alleen bij een bv');
    const plain = await callTool<Record<string, unknown>>(c1, 'get_dashboard', { date: '2026-05-01' });
    expect(plain).not.toHaveProperty('notices');
    expect(await callTool(c1, 'get_balance_sheet', { date: '2026-05-01' })).not.toHaveProperty('beforeAppropriation');
    expect(await callTool(c1, 'get_profit_and_loss', { year: 2026 })).not.toHaveProperty('resultBeforeTaxCents');
    expect(await callTool(c1, 'get_period_status', { year: 2026 })).not.toHaveProperty('annualAccounts');
    await c1.close();

    const ctx = await createPrivateLimited({ name: 'Weigeringen', vatPeriod: 'none' });
    const reader = await connect(ctx, 'read');
    await expect(reader.callTool({ name: 'create_result_appropriation_draft', arguments: { year: 2024, date: '2025-05-01', idempotency_key: 'a' } })).rejects.toThrow(/insufficient scope/i);
    await reader.close();
    const c2 = await connect(ctx);
    const draft = await callTool<ManualEntry>(c2, 'create_manual_entry_draft', { date: '2024-06-01', description: 'Winst', lines: [{ ledger_account_id: await accountId(ctx.administrationId, '1000'), amount_cents: 100000 }, { ledger_account_id: await accountId(ctx.administrationId, '8900'), amount_cents: -100000 }], idempotency_key: 'w' });
    await postManualEntry(ctx, { id: draft.id });
    expect(await error(c2, { year: 2024, date: '2025-05-01', idempotency_key: 'b' })).toContain('Sluit eerst boekjaar 2024 af');
    await closeFiscalYear(ctx, { year: 2024 });
    expect(await error(c2, { year: 2024, date: '2024-12-31', idempotency_key: 'c' })).toContain('na dat boekjaar');
    expect(await error(c2, { year: 2024, date: '2999-01-01', idempotency_key: 'd' })).toContain('toekomst');
    expect(await error(c2, { year: 2024, date: '2025-05-01', reserves: [{ ledger_account_id: await accountId(ctx.administrationId, '1000'), amount_cents: 1 }], idempotency_key: 'e' })).toContain('rekening van het eigen vermogen');
    expect(await error(c2, { year: 2024, date: '2025-05-01', reserves: [{ ledger_account_id: await accountId(ctx.administrationId, '0600'), amount_cents: 1 }], idempotency_key: 'e2' })).toContain('notariële akte');
    // More dividend than there is: a draft with warnings, for the user to judge.
    const big = await callTool<ManualEntry>(c2, 'create_result_appropriation_draft', { year: 2024, date: '2025-05-01', dividend_with_tax_cents: 100000, dividend_without_tax_cents: 50000, idempotency_key: 'f' });
    expect(big.warnings.map((w) => w.code)).toEqual(['dividend_exceeds_reserves', 'dividend_tax_due', 'dividend_without_tax']);
    await c2.close();
  });
});
