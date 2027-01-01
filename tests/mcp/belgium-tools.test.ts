import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { bookTestAdministration } from '../../src/db/seed';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { closeVatPeriod } from '../../src/services/belgium/closing';
import { savePeppolSettings } from '../../src/services/belgium/peppol-settings';
import { readDocument } from '../../src/services/documents';
import balans from '../fixtures/belgie/balans.json';
import btwOverzicht from '../fixtures/belgie/btw-overzicht.json';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { accountId, createTenant, ownerUrl } from '../helpers/db';
import { PEPPYRUS_KEY, startFakePeppyrus } from '../helpers/fake-peppyrus';
import { startAppServer } from '../helpers/http-server';
import { pdfBytes } from '../helpers/purchases';
import { ublBytes } from '../helpers/ubl';
import { finalInvoice, germanCustomer } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md 8, row 0: the tools for a Belgian administration with the real MCP client, next to the tools
// that work for both countries. On a copy of the Belgian test administration the answers equal
// tests/fixtures/belgie; a token of A never reads B.

/** Also for a Dutch administration: tests/mcp/year-check.test.ts. */
const BOTH_COUNTRIES = ['get_year_check', 'get_vat_check', 'list_purchase_mails', 'list_payments_without_document', 'list_recurring_invoices', 'list_payment_reminders', 'list_payable_invoices', 'list_payment_files', 'get_budget', 'get_cash_forecast', 'get_vat_number_status', 'list_booking_rule_suggestions'];
const READ_TOOLS = Object.entries(TOOL_MANIFEST)
  .filter(([n, t]) => !BOTH_COUNTRIES.includes(n) && t.phase === 0 && t.access === 'read')
  .map(([n]) => n);

const ARGS: Record<string, Record<string, unknown>> = {
  get_belgian_vat_report: { year: 2026, quarter: 1 },
  get_belgian_vat_period: { year: 2026, quarter: 1 },
  get_intra_listing: { year: 2026, quarter: 1 },
  get_client_listing: { year: 2026 },
  get_turnover_check: { year: 2026 },
  get_sales_e_invoice: { id: '00000000-0000-4000-8000-000000000000' },
  list_fixed_assets: { year: 2026 },
  list_accruals: { year: 2026 },
  preview_past_sales_invoices: { files: [{ filename: 'facturen.csv', content_base64: Buffer.from('geen tabel').toString('base64') }] },
  list_filed_accounts: {},
  list_peppol_documents: {},
  get_annual_accounts: { year: 2025 },
  get_filing_contact: {},
  list_cars: { year: 2025 },
  get_corporate_tax: { year: 2025 },
  list_fee_slips: { year: 2025 },
  get_payroll: { year: 2025 },
  get_dividend: { year: 2025 },
  list_loans: { year: 2025 },
  get_current_account_interest: { year: 2025 },
  list_currency_accounts: { year: 2025 },
  get_payment_services: { year: 2025 },
  list_document_reviews: { year: 2025 },
  get_tax_advice: { year: 2025 },
  get_listed_state_payments: { year: 2025 },
  get_purchase_reading_batch: {},
};

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createBelgianTenant>>;
let B: Awaited<ReturnType<typeof createBelgianTenant>>;

