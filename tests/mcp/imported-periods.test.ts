import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type VatQuarter, closeVatQuarter } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { type DashboardView, type PeriodStatusWithWarnings, type VatReportView } from '../../src/services/reports';
import { createTenant } from '../helpers/db';
import { insertEarly } from '../helpers/early-entry';
import { startAppServer } from '../helpers/http-server';
import { importAuditfile } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';
import { callTool } from '../helpers/without-vat';

// What the MCP tools say about the quarters of an auditfile from 15 February up to and including 30 November 2025, and about a booking
// before its first day.

let server: Awaited<ReturnType<typeof startAppServer>>;
let client: Client;
let ctx: Ctx;
beforeAll(async () => {
  server = await startAppServer();
  ({ ctx } = await createTenant('MCP geïmporteerde periode'));
  await importAuditfile(ctx, miniXaf({ startDate: '2025-02-15', endDate: '2025-11-30', opening: [['1300', 50000], ['0500', -50000]], vat: true, txs: [{ date: '2025-10-10', lines: [['1300', 12100, 'A'], ['8000', -10000, undefined, 'BTW1'], ['1500', -2100]] }, { date: '2025-10-11', lines: [['1300', 30000, 'A'], ['8000', -30000, undefined, 'BTW2']] }] }), 'mcp.xaf');
  await completeSeller(ctx);
  await finalInvoice(ctx, (await dutchCustomer(ctx)).id, { invoiceDate: '2025-12-10' });
  const token = await signAccessToken({ userId: ctx.userId, administrationId: ctx.administrationId, scope: 'read write' });
  client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
});
afterAll(async () => {
  await client?.close();
  await server?.close();
});

const quarter = (q: number) => callTool<VatQuarter>(client, 'get_vat_quarter', { year: 2025, quarter: q });
const status = () => callTool<PeriodStatusWithWarnings>(client, 'get_period_status', { year: 2025 });

describe('the quarters of an imported period', () => {
  it('an imported quarter has no figures and cannot be closed', async () => {
    expect(await quarter(3)).toMatchObject({ state: 'imported', canClose: false, closed: false, vatReturn: null, blockers: null, outsideReturn: null, ownVatNotDeclared: null });
  });

  it('a partly imported quarter can be closed, with what is not in its return', async () => {
    expect(await quarter(4)).toMatchObject({ state: 'open', canClose: true, payableCents: 2100, outsideReturn: { reason: 'imported', through: '2025-11-30', message: expect.stringContaining('vorige pakket') } });
  });

  it('the VAT report and the dashboard keep the imported part apart', async () => {
    expect(await callTool<VatReportView>(client, 'get_vat_report', { year: 2025, quarter: 4 })).toMatchObject({
      totalCents: 4200,
      parts: { '1a': { quarter: { vatCents: 2100 }, corrections: { vatCents: 0 }, imported: { vatCents: 2100 } } },
      imported: { totalCents: 2100, message: expect.stringContaining('uit de auditfile') },
    });
    const icp = (await callTool<VatReportView>(client, 'get_vat_report', { year: 2025, quarter: 4 }));
    const notice = 'Op de ICP-lijst staan ook de regels uit de auditfile. Een btw-aangifte die je in Daelder maakt, bevat die niet.';
    expect(icp.icp).toMatchObject({ totalCents: 30000, importedNotice: notice });
    expect(icp.notices).toContainEqual({ code: 'icp_imported', message: notice });
    expect(await callTool<VatReportView>(client, 'get_vat_report', { year: 2026, quarter: 1 })).toMatchObject({ imported: null, icp: { importedNotice: null } });
    const d = await callTool<DashboardView>(client, 'get_dashboard', { date: '2025-12-20' });
    expect(d.vat).toMatchObject({ state: 'open', totalCents: 2100, importedTotalCents: 2100, outsideReturn: { through: '2025-11-30' } });
    expect(d.previousQuarterVat).toMatchObject({ quarter: 3, state: 'imported' });
  });

  it('the period status says the same, and which quarter the year waits for', async () => {
    const before = await status();
    expect(before.quarters.map((q) => [q.state, q.vatLocked])).toEqual([['imported', false], ['imported', false], ['imported', false], ['open', false]]);
    expect(before.quartersToClose).toEqual([4]);
    await closeVatQuarter(ctx, { year: 2025, quarter: 4 });
    const after = await status();
    expect(after.quarters.map((q) => q.state)).toEqual(['imported', 'imported', 'imported', 'closed']);
    expect(after.quartersToClose).toEqual([]);
    const warning = 'Een deel van dit boekjaar komt uit de auditfile. Na het afsluiten kan dit boekjaar niet meer worden heropend.';
    expect([before.warnings, after.warnings]).toEqual([[warning], [warning]]);
    expect(await quarter(4)).toMatchObject({ state: 'closed', canClose: false, outsideReturn: { through: '2025-11-30' } });
  });
});

it('an entry of its own with VAT before the imported period is named at its quarter and its year', async () => {
  await insertEarly(ctx as Parameters<typeof insertEarly>[0], { date: '2025-01-10', lines: [['4900', 100000], ['1400', 21000, 'input'], ['0520', -121000]] });
  const q1 = await quarter(1);
  expect(q1).toMatchObject({ state: 'imported', ownVatNotDeclared: { count: 1, netVatCents: -21000, message: expect.stringContaining('per saldo EUR 210,00 terug') } });
  expect((await status()).warnings).toContain(`Kwartaal 1: ${q1.ownVatNotDeclared!.message}`);
});

describe('book_purchase_document', () => {
  it('refuses a date before the imported period or in it, and takes one after it', async () => {
    const upload = async (date: string) => {
      extractorAnswers(answer({ invoice_date: date, delivery_date: null, due_date: null, invoice_number: `F-${date}` }));
      const d = await uploadPurchaseDocument(ctx, { filename: `${date}.pdf`, bytes: pdfBytes() });
      return (await updatePurchaseDocumentDraft(ctx, { id: d.id, newSupplier: { companyName: `Leverancier ${date}` } })).id;
    };
    const book = async (date: string) => client.callTool({ name: 'book_purchase_document', arguments: { id: await upload(date), idempotency_key: `boek-${date}` } });
    const refused = await book('2024-12-31');
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain('validation: Deze datum ligt voor de geïmporteerde periode. Wat daarvoor is gebeurd, zit al in de beginbalans van de auditfile.');
    // Its quarter is closed here by now, and still nothing is asked about a correction.
    const inside = await book('2025-11-12');
    expect(inside.isError).toBe(true);
    expect(JSON.stringify(inside.content)).toContain('validation: Geïmporteerde historie is alleen-lezen; corrigeer met een memoriaalboeking in een open periode.');
    expect(JSON.stringify(inside)).not.toContain('vatCorrection');
    expect((await book('2026-01-05')).isError).toBeFalsy();
  });
});
