import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { addDays } from '../../src/core/sales-invoice';
import { today } from '../../src/core/today';
import type { CashForecast, ExpectedPayment } from '../../src/services/cash-forecast';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';

// BE98: the cash forecast through the real MCP client, in a Dutch administration.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => void (server = await startAppServer()));
afterAll(async () => void (await server?.close()));

it('adds an expected amount and reads the forecast of its own administration', async () => {
  const [A, B] = [await createTenant('MCP prognose A'), await createTenant('MCP prognose B')];
  const a = await connectMcp(server.url, A, 'read write');
  const key = () => ({ idempotency_key: randomUUID() });
  const first = addDays(today(), 3);
  const args = { description: 'Huur', amount_cents: -80_000, first_on: first, ...key() };
  const saved = await callTool<ExpectedPayment>(a, 'save_expected_payment', args);
  expect(saved).toMatchObject({ description: 'Huur', amountCents: -80_000, intervalMonths: null, nextOn: first });
  // The same key gives the same answer.
  expect(await callTool<ExpectedPayment>(a, 'save_expected_payment', args)).toEqual(saved);
  const f = await callTool<CashForecast>(a, 'get_cash_forecast', { weeks: 4 });
  expect(f.weeks).toHaveLength(4);
  expect(f.items).toMatchObject([{ kind: 'expected', id: saved.id, amountCents: -80_000 }]);
  expect(f.lowest.cents).toBe(-80_000);
  await callTool(a, 'save_expected_payment', { ...args, id: saved.id, interval_months: 12, end_on: addDays(first, 1), ...key() });
  expect((await callTool<CashForecast>(a, 'get_cash_forecast', {})).expected).toMatchObject([{ id: saved.id, intervalMonths: 12, endOn: addDays(first, 1) }]);
  expect(await toolError(a, 'save_expected_payment', { ...args, amount_cents: 0, ...key() })).toContain('niet 0');
  await a.close();
  const b = await connectMcp(server.url, B, 'read write');
  expect((await callTool<CashForecast>(b, 'get_cash_forecast', {})).expected).toEqual([]);
  expect(await toolError(b, 'save_expected_payment', { ...args, id: saved.id, ...key() })).toContain('Verwacht bedrag');
  await b.close();
});
