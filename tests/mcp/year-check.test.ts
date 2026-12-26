import '../helpers/storage';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createBelgianTenant } from '../helpers/belgium';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';
import { finalInvoice, dutchCustomer, completeSeller } from '../helpers/sales';

// BE32: get_year_check with the real MCP client, for both countries. Read only.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

it('gives the steps of a year of a Dutch and a Belgian administration, and only of its own', async () => {
  const NL = await createTenant('MCP controle NL');
  await completeSeller(NL.ctx);
  await finalInvoice(NL.ctx, (await dutchCustomer(NL.ctx)).id, { code: 'V21', invoiceDate: '2025-10-01', amountCents: 1000 });
  const BE = await createBelgianTenant('MCP controle BE');
  const dutch = await connectMcp(server.url, NL);
  const { tools } = await dutch.listTools();
  expect(tools.find((t) => t.name === 'get_year_check')?.annotations?.readOnlyHint).toBe(true);
  expect(await callTool(dutch, 'get_year_check', { year: 2025 })).toMatchObject({ next: 'vat', steps: expect.arrayContaining([expect.objectContaining({ step: 'vat', status: 'todo', findings: [expect.objectContaining({ key: 'vat:2025-12-31', href: '/rapporten/periodes?jaar=2025' })] })]) });
  await dutch.close();
  const belgian = await connectMcp(server.url, BE);
  expect(await callTool(belgian, 'get_year_check', { year: 2025 })).toMatchObject({ next: 'close' });
  await belgian.close();
  const forged = await connectMcp(server.url, { userId: BE.userId, administrationId: NL.administrationId });
  expect(await toolError(forged, 'get_year_check', { year: 2025 })).toMatch(/forbidden/);
  await forged.close();
});
