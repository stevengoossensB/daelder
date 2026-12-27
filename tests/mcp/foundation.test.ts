import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type VatQuarter, closeFiscalYear } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { reverseManualEntry } from '../../src/services/manual-entries';
import { type PurchaseDocument } from '../../src/services/purchases';
import { type OpenItemsView, type PeriodStatusView, type getBalanceSheet, type getProfitAndLoss, listOpenItems } from '../../src/services/reports';
import stichting from '../fixtures/verwacht/stichting-zonder-btw.json';
import vereniging from '../fixtures/verwacht/vereniging-met-btw.json';
import { exportAuditfile, trialBalance } from '../helpers/auditfile-round-trip';
import { accountId, createTenant } from '../helpers/db';
import { STICHTING, VERENIGING, bookFoundationYear, bookPurchase, contactIds, createFoundation, createPeople, postLines } from '../helpers/foundation';
import { startAppServer } from '../helpers/http-server';
import { importAuditfile } from '../helpers/ledger-import';
import { closeQuartersOf, reopenYear } from '../helpers/partnership';
import { signAccessToken } from '../helpers/tokens';
import { callTool } from '../helpers/without-vat';

// PLAN.md fase 15: a stichting without VAT and a vereniging with VAT from the setup to the year closing, through a real
// MCP client, compared with outcomes worked out by hand (tests/fixtures/verwacht).

type BalanceSheetView = Awaited<ReturnType<typeof getBalanceSheet>>;
type ProfitAndLoss = Awaited<ReturnType<typeof getProfitAndLoss>>;
interface ExpectedYear {
  revenue: Record<string, number>; expenses: Record<string, number>; resultCents: number; assets: Record<string, number>; liabilities: Record<string, number>;
  equityBefore: Record<string, number>; equity: Record<string, number>; totalCents: number; advances: Record<string, number>;
  /** Per quarter: 5a and 5b exact, what is paid rounded (B9), and the difference. */
  vat?: { due5a: number; input5b: number; payable: number; rounding: number }[];
}

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(() => server?.close());

async function connect(ctx: Pick<Ctx, 'userId' | 'administrationId'>): Promise<Client> {
  const token = await signAccessToken({ userId: ctx.userId, administrationId: ctx.administrationId, scope: 'read write' });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}
const amounts = (rows: { code: string | null; amountCents: number }[]) => Object.fromEntries(rows.filter((r) => r.amountCents !== 0).map((r) => [r.code, r.amountCents]));
const owed = (v: OpenItemsView) => Object.fromEntries(v.advances!.people.map((p) => [p.name, p.openCents]));
const error = async (client: Client, name: string, args: Record<string, unknown>) => {
  try {
    const r = await client.callTool({ name, arguments: args });
    return r.isError ? JSON.stringify(r.content) : null;
  } catch (e) {
    return String(e);
  }
};
let key = 0;
const write = (args: Record<string, unknown>) => ({ ...args, idempotency_key: `f-${++key}` });

