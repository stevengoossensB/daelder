import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { bookBankTransaction, createBankAccount, createBookingRule, importBankFile, listBankTransactions } from '../../src/services/bank';
import { closeVatQuarter } from '../../src/services/closing';
import { BUNQ_FIXTURE, CAMT_FIXTURE, CSV_FIXTURE, FIXTURE_IBAN, ingCsv } from '../helpers/bank';
import { KBC_IBAN, codaFile } from '../helpers/belgian-bank';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md 8, fase 5: the bank tools with the real MCP client, from import to a booked journal entry;
// suggestions and rule proposals book nothing; a token of A never reads or changes B.

const phase5 = (access: 'read' | 'write') => Object.entries(TOOL_MANIFEST).filter(([, t]) => t.phase === 5 && t.access === access).map(([n]) => n);
const READ_TOOLS = phase5('read');
const WRITE_TOOLS = phase5('write');

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const b = { account: '', open: '', booked: '', rule: '', invoice: '' };

async function connect(t: { userId: string; administrationId: string }, scope = 'read write'): Promise<Client> {
  const token = await signAccessToken({ userId: t.userId, administrationId: t.administrationId, scope });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

async function call<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) throw new Error(JSON.stringify(res.content));
  return res.structuredContent as T;
}

async function callError(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await client.callTool({ name, arguments: args });
  expect(res.isError, `${name} should fail`).toBe(true);
  return JSON.stringify(res.content);
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
type Tx = { id: string; status: string; amountCents: number; counterpartyName: string | null; ruleProposal: { ruleName: string } | null };

beforeAll(async () => {
  server = await startAppServer();
  A = await createTenant('MCP Bank A');
  B = await createTenant('MCP Bank B');
  const imp = await importBankFile(B.ctx, { filename: 'b.csv', bytes: CSV_FIXTURE });
  b.account = imp.bankAccountId;
  const txs = (await listBankTransactions(B.ctx, { limit: 2 })).items;
  b.open = txs[0]!.id;
  b.booked = txs[1]!.id;
  await bookBankTransaction(B.ctx, { id: b.booked, booking: { type: 'private' } });
  b.rule = (await createBookingRule(B.ctx, { name: 'Regel van B', matchField: 'description', matchValue: 'bestelling', action: 'private' })).id;
  await completeSeller(B.ctx);
  b.invoice = (await finalInvoice(B.ctx, (await dutchCustomer(B.ctx)).id)).id;
});

afterAll(async () => {
  await server?.close();
});

describe('bank tools with the real MCP client', () => {
  it('lists the phase 5 tools with the right annotations', async () => {
    const client = await connect(A);
    const { tools } = await client.listTools();
    for (const name of [...READ_TOOLS, ...WRITE_TOOLS]) expect(tools.map((t) => t.name), name).toContain(name);
    expect(READ_TOOLS).toEqual(['list_bank_accounts', 'list_bank_transactions', 'get_bank_transaction', 'list_booking_rules']);
    expect(WRITE_TOOLS).toHaveLength(6);
    await client.close();
  });

  it('from import to a booked journal entry: import, suggestion, book, reverse', async () => {
    const client = await connect(A);
    await completeSeller(A.ctx);
    const inv = await finalInvoice(A.ctx, (await dutchCustomer(A.ctx, { companyName: 'Klant Alfa B.V.' })).id);
    const file = ingCsv('NL13TEST0123456789', [{ date: '2026-06-20', amountCents: 12100, name: 'Klant Alfa B.V.', iban: 'NL02XBNK0000000001', description: `Factuur ${inv.number}` }]);
    // Adding a bank account is a setting: via MCP an unknown IBAN is refused (PLAN.md 8).
    expect(await callError(client, 'import_bank_file', { filename: 'ing.csv', content_base64: b64(file), idempotency_key: 'imp-a-0' })).toMatch(/Voeg de rekening eerst toe/);
    await createBankAccount(A.ctx, { iban: 'NL13TEST0123456789', name: 'Zakelijk' });
    const imp = await call<{ insertedCount: number; bankAccountId: string; format: string }>(client, 'import_bank_file', { filename: 'ing.csv', content_base64: b64(file), idempotency_key: 'imp-a-1' });
    expect(imp).toMatchObject({ insertedCount: 1, format: 'ing_csv' });
    const again = await call<{ insertedCount: number }>(client, 'import_bank_file', { filename: 'ing.csv', content_base64: b64(file), idempotency_key: 'imp-a-2' });
    expect(again.insertedCount).toBe(0);
    const accounts = await call<{ items: { id: string; unprocessedCount: number }[] }>(client, 'list_bank_accounts', {});
    expect(accounts.items).toEqual([expect.objectContaining({ id: imp.bankAccountId, unprocessedCount: 1 })]);
    const list = await call<{ items: Tx[] }>(client, 'list_bank_transactions', { status: 'unprocessed' });
    const id = list.items[0]!.id;
    const view = await call<{ suggestions: { items: { id: string; kind: string }[]; reasons: string[] }[] }>(client, 'get_bank_transaction', { id });
    expect(view.suggestions[0]).toMatchObject({ items: [{ id: inv.id, kind: 'sales_invoice' }], reasons: ['number', 'amount', 'name', 'date'] });
    const booked = await call<{ status: string; booking: { lines: { ledgerAccountCode: string; amountCents: number; salesInvoiceId: string | null }[] } }>(client, 'book_bank_transaction', {
      id,
      booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] },
      idempotency_key: 'book-a-1',
    });
    expect(booked.status).toBe('processed');
    expect(booked.booking.lines.map((l) => [l.ledgerAccountCode, l.amountCents, l.salesInvoiceId])).toEqual([['1000', 12100, null], ['1100', -12100, inv.id]]);
    const invoice = await call<{ paid: boolean }>(client, 'get_sales_invoice', { id: inv.id });
    expect(invoice.paid).toBe(true);
    const reversed = await call<{ status: string; reversedBookings: number }>(client, 'reverse_bank_booking', { id, idempotency_key: 'rev-a-1' });
    expect(reversed).toMatchObject({ status: 'unprocessed', reversedBookings: 1 });
    expect((await call<{ paid: boolean }>(client, 'get_sales_invoice', { id: inv.id })).paid).toBe(false);
    await client.close();
  });

  it('imports a CODA file (BE19)', async () => {
    const D = await createTenant('MCP Bank CODA');
    await createBankAccount(D.ctx, { iban: KBC_IBAN, name: 'Zichtrekening' });
    const client = await connect(D);
    const file = codaFile({ number: 1, date: '2026-01-05', previousDate: '2026-01-02', openingCents: 0, transactions: [{ date: '2026-01-05', amountCents: 12_100, name: 'KLANT ALFA' }] });
    expect(await call(client, 'import_bank_file', { filename: 'a.cod', content_base64: b64(file), idempotency_key: 'coda-1' })).toMatchObject({ format: 'coda', insertedCount: 1, warnings: [] });
    const list = await call<{ items: Tx[] }>(client, 'list_bank_transactions', {});
    expect(list.items).toEqual([expect.objectContaining({ amountCents: 12_100, counterpartyName: 'KLANT ALFA' })]);
    await client.close();
  });

  it('a VAT code in a closed quarter is refused with the question, for booking and for reversing (B250, B254)', async () => {
    const C = await createTenant('MCP Bank correctie');
    const client = await connect(C);
    await closeVatQuarter(C.ctx, { year: 2026, quarter: 1 });
    await importBankFile(C.ctx, { filename: 'c.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-02-10', amountCents: -12100, name: 'Voorbeeld Hosting B.V.' }]) });
    const id = (await listBankTransactions(C.ctx, { status: 'unprocessed' })).items[0]!.id;
    const booking = { type: 'direct', ledger_account_id: await accountId(C.administrationId, '4220'), vat_code_id: await vatCodeId(C.administrationId, 'I21') };
    const question = /De btw van Q1 2026 is al afgesloten.*Leg dit voor aan de gebruiker.*vat_correction: true/;
    expect(await callError(client, 'book_bank_transaction', { id, booking, idempotency_key: 'corr-1' })).toMatch(question);
    const booked = await call<{ status: string; booking: object }>(client, 'book_bank_transaction', { id, booking, vat_correction: true, idempotency_key: 'corr-1' });
    expect(booked.booking).toMatchObject({ correctsQuarter: { year: 2026, quarter: 1 } });
    expect(await call(client, 'get_bank_transaction', { id })).toMatchObject({ booking: { reversal: { correctsQuarter: { year: 2026, quarter: 1 }, notice: expect.stringContaining('De tegenboeking wordt ook een correctie op die aangifte.') } } });
    expect(await callError(client, 'reverse_bank_booking', { id, idempotency_key: 'corr-2' })).toMatch(question);
    expect(await call(client, 'reverse_bank_booking', { id, vat_correction: true, idempotency_key: 'corr-2' })).toMatchObject({ booking: null, reversalCorrectsQuarter: { year: 2026, quarter: 1 } });
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === 'reverse_bank_booking')!.description).toContain('booking.reversal');
    await client.close();
  });

  it('direct booking with a VAT code returns the warning; rules propose and confirm_booking_proposals books', async () => {
    const C = await createTenant('MCP Bank C');
    const client = await connect(C);
    await createBankAccount(C.ctx, { iban: 'NL13TEST0123456789', name: 'Zakelijk' });
    const file = ingCsv('NL13TEST0123456789', [
      { date: '2026-04-01', amountCents: -12100, name: 'Webwinkel' },
      { date: '2026-04-02', amountCents: -1210, name: 'Cloudhost Noord B.V.' },
      { date: '2026-04-03', amountCents: -2420, name: 'Cloudhost Noord B.V.' },
    ]);
    await call(client, 'import_bank_file', { filename: 'c.csv', content_base64: b64(file), idempotency_key: 'imp-c' });
    const list = (await call<{ items: Tx[] }>(client, 'list_bank_transactions', { status: 'unprocessed' })).items;
    const direct = await call<{ warnings: { code: string }[] }>(client, 'book_bank_transaction', {
      id: list[0]!.id,
      booking: { type: 'direct', ledger_account_id: await accountId(C.administrationId, '4200'), vat_code_id: await vatCodeId(C.administrationId, 'I21') },
      idempotency_key: 'direct-c',
    });
    expect(direct.warnings.map((w) => w.code)).toEqual(['vat_without_document']);
    const rule = await call<{ id: string; isActive: boolean }>(client, 'create_booking_rule', {
      name: 'Hosting',
      match_field: 'counterparty_name',
      match_value: 'cloudhost',
      ledger_account_id: await accountId(C.administrationId, '4220'),
      vat_code_id: await vatCodeId(C.administrationId, 'I21'),
      idempotency_key: 'rule-c',
    });
    expect((await call<{ items: { id: string }[] }>(client, 'list_booking_rules', {})).items.map((r) => r.id)).toEqual([rule.id]);
    const proposed = (await call<{ items: Tx[] }>(client, 'list_bank_transactions', { status: 'unprocessed' })).items;
    expect(proposed.map((t) => t.ruleProposal?.ruleName)).toEqual(['Hosting', 'Hosting']);
    const off = await call<{ isActive: boolean }>(client, 'update_booking_rule', { id: rule.id, is_active: false, idempotency_key: 'rule-c-off' });
    expect(off.isActive).toBe(false);
    expect((await call<{ booked: unknown[] }>(client, 'confirm_booking_proposals', { idempotency_key: 'confirm-c-0' })).booked).toEqual([]);
    await call(client, 'update_booking_rule', { id: rule.id, is_active: true, idempotency_key: 'rule-c-on' });
    const confirmed = await call<{ booked: { id: string; warnings: { code: string }[] }[]; failed: unknown[] }>(client, 'confirm_booking_proposals', { idempotency_key: 'confirm-c-1' });
    expect(confirmed.booked.map((x) => x.id)).toEqual(proposed.map((t) => t.id));
    expect(confirmed.booked.map((x) => x.warnings.map((w) => w.code))).toEqual([['vat_without_document'], ['vat_without_document']]);
    expect((await call<{ items: Tx[] }>(client, 'list_bank_transactions', { status: 'unprocessed' })).items).toEqual([]);
    await client.close();
  });

  it('a sales code that asks the VAT id of the customer is refused in a booking and in a rule (B245)', async () => {
    const T = await createTenant('MCP Bank btw-id');
    const client = await connect(T);
    await createBankAccount(T.ctx, { iban: 'NL13TEST0123456789', name: 'Zakelijk' });
    await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-04-01', amountCents: 100_000, name: 'Kunde GmbH' }]) });
    // The client checks the answers against the output schemas that listTools gave it.
    const { tools } = await client.listTools();
    for (const name of ['book_bank_transaction', 'create_booking_rule', 'update_booking_rule']) expect(JSON.stringify(tools.find((t) => t.name === name)!.inputSchema), name).toContain('btw-id van de klant');
    const [t] = (await call<{ items: Tx[] }>(client, 'list_bank_transactions', { status: 'unprocessed' })).items;
    const [ledger_account_id, veud, v21] = [await accountId(T.administrationId, '8000'), await vatCodeId(T.administrationId, 'VEUD'), await vatCodeId(T.administrationId, 'V21')];
    const refused = /validation.*Maak een verkoopfactuur/;
    expect(await callError(client, 'book_bank_transaction', { id: t!.id, booking: { type: 'direct', ledger_account_id, vat_code_id: veud }, idempotency_key: 'veud-1' })).toMatch(refused);
    const rule = { name: 'Duitse klant', match_field: 'counterparty_name', match_value: 'Kunde', ledger_account_id };
    expect(await callError(client, 'create_booking_rule', { ...rule, vat_code_id: veud, idempotency_key: 'veud-2' })).toMatch(refused);
    const made = await call<{ id: string }>(client, 'create_booking_rule', { ...rule, vat_code_id: v21, idempotency_key: 'veud-3' });
    expect(await callError(client, 'update_booking_rule', { id: made.id, vat_code_id: veud, idempotency_key: 'veud-4' })).toMatch(refused);
    // A rule from before: the proposal says why, and nothing is booked.
    await asOwner('update booking_rules set vat_code_id = $1 where id = $2', [veud, made.id]);
    expect((await call<{ items: Tx[] }>(client, 'list_bank_transactions', { status: 'unprocessed' })).items[0]!.ruleProposal).toMatchObject({ refusal: expect.stringContaining('Maak een verkoopfactuur') });
    expect(await call(client, 'confirm_booking_proposals', { idempotency_key: 'veud-5' })).toEqual({ booked: [], failed: [{ id: t!.id, message: expect.stringContaining('Maak een verkoopfactuur') }] });
    await client.close();
  });

  it('imports the CSV of bunq', async () => {
    const T = await createTenant('MCP Bank bunq');
    const client = await connect(T);
    await createBankAccount(T.ctx, { iban: 'NL13TEST0123456789', name: 'bunq' });
    const imp = await call<{ insertedCount: number; format: string }>(client, 'import_bank_file', { filename: 'bunq.csv', content_base64: b64(BUNQ_FIXTURE), idempotency_key: 'imp-bunq' });
    expect(imp).toMatchObject({ insertedCount: 6, format: 'bunq_csv' });
    await client.close();
  });

  it('a broken file is a validation error and imports nothing', async () => {
    const D = await createTenant('MCP Bank D');
    const client = await connect(D);
    const broken = CAMT_FIXTURE.toString('utf8').replace('<Sum>7223.14</Sum>', '<Sum>1.00</Sum>');
    expect(await callError(client, 'import_bank_file', { filename: 'x.xml', content_base64: b64(new TextEncoder().encode(broken)), idempotency_key: 'broken' })).toMatch(/validation/);
    expect((await asOwner<{ n: number }>('select count(*)::int as n from bank_transactions where administration_id = $1', [D.administrationId])).rows[0]!.n).toBe(0);
    await client.close();
  });

  it('every write tool needs the write scope and an idempotency key', async () => {
    const client = await connect(A, 'read');
    const { tools } = await client.listTools();
    for (const name of WRITE_TOOLS) {
      const tool = tools.find((t) => t.name === name)!;
      expect((tool.inputSchema as { required?: string[] }).required, name).toContain('idempotency_key');
    }
    // Without the write scope the endpoint answers 403 insufficient_scope before the tool runs.
    await expect(client.callTool({ name: 'import_bank_file', arguments: { filename: 'x.csv', content_base64: b64(CSV_FIXTURE), idempotency_key: 'k' } })).rejects.toThrow(/scope/i);
    await expect(client.callTool({ name: 'confirm_booking_proposals', arguments: { idempotency_key: 'k' } })).rejects.toThrow(/scope/i);
    await client.close();
  });
});

