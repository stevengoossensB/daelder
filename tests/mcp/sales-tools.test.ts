import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { updateAdministration } from '../../src/services/administration';
import { mailInvoice } from '../../src/services/invoice-mails';
import { getSalesInvoicePdf } from '../../src/services/sales-invoices';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { mailToFolder } from '../helpers/mail';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md 8, fase 3: the sales tools with the real MCP client; a token of A never reads or changes B.

const phase3 = (access: 'read' | 'write') => Object.entries(TOOL_MANIFEST).filter(([, t]) => t.phase === 3 && t.access === access).map(([n]) => n);
const READ_TOOLS = phase3('read');
const WRITE_TOOLS = phase3('write');

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const b = { contact: '', invoice: '', pdf: '', product: '' };

async function connect(administration: { userId: string; administrationId: string }, scope = 'read write'): Promise<Client> {
  const token = await signAccessToken({ userId: administration.userId, administrationId: administration.administrationId, scope });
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
  A = await createTenant('MCP Verkoop A');
  B = await createTenant('MCP Verkoop B');
  await completeSeller(A.ctx);
  await completeSeller(B.ctx);
  b.contact = (await dutchCustomer(B.ctx, { companyName: 'Geheime klant van B' })).id;
  b.invoice = (await finalInvoice(B.ctx, b.contact)).id;
  b.pdf = (await getSalesInvoicePdf(B.ctx, b.invoice)).documentId!;
  b.product = (await asOwner<{ id: string }>(
    `insert into products (administration_id, name, unit_price_cents, vat_code_id, revenue_account_id) values ($1, 'Product van B', 100, $2, $3) returning id`,
    [B.administrationId, await vatCodeId(B.administrationId, 'V21'), await accountId(B.administrationId, '8000')],
  )).rows[0]!.id;
});

afterAll(async () => {
  await server?.close();
  await closePdfBrowser();
});

describe('tools/list', () => {
  it('lists the phase 3 tools with annotations and without an administration parameter', async () => {
    const client = await connect(A);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of [...READ_TOOLS, ...WRITE_TOOLS]) expect(names, name).toContain(name);
    // Not via MCP (SPEC.md 12): finalizing, deleting.
    expect(names.filter((n) => /finali|delete|definitief/.test(n))).toEqual([]);
    for (const t of tools) expect(JSON.stringify(t.inputSchema), t.name).not.toMatch(/administration/);
    for (const name of READ_TOOLS) expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(true);
    for (const name of WRITE_TOOLS) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
      expect((tool.inputSchema as { required?: string[] }).required, name).toContain('idempotency_key');
    }
    await client.close();
  });
});