describe.each([
  ['stichting without VAT returns', STICHTING, stichting],
  ['vereniging with VAT returns', VERENIGING, vereniging],
] as const)('the %s', (_, spec, expected) => {
  let ctx: Ctx;
  let client: Client;
  beforeAll(async () => {
    ctx = await createFoundation(spec);
    client = await connect(ctx);
  });
  afterAll(() => client?.close());

  it.each([2024, 2025] as const)('has the staat van baten en lasten and the balance sheet of %i worked out by hand', async (year) => {
    const e = expected[`${year}`] as unknown as ExpectedYear;
    const sheet = () => callTool<BalanceSheetView>(client, 'get_balance_sheet', { date: `${year}-12-31` });
    await bookFoundationYear(ctx, client, spec, year);
    await closeQuartersOf(ctx, spec, year);
    for (const [i, v] of (e.vat ?? []).entries()) {
      const q = await callTool<VatQuarter>(client, 'get_vat_quarter', { year, quarter: i + 1 });
      expect({ due5a: q.vatReturn!.due5a.exactCents, input5b: q.vatReturn!.input5b.exactCents, payable: q.payableCents, rounding: q.roundingCents }, `quarter ${i + 1}`).toEqual(v);
    }
    const pl = await callTool<ProfitAndLoss>(client, 'get_profit_and_loss', { year });
    expect([amounts(pl.revenue), amounts(pl.expenses), pl.resultCents]).toEqual([e.revenue, e.expenses, e.resultCents]);
    expect(pl.allocation).toMatchObject({ pendingCents: e.resultCents, earlierYearsCents: 0 });
    const before = await sheet();
    expect([amounts(before.equity), before.currentYearResultCents, before.balanced]).toEqual([e.equityBefore, e.resultCents, true]);

    expect(await closeFiscalYear(ctx, { year })).toMatchObject({ year, resultCents: e.resultCents });
    const after = await sheet();
    expect([amounts(after.assets), amounts(after.liabilities), amounts(after.equity)]).toEqual([e.assets, e.liabilities, e.equity]);
    expect(after).toMatchObject({ assetsCents: e.totalCents, liabilitiesAndEquityCents: e.totalCents, balanced: true, resultCents: 0 });

    const open = await callTool<OpenItemsView>(client, 'list_open_items', { date: `${year}-12-31` });
    expect(owed(open)).toEqual(e.advances);
    expect(open.advances).toMatchObject({ totalCents: e.liabilities['1650'] ?? 0, withoutPersonCents: 0 });
    expect(await callTool<PeriodStatusView>(client, 'get_period_status', { year })).toMatchObject({ yearClosed: { closedAt: expect.any(String) }, annualDocuments: { prepareBy: `${year + 1}-06-30` } });
  }, 120_000);

  it.each([2024, 2025] as const)('exports a valid auditfile of %i that an empty one reads back with the same trial balance', async (year) => {
    const { xml } = await exportAuditfile(ctx, year);
    const into = await createFoundation({ ...spec, name: `${spec.name} terug ${year}` });
    await importAuditfile(into, Buffer.from(xml, 'utf8'), `STI${year}.XAF`);
    expect(await trialBalance(into, year)).toEqual(await trialBalance(ctx, year));
    const [a, b] = [await listOpenItems(ctx, { date: `${year}-12-31` }), await listOpenItems(into, { date: `${year}-12-31` })];
    expect(b.advances!.totalCents).toBe(a.advances!.totalCents);
    // XAF has no person on an opening balance, so only a first year keeps every person.
    if (year === 2024) expect(owed(b)).toEqual(owed(a));
  }, 60_000);

  it('reopens the last year and closes it again', async () => {
    const report = await reopenYear(ctx, 2025);
    expect(report.notes.join(' ')).not.toContain('inkomstenbelasting');
    const reopened = await callTool<BalanceSheetView>(client, 'get_balance_sheet', { date: '2025-12-31' });
    expect([amounts(reopened.equity), reopened.currentYearResultCents]).toEqual([expected['2025'].equityBefore, expected['2025'].resultCents]);
    if (spec === STICHTING) await postLines(ctx, client, '2025-12-31', 'Nog voorgeschoten', [['4750', 5000], ['1650', -5000, 'Hanna Bestuur']]);
    const e = spec === STICHTING ? stichting['2025_reclosed'] : vereniging['2025'];
    expect(await closeFiscalYear(ctx, { year: 2025 })).toMatchObject({ resultCents: e.resultCents });
    const sheet = await callTool<BalanceSheetView>(client, 'get_balance_sheet', { date: '2025-12-31' });
    expect([amounts(sheet.liabilities), amounts(sheet.equity), sheet.assetsCents, sheet.balanced]).toEqual([e.liabilities, e.equity, e.totalCents, true]);
    expect(owed(await callTool<OpenItemsView>(client, 'list_open_items', {}))).toEqual(e.advances);
  }, 60_000);
});

