import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { closePools } from '../../src/db/pools';
import { updateAdministration } from '../../src/services/administration';
import { type SalesImportPreview, type SalesImportResult } from '../../src/services/belgium/sales-import';
import { listSalesInvoices } from '../../src/services/sales-invoices';
import { completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { signAccessToken } from '../helpers/tokens';

// BE55 and BE56 through a real MCP client: preview, keep the paid invoices, and leave everything with an entry to the app.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const b64 = (s: string) => Buffer.from(s).toString('base64');
const TABLE = ['Factuurnummer;Datum;Klant;Excl. btw;Btw;Totaal;Openstaand', 'OUD-1;01/03/2024;Klant BV;100,00;21,00;121,00;0', 'OUD-2;01/12/2025;Klant BV;100,00;21,00;121,00;121,00', 'N-1;05/01/2026;Klant BV;100,00;21,00;121,00;0'].join('\n');
const files = [{ filename: 'facturen.csv', content_base64: b64(TABLE) }, { filename: 'OUD-1.pdf', content_base64: b64('%PDF-1.4 oud') }];

let server: Awaited<ReturnType<typeof startAppServer>>;
let T: Tenant;

beforeAll(async () => {
  server = await startAppServer();
  T = await createBelgianTenant('MCP Import', 'owner', { legalForm: 'company' });
  await completeBelgianSeller(T.ctx, 'MCP Import');
  await updateAdministration(T.ctx, { bookkeepingStartDate: '2026-01-01' });
});
afterAll(async () => {
  await server?.close();
  await closePools();
});

async function call(t: Tenant, name: string, args: Record<string, unknown>, scopes?: string[]) {
  const token = await signAccessToken({ userId: t.userId, administrationId: t.administrationId, ...(scopes ? { scope: scopes.join(' ') } : {}) });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  try {
    return await client.callTool({ name, arguments: args });
  } finally {
    await client.close();
  }
}

it('previews, keeps the paid invoice and refuses what needs an entry', async () => {
  const preview = (await call(T, 'preview_past_sales_invoices', { files })).structuredContent as unknown as SalesImportPreview;
  expect(preview.rows.map((r) => [r.number, r.treatment])).toEqual([['OUD-1', 'reference'], ['OUD-2', 'open'], ['N-1', 'booked']]);
  expect((await listSalesInvoices(T.ctx, {})).items).toEqual([]);

  const base = { files, token: preview.token };
  for (const number of ['OUD-2', 'N-1']) {
    const refused = await call(T, 'store_past_sales_invoices', { ...base, numbers: [number], idempotency_key: randomUUID() });
    expect([refused.isError, JSON.stringify(refused.content)]).toEqual([true, expect.stringContaining('in de app')]);
  }
  const key = randomUUID();
  const done = await call(T, 'store_past_sales_invoices', { ...base, numbers: ['OUD-1'], idempotency_key: key });
  expect(done.structuredContent as unknown as SalesImportResult).toMatchObject({ reference: 1, open: 0, booked: 0, pdfs: 1, openEntryId: null });
  expect((await call(T, 'store_past_sales_invoices', { ...base, numbers: ['OUD-1'], idempotency_key: key })).structuredContent).toEqual(done.structuredContent);
  expect((await listSalesInvoices(T.ctx, {})).items).toMatchObject([{ number: 'OUD-1', invoiceDate: '2024-03-01', totalCents: 12100, openCents: 0, importTreatment: 'reference' }]);
});

it('is not for a Dutch administration', async () => {
  const dutch = await createTenant('MCP Import NL');
  const res = await call(dutch, 'preview_past_sales_invoices', { files });
  expect([res.isError, JSON.stringify(res.content)]).toEqual([true, expect.stringContaining('Belgische')]);
});
