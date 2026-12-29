import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBankAccount } from '../../src/services/bank';
import { ingCsv } from '../helpers/bank';
import { accountId, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { startWith, typedInvoice } from '../helpers/opening-balance';
import { signAccessToken } from '../helpers/tokens';

// Issue #36: starting is not possible via MCP (B206), but the open invoices of a start are there to read and to pay,
// with the tools for every other invoice.

const IBAN = 'NL13TEST0123456789';
let server: Awaited<ReturnType<typeof startAppServer>>;
let client: Client;
let other: Client;
const ids = { sale: '', purchase: '' };

async function connect(t: { userId: string; administrationId: string }): Promise<Client> {
  const token = await signAccessToken({ userId: t.userId, administrationId: t.administrationId, scope: 'read write' });
  const c = new Client({ name: 'daelder-test', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return c;
}

async function call<T = Record<string, unknown>>(c: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await c.callTool({ name, arguments: args });
  if (res.isError) throw new Error(JSON.stringify(res.content));
  return res.structuredContent as T;
}
type Listed = { items: { id: string; number?: string | null; invoiceNumber?: string | null }[] };
type Open = { items: { kind: string; number: string | null; openCents: number }[] };
const open = async (date: string) => Object.fromEntries((await call<Open>(client, 'list_open_items', { date })).items.map((i) => [i.number, i.openCents]));

beforeAll(async () => {
  server = await startAppServer();
  const t = await createTenant('MCP Beginbalans');
  await createBankAccount(t.ctx, { iban: IBAN, name: 'Zakelijk', ledgerAccountId: await accountId(t.administrationId, '1000') });
  await startWith(t.ctx, 2025, { '1000': 100000, '1100': 12100, '1600': -6050, '0500': -106050 }, {
    sales: [typedInvoice('F2024-0040', 24200, { vatCents: 4200, openCents: 12100 })],
    purchases: [typedInvoice('L-77', 6050, { contactName: 'Drukkerij Letter', vatCents: 1050 })],
  });
  client = await connect(t);
  other = await connect(await createTenant('MCP Beginbalans ander'));
});

afterAll(async () => {
  await client?.close();
  await other?.close();
  await server?.close();
});

describe('the open invoices of a start with the real MCP client', () => {
  it('has no tool to start with', async () => {
    const { tools } = await client.listTools();
    // The second is Belgian and only makes a draft (BE33).
    expect(tools.filter((t) => /opening|import/.test(t.name)).map((t) => t.name).sort()).toEqual(['create_opening_balance_draft', 'import_bank_file']);
  });

  it('reads them, also as open items, and only in this administration', async () => {
    ids.sale = (await call<Listed>(client, 'list_sales_invoices', {})).items.find((i) => i.number === 'F2024-0040')!.id;
    ids.purchase = (await call<Listed>(client, 'list_purchase_documents', {})).items.find((i) => i.invoiceNumber === 'L-77')!.id;
    expect(await call(client, 'get_sales_invoice', { id: ids.sale })).toMatchObject({ number: 'F2024-0040', invoiceDate: '2024-12-02', dueDate: '2025-01-01', totalCents: 24200, vatCents: 4200, openCents: 12100, paid: false, isImported: true, lines: [] });
    expect(await call(client, 'get_purchase_document', { id: ids.purchase })).toMatchObject({ invoiceNumber: 'L-77', contactName: 'Drukkerij Letter', totalCents: 6050, openCents: 6050, isImported: true });
    expect(await open('2025-01-01')).toEqual({ 'F2024-0040': 12100, 'L-77': 6050 });
    for (const [tool, id] of [['get_sales_invoice', ids.sale], ['get_purchase_document', ids.purchase]] as const) {
      expect((await other.callTool({ name: tool, arguments: { id } })).isError, tool).toBe(true);
    }
  });

  it('pays them from the bank, and then nothing is open', async () => {
    const file = ingCsv(IBAN, [{ date: '2025-01-10', amountCents: 12100, name: 'Klant Zonnebloem', description: 'F2024-0040' }, { date: '2025-01-15', amountCents: -6050, name: 'Drukkerij Letter', description: 'L-77' }]);
    await call(client, 'import_bank_file', { filename: 'bank.csv', content_base64: Buffer.from(file).toString('base64'), idempotency_key: 'start-imp' });
    const { items } = await call<{ items: { id: string; amountCents: number }[] }>(client, 'list_bank_transactions', { status: 'unprocessed' });
    for (const [amount, kind, id, counter] of [[12100, 'sales_invoice', ids.sale, '1100'], [-6050, 'purchase_document', ids.purchase, '1600']] as const) {
      const booked = await call<{ status: string; booking: { lines: { ledgerAccountCode: string; amountCents: number }[] } }>(client, 'book_bank_transaction', {
        id: items.find((i) => i.amountCents === amount)!.id, booking: { type: 'match', items: [{ kind, id }] }, idempotency_key: `start-${kind}`,
      });
      expect(booked.status).toBe('processed');
      expect(booked.booking.lines.map((l) => [l.ledgerAccountCode, l.amountCents])).toEqual([['1000', amount], [counter, -amount]]);
    }
    expect(await call(client, 'get_sales_invoice', { id: ids.sale })).toMatchObject({ paid: true, openCents: 0 });
    expect(await call(client, 'get_purchase_document', { id: ids.purchase })).toMatchObject({ openCents: 0 });
    expect(await open('2025-01-31')).toEqual({});
  });
});