describe('bank tools: a token of A never reads or changes B', () => {
  it('read tools with token A return nothing of B', async () => {
    const client = await connect(A);
    const accounts = await call<{ items: { id: string; iban: string }[] }>(client, 'list_bank_accounts', {});
    expect(accounts.items.map((x) => x.id)).not.toContain(b.account);
    expect(accounts.items.map((x) => x.iban)).not.toContain(FIXTURE_IBAN);
    expect((await call<{ items: unknown[] }>(client, 'list_bank_transactions', { bank_account_id: b.account })).items).toEqual([]);
    const all = await call<{ items: Tx[] }>(client, 'list_bank_transactions', { limit: 100 });
    expect(all.items.map((t) => t.id)).not.toContain(b.open);
    expect(await callError(client, 'get_bank_transaction', { id: b.open })).toMatch(/not_found/);
    expect((await call<{ items: { id: string }[] }>(client, 'list_booking_rules', {})).items.map((r) => r.id)).not.toContain(b.rule);
    await client.close();
  });

  it('write tools with token A change nothing of B', async () => {
    const client = await connect(A);
    expect(await callError(client, 'book_bank_transaction', { id: b.open, booking: { type: 'private' }, idempotency_key: 'x1' })).toMatch(/not_found/);
    expect(await callError(client, 'reverse_bank_booking', { id: b.booked, idempotency_key: 'x2' })).toMatch(/not_found/);
    expect(await callError(client, 'update_booking_rule', { id: b.rule, is_active: false, idempotency_key: 'x3' })).toMatch(/not_found/);
    expect(await callError(client, 'import_bank_file', { filename: 'x.csv', content_base64: b64(CSV_FIXTURE), bank_account_id: b.account, idempotency_key: 'x4' })).toMatch(/not_found/);
    expect(await callError(client, 'create_booking_rule', { name: 'x', match_field: 'description', match_value: 'x', ledger_account_id: await accountId(B.administrationId, '4900'), idempotency_key: 'x5' })).toMatch(/not_found/);
    expect((await call<{ booked: unknown[] }>(client, 'confirm_booking_proposals', { ids: [b.open], idempotency_key: 'x6' })).booked).toEqual([]);
    const own = (await call<{ items: Tx[] }>(client, 'list_bank_transactions', { status: 'unprocessed' })).items[0]!;
    expect(await callError(client, 'book_bank_transaction', { id: own.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: b.invoice }] }, idempotency_key: 'x7' })).toMatch(/validation/);
    const state = await asOwner<{ entry: string | null; active: boolean }>(
      'select t.journal_entry_id as entry, (select is_active from booking_rules where id = $2) as active from bank_transactions t where t.id = $1',
      [b.open, b.rule],
    );
    expect(state.rows[0]).toEqual({ entry: null, active: true });
    await client.close();
  });

  it('a token of user A claiming administration B is refused', async () => {
    const client = await connect({ userId: A.userId, administrationId: B.administrationId });
    for (const name of READ_TOOLS) {
      const res = await client.callTool({ name, arguments: name === 'get_bank_transaction' ? { id: b.open } : {} });
      expect(res.isError, name).toBe(true);
      expect(JSON.stringify(res.content)).toMatch(/forbidden/);
    }
    await client.close();
  });

  it('tool input cannot select another administration', async () => {
    const client = await connect(A);
    const res = await client.callTool({ name: 'list_bank_accounts', arguments: { administration_id: B.administrationId } });
    expect(res.isError).toBe(true);
    await client.close();
  });
});
