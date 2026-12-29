import '../helpers/storage';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bookedPurchase, createBelgianTenant } from '../helpers/belgium';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';

// BE77: get_vat_check with the real MCP client. Read only: explaining happens in the app.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

it('gives the findings of a period, for both countries and only of the own administration', async () => {
  const BE = await createBelgianTenant('MCP btw-controle BE');
  const NL = await createTenant('MCP btw-controle NL');
  const bill = await bookedPurchase(BE.ctx, { number: 'MC-1', date: '2026-02-11', accountCode: '614000', amountCents: 10_000 });
  const belgian = await connectMcp(server.url, BE);
  expect((await belgian.listTools()).tools.find((t) => t.name === 'get_vat_check')?.annotations?.readOnlyHint).toBe(true);
  expect(await callTool(belgian, 'get_vat_check', { year: 2026, month: 2 })).toMatchObject({ from: '2026-02-01', to: '2026-02-28', open: 1, findings: [{ kind: 'unusual_deduction', amountCents: 2100, href: `/inkoop/${bill.id}`, explanation: null }] });
  expect(await callTool(belgian, 'get_vat_check', { year: 2026, quarter: 2 })).toMatchObject({ open: 0, findings: [] });
  await belgian.close();
  const dutch = await connectMcp(server.url, NL);
  expect(await callTool(dutch, 'get_vat_check', { year: 2026 })).toMatchObject({ hasVatReturns: true, open: 0 });
  await dutch.close();
  const forged = await connectMcp(server.url, { userId: NL.userId, administrationId: BE.administrationId });
  expect(await toolError(forged, 'get_vat_check', { year: 2026 })).toMatch(/forbidden/);
  await forged.close();
});