describe('scopes', () => {
  it('a write tool with only the read scope gives 403 insufficient_scope; read tools still work', async () => {
    const token = await signAccessToken({ userId: A.userId, administrationId: A.administrationId, scope: 'read' });
    const post = (body: unknown) =>
      fetch(`${server.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    const res = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_contact', arguments: { company_name: 'x', idempotency_key: 'k' } } });
    expect(res.status).toBe(403);
    expect(res.headers.get('www-authenticate')).toMatch(/insufficient_scope/);
    const before = await asOwner<{ n: number }>('select count(*)::int as n from contacts where administration_id = $1', [A.administrationId]);
    expect(before.rows[0]?.n).toBeGreaterThanOrEqual(0);
    const readOk = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_contacts', arguments: {} } });
    expect(readOk.status).toBe(200);
    // The client sees the refusal too.
    const client = await connect(A, 'read');
    await expect(client.callTool({ name: 'create_contact', arguments: { company_name: 'x', idempotency_key: 'k2' } })).rejects.toThrow();
    expect((await client.callTool({ name: 'list_products', arguments: {} })).isError).toBeFalsy();
    await client.close();
  });
});

describe('a payment link via MCP (B223)', () => {
  it('is put on a draft, read back, refused when it is wrong and taken away', async () => {
    const client = await connect(A);
    const contact = (await dutchCustomer(A.ctx, { companyName: 'Linkklant BV' })).id;
    const link = 'https://verzoek.example/r/1?bedrag={bedrag}';
    const draft = await call<{ id: string; paymentLink: string }>(client, 'create_sales_invoice_draft', { contact_id: contact, payment_link: link, lines: [{ description: 'Werk', unit_price_cents: 10000 }], idempotency_key: 'link-1' });
    expect(draft.paymentLink).toBe(link);
    expect(await callError(client, 'update_sales_invoice_draft', { id: draft.id, payment_link: 'http://verzoek.example/', idempotency_key: 'link-2' })).toMatch(/https/);
    expect(await call(client, 'update_sales_invoice_draft', { id: draft.id, notes: 'x', idempotency_key: 'link-3' })).toMatchObject({ paymentLink: link });
    expect(await call(client, 'update_sales_invoice_draft', { id: draft.id, payment_link: null, idempotency_key: 'link-4' })).toMatchObject({ paymentLink: null });

    // The fixed link is a setting: to be read, not changed.
    await updateAdministration(A.ctx, { paymentLink: link });
    expect(await call(client, 'get_administration', {})).toMatchObject({ paymentLink: link });
    const final = await finalInvoice(A.ctx, contact);
    expect(await call(client, 'get_sales_invoice', { id: final.id })).toMatchObject({ paymentLink: 'https://verzoek.example/r/1?bedrag=121.00' });
    await updateAdministration(A.ctx, { paymentLink: null });
    await client.close();
  });
});

describe('sales flow via MCP', () => {
  it('contact, product, draft, update, read, credit note draft and document', async () => {
    const client = await connect(A);
    const contact = await call<{ id: string; vatId: string }>(client, 'create_contact', {
      company_name: 'MCP Klant BV',
      address_line1: 'Dorpsstraat 1',
      postal_code: '1234 AB',
      city: 'Delft',
      vat_id: 'NL999999999B01',
      idempotency_key: 'contact-1',
    });
    expect(contact.vatId).toBe('NL999999999B01');
    expect((await call<{ id: string }>(client, 'create_contact', { company_name: 'MCP Klant BV', address_line1: 'Dorpsstraat 1', postal_code: '1234 AB', city: 'Delft', vat_id: 'NL999999999B01', idempotency_key: 'contact-1' })).id).toBe(contact.id);
    expect(await callError(client, 'create_contact', { company_name: 'Ander', idempotency_key: 'contact-1' })).toMatch(/conflict/);
    await call(client, 'update_contact', { id: contact.id, city: 'Leiden', idempotency_key: 'contact-1-city' });
    expect((await call<{ city: string }>(client, 'get_contact', { id: contact.id })).city).toBe('Leiden');

    const product = await call<{ id: string }>(client, 'create_product', {
      name: 'Workshop',
      unit_price_cents: 75000,
      vat_code_id: await vatCodeId(A.administrationId, 'V21'),
      revenue_account_id: await accountId(A.administrationId, '8000'),
      idempotency_key: 'product-1',
    });
    await call(client, 'update_product', { id: product.id, unit: 'dag', idempotency_key: 'product-1-unit' });
    expect((await call<{ items: { id: string; unit: string }[] }>(client, 'list_products', { search: 'Work' })).items).toEqual([expect.objectContaining({ id: product.id, unit: 'dag' })]);

    const draft = await call<{ id: string; version: string; status: string; number: string | null; totalCents: number }>(client, 'create_sales_invoice_draft', {
      contact_id: contact.id,
      invoice_date: '2026-09-01',
      lines: [{ product_id: product.id, quantity_milli: 2000 }],
      idempotency_key: 'draft-1',
    });
    expect(draft).toMatchObject({ status: 'draft', number: null, totalCents: 181500 });
    const updated = await call<{ totalCents: number; lines: unknown[] }>(client, 'update_sales_invoice_draft', {
      id: draft.id,
      lines: [{ product_id: product.id, quantity_milli: 1000 }, { description: 'Reiskosten', unit_price_cents: 4500, vat_code_id: await vatCodeId(A.administrationId, 'V21') }],
      idempotency_key: 'draft-1-lines',
    });
    expect(updated).toMatchObject({ totalCents: 96195 });
    expect(updated.lines).toHaveLength(2);
    // Optional check against a version that was read before: the first version of this draft is outdated by now.
    expect(await callError(client, 'update_sales_invoice_draft', { id: draft.id, notes: 'x', expected_version: draft.version, idempotency_key: 'draft-1-stale' })).toMatch(/intussen/);
    // Placeholders (B195): the product description comes along, and an unknown one is reported.
    const hosting = await call<{ id: string }>(client, 'create_product', { name: 'Hosting', description: 'Hosting {maand}', unit_price_cents: 1000, vat_code_id: await vatCodeId(A.administrationId, 'V21'), revenue_account_id: await accountId(A.administrationId, '8000'), idempotency_key: 'product-hosting' });
    const texts = await call<{ lines: { description: string }[]; unknownPlaceholders: string[] }>(client, 'create_sales_invoice_draft', { contact_id: contact.id, notes: '{mand}', lines: [{ product_id: hosting.id }], idempotency_key: 'draft-texts' });
    expect(texts).toMatchObject({ lines: [{ description: 'Hosting {maand}' }], unknownPlaceholders: ['{mand}'] });
    // Numbers (B197): set, searched and refused when they are in use.
    await call(client, 'update_contact', { id: contact.id, customer_number: 'K7', idempotency_key: 'contact-1-number' });
    expect((await call<{ items: { id: string; customerNumber: string }[] }>(client, 'list_contacts', { search: 'k7' })).items).toEqual([expect.objectContaining({ id: contact.id, customerNumber: 'K7' })]);
    expect(await callError(client, 'create_contact', { company_name: 'Dubbel', customer_number: 'k7', idempotency_key: 'contact-double' })).toMatch(/klantnummer is al in gebruik/);
    await call(client, 'update_product', { id: product.id, product_number: 'P7', idempotency_key: 'product-1-number' });
    expect((await call<{ items: { id: string; productNumber: string }[] }>(client, 'list_products', { search: 'p7' })).items).toEqual([expect.objectContaining({ id: product.id, productNumber: 'P7' })]);
    expect(await callError(client, 'create_product', { name: 'Dubbel', product_number: 'P7', unit_price_cents: 1, vat_code_id: await vatCodeId(A.administrationId, 'V21'), revenue_account_id: await accountId(A.administrationId, '8000'), idempotency_key: 'product-double' })).toMatch(/productnummer is al in gebruik/);
    // Another language has to be on (B215); this connection cannot change that.
    expect(await callError(client, 'update_contact', { id: contact.id, language: 'de', idempotency_key: 'contact-1-off' })).toMatch(/Duits staat niet aan/);
    expect(await callError(client, 'create_sales_invoice_draft', { contact_id: contact.id, language: 'fr', idempotency_key: 'draft-off' })).toMatch(/Frans staat niet aan/);
    await updateAdministration(A.ctx, { invoiceLanguages: ['en'] });
    expect(await call(client, 'get_administration', {})).toMatchObject({ invoiceLanguages: ['en'] });
    // The language of the customer, unless the draft says otherwise (B196).
    await call(client, 'update_contact', { id: contact.id, language: 'en', idempotency_key: 'contact-1-language' });
    expect(await call(client, 'create_sales_invoice_draft', { contact_id: contact.id, idempotency_key: 'draft-english' })).toMatchObject({ language: 'en' });
    const other = await call<{ id: string }>(client, 'create_sales_invoice_draft', { contact_id: contact.id, language: 'nl', idempotency_key: 'draft-dutch' });
    expect(await call(client, 'update_sales_invoice_draft', { id: other.id, language: 'en', idempotency_key: 'draft-dutch-english' })).toMatchObject({ language: 'en' });
    const list = await call<{ items: { id: string }[] }>(client, 'list_sales_invoices', { status: 'draft' });
    expect(list.items.map((i) => i.id)).toContain(draft.id);
    // Nothing is booked for a draft.
    expect((await call<{ journalEntryId: string | null }>(client, 'get_sales_invoice', { id: draft.id })).journalEntryId).toBeNull();
    expect(await callError(client, 'create_credit_note_draft', { invoice_id: draft.id, idempotency_key: 'cn-draft' })).toMatch(/definitieve factuur/);

    const final = await finalInvoice(A.ctx, contact.id);
    const credit = await call<{ kind: string; creditedInvoiceId: string; status: string }>(client, 'create_credit_note_draft', { invoice_id: final.id, idempotency_key: 'cn-1' });
    expect(credit).toMatchObject({ kind: 'credit_note', creditedInvoiceId: final.id, status: 'draft' });
    expect(await callError(client, 'update_sales_invoice_draft', { id: final.id, notes: 'x', idempotency_key: 'final-edit' })).toMatch(/definitieve factuur/);

    const pdf = await getSalesInvoicePdf(A.ctx, final.id);
    const doc = await call<{ id: string; mimeType: string; downloadUrl: string }>(client, 'get_document', { id: pdf.documentId });
    expect(doc).toMatchObject({ id: pdf.documentId, mimeType: 'application/pdf' });
    expect(doc.downloadUrl).toMatch(/\/api\/documenten\/.+&s=/);

    // What was mailed about it can be seen, without the text. Mailing itself is not possible here (SPEC.md point 12).
    expect(await call(client, 'get_sales_invoice', { id: final.id })).toMatchObject({ mails: [] });
    const mail = mailToFolder();
    await mailInvoice(A.ctx, { invoiceId: final.id, to: 'klant@example.test', subject: 'Je factuur', body: 'Alleen voor de klant', sequenceNo: 1 });
    mail.off();
    const seen = await call<{ mails: Record<string, unknown>[] }>(client, 'get_sales_invoice', { id: final.id });
    expect(seen.mails).toEqual([expect.objectContaining({ to: 'klant@example.test', subject: 'Je factuur', status: 'sent', problem: null })]);
    expect(JSON.stringify(seen)).not.toContain('Alleen voor de klant');
    // The only tools about mail are the ones that take purchase invoices out of a mailbox (BE72).
    expect((await client.listTools()).tools.map((t) => t.name).filter((n) => /mail/.test(n)).sort()).toEqual(['collect_purchase_mails', 'list_purchase_mails']);
    await client.close();
  });

  it('records MCP mutations in the audit log with source mcp', async () => {
    const r = await asOwner<{ action: string; source: string }>(`select distinct action, source from audit_log where administration_id = $1 and source = 'mcp' order by 1`, [A.administrationId]);
    expect(r.rows.map((x) => x.action)).toEqual(
      expect.arrayContaining(['contact.create', 'contact.update', 'product.create', 'product.update', 'sales_invoice.create_draft', 'sales_invoice.update_draft', 'sales_invoice.create_credit_note_draft']),
    );
  });
});

describe('MCP tenant isolation for the sales tools', () => {
  async function snapshotB() {
    const out: Record<string, unknown> = {};
    for (const t of ['contacts', 'products', 'sales_invoices', 'sales_invoice_lines', 'documents', 'journal_lines']) {
      out[t] = (await asOwner(`select * from ${t} where administration_id = $1 order by 1`, [B.administrationId])).rows;
    }
    return out;
  }

  it('a token of A reads nothing of B with any read tool', async () => {
    const client = await connect(A);
    expect(await callError(client, 'get_contact', { id: b.contact })).toMatch(/not_found/);
    expect(await callError(client, 'get_sales_invoice', { id: b.invoice })).toMatch(/not_found/);
    expect(await callError(client, 'get_document', { id: b.pdf })).toMatch(/not_found/);
    const contacts = await call<{ items: { id: string; companyName: string }[] }>(client, 'list_contacts', { include_archived: true, limit: 100 });
    expect(contacts.items.filter((c) => c.id === b.contact || c.companyName.includes('Geheime'))).toEqual([]);
    expect((await call<{ items: { id: string }[] }>(client, 'list_products', { include_archived: true })).items.map((p) => p.id)).not.toContain(b.product);
    expect((await call<{ items: { id: string }[] }>(client, 'list_sales_invoices', { limit: 100 })).items.map((i) => i.id)).not.toContain(b.invoice);
    expect((await call<{ items: unknown[] }>(client, 'list_sales_invoices', { contact_id: b.contact })).items).toEqual([]);
    await client.close();
  });

  it('a token of A changes nothing of B with any write tool', async () => {
    const before = await snapshotB();
    const client = await connect(A);
    const v21B = await vatCodeId(B.administrationId, 'V21');
    const attempts: [string, Record<string, unknown>][] = [
      ['update_contact', { id: b.contact, company_name: 'Hacked', idempotency_key: 'h1' }],
      ['update_product', { id: b.product, name: 'Hacked', idempotency_key: 'h2' }],
      ['create_sales_invoice_draft', { contact_id: b.contact, idempotency_key: 'h3' }],
      ['update_sales_invoice_draft', { id: b.invoice, notes: 'Hacked', idempotency_key: 'h4' }],
      ['create_credit_note_draft', { invoice_id: b.invoice, idempotency_key: 'h5' }],
      ['create_product', { name: 'x', unit_price_cents: 1, vat_code_id: v21B, revenue_account_id: await accountId(B.administrationId, '8000'), idempotency_key: 'h6' }],
      ['create_contact', { company_name: 'x', default_sales_vat_code_id: v21B, idempotency_key: 'h7' }],
    ];
    for (const [name, args] of attempts) {
      const msg = await callError(client, name, args);
      expect(msg, name).toMatch(/not_found|validation/);
      expect(msg, name).not.toContain('Geheime klant');
    }
    await client.close();
    expect(await snapshotB()).toEqual(before);
  });

  it('a token of A claiming B is refused by every sales tool', async () => {
    const client = await connect({ userId: A.userId, administrationId: B.administrationId });
    for (const [name, args] of [
      ['list_contacts', {}],
      ['get_sales_invoice', { id: b.invoice }],
      ['get_document', { id: b.pdf }],
      ['create_contact', { company_name: 'x', idempotency_key: 'c1' }],
      ['create_credit_note_draft', { invoice_id: b.invoice, idempotency_key: 'c2' }],
    ] as const) {
      expect(await callError(client, name, args), name).toMatch(/forbidden/);
    }
    await client.close();
  });
});
