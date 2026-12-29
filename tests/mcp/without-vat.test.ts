import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { createAdministration } from '../../src/db/seed';
import { type BuyerSnapshot, type InvoiceView, type SellerSnapshot, type VatSnapshot, renderInvoiceHtml } from '../../src/lib/pdf/invoice-html';
import { renderYearOverviewHtml } from '../../src/lib/pdf/year-overview-html';
import { completeOnboarding, getAdministration, updateAdministration } from '../../src/services/administration';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { type Ctx, ServiceError } from '../../src/services/context';
import { type getBalanceSheet, type getPeriodStatus, type getProfitAndLoss, getIcpList, getYearOverview } from '../../src/services/reports';
import { type PurchaseDocument } from '../../src/services/purchases';
import { type SalesInvoice } from '../../src/services/sales-invoices';
import expected from '../fixtures/verwacht/zonder-btw.json';
import { asOwner, createUser, ownerUrl } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { signAccessToken } from '../helpers/tokens';
import { PURCHASES, bookYearWithoutVat, callTool } from '../helpers/without-vat';

// PLAN.md fase 10: an administration without VAT returns, from the setup to the year closing, compared with
// outcomes worked out by hand (tests/fixtures/verwacht/zonder-btw.json).

type BalanceSheetView = Awaited<ReturnType<typeof getBalanceSheet>>;
type PeriodStatus = Awaited<ReturnType<typeof getPeriodStatus>>;
type ProfitAndLoss = Awaited<ReturnType<typeof getProfitAndLoss>>;

let server: Awaited<ReturnType<typeof startAppServer>>;
let client: Client;
let ctx: Ctx;
let drafts: Map<string, PurchaseDocument>;
let invoices: SalesInvoice[];

const amounts = (rows: { code: string; amountCents: number }[]) => Object.fromEntries(rows.filter((r) => r.amountCents !== 0).map((r) => [r.code, r.amountCents]));
const error = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  return r.isError ? JSON.stringify(r.content) : null;
};

beforeAll(async () => {
  server = await startAppServer();
  const userId = await createUser('Zonder btw');
  const { db, close } = ownerDb(ownerUrl());
  let administrationId: string;
  try {
    administrationId = await db.transaction((tx) => createAdministration(tx, { name: 'Nieuw', ownerUserId: userId, legalForm: null }));
  } finally {
    await close();
  }
  ctx = { userId, administrationId, source: 'ui', requestId: randomUUID() };
  // No VAT id: a seller without VAT returns need not have one.
  await completeOnboarding(ctx, {
    legalForm: 'sole_proprietorship', vatPeriod: 'none', name: 'Test Zonder Btw', addressLine1: 'Kanaalweg 1', postalCode: '3526 KL', city: 'Utrecht',
    kvkNumber: '12345678', iban: 'NL91ABNA0417164300', bookkeepingStartDate: '2025-01-01',
  });
  const token = await signAccessToken({ userId, administrationId, scope: 'read write' });
  client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  ({ drafts, invoices } = await bookYearWithoutVat(ctx, client));
}, 120_000);
afterAll(async () => {
  await client?.close();
  await server?.close();
});

