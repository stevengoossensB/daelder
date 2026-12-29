import '../helpers/storage';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { shiftDate } from '../../src/core/vat-closing';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// BE78: list_payment_reminders with the real MCP client. Read only: a reminder is sent in the app.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

it('lists the overdue invoices of its own administration', async () => {
  const [A, B] = [await createTenant('MCP herinnering A'), await createTenant('MCP herinnering B')];
  await completeSeller(A.ctx);
  const customer = (await dutchCustomer(A.ctx)).id;
  const make = (late: number) => finalInvoice(A.ctx, customer, { invoiceDate: shiftDate(today(), -late - 14), deliveryDate: shiftDate(today(), -late - 14) });
  const [old, fresh] = [await make(20), await make(2)];
  const a = await connectMcp(server.url, A);
  expect((await a.listTools()).tools.find((t) => t.name === 'list_payment_reminders')?.annotations?.readOnlyHint).toBe(true);
  expect(await callTool(a, 'list_payment_reminders', {})).toMatchObject({ count: 2, dueCount: 1, items: [{ invoiceId: old.id, due: true, daysLate: 20, openCents: 12100 }, { invoiceId: fresh.id, due: false }] });
  expect((await callTool<{ items: unknown[] }>(a, 'list_payment_reminders', { due_only: true })).items).toHaveLength(1);
  await a.close();
  const b = await connectMcp(server.url, B);
  expect(await callTool(b, 'list_payment_reminders', {})).toMatchObject({ count: 0, items: [] });
  await b.close();
  const forged = await connectMcp(server.url, { userId: B.userId, administrationId: A.administrationId });
  expect(await toolError(forged, 'list_payment_reminders', {})).toMatch(/forbidden/);
  await forged.close();
});