describe('what somebody paid in advance', () => {
  let ctx: Ctx;
  let client: Client;
  let ids: Map<string, string>;
  const open = async () => owed(await callTool<OpenItemsView>(client, 'list_open_items', {}));
  beforeAll(async () => {
    ctx = await createFoundation({ name: 'Voorschotten', vatPeriod: 'none' });
    client = await connect(ctx);
    await createPeople(client, ['Hanna', 'Ivo']);
    ids = await contactIds(client);
  });
  afterAll(() => client?.close());

  it('needs a person, and can be taken back until it is repaid', async () => {
    const id = await bookPurchase(ctx, client, { ref: 'V1', date: '2025-02-01', account: '4750', net: 10000, vat: 0 }, false);
    expect(await error(client, 'register_private_payment', write({ id }))).toContain('contact_id');
    expect(await error(client, 'register_private_payment', write({ id, contact_id: '01900000-0000-7000-8000-00000000abcd' }))).toContain('not_found');
    expect(await callTool<PurchaseDocument>(client, 'register_private_payment', write({ id, contact_id: ids.get('Hanna') }))).toMatchObject({ openCents: 0 });
    expect(await open()).toEqual({ Hanna: 10000 });
    await callTool(client, 'reverse_private_payment', write({ id, date: '2025-02-02' }));
    expect(await open()).toEqual({});
    await callTool(client, 'register_private_payment', write({ id, contact_id: ids.get('Ivo') }));
    const repaid = await postLines(ctx, client, '2025-02-03', 'Verrekend', [['1650', 4000, 'Ivo'], ['8210', -4000]]);
    expect(await open()).toEqual({ Ivo: 6000 });
    expect(await error(client, 'reverse_private_payment', write({ id, date: '2025-02-04' }))).toContain('nog EUR 60,00 terug te betalen');
    await reverseManualEntry(ctx, { id: repaid, date: '2025-02-04' });
    await callTool(client, 'reverse_private_payment', write({ id, date: '2025-02-04' }));
    expect(await open()).toEqual({});
  });

  it('is not booked without a person, on another person, or for more than is owed', async () => {
    await postLines(ctx, client, '2025-03-01', 'Zonder bon', [['4750', 2500], ['1650', -2500, 'Hanna']]);
    await expect(postLines(ctx, client, '2025-03-01', 'Niemand', [['4750', 2500], ['1650', -2500]])).rejects.toThrow('Kies bij elke regel');
    await expect(postLines(ctx, client, '2025-03-01', 'Te veel', [['1650', 2501, 'Hanna'], ['8210', -2501]])).rejects.toThrow('EUR 25,00');
    await expect(postLines(ctx, client, '2025-03-01', 'Verkeerde', [['1650', 1, 'Ivo'], ['8210', -1]])).rejects.toThrow('Ivo');
    await expect(postLines(ctx, client, '2025-03-01', 'Verkeerde rekening', [['4750', 100, 'Hanna'], ['8210', -100]])).rejects.toThrow('Alleen een regel');
    expect(await open()).toEqual({ Hanna: 2500 });
  });
});

describe('private', () => {
  it('does not exist here: not at the bank, in a rule, or as an account, also for a client that does not follow the schema', async () => {
    const ctx = await createFoundation({ name: 'Zonder privé', vatPeriod: 'none' });
    const client = await connect(ctx);
    const id = '01900000-0000-7000-8000-00000000abcd';
    expect(await error(client, 'book_bank_transaction', write({ id, booking: { type: 'private' } }))).toMatch(/type|booking/);
    expect(await error(client, 'create_booking_rule', write({ name: 'P', match_field: 'description', match_value: 'x', action: 'private' }))).toContain('action');
    const { tools } = await client.listTools();
    // What a client can send, and what the tools say. Rules from before the choice, switched off, still read as private.
    const text = JSON.stringify(tools.filter((t) => !['list_partners', 'get_partner_capital'].includes(t.name)).map((t) => [t.title, t.description, t.inputSchema]));
    expect(text).not.toMatch(/"private"|privé (betaald|geld)|privégeld|privéstorting|privérekening/i);
    expect(tools.find((t) => t.name === 'get_profit_and_loss')).toMatchObject({ title: 'Staat van baten en lasten' });
    expect(tools.find((t) => t.name === 'request_export')!.description).toContain('staat van baten en lasten');
    expect(text).not.toMatch(/winst-en-verlies/i);
    await client.close();
  });

  it('and a person who paid in advance is unknown for another legal form', async () => {
    const { ctx } = await createTenant('Eenmanszaak zonder voorschotten');
    const client = await connect(ctx);
    const person = '01900000-0000-7000-8000-00000000abcd';
    const lines = [{ ledger_account_id: await accountId(ctx.administrationId, '4500'), amount_cents: 100, contact_id: person }];
    expect(await error(client, 'register_private_payment', write({ id: person, contact_id: person }))).toContain('contact_id');
    expect(await error(client, 'book_bank_transaction', write({ id: person, booking: { type: 'repay_advance', contact_id: person } }))).toMatch(/type|booking/);
    expect(await error(client, 'create_manual_entry_draft', write({ date: '2025-01-01', description: 'x', lines }))).toContain('contact_id');
    expect(await callTool(client, 'list_open_items', {})).not.toHaveProperty('advances');
    await client.close();
  });
});
