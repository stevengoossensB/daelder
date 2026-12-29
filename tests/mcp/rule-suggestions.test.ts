import '../helpers/storage';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { shiftDate } from '../../src/core/vat-closing';
import { today } from '../../src/core/today';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { ingCsv } from '../helpers/bank';
import { accountId, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';

// BE76: suggested booking rules with the real MCP client.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

it('lists a suggestion, makes a rule of it and dismisses another, only in its own administration', async () => {
  const T = await createTenant('MCP voorstellen');
  const ledgerAccountId = await accountId(T.administrationId, '4220');
  const tx = (ago: number, name: string, iban: string) => ({ date: shiftDate(today(), -ago), amountCents: -1000 - ago, name, iban });
  await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', [90, 60, 30].flatMap((a) => [tx(a, 'Cloudhost', 'NL02XBNK0000000055'), tx(a - 1, 'Drukkerij', 'NL02XBNK0000000066')])) });
  for (const t of (await listBankTransactions(T.ctx, { status: 'all' })).items) await bookBankTransaction(T.ctx, { id: t.id, booking: { type: 'direct', ledgerAccountId } });

  const other = await connectMcp(server.url, await createTenant('MCP voorstellen ander'));
  expect(await callTool(other, 'list_booking_rule_suggestions', {})).toEqual({ items: [] });
  await other.close();
  const dismiss = { match_field: 'counterparty_iban', match_value: 'NL02XBNK0000000066', direction: 'out', idempotency_key: 'weg' };
  const reader = await connectMcp(server.url, T);
  expect(await toolError(reader, 'dismiss_booking_rule_suggestion', dismiss)).toMatch(/insufficient.scope/i);
  await reader.close();

  const client = await connectMcp(server.url, T, 'read write');
  type List = { items: { name: string; matchField: string; matchValue: string; direction: string; ledgerAccountId: string; count: number }[] };
  const { items } = await callTool<List>(client, 'list_booking_rule_suggestions', {});
  expect(items.map((s) => [s.name, s.count])).toEqual([['Cloudhost', 3], ['Drukkerij', 3]]);
  const [s] = items;
  await callTool(client, 'create_booking_rule', { name: s!.name, match_field: s!.matchField, match_operator: 'equals', match_value: s!.matchValue, direction: s!.direction, ledger_account_id: s!.ledgerAccountId, idempotency_key: 'regel' });
  const answer = await callTool(client, 'dismiss_booking_rule_suggestion', dismiss);
  expect(await callTool(client, 'dismiss_booking_rule_suggestion', dismiss)).toEqual(answer);
  expect(await callTool(client, 'list_booking_rule_suggestions', {})).toEqual({ items: [] });
  await client.close();
});