describe('a year without VAT returns', () => {
  it('has no VAT in any booking', async () => {
    const r = await asOwner<{ n: number; vat: number }>(
      `select count(*)::int as n, count(*) filter (where l.vat_rubric is not null or l.vat_component is not null or a.system_role in ('vat_payable', 'vat_receivable', 'vat_settlement'))::int as vat
         from journal_lines l join ledger_accounts a on a.id = l.ledger_account_id where l.administration_id = $1`, [ctx.administrationId]);
    expect(r.rows[0]!.n).toBeGreaterThan(40);
    expect(r.rows[0]!.vat).toBe(0);
  });

  it('proposes each purchase with its VAT in the costs, and warns when a separate return may be needed', () => {
    for (const p of PURCHASES) {
      const d = drafts.get(p.ref)!;
      expect(d.totalCents, p.ref).toBe(p.totalCents);
      expect(d.vatCents, p.ref).toBe(0);
      const warnings = d.warnings.filter((w) => w.code === 'separate_vat_return').map((w) => w.message);
      expect(warnings.length, p.ref).toBe(p.warning ? 1 : 0);
      if (p.warning) expect(warnings[0], p.ref).toContain(p.warning);
    }
  });

  it('makes invoices without VAT', () => {
    // A credit note shows positive amounts.
    expect(invoices.map((i) => [i.subtotalCents, i.vatCents, i.totalCents])).toEqual([[150000, 0, 150000], [75000, 0, 75000], [25000, 0, 25000], [40000, 0, 40000]]);
  });

  it('prints an invoice and a year overview without VAT', async () => {
    const [row] = (await asOwner<{ seller: SellerSnapshot; buyer: BuyerSnapshot; vat: VatSnapshot }>('select seller_snapshot as seller, buyer_snapshot as buyer, vat_snapshot as vat from sales_invoices where id = $1', [invoices[0]!.id])).rows;
    expect(row!.vat.withoutVat).toBe(true);
    const i = invoices[0]!;
    const view: InvoiceView = {
      language: 'nl', kind: 'invoice', status: 'final', number: i.number, invoiceDate: i.invoiceDate, deliveryDate: null, dueDate: i.dueDate, reference: null, notes: null, seller: row!.seller, buyer: row!.buyer,
      lines: [{ description: 'Cursusdag', quantityMilli: 3000, unit: null, unitPriceCents: 50000, lineTotalCents: 150000, vatRateBps: 0, vatCode: 'VGEEN' }],
      vat: row!.vat, subtotalCents: 150000, vatCents: 0, totalCents: 150000,
    };
    // The name of this test company has the word in it.
    const html = renderInvoiceHtml(view).replaceAll('Test Zonder Btw', '');
    expect(html).toContain('1.500,00');
    expect(html).not.toMatch(/btw|\b0%/i);
    // A VAT id that is filled in is printed; with VAT returns the page has its VAT back.
    expect(renderInvoiceHtml({ ...view, seller: { ...view.seller, vatId: 'NL123456789B01' } })).toContain('NL123456789B01');
    expect(renderInvoiceHtml({ ...view, vat: { ...view.vat, withoutVat: undefined } })).toMatch(/btw/i);
    const overview = renderYearOverviewHtml({ ...(await getYearOverview(ctx, { year: 2025 })), generatedOn: '2026-01-02' });
    expect(overview).toContain('Uitbesteed werk');
    expect(overview.replaceAll('Test Zonder Btw', '')).not.toMatch(/btw|kwartaal/i);
  });

  it('gives the profit and loss and balance sheet worked out by hand', async () => {
    const pl = await callTool<ProfitAndLoss>(client, 'get_profit_and_loss', { year: 2025 });
    expect({ revenue: amounts(pl.revenue), expenses: amounts(pl.expenses), revenueTotalCents: pl.revenueTotalCents, expenseTotalCents: pl.expenseTotalCents, resultCents: pl.resultCents })
      .toEqual({ revenue: expected.revenue, expenses: expected.expenses, revenueTotalCents: expected.revenueTotalCents, expenseTotalCents: expected.expenseTotalCents, resultCents: expected.resultCents });
    const b = await callTool<BalanceSheetView>(client, 'get_balance_sheet', { date: '2025-12-31' });
    expect(amounts(b.assets)).toEqual(expected.balance.assets);
    expect(amounts(b.liabilities)).toEqual(expected.balance.liabilities);
    expect(amounts(b.equity)).toEqual({ '0510': expected.balance.privateDepositsCents, '0520': expected.balance.privateWithdrawalsCents });
    expect([b.assetsCents, b.liabilitiesAndEquityCents, b.resultCents, b.balanced]).toEqual([expected.balance.assetsCents, expected.balance.liabilitiesAndEquityCents, expected.resultCents, true]);
  });

  it('has no VAT on the dashboard, no quarters, and VAT tools that say why', async () => {
    expect(await callTool(client, 'get_dashboard', { date: '2025-12-31' })).toMatchObject({ vat: null, previousQuarterVat: null, sales: { openCents: 40000 }, purchases: { unpaidCents: 1600 } });
    expect((await callTool<PeriodStatus>(client, 'get_period_status', { year: 2025 })).quarters).toEqual([]);
    expect(await callTool(client, 'get_administration')).toMatchObject({ vatPeriod: 'none' });
    for (const [name, args] of [['list_vat_codes', {}], ['get_vat_report', { year: 2025, quarter: 1 }], ['get_vat_quarter', { year: 2025, quarter: 1 }]] as const) {
      expect(await error(name, args), name).toContain('doet geen btw-aangifte');
    }
    await expect(getIcpList(ctx, { year: 2025, quarter: 1 })).rejects.toMatchObject({ code: 'validation' });
    await expect(closeVatQuarter(ctx, { year: 2025, quarter: 1 })).rejects.toMatchObject({ code: 'validation' });
  });

  it('keeps the choice after the first booking', async () => {
    await expect(updateAdministration(ctx, { vatPeriod: 'quarter' })).rejects.toBeInstanceOf(ServiceError);
    expect((await getAdministration(ctx)).vatPeriod).toBe('none');
  });

  it('closes the year without VAT quarters', async () => {
    const closing = await closeFiscalYear(ctx, { year: 2025 });
    expect(closing).toMatchObject({ resultCents: expected.resultCents, privateCents: expected.privateCents, priorYearsResultCents: 0 });
    const b = await callTool<BalanceSheetView>(client, 'get_balance_sheet', { date: '2025-12-31' });
    expect(amounts(b.equity)).toEqual({ '0500': expected.equityAfterClosingCents });
    expect([b.assetsCents, b.liabilitiesAndEquityCents, b.resultCents, b.balanced]).toEqual([expected.balance.assetsCents, expected.balance.assetsCents, 0, true]);
    const overview = await getYearOverview(ctx, { year: 2025 });
    expect(overview.vatQuarters).toEqual([]);
    expect(overview.profitAndLoss.resultCents).toBe(expected.resultCents);
  });
});
