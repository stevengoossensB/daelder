import { afterAll, beforeAll, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { shiftDate } from '../../src/core/vat-closing';
import { importBankFile } from '../../src/services/bank';
import { createPaymentFile } from '../../src/services/payment-files';
import { ingCsv } from '../helpers/bank';
import { bookedPurchase, completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';

// BE92: what can be paid and the files that were made, with the real MCP client. Making a file is only possible in the app.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

it('reads the open invoices and the payment files of its own administration', async () => {
  const [A, B] = [await createBelgianTenant('MCP betalen A'), await createTenant('MCP betalen B')];
  await completeBelgianSeller(A.ctx);
  const { bankAccountId } = await importBankFile(A.ctx, { filename: 'bank.csv', bytes: ingCsv('NL91ABNA0417164300', [{ date: '2026-01-05', amountCents: 500_000 }]) });
  const doc = await bookedPurchase(A.ctx, { number: 'F-1', date: '2026-02-10', accountCode: '610000', amountCents: 10_000 });
  const a = await connectMcp(server.url, A);
  const tools = (await a.listTools()).tools;
  expect(tools.filter((t) => /payment_file|payable/.test(t.name)).map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([['list_payable_invoices', true], ['list_payment_files', true]]);
  expect(await callTool(a, 'list_payment_files', {})).toEqual({ items: [] });
  await createPaymentFile(A.ctx, { bankAccountId, executionDate: shiftDate(today(), 1), items: [{ documentId: doc.id, amountCents: 12_100 }] });
  expect(await callTool(a, 'list_payable_invoices', {})).toMatchObject({ count: 1, openCents: 12_100, inFilesCents: 12_100, items: [{ documentId: doc.id, warnings: [{ code: 'already_in_file' }] }] });
  const files = await callTool<{ items: Record<string, unknown>[] }>(a, 'list_payment_files', {});
  expect(files).toMatchObject({ items: [{ status: 'open', totalCents: 12_100, payments: [{ booked: false }] }] });
  // The file itself is what pays: it does not go to an assistant.
  expect(JSON.stringify(files)).not.toContain('<Document');
  await a.close();
  const b = await connectMcp(server.url, B);
  expect(await callTool(b, 'list_payable_invoices', {})).toMatchObject({ count: 0, items: [] });
  expect(await callTool(b, 'list_payment_files', {})).toEqual({ items: [] });
  await b.close();
  const forged = await connectMcp(server.url, { userId: B.userId, administrationId: A.administrationId });
  expect(await toolError(forged, 'list_payment_files', {})).toMatch(/forbidden/);
  await forged.close();
});