async function connect(t: { userId: string; administrationId: string }, scope = 'read'): Promise<Client> {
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

beforeAll(async () => {
  server = await startAppServer();
  A = await createBelgianTenant('MCP België A');
  const { db, close } = ownerDb(ownerUrl());
  try {
    await db.transaction((tx) => bookTestAdministration(tx, A.administrationId, 'BE'));
  } finally {
    await close();
  }
  B = await createBelgianTenant('MCP België B');
  await completeBelgianSeller(B.ctx);
  await finalInvoice(B.ctx, (await belgianCustomer(B.ctx, { vatId: 'BE0876543270' })).id, { invoiceDate: '2025-02-10', amountCents: 55500 });
  await finalInvoice(B.ctx, (await germanCustomer(B.ctx)).id, { code: 'VEUD', invoiceDate: '2025-02-11', amountCents: 30000 });
});

afterAll(async () => {
  await server?.close();
});

describe('the tools for Belgium with the real MCP client', () => {
  it('are read-only and take no administration', async () => {
    const client = await connect(A);
    const { tools } = await client.listTools();
    expect([...READ_TOOLS].sort()).toEqual(Object.keys(ARGS).sort());
    for (const name of READ_TOOLS) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?.annotations?.readOnlyHint, name).toBe(true);
      expect(JSON.stringify(tool!.inputSchema), name).not.toMatch(/administration/);
    }
    await client.close();
  });

  it('get_belgian_vat_report equals tests/fixtures/belgie and drills down to the lines of a grid', async () => {
    const client = await connect(A);
    const { _toelichting, ...expected } = btwOverzicht;
    void _toelichting;
    const vat = await call<{ grids: unknown; dueCents: number; deductibleCents: number; totalCents: number; labels: Record<string, string> }>(client, 'get_belgian_vat_report', { year: 2026, quarter: 1 });
    expect({ grids: vat.grids, dueCents: vat.dueCents, deductibleCents: vat.deductibleCents, totalCents: vat.totalCents }).toEqual(expected);
    expect(vat.labels['59']).toBe('Aftrekbare btw');
    type Drill = { drillDown: { totalReportedCents: number; items: { reportedCents: number }[]; nextCursor: string | null } };
    const first = await call<Drill>(client, 'get_belgian_vat_report', { year: 2026, quarter: 1, drill_down_grid: '03', limit: 2 });
    const rest = await call<Drill>(client, 'get_belgian_vat_report', { year: 2026, quarter: 1, drill_down_grid: '03', cursor: first.drillDown.nextCursor });
    expect(first.drillDown.items).toHaveLength(2);
    expect([...first.drillDown.items, ...rest.drillDown.items].reduce((a, l) => a + l.reportedCents, 0)).toBe(btwOverzicht.grids['03']);
    expect(await call(client, 'get_belgian_vat_period', { year: 2026, quarter: 1 })).toMatchObject({ kind: 'quarter', number: 1, returnDueDate: '2026-04-27', payableCents: btwOverzicht.totalCents });
    expect(await callError(client, 'get_belgian_vat_period', { year: 2026 })).toMatch(/kwartaal of een maand/);
    await client.close();
  });

  it('the tools of both countries work too: dashboard, period status and balance sheet', async () => {
    const client = await connect(A);
    expect(await call(client, 'get_dashboard', { date: '2026-03-15' })).toMatchObject({ vat: { quarter: 1, totalCents: btwOverzicht.totalCents, returnDueDate: '2026-04-27' } });
    const s = await call<{ quarters: unknown[]; vatPeriods: { returnDueDate: string }[] }>(client, 'get_period_status', { year: 2026 });
    expect(s.quarters).toEqual([]);
    expect(s.vatPeriods.map((p) => p.returnDueDate)).toEqual(['2026-04-27', '2026-07-25', '2026-10-25', '2027-01-25']);
    expect(await call(client, 'get_balance_sheet', { date: '2026-03-31' })).toMatchObject({ balances: balans.balances, balanced: true });
    expect(await call(client, 'get_administration', {})).toMatchObject({ bookkeepingCountry: 'BE', legalForm: 'sole_proprietorship' });
    await client.close();
  });

  it('the listings and the files for Intervat', async () => {
    const client = await connect(B, 'read write');
    expect(await call(client, 'get_intra_listing', { year: 2025, quarter: 1 })).toMatchObject({ totalCents: 30000, items: [{ vatId: 'DE123456789', code: 'S', amountCents: 30000 }] });
    expect(await call(client, 'get_client_listing', { year: 2025 })).toMatchObject({ items: [{ vatId: 'BE0876543270', turnoverCents: 55500 }] });
    const args = { kind: 'intervat_vat_return', year: 2025, quarter: 1, idempotency_key: 'intervat-1' };
    expect(await callError(client, 'request_export', args)).toMatch(/Sluit eerst/);
    await closeVatPeriod(B.ctx, { year: 2025, quarter: 1 });
    const exp = await call<{ id: string }>(client, 'request_export', args);
    expect(exp).toMatchObject({ exportKind: 'intervat_vat_return', mimeType: 'application/xml' });
    expect(Buffer.from((await readDocument(B.ctx, exp.id)).bytes).toString('utf8')).toContain('GridNumber="44">300.00<');
    const workbook = await call<{ id: string; notices: string[] }>(client, 'request_export', { kind: 'year_workbook_xlsx', year: 2025, idempotency_key: 'werkboek-1' });
    expect(workbook).toMatchObject({ originalFilename: 'daelder-boekhouding-2025.xlsx', notices: [expect.stringContaining('nog niet afgesloten')] });
    expect(Buffer.from((await readDocument(B.ctx, workbook.id)).bytes).subarray(0, 2).toString()).toBe('PK');
    await client.close();
  });

  it('get_turnover_check gives the reason of each difference', async () => {
    const client = await connect(A);
    const c = await call<{ booksCents: number; returnsCents: number; differenceCents: number; openCents: number; groups: { reason: string; differenceCents: number }[] }>(client, 'get_turnover_check', { year: 2026 });
    expect(c.booksCents - c.returnsCents).toBe(c.differenceCents);
    // The exempt sale of 60,00 and the one outside VAT of 70,00 are in no grid.
    expect(c).toMatchObject({ openCents: 0, groups: [{ reason: 'outside_return', differenceCents: 13000 }] });
    expect(await callError(client, 'get_turnover_check', { year: '2026' })).toBeTruthy();
    await client.close();
  });

  it('get_sales_e_invoice gives the file of an own final invoice', async () => {
    const [a, b] = [await connect(A), await connect(B)];
    const { items } = await call<{ items: { id: string; number: string; contactName: string }[] }>(b, 'list_sales_invoices', {});
    const inv = items.find((i) => i.contactName === 'Kunde GmbH')!;
    const file = await call<{ filename: string; xml: string }>(b, 'get_sales_e_invoice', { id: inv.id });
    expect(file.filename).toBe(`factuur-${inv.number}.xml`);
    expect(file.xml).toContain(`<cbc:ID>${inv.number}</cbc:ID>`);
    expect(file.xml).toContain('<cbc:PayableAmount currencyID="EUR">300.00</cbc:PayableAmount>');
    expect(file.xml).not.toContain('EmbeddedDocumentBinaryObject');
    expect(await callError(a, 'get_sales_e_invoice', { id: inv.id })).toMatch(/niet gevonden/);
    await Promise.all([a.close(), b.close()]);
  });

  it('fetch_peppol_documents makes drafts of what came in, and nothing sends or shows the key', async () => {
    const fake = await startFakePeppyrus();
    process.env.PEPPYRUS_URL = fake.url;
    const [a, b] = [await connect(A), await connect(B, 'read write')];
    try {
      expect(await callError(b, 'fetch_peppol_documents', { idempotency_key: 'p-1' })).toMatch(/nog geen Peppol-aanbieder/);
      await savePeppolSettings(B.ctx, { environment: 'production', apiKey: PEPPYRUS_KEY, receive: true });
      const message = fake.deliver(ublBytes({ id: 'MCP-1' }));
      expect(await call(b, 'fetch_peppol_documents', { idempotency_key: 'p-1' })).toEqual({ received: 1, unreadable: 0 });
      expect(message.confirmed).toBe(true);
      const list = await call<{ received: { purchaseDocumentId: string }[]; sent: unknown[] }>(b, 'list_peppol_documents', {});
      expect(list).toMatchObject({ received: [{ sender: '0208:0876543270', problem: null }], sent: [] });
      expect(await call(b, 'get_purchase_document', { id: list.received[0]!.purchaseDocumentId })).toMatchObject({ invoiceNumber: 'MCP-1', status: 'draft' });
      expect(JSON.stringify(list)).not.toContain(PEPPYRUS_KEY.slice(-4));
      expect(await call(a, 'list_peppol_documents', {})).toEqual({ received: [], sent: [] });
      const { tools } = await b.listTools();
      expect(tools.map((x) => x.name).filter((n) => n.includes('peppol')).sort()).toEqual(['fetch_peppol_documents', 'list_peppol_documents']);
    } finally {
      delete process.env.PEPPYRUS_URL;
      await fake.close();
      await Promise.all([a.close(), b.close()]);
    }
  });

  it('contacts take the enterprise number', async () => {
    const client = await connect(B, 'read write');
    expect(await call(client, 'create_contact', { company_name: 'Nieuwe Klant', enterprise_number: '0123.456.749', idempotency_key: 'c-1' })).toMatchObject({ enterpriseNumber: '0123456749', countryCode: 'BE' });
    await client.close();
  });

  it('a Dutch administration is refused, and the Dutch tools refuse a Belgian one', async () => {
    const N = await createTenant('MCP Nederland');
    const dutch = await connect(N);
    for (const name of READ_TOOLS) expect(await callError(dutch, name, ARGS[name]!), name).toMatch(/alleen voor een Belgische administratie/);
    await dutch.close();
    const belgian = await connect(A);
    for (const name of ['get_vat_report', 'get_vat_quarter']) expect(await callError(belgian, name, { year: 2026, quarter: 1 }), name).toMatch(/alleen voor een Nederlandse administratie/);
    await belgian.close();
  });

  it('a token of user A claiming administration B is refused', async () => {
    const client = await connect({ userId: A.userId, administrationId: B.administrationId });
    for (const name of READ_TOOLS) expect(await callError(client, name, ARGS[name]!), name).toMatch(/forbidden/);
    await client.close();
  });

  it('create_vat_correction_draft prepares a memoriaal; a read token and another administration are refused', async () => {
    const args = { grid: '62', date: '2026-05-04', amount_cents: 4200, ledger_account_id: await accountId(B.administrationId, '612300'), reason: 'Btw vergeten af te trekken', idempotency_key: 'correctie-1' };
    const reader = await connect(B);
    expect((await reader.callTool({ name: 'create_vat_correction_draft', arguments: args }).catch((e: unknown) => ({ isError: true, e }))).isError).toBe(true);
    await reader.close();
    const other = await connect(A, 'read write');
    expect(await callError(other, 'create_vat_correction_draft', args)).toMatch(/tegenrekening/);
    await other.close();

    const client = await connect(B, 'read write');
    const tool = (await client.listTools()).tools.find((t) => t.name === 'create_vat_correction_draft');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(JSON.stringify(tool!.inputSchema)).not.toMatch(/administration/);
    const file = { filename: 'brief.pdf', content_base64: Buffer.from(pdfBytes()).toString('base64') };
    const draft = await call<{ id: string; status: string; documentId: string; lines: { vatGrid?: string; amountCents: number }[] }>(client, 'create_vat_correction_draft', { ...args, ...file });
    expect(draft).toMatchObject({ status: 'draft', description: 'Btw-regularisatie rooster 62: Btw vergeten af te trekken' });
    expect(draft.lines.map((l) => [l.vatGrid, l.amountCents])).toEqual([['62', 4200], [undefined, -4200]]);
    expect(await call(client, 'create_vat_correction_draft', { ...args, ...file })).toMatchObject({ id: draft.id });
    expect(await call(client, 'get_manual_entry', { id: draft.id })).toMatchObject({ documentId: draft.documentId, status: 'draft' });
    expect(await call(client, 'get_document', { id: draft.documentId })).toMatchObject({ kind: 'vat_correction' });
    expect(await callError(client, 'create_vat_correction_draft', { ...args, idempotency_key: 'correctie-2', filename: 'brief.pdf' })).toMatch(/content_base64/);
    // Nothing is booked until the user makes it final in the app.
    expect(await call<{ grids: Record<string, number> }>(client, 'get_belgian_vat_report', { year: 2026, quarter: 2 })).toMatchObject({ grids: { '62': 0 } });
    await client.close();
  });

  it('upload_purchase_document reads an e-invoice in UBL without AI, and books nothing', async () => {
    const client = await connect(B, 'read write');
    const doc = await call<{ status: string; lines: { vatCode: string; amountCents: number }[]; extraction: { model: string } }>(client, 'upload_purchase_document', { filename: 'peppol.xml', content_base64: Buffer.from(ublBytes({ id: 'MCP-1' })).toString('base64'), idempotency_key: 'ubl-1' });
    expect(doc).toMatchObject({ status: 'draft', extraction: { model: 'ubl' }, lines: [{ vatCode: 'I21', amountCents: 10000 }] });
    expect(await callError(client, 'upload_purchase_document', { filename: 'x.xml', content_base64: Buffer.from('<x>geen factuur</x>').toString('base64'), idempotency_key: 'ubl-2' })).toMatch(/UBL/);
    await client.close();
  });
});
