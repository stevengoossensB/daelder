import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { addDays } from '../../src/core/sales-invoice';
import { createZip } from '../../src/lib/zip';
import { createBankAccount, importBankFile } from '../../src/services/bank';
import { ingCsv } from '../helpers/bank';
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

  it('get_bank_round and get_period_status give the balance of the bank against the ledger (B230)', async () => {
    const T = await createTenant('MCP banksaldo');
    await importBankFile(T.ctx, { filename: 'q1.xml', bytes: camtBytes({ account: A, from: '2025-01-01', to: '2025-04-15', openingCents: 1000, txs: [{ date: '2025-02-03', amountCents: 500 }] }) });
    const client = await connect(T, 'read');
    // The client checks the answer against the output schema that listTools gave it.
    await client.listTools();
    const difference = { bankCents: 1500, ledgerCents: 0, unbookedCents: 500, differenceCents: 1000 };
    const cause = { since: 'start', firstDay: '2025-01-01', advice: expect.stringContaining('Boekhouding importeren') };
    const round = await client.callTool({ name: 'get_bank_round', arguments: {} });
    expect(round.structuredContent).toMatchObject({ items: [{ balance: { status: 'ok' }, ledger: { status: 'mismatch', date: '2025-04-15', ...difference, ...cause } }] });
    const status = await client.callTool({ name: 'get_period_status', arguments: { year: 2025 } });
    expect(status.isError).toBeFalsy();
    expect(status.structuredContent).toMatchObject({
      quarters: [{ bankBalances: [{ iban: A, archived: false, date: '2025-03-31', ...difference, cause }] }, { bankBalances: [{ bankCents: null, differenceCents: null }] }, {}, {}],
      bankBalances: [{ date: '2025-12-31', ledgerCents: 0, bankCents: null, differenceCents: null, cause: null }],
    });
    await client.close();
  });

  it('a payment that is missing because two files share a day: the import says that it may be, the round with a later file (B246)', async () => {
    const T = await createTenant('MCP dagdeel');
    await createBankAccount(T.ctx, { iban: A, name: 'Zakelijk' });
    const client = await connect(T);
    await client.listTools();
    const day = '2026-11-02';
    const read = async (openingCents: number, amounts: number[], from = day) => {
      const bytes = camtBytes({ account: A, from, openingCents, txs: amounts.map((amountCents) => ({ date: day, amountCents })) });
      const res = await client.callTool({ name: 'import_bank_file', arguments: { filename: 'deel.xml', content_base64: b64(bytes), idempotency_key: `${from}-${openingCents}-${amounts.length}` } });
      return res.structuredContent;
    };
    const round = async () => (await client.callTool({ name: 'get_bank_round', arguments: {} })).structuredContent;
    await read(1000, [-50]);
    expect(await read(950, [-50])).toMatchObject({ insertedCount: 0, warnings: [{ code: 'part_day_duplicate', message: expect.stringMatching(/02-11-2026.*kan ook een andere betaling zijn/) }] });
    expect(await round()).toMatchObject({ items: [{ balance: { status: 'ok', balanceCents: 950 } }] });
    await read(900, [], '2026-11-03');
    expect(await round()).toMatchObject({ items: [{ balance: { status: 'mismatch', from: day, to: day, differenceCents: -50 } }] });
    expect(await read(1000, [-50, -50])).toMatchObject({ insertedCount: 1, warnings: [] });
    expect(await round()).toMatchObject({ items: [{ balance: { status: 'ok', balanceCents: 900 } }] });
    await client.close();
  });

  it('a payment that is stored twice: the hint, marking it as a duplicate and back (B231)', async () => {
    const T = await createTenant('MCP dubbel');
    const payment = { date: '2025-02-03', amountCents: -2500, name: 'Cloudhost Noord' };
    await importBankFile(T.ctx, { filename: 'feb.csv', bytes: ingCsv(A, [{ ...payment, iban: 'NL02XBNK0000000001' }], 0) });
    await importBankFile(T.ctx, { filename: 'feb.xml', bytes: camtBytes({ account: A, from: '2025-02-01', to: '2025-02-28', openingCents: 0, txs: [payment] }) });
    const client = await connect(T);
    // The client checks the answers against the output schemas that listTools gave it.
    await client.listTools();
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      return { error: res.isError ? JSON.stringify(res.content) : null, data: res.structuredContent as Record<string, unknown> };
    };
    const list = async (status: string) => (await call('list_bank_transactions', { status })).data.items as { id: string; duplicateOfId: string | null; possibleDuplicateOfId: string | null }[];
    const [first, second] = await list('unprocessed');
    expect([first, second]).toMatchObject([{ duplicateOfId: null, possibleDuplicateOfId: null }, { duplicateOfId: null, possibleDuplicateOfId: first!.id }]);
    expect((await call('get_bank_round', {})).data).toMatchObject({ items: [{ balance: { status: 'mismatch' }, possibleDuplicateCount: 1, firstPossibleDuplicateId: second!.id }] });

    const mark = { id: second!.id, duplicate_of_id: first!.id, idempotency_key: 'd-1' };
    const marked = await call('mark_bank_transaction_duplicate', mark);
    expect(marked.data).toMatchObject({ status: 'processed', duplicateOfId: first!.id, otherTransaction: { id: first!.id, booked: false }, duplicateMarkIsFinal: false });
    // The same key again gives the same answer; another key is refused.
    expect((await call('mark_bank_transaction_duplicate', mark)).data).toEqual(marked.data);
    expect((await call('mark_bank_transaction_duplicate', { ...mark, idempotency_key: 'd-2' })).error).toMatch(/al als dubbel gemarkeerd/);
    expect((await call('book_bank_transaction', { id: second!.id, booking: { type: 'private' }, idempotency_key: 'b-1' })).error).toMatch(/als dubbel gemarkeerd/);
    expect((await call('get_bank_round', {})).data).toMatchObject({ items: [{ balance: { status: 'ok' }, unprocessedCount: 1, possibleDuplicateCount: 0 }] });
    expect(await list('processed')).toMatchObject([{ id: second!.id, duplicateOfId: first!.id }]);
    expect((await call('unmark_bank_transaction_duplicate', { id: second!.id, idempotency_key: 'u-1' })).data).toMatchObject({ status: 'unprocessed', duplicateOfId: null, possibleDuplicateOfId: first!.id });
    await client.close();

    const reader = await connect(T, 'read');
    await expect(reader.callTool({ name: 'mark_bank_transaction_duplicate', arguments: mark })).rejects.toThrow();
    await reader.close();
    // Another administration does not find it.
    const other = await connect(await createTenant('MCP dubbel ander'));
    const refused = await other.callTool({ name: 'mark_bank_transaction_duplicate', arguments: mark });
    expect(refused.isError).toBe(true);
    await other.close();
  });

  it('choosing the other transaction from the candidates, and a payment that is booked twice (B241)', async () => {
    const T = await createTenant('MCP kiezen');
    const payment = { date: '2025-02-03', amountCents: -2500, name: 'Cloudhost Noord', description: 'Hosting februari' };
    // Both have an IBAN, and another one: no hint.
    const csv = (iban: string) => ingCsv(A, [{ ...payment, iban }], 0);
    await importBankFile(T.ctx, { filename: 'een.csv', bytes: csv('NL02XBNK0000000001') });
    await importBankFile(T.ctx, { filename: 'twee.csv', bytes: csv('NL02XBNK0000000002') });
    const client = await connect(T);
    await client.listTools();
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError, JSON.stringify(res.content)).toBeFalsy();
      return res.structuredContent as Record<string, unknown>;
    };
    const [first, second] = (await call('list_bank_transactions', { status: 'unprocessed' })).items as { id: string; possibleDuplicateOfId: string | null }[];
    expect(second!.possibleDuplicateOfId).toBeNull();
    const { duplicateCandidates } = (await call('get_bank_transaction', { id: second!.id })) as { duplicateCandidates: { id: string }[] };
    expect(duplicateCandidates).toEqual([{ id: first!.id, counterpartyName: 'Cloudhost Noord', counterpartyIban: 'NL02XBNK0000000001', description: 'Hosting februari', booked: false, filename: 'een.csv', sameFile: false }]);
    expect(await call('mark_bank_transaction_duplicate', { id: second!.id, duplicate_of_id: duplicateCandidates[0]!.id, idempotency_key: 'k-1' })).toMatchObject({ duplicateOfId: first!.id, duplicateCandidates: [] });

    // The same payment once more, now without an IBAN, and both booked.
    await importBankFile(T.ctx, { filename: 'feb.xml', bytes: camtBytes({ account: A, from: '2025-02-01', to: '2025-02-28', openingCents: 0, txs: [payment] }) });
    const [, third] = (await call('list_bank_transactions', { status: 'unprocessed' })).items as { id: string }[];
    for (const t of [first!, third!]) await call('book_bank_transaction', { id: t.id, booking: { type: 'private' }, idempotency_key: `b-${t.id}` });
    expect(await call('get_bank_round', {})).toMatchObject({ items: [{ balance: { status: 'mismatch' }, possibleDuplicateCount: 0, bookedTwiceCount: 1, firstBookedTwiceId: third!.id }] });
    expect(await call('get_bank_transaction', { id: third!.id })).toMatchObject({ possibleDuplicateOfId: first!.id, otherTransaction: { id: first!.id, booked: true }, duplicateCandidates: [] });
    expect(await call('reverse_bank_booking', { id: third!.id, idempotency_key: 'r-1' })).toMatchObject({ possibleDuplicateOfId: first!.id, duplicateCandidates: [{ id: first!.id, booked: true }] });
    await call('mark_bank_transaction_duplicate', { id: third!.id, duplicate_of_id: first!.id, idempotency_key: 'k-2' });
    expect(await call('get_bank_round', {})).toMatchObject({ items: [{ balance: { status: 'ok' }, bookedTwiceCount: 0, firstBookedTwiceId: null }] });
    await client.close();
  });
});
