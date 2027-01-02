import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { bookTestAdministration } from '../../src/db/seed';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { closeVatQuarter } from '../../src/services/closing';
import { readDocument } from '../../src/services/documents';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { reopenPeriod } from '../../src/services/reopen';
import { closeVatSupplement } from '../../src/services/vat-supplement';
import balans from '../fixtures/verwacht/balans.json';
import btwOverzicht from '../fixtures/verwacht/btw-overzicht.json';
import winstEnVerlies from '../fixtures/verwacht/winst-en-verlies.json';
import { accountId, asOwner, createTenant, ownerUrl, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { startWith, typedInvoice } from '../helpers/opening-balance';
import { completeSeller, dutchCustomer, euCustomerId, finalInvoice } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';
import { parseCsv, readZip } from '../helpers/zip';

// PLAN.md 8, fase 6: the report tools with the real MCP client and only the read scope. On a copy of
// the fixed test administration the answers equal tests/fixtures/verwacht; a token of A never reads B.

const READ_TOOLS = Object.entries(TOOL_MANIFEST)
  .filter(([, t]) => t.phase === 6 && t.access === 'read')
  .map(([n]) => n);

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const b = { invoice: '', bank: '' };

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

const toRecord = (rows: { code: string; amountCents: number }[]) => Object.fromEntries(rows.map((r) => [r.code, r.amountCents]));

beforeAll(async () => {
  server = await startAppServer();
  // A: the bookings of the fixed test administration.
  A = await createTenant('MCP Rapporten A');
  const { db, close } = ownerDb(ownerUrl());
  try {
    await db.transaction((tx) => bookTestAdministration(tx, A.administrationId));
  } finally {
    await close();
  }
  B = await createTenant('MCP Rapporten B');
  await completeSeller(B.ctx, 'Bedrijf B');
  b.invoice = (await finalInvoice(B.ctx, (await dutchCustomer(B.ctx, { companyName: 'Klant van B' })).id, { invoiceDate: '2026-02-10', amountCents: 55500 })).id;
  b.bank = await accountId(B.administrationId, '1100');
});

afterAll(async () => {
  await server?.close();
  await closePdfBrowser();
});

describe('report tools with the real MCP client', () => {
  it('lists the phase 6 read tools as read-only, without an administration parameter', async () => {
    const client = await connect(A);
    const { tools } = await client.listTools();
    expect(READ_TOOLS.sort()).toEqual(
      [
        'get_balance_sheet',
        'get_dashboard',
        'get_ledger_account_statement',
        'get_manual_entry',
        'get_period_status',
        'get_profit_and_loss',
        'get_trial_balance',
        'get_vat_quarter',
        'get_vat_report',
        'list_journal_entries',
        'list_manual_entries',
        'list_open_items',
      ].sort(),
    );
    for (const name of READ_TOOLS) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.annotations?.readOnlyHint, name).toBe(true);
      expect(tool!.annotations?.destructiveHint, name).toBe(false);
      expect(JSON.stringify(tool!.inputSchema), name).not.toMatch(/administration/);
    }
    await client.close();
  });

  it('get_vat_report, get_profit_and_loss and get_balance_sheet equal tests/fixtures/verwacht (read scope only)', async () => {
    const client = await connect(A, 'read');
    const { _toelichting, ...expected } = btwOverzicht;
    void _toelichting;
    const vat = await call<{ rubrics: unknown; due5aCents: number; input5bCents: number; totalCents: number; labels: Record<string, string>; drillDown: unknown }>(client, 'get_vat_report', { year: 2026, quarter: 1 });
    expect({ rubrics: vat.rubrics, due5aCents: vat.due5aCents, input5bCents: vat.input5bCents, totalCents: vat.totalCents }).toEqual(expected);
    expect(vat.labels['5b']).toBe('Voorbelasting');
    expect(vat.drillDown).toBeNull();
    const pl = await call<{ revenue: { code: string; amountCents: number }[]; expenses: { code: string; amountCents: number }[]; resultCents: number }>(client, 'get_profit_and_loss', { from: '2026-01-01', to: '2026-03-31' });
    expect({ revenue: toRecord(pl.revenue), expenses: toRecord(pl.expenses), resultCents: pl.resultCents }).toEqual({ revenue: winstEnVerlies.revenue, expenses: winstEnVerlies.expenses, resultCents: winstEnVerlies.resultCents });
    const bs = await call<{ balances: Record<string, number>; assetsCents: number; resultCents: number; balanced: boolean }>(client, 'get_balance_sheet', { date: '2026-03-31' });
    expect(bs).toMatchObject({ balances: balans.balances, assetsCents: balans.assetsCents, resultCents: balans.resultCents, balanced: true });
    await client.close();
  });

  it('get_vat_report drills down to the journal lines of a rubric, paged; they add up to the rubric', async () => {
    const client = await connect(A);
    type Drill = { drillDown: { totalReportedCents: number; items: { reportedCents: number; vatRubric: string; entryDescription: string }[]; nextCursor: string | null } };
    const first = await call<Drill>(client, 'get_vat_report', { year: 2026, quarter: 1, drill_down_rubric: '1a', limit: 3 });
    expect(first.drillDown.items).toHaveLength(3);
    expect(first.drillDown.totalReportedCents).toBe(btwOverzicht.rubrics['1a'].baseCents + btwOverzicht.rubrics['1a'].vatCents);
    const rest = await call<Drill>(client, 'get_vat_report', { year: 2026, quarter: 1, drill_down_rubric: '1a', limit: 100, cursor: first.drillDown.nextCursor });
    expect([...first.drillDown.items, ...rest.drillDown.items].reduce((a, l) => a + l.reportedCents, 0)).toBe(first.drillDown.totalReportedCents);
    const vat = await call<Drill>(client, 'get_vat_report', { year: 2026, quarter: 1, drill_down_rubric: '4b', drill_down_component: 'vat' });
    expect(vat.drillDown.totalReportedCents).toBe(btwOverzicht.rubrics['4b'].vatCents);
    expect(await callError(client, 'get_vat_report', { year: 2026, quarter: 5 })).toMatch(/quarter|Invalid|validation/i);
    expect(await callError(client, 'get_vat_report', { from: '2026-03-01', to: '2026-01-01' })).toMatch(/validation/);
    await client.close();
  });

  it('list_open_items, get_ledger_account_statement and list_journal_entries', async () => {
    const client = await connect(A);
    const open = await call<{ receivables: { totalCents: number }; payables: { totalCents: number }; items: unknown[] }>(client, 'list_open_items', { date: '2026-03-31' });
    expect(open).toMatchObject({ receivables: { totalCents: balans.balances['1100'] }, payables: { totalCents: -balans.balances['1600'] }, items: [] });
    const debtors = await accountId(A.administrationId, '1100');
    const card = await call<{ openingBalanceCents: number; closingBalanceCents: number; lineCount: number; items: { balanceCents: number }[]; nextCursor: string | null }>(client, 'get_ledger_account_statement', {
      ledger_account_id: debtors,
      year: 2026,
      quarter: 1,
      limit: 100,
    });
    expect(card).toMatchObject({ openingBalanceCents: 0, closingBalanceCents: balans.balances['1100'], nextCursor: null });
    expect(card.items.at(-1)!.balanceCents).toBe(balans.balances['1100']);
    expect(card.items).toHaveLength(card.lineCount);
    const p1 = await call<{ items: { entryNo: number; lines: { ledgerAccountCode: string }[] }[]; nextCursor: string }>(client, 'list_journal_entries', { limit: 10 });
    expect(p1.items).toHaveLength(10);
    expect(p1.items[0]!.entryNo).toBe(18);
    const p2 = await call<{ items: { entryNo: number }[]; nextCursor: string | null }>(client, 'list_journal_entries', { limit: 10, cursor: p1.nextCursor });
    expect(p2.items.map((e) => e.entryNo)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
    expect(p2.nextCursor).toBeNull();
    const eu = await call<{ items: { description: string }[] }>(client, 'list_journal_entries', { ledger_account_id: await accountId(A.administrationId, '8100') });
    expect(eu.items.map((e) => e.description)).toEqual(['V-05 Dienst aan EU-klant']);
    expect((await call<{ items: unknown[] }>(client, 'list_journal_entries', { source_type: 'bank_transaction' })).items).toEqual([]);
    expect(await callError(client, 'list_journal_entries', { limit: 101 })).toMatch(/limit|Invalid|too_big|validation/i);
    await client.close();
  });

  it('get_dashboard and get_period_status', async () => {
    const client = await connect(A);
    const d = await call<{ vat: { quarter: number; totalCents: number; returnDueDate: string }; sales: { openCount: number } }>(client, 'get_dashboard', { date: '2026-03-15' });
    expect(d.vat).toMatchObject({ quarter: 1, totalCents: btwOverzicht.totalCents, returnDueDate: '2026-04-30' });
    const s = await call<{ yearClosed: unknown; quarters: { vatLocked: boolean; returnDueDate: string }[] }>(client, 'get_period_status', { year: 2026 });
    expect(s.yearClosed).toBeNull();
    expect(s.quarters.map((q) => [q.vatLocked, q.returnDueDate])).toEqual([
      [false, '2026-04-30'],
      [false, '2026-07-31'],
      [false, '2026-10-31'],
      [false, '2027-01-31'],
    ]);
    // Reopening is a script only; its history is visible here.
    expect(s).toMatchObject({ reopenings: [] });
    const R = await createTenant('MCP heropend BV');
    await closeVatQuarter(R.ctx, { year: 2024, quarter: 1 });
    const { db, close } = ownerDb(ownerUrl());
    try {
      await reopenPeriod(db, { administrationId: R.administrationId, email: `${R.userId}@example.test`, reason: 'Te vroeg afgesloten', target: { kind: 'quarter', year: 2024, quarter: 1 }, notFiled: true }, { confirm: true });
    } finally {
      await close();
    }
    const reopened = await connect(R);
    expect(await call(reopened, 'get_period_status', { year: 2024 })).toMatchObject({
      quarters: [{ vatLocked: false, vatReturn: null }, {}, {}, {}],
      reopenings: [{ kind: 'quarter', quarter: 1, reopenedBy: 'MCP heropend BV', reason: 'Te vroeg afgesloten' }],
    });
    await reopened.close();
    await client.close();
  });

  it('get_period_status gives what stays on Kruisposten and Vraagposten, per quarter and for the year (B247)', async () => {
    const T = await createTenant('MCP tussenrekeningen');
    const client = await connect(T);
    // The client checks the answer against the output schema that listTools gave it.
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === 'get_period_status')!.description).toContain('Kruisposten en Vraagposten');
    const status = () => call<{ quarters: { clearingBalances: unknown[] }[]; clearingBalances: unknown[] }>(client, 'get_period_status', { year: 2025 });
    expect(await status()).toMatchObject({ quarters: Array(4).fill({ clearingBalances: [] }), clearingBalances: [] });
    const lines = [{ ledgerAccountId: await accountId(T.administrationId, '1990'), amountCents: 1250 }, { ledgerAccountId: await accountId(T.administrationId, '4200'), amountCents: -1250 }];
    await postManualEntry(T.ctx, { id: (await createManualEntryDraft(T.ctx, { date: '2025-11-03', description: 'Onbekend', lines })).id });
    const item = { ledgerAccountId: lines[0]!.ledgerAccountId, code: '1990', name: 'Vraagposten', role: 'suspense', date: '2025-12-31', balanceCents: 1250, message: expect.stringContaining('Zoek uit waar') };
    const after = await status();
    expect(after.quarters.map((q) => q.clearingBalances)).toEqual([[], [], [], [item]]);
    expect(after.clearingBalances).toEqual([item]);
    await client.close();
  });

  it('the report tools give the corrections on a closed quarter and the supplements (B253, B256)', async () => {
    const T = await createTenant('MCP correcties');
    const [q1, q2] = [{ year: 2025, quarter: 1 }, { year: 2025, quarter: 2 }];
    const correct = async (date: string, vatCents: number, euCents = 0) => {
      const lines = [
        { ledgerAccountId: await accountId(T.administrationId, '0510'), amountCents: vatCents + euCents },
        { ledgerAccountId: await accountId(T.administrationId, '1500'), amountCents: -vatCents, vatCodeId: await vatCodeId(T.administrationId, 'V21') },
        ...(euCents ? [{ ledgerAccountId: await accountId(T.administrationId, '8000'), amountCents: -euCents, vatCodeId: await vatCodeId(T.administrationId, 'VEUD'), contactId: await euCustomerId(T.ctx) }] : []),
      ];
      await postManualEntry(T.ctx, { id: (await createManualEntryDraft(T.ctx, { date, description: 'Correctie', lines, correctsQuarter: q1 })).id });
    };
    await closeVatQuarter(T.ctx, { ...q1, filedOn: '2025-04-20' });
    const [client, writer, stranger] = [await connect(T), await connect(T, 'read write'), await connect(A)];
    // The client checks every answer against the output schema that listTools gave it.
    for (const c of [client, writer, stranger]) await c.listTools();
    const report = (args: Record<string, unknown>, c = client) => call(c, 'get_vat_report', args);

    await correct('2025-05-10', 8400, 9000);
    const waits = { ...q1, count: 1, netVatCents: 8400, verdict: 'may_join', joinsQuarter: q2, correctableThrough: '2030-12-31', termPassed: false, termNotice: null, message: expect.stringContaining('Bij het afsluiten van Q2 2025 kies je') };
    expect(await report(q2)).toMatchObject({ totalCents: 0, includedCorrections: [], openCorrections: [{ ...q1, netVatCents: 8400, onQuarter: waits }], icp: { totalCents: 0, corrections: [{ ...q1, vatId: 'DE123456789', servicesCents: 9000 }] } });
    expect(await call(client, 'get_dashboard', { date: '2025-06-15' })).toMatchObject({ vat: { totalCents: 0 }, vatCorrections: [waits] });
    expect(await call(client, 'get_period_status', { year: 2025 })).toMatchObject({ quarters: [{ openCorrections: waits, supplementCount: 0 }, { openCorrections: null }, {}, {}] });

    await closeVatQuarter(T.ctx, { ...q2, corrections: [{ ...q1, include: true }] });
    expect(await report({ ...q2, drill_down_rubric: '1a' })).toMatchObject({
      totalCents: 8400, rubrics: { '3b': { baseCents: 0 } }, parts: { '1a': { quarter: { vatCents: 0 }, corrections: { vatCents: 8400 } } }, openCorrections: [],
      includedCorrections: [{ ...q1, netVatCents: 8400 }], drillDown: { items: [{ correctsQuarter: q1, countsOn: '2025-05-10', reportedCents: 8400 }] },
    });
    await correct('2025-07-10', 105000);
    const { vatReturnId } = await closeVatSupplement(T.ctx, q1);
    expect(await report(q1)).toMatchObject({ totalCents: 0, supplements: [{ ...q1, vatReturnId, supplementNo: 1, payableCents: 105000, filedOn: null }] });
    expect(await report({ year: 2025, quarter: 3 })).toMatchObject({ totalCents: 0, openCorrections: [], supplements: [] });
    expect(await call(client, 'get_period_status', { year: 2025 })).toMatchObject({ quarters: [{ openCorrections: null, supplementCount: 1 }, {}, {}, {}] });
    expect(await call(writer, 'request_export', { kind: 'year_overview_pdf', year: 2025, idempotency_key: 'overzicht' })).toMatchObject({ mimeType: 'application/pdf' });

    expect(await report({ year: 2025 }, stranger)).toMatchObject({ includedCorrections: [], openCorrections: [], supplements: [], icp: { corrections: [] } });
    expect(await call(stranger, 'get_dashboard', { date: '2025-06-15' })).toMatchObject({ vatCorrections: [] });
    for (const c of [client, writer, stranger]) await c.close();
  });

  it('request_export needs the write scope (it stores a document) and returns a download URL to a zip of CSVs', async () => {
    const reader = await connect(A, 'read');
    const refused = await reader.callTool({ name: 'request_export', arguments: { kind: 'tables_csv', idempotency_key: 'exp-read' } }).catch((e: Error) => e);
    expect(refused instanceof Error ? refused.message : JSON.stringify(refused)).toMatch(/insufficient.?scope|403/i);
    await reader.close().catch(() => undefined);
    const client = await connect(A, 'read write');
    const exp = await call<{ id: string; kind: string; exportKind: string; downloadUrl: string; downloadUrlExpiresAt: string; mimeType: string }>(client, 'request_export', { kind: 'tables_csv', idempotency_key: 'exp-1' });
    // The same key gives the same export, not a second document.
    expect((await call<{ id: string }>(client, 'request_export', { kind: 'tables_csv', idempotency_key: 'exp-1' })).id).toBe(exp.id);
    expect(exp).toMatchObject({ kind: 'export', exportKind: 'tables_csv', mimeType: 'application/zip' });
    expect(exp.downloadUrl).toContain(`/api/documenten/${exp.id}?`);
    expect(Date.parse(exp.downloadUrlExpiresAt) - Date.now()).toBeLessThanOrEqual(300_000);
    const lines = parseCsv(readZip((await readDocument(A.ctx, exp.id)).bytes).get('journal_lines.csv')!.toString('utf8'));
    expect(lines.rows).toHaveLength(Number((await asOwner<{ n: number }>('select count(*)::int as n from journal_lines where administration_id = $1', [A.administrationId])).rows[0]!.n));
    expect(await callError(client, 'request_export', { kind: 'year_overview_pdf', idempotency_key: 'exp-2' })).toMatch(/validation/);
    // The export is audited with its source.
    const audit = await asOwner<{ source: string; action: string }>('select source, action from audit_log where administration_id = $1 and entity_id = $2', [A.administrationId, exp.id]);
    expect(audit.rows).toEqual([{ source: 'mcp', action: 'export.request' }]);
    await client.close();
  });

  it('request_export makes the pdf of a final invoice that has none, and names an imported invoice in notices', async () => {
    const T = await createTenant('MCP Documenten');
    await completeSeller(T.ctx, 'MCP Documenten');
    await startWith(T.ctx, 2025, { '1000': 100000, '1100': 121000, '0500': -221000 }, { sales: [typedInvoice('F2024-0040', 121000)] });
    const invoice = await finalInvoice(T.ctx, (await dutchCustomer(T.ctx)).id);
    const client = await connect(T, 'read write');
    const exp = await call<{ id: string; fileCount: number; notices: string[] }>(client, 'request_export', { kind: 'documents_zip', idempotency_key: 'documenten' });
    expect(exp).toMatchObject({ fileCount: 3, notices: [expect.stringContaining('uit je vorige pakket en zit niet in de zip: F2024-0040.'), expect.stringContaining('niet-in-de-export.txt')] });
    const files = [...readZip((await readDocument(T.ctx, exp.id)).bytes).keys()];
    expect(files.filter((f) => f.startsWith('documenten/sales_pdf/'))).toEqual([expect.stringContaining(invoice.number!)]);
    // The same key gives the same export, with the same notices.
    expect(await call(client, 'request_export', { kind: 'documents_zip', idempotency_key: 'documenten' })).toMatchObject({ id: exp.id, notices: exp.notices });
    const { pdfDocumentId } = await call<{ pdfDocumentId: string }>(client, 'get_sales_invoice', { id: invoice.id });
    expect(await call(client, 'get_document', { id: pdfDocumentId })).toMatchObject({ kind: 'sales_pdf', salesInvoiceId: invoice.id });
    await client.close();
  });
});

