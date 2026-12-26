import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeFiscalYear } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { type Partner, type PartnerCapitalView, getPartnerCapital } from '../../src/services/partners';
import { type getBalanceSheet, type getProfitAndLoss } from '../../src/services/reports';
import maatschap from '../fixtures/verwacht/maatschap-zonder-btw.json';
import three from '../fixtures/verwacht/vof-drie-vennoten.json';
import two from '../fixtures/verwacht/vof-twee-vennoten.json';
import { exportAuditfile, trialBalance } from '../helpers/auditfile-round-trip';
import { accountId, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { importAuditfile } from '../helpers/ledger-import';
import { MAATSCHAP, THREE_PARTNERS, TWO_PARTNERS, bookPartnershipYear, closeQuartersOf, createPartnership, partnerIds, reopenYear } from '../helpers/partnership';
import { signAccessToken } from '../helpers/tokens';
import { callTool } from '../helpers/without-vat';

// PLAN.md fase 14: a vof with two and with three partners and a maatschap from the setup to the year closing, through
// a real MCP client, compared with outcomes worked out by hand (tests/fixtures/verwacht).

type BalanceSheetView = Awaited<ReturnType<typeof getBalanceSheet>>;
type ProfitAndLoss = Awaited<ReturnType<typeof getProfitAndLoss>>;
type Capital = Record<string, Record<string, number>>;
interface ExpectedYear {
  revenue: Record<string, number>; expenses: Record<string, number>; resultCents: number; assets: Record<string, number>; assetsCents: number;
  proposal: Record<string, number>; distribution: Record<string, number>; capital: Capital;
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
const error = async (client: Client, name: string, args: Record<string, unknown>) => {
  try {
    const r = await client.callTool({ name, arguments: args });
    return r.isError ? JSON.stringify(r.content) : null;
  } catch (e) {
    return String(e);
  }
};
const byName = <T>(list: PartnerCapitalView['partners'], pick: (p: PartnerCapitalView['partners'][number]) => T) => Object.fromEntries(list.map((p) => [p.name, pick(p)]));
const figures = ({ openingCents, depositsCents, withdrawalsCents, incomeTaxCents, otherCents, profitShareCents, closingCents }: PartnerCapitalView['partners'][number]) => ({ openingCents, depositsCents, withdrawalsCents, incomeTaxCents, otherCents, profitShareCents, closingCents });

describe.each([
  ['vof with two partners', TWO_PARTNERS, two],
  ['vof with three partners', THREE_PARTNERS, three],
  ['maatschap without VAT returns', MAATSCHAP, maatschap],
] as const)('the %s', (_, spec, expected) => {
  let ctx: Ctx;
  let client: Client;
  let ids: Map<string, string>;
  const capital = (year: number) => callTool<PartnerCapitalView>(client, 'get_partner_capital', { year });
  const distribution = (d: Record<string, number>) => Object.entries(d).map(([name, amountCents]) => ({ partnerId: ids.get(name)!, amountCents }));

  beforeAll(async () => {
    ctx = await createPartnership(spec);
    client = await connect(ctx);
    ids = await partnerIds(client);
  });
  afterAll(() => client?.close());

  it.each([2024, 2025] as const)('has the result, the division and the capital of %i worked out by hand', async (year) => {
    const e = expected[`${year}`] as unknown as ExpectedYear;
    await bookPartnershipYear(ctx, client, spec, year);
    await closeQuartersOf(ctx, spec, year);
    const pl = await callTool<ProfitAndLoss>(client, 'get_profit_and_loss', { year });
    expect([amounts(pl.revenue), amounts(pl.expenses), pl.resultCents]).toEqual([e.revenue, e.expenses, e.resultCents]);
    const before = await capital(year);
    expect(before).toMatchObject({ yearClosed: false, undividedResultCents: e.resultCents, otherEquityCents: 0 });
    expect(byName(before.partners, (p) => p.proposedShareCents)).toEqual(e.proposal);
    expect(before.partners.every((p) => p.profitShareCents === 0)).toBe(true);

    expect(await closeFiscalYear(ctx, { year, distribution: distribution(e.distribution) })).toMatchObject({
      year, resultCents: e.resultCents, distribution: spec.partners.map((p) => ({ name: p.name, amountCents: e.distribution[p.name], profitSharePpm: p.profitSharePpm })),
    });
    const after = await capital(year);
    expect(byName(after.partners, figures)).toEqual(e.capital);
    expect(after).toMatchObject({ yearClosed: true, undividedResultCents: 0, otherEquityCents: 0, totals: { closingCents: e.assetsCents } });
    const sheet = await callTool<BalanceSheetView>(client, 'get_balance_sheet', { date: `${year}-12-31` });
    expect(sheet).toMatchObject({ assetsCents: e.assetsCents, liabilitiesAndEquityCents: e.assetsCents, balanced: true, resultCents: 0 });
    // Only the capital of the partners is left in equity, exactly what the overview says.
    expect([amounts(sheet.assets), amounts(sheet.liabilities), amounts(sheet.equity)]).toEqual([
      e.assets, {}, Object.fromEntries(spec.partners.map((p, i) => [`09${i + 1}0`, e.capital[p.name]!.closingCents]).filter(([, c]) => c !== 0)),
    ]);
  }, 120_000);

  it.each([2024, 2025] as const)('exports a valid auditfile of %i that an empty one reads back with the same trial balance', async (year) => {
    const { xml } = await exportAuditfile(ctx, year);
    const into = await createPartnership({ ...spec, name: `${spec.name} terug ${year}` });
    await importAuditfile(into, Buffer.from(xml, 'utf8'), `VOF${year}.XAF`);
    expect(await trialBalance(into, year)).toEqual(await trialBalance(ctx, year));
    // The closing in the file is recognised, so the share of each partner is not something else.
    const shares = async (c: Ctx) => (await getPartnerCapital(c, { year })).partners.map(({ name, openingCents, depositsCents, withdrawalsCents, incomeTaxCents, otherCents, profitShareCents, closingCents }) => ({ name, openingCents, depositsCents, withdrawalsCents, incomeTaxCents, otherCents, profitShareCents, closingCents }));
    expect(await shares(into)).toEqual(await shares(ctx));
  }, 60_000);
});

it('reads back a closed year without a result', async () => {
  const from = await createPartnership({ ...MAATSCHAP, name: 'Zonder resultaat' });
  const lines = [{ ledgerAccountId: await accountId(from.administrationId, '1000'), amountCents: 5000 }, { ledgerAccountId: await accountId(from.administrationId, '0911'), amountCents: -5000 }];
  const draft = await createManualEntryDraft(from, { date: '2024-02-01', description: 'Storting', lines });
  await postManualEntry(from, { id: draft.id });
  const { partners } = await getPartnerCapital(from, { year: 2024 });
  await closeFiscalYear(from, { year: 2024, distribution: partners.map((p) => ({ partnerId: p.partnerId, amountCents: 0 })) });
  const into = await createPartnership({ ...MAATSCHAP, name: 'Zonder resultaat terug' });
  await importAuditfile(into, Buffer.from((await exportAuditfile(from, 2024)).xml, 'utf8'), 'NUL2024.XAF');
  expect((await getPartnerCapital(into, { year: 2024 })).partners[0]).toMatchObject({ depositsCents: 5000, otherCents: 0, profitShareCents: 0, closingCents: 5000 });
}, 60_000);

describe('reopening the vof with two partners', () => {
  it('and closing it again with another division gives the capital worked out by hand', async () => {
    const ctx = await createPartnership({ ...TWO_PARTNERS, name: 'Vof heropend' });
    const client = await connect(ctx);
    const ids = await partnerIds(client);
    const of = (d: Record<string, number>) => Object.entries(d).map(([name, amountCents]) => ({ partnerId: ids.get(name)!, amountCents }));
    for (const year of [2024, 2025] as const) {
      await bookPartnershipYear(ctx, client, TWO_PARTNERS, year);
      await closeQuartersOf(ctx, TWO_PARTNERS, year);
      await closeFiscalYear(ctx, { year, distribution: of(two[`${year}`].distribution) });
    }
    const report = await reopenYear(ctx, 2025);
    expect(report.notes.join(' ')).toContain('verdeel je het resultaat opnieuw');
    const open = await callTool<PartnerCapitalView>(client, 'get_partner_capital', { year: 2025 });
    expect(open).toMatchObject({ yearClosed: false, undividedResultCents: two['2025'].resultCents });
    expect(byName(open.partners, (p) => p.proposedShareCents)).toEqual(two['2025'].proposal);
    await closeFiscalYear(ctx, { year: 2025, distribution: of(two['2025_reclosed'].distribution) });
    const again = await callTool<PartnerCapitalView>(client, 'get_partner_capital', { year: 2025 });
    expect(byName(again.partners, figures)).toEqual(two['2025_reclosed'].capital);
    await client.close();
  }, 120_000);
});

describe('partner_id', () => {
  it('is required in a vof, and unknown for another legal form', async () => {
    const vof = await createPartnership({ ...TWO_PARTNERS, name: 'Vof verplicht' });
    const sole = (await createTenant('Eenmanszaak zonder vennoten')).ctx;
    const [a, b] = [await connect(vof), await connect(sole)];
    const ids = await partnerIds(a);
    const partner = ids.get('Anna Voorbeeld')!;
    const id = '01900000-0000-7000-8000-00000000abcd';
    const rule = { name: 'Privé', match_field: 'description', match_value: 'prive', action: 'private', idempotency_key: 'r1' };
    const calls = [['book_bank_transaction', (p: object) => ({ id, booking: { type: 'private', ...p }, idempotency_key: 'k' })], ['register_private_payment', (p: object) => ({ id, ...p, idempotency_key: 'k' })]] as const;
    for (const [tool, args] of calls) {
      expect(await error(a, tool, args({})), tool).toContain('partner_id');
      expect(await error(a, tool, args({ partner_id: partner })), tool).toContain('not_found');
      expect(await error(b, tool, args({ partner_id: partner })), tool).toMatch(/partner_id/);
      expect(await error(b, tool, args({})), tool).toContain('not_found');
    }
    expect(await error(a, 'create_booking_rule', rule)).toContain('Kies de vennoot');
    expect(await error(a, 'create_booking_rule', { ...rule, partner_id: id, idempotency_key: 'r2' })).toContain('not_found');
    expect(await callTool(a, 'create_booking_rule', { ...rule, partner_id: partner, idempotency_key: 'r3' })).toMatchObject({ action: 'private', partnerId: partner });
    expect(await error(b, 'create_booking_rule', { ...rule, partner_id: partner })).toMatch(/partner_id/);
    expect(await callTool(b, 'create_booking_rule', rule)).not.toHaveProperty('partnerId');

    expect((await callTool<{ items: Partner[] }>(a, 'list_partners', {})).items.map((p) => [p.position, p.name, p.profitSharePercentage])).toEqual([[1, 'Anna Voorbeeld', '60'], [2, 'Bram Voorbeeld', '40']]);
    expect(await callTool(b, 'list_partners', {})).toEqual({ items: [] });
    expect(await callTool(b, 'get_partner_capital', { year: 2025 })).toMatchObject({ partners: [], undividedResultCents: 0, otherEquityCents: 0 });
    await a.close();
    await b.close();
  });
});
