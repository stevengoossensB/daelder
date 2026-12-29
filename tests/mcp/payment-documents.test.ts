import '../helpers/storage';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { type PaymentsWithoutDocument } from '../../src/services/payment-documents';
import { ingCsv } from '../helpers/bank';
import { createBelgianTenant } from '../helpers/belgium';
import { accountId, createTenant, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';
import { pdfBytes } from '../helpers/purchases';

// BE73: the payments without a document with the real MCP client.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

it('lists a payment without a document, takes the document, and shows nothing of it to another administration', async () => {
  const T = await createBelgianTenant('MCP zonder bon');
  const { bankAccountId } = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2025-02-10', amountCents: -12100, name: 'Kantoorwinkel' }]) });
  const id = (await listBankTransactions(T.ctx, { bankAccountId, status: 'all' })).items[0]!.id;
  await bookBankTransaction(T.ctx, { id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '612000'), vatCodeId: await vatCodeId(T.administrationId, 'I21') } });

  const args = { bank_transaction_id: id, filename: 'bon.pdf', content_base64: Buffer.from(pdfBytes('mcp')).toString('base64'), idempotency_key: 'bon-1' };
  const reader = await connectMcp(server.url, T);
  expect(await callTool<PaymentsWithoutDocument>(reader, 'list_payments_without_document', { year: 2025 })).toMatchObject({ count: 1, totalCents: 12100, items: [{ id, deductedVatCents: 2100, request: { to: null, subject: expect.stringContaining('10-02-2025') } }] });
  expect(await toolError(reader, 'attach_payment_document', args)).toMatch(/insufficient.scope/i);
  await reader.close();

  const other = await createTenant('MCP zonder bon ander');
  const stranger = await connectMcp(server.url, other, 'read write');
  expect(await callTool(stranger, 'list_payments_without_document', { year: 2025 })).toMatchObject({ count: 0, items: [] });
  expect(await toolError(stranger, 'attach_payment_document', args)).toMatch(/niet gevonden/);
  await stranger.close();

  const writer = await connectMcp(server.url, T, 'read write');
  const added = await callTool(writer, 'attach_payment_document', args);
  expect(added).toMatchObject({ bankTransactionId: id, alreadyThere: false });
  expect(await callTool(writer, 'attach_payment_document', args)).toEqual(added);
  expect(await toolError(writer, 'attach_payment_document', { ...args, content_base64: 'geen base64!!!!!!!!', idempotency_key: 'bon-2' })).toMatch(/base64/);
  expect(await callTool(writer, 'list_payments_without_document', { year: 2025 })).toMatchObject({ count: 0, documentedCount: 1 });
  await writer.close();
});