describe('report tools: a token of A never reads B', () => {
  it('read tools with token A return nothing of B', async () => {
    const client = await connect(A);
    const open = await call<{ items: { documentId: string }[] }>(client, 'list_open_items', {});
    expect(open.items.map((i) => i.documentId)).not.toContain(b.invoice);
    expect(await callError(client, 'get_ledger_account_statement', { ledger_account_id: b.bank, year: 2026 })).toMatch(/not_found/);
    expect((await call<{ items: unknown[] }>(client, 'list_journal_entries', { ledger_account_id: b.bank })).items).toEqual([]);
    expect((await call<{ items: unknown[] }>(client, 'list_journal_entries', { source_type: 'sales_invoice' })).items).toEqual([]);
    const vat = await call<{ rubrics: { '1a': { baseCents: number } } }>(client, 'get_vat_report', { year: 2026, quarter: 1 });
    expect(vat.rubrics['1a'].baseCents).toBe(btwOverzicht.rubrics['1a'].baseCents);
    const writer = await connect(A, 'read write');
    const exp = await call<{ id: string }>(writer, 'request_export', { kind: 'tables_csv', idempotency_key: 'exp-iso' });
    await writer.close();
    const zip = readZip((await readDocument(A.ctx, exp.id)).bytes);
    for (const [name, data] of zip) {
      const text = data.toString('utf8');
      expect([name, text.includes(B.administrationId), text.includes(b.invoice)]).toEqual([name, false, false]);
    }
    await client.close();
  });

  it('a token of user A claiming administration B is refused by every report tool', async () => {
    const client = await connect({ userId: A.userId, administrationId: B.administrationId });
    const args: Record<string, Record<string, unknown>> = {
      get_vat_report: { year: 2026 },
      get_profit_and_loss: { year: 2026 },
      get_balance_sheet: { date: '2026-12-31' },
      get_ledger_account_statement: { ledger_account_id: b.bank, year: 2026 },
      get_period_status: { year: 2026 },
      get_trial_balance: { year: 2026 },
      get_manual_entry: { id: '00000000-0000-7000-8000-000000000000' },
      get_vat_quarter: { year: 2026, quarter: 1 },
    };
    for (const name of READ_TOOLS) {
      const res = await client.callTool({ name, arguments: args[name] ?? {} });
      expect(res.isError, name).toBe(true);
      expect(JSON.stringify(res.content), name).toMatch(/forbidden/);
    }
    await client.close();
  });

  it('tool input cannot select another administration', async () => {
    const client = await connect(A);
    const res = await client.callTool({ name: 'get_balance_sheet', arguments: { date: '2026-12-31', administration_id: B.administrationId } });
    expect(res.isError).toBe(true);
    await client.close();
  });
});
