import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Budget } from '../../src/services/budget';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { accountId, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';

// BE97: the budget through the real MCP client, in a Dutch administration.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => void (server = await startAppServer()));
afterAll(async () => void (await server?.close()));

it('starts, fills in and reads a budget of its own administration', async () => {
  const [A, B] = [await createTenant('MCP budget A'), await createTenant('MCP budget B')];
  const [cash, revenue] = [await accountId(A.administrationId, '1190'), await accountId(A.administrationId, '8000')];
  const entry = await createManualEntryDraft(A.ctx, { date: '2024-02-10', description: 'Omzet', lines: [{ ledgerAccountId: cash, amountCents: 10_000 }, { ledgerAccountId: revenue, amountCents: -10_000 }] });
  await postManualEntry(A.ctx, { id: entry.id });
  const a = await connectMcp(server.url, A, 'read write');
  const key = () => ({ idempotency_key: randomUUID() });
  expect(await callTool<Budget>(a, 'get_budget', { year: 2025 })).toMatchObject({ hasBudget: false, hasLastYear: true });
  const args = { year: 2025, change_percentage: 0.29, ...key() };
  const started = await callTool<Budget>(a, 'start_budget_from_last_year', args);
  expect(started.revenue).toMatchObject([{ code: '8000', yearCents: 10_029, lastYearCents: 10_000 }]);
  // The same key gives the same answer.
  expect(await callTool<Budget>(a, 'start_budget_from_last_year', args)).toEqual(started);
  const saved = await callTool<Budget>(a, 'save_budget', { year: 2025, lines: [{ ledger_account_id: revenue, year_cents: 12_000 }], ...key() });
  expect(saved.revenue[0]!.monthCents).toEqual(Array(12).fill(1_000));
  expect((await callTool<Budget>(a, 'get_budget', { year: 2025, through_month: 3 })).resultTotals).toMatchObject({ budgetCents: 3_000, yearCents: 12_000 });
  expect(await toolError(a, 'save_budget', { year: 2025, lines: [{ ledger_account_id: revenue }], ...key() })).toContain('een van beide');
  await a.close();
  const b = await connectMcp(server.url, B, 'read write');
  expect(await callTool<Budget>(b, 'get_budget', { year: 2025 })).toMatchObject({ hasBudget: false, revenue: [] });
  expect(await toolError(b, 'save_budget', { year: 2025, lines: [{ ledger_account_id: revenue, year_cents: 1 }], ...key() })).toContain('Rekening');
  await b.close();
});
