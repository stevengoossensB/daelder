import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { addDays } from '../../src/core/sales-invoice';
import { createZip } from '../../src/lib/zip';
import { createBankAccount } from '../../src/services/bank';
import { camtBytes, dailyFiles } from '../helpers/camt';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md fase 23 with the real MCP client: read the round, import the zip of a bank, confirm that there is no more.
const A = 'NL02ABNA0123456789';
const B = 'NL13TEST0123456789';
let server: Awaited<ReturnType<typeof startAppServer>>;

async function connect(t: { userId: string; administrationId: string }, scope = 'read write'): Promise<Client> {
  const token = await signAccessToken({ userId: t.userId, administrationId: t.administrationId, scope });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

describe('the bank round with the real MCP client', () => {
  it('from the steps to a bank that is up to date', async () => {
    const T = await createTenant('MCP rondje');
    const client = await connect(T);
    const call = async <R>(name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      return { error: res.isError ? JSON.stringify(res.content) : null, data: res.structuredContent as R };
    };
    type Round = { items: { id: string; updatedThrough: string | null; missingDays: number | null; balance: { status: string }; proposalCount: number; guide: { name: string; steps: string[] } }[] };
    const account = await createBankAccount(T.ctx, { iban: A, name: 'Zakelijk' });
    await createBankAccount(T.ctx, { iban: B, name: 'Sparen' });

    const start = await call<Round>('get_bank_round', {});
    expect(start.data.items[0]).toMatchObject({ id: account.id, updatedThrough: null, missingDays: null, balance: { status: 'unknown' }, guide: { name: 'ABN AMRO' } });

    const last = addDays(today(), -4);
    const daily = dailyFiles(A, 0, [{ date: addDays(last, -3), amountCents: 100 }, { date: last, amountCents: -40 }]);
    const zip = createZip([...daily, { name: 'sparen.xml', data: camtBytes({ account: B, from: last, openingCents: 7, txs: [] }) }]);
    const input = { filename: 'abn.zip', content_base64: b64(zip) };
    // Two accounts in the zip: the tool asks which one.
    expect((await call('import_bank_file', { ...input, idempotency_key: 'z-1' })).error).toMatch(/2 rekeningen.*bank_account_id/);
    const imported = await call<{ insertedCount: number }>('import_bank_file', { ...input, bank_account_id: account.id, idempotency_key: 'z-2' });
    expect(imported.data).toMatchObject({ insertedCount: 2, periodEnd: last, warnings: [] });

    expect((await call<Round>('get_bank_round', {})).data.items[0]).toMatchObject({ updatedThrough: last, missingDays: 3, balance: { status: 'ok', balanceCents: 60 }, proposalCount: 0 });
    const confirm = { bank_account_id: account.id, idempotency_key: 'c-1' };
    expect((await call('confirm_bank_up_to_date', confirm)).data).toEqual({ bankAccountId: account.id, updatedThrough: addDays(today(), -1) });
    expect((await call<Round>('get_bank_round', {})).data.items[0]).toMatchObject({ missingDays: 0 });
    await client.close();

    const reader = await connect(T, 'read');
    expect((await reader.callTool({ name: 'get_bank_round', arguments: {} })).isError).toBeFalsy();
    await expect(reader.callTool({ name: 'confirm_bank_up_to_date', arguments: confirm })).rejects.toThrow();
    await reader.close();
  });
});
