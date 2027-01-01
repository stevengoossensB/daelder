import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools } from '../../src/db/pools';
import { TOOL_MANIFEST, type ToolName } from '../../src/mcp/tool-manifest';
import { type Action, PERMISSIONS, READ_ONLY_REFUSAL, ROLES, refusal } from '../../src/services/permissions';
import { uploadPurchaseDocument } from '../../src/services/purchases';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { tenantWithRoles } from '../helpers/members';
import { pdfBytes } from '../helpers/purchases';
import { PLANNED } from '../helpers/roles';
import { switchReadOnly } from '../helpers/read-only';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md fase 12: every MCP tool with every role, with the real client.

// The tools of row 0 of PLAN.md 8 are for Belgium: belgium-roles.test.ts.
type WriteTool = { [N in ToolName]: (typeof TOOL_MANIFEST)[N] extends { phase: 0 } ? never : (typeof TOOL_MANIFEST)[N]['access'] extends 'write' ? N : never }[ToolName];
const b64 = (s: string) => Buffer.from(s).toString('base64');
const id = () => randomUUID();

let server: Awaited<ReturnType<typeof startAppServer>>;
let T: Awaited<ReturnType<typeof tenantWithRoles>>;
let ids: { invoice: string; document: string; cash: string; costs: string; revenue: string; v21: string };

/** The action behind every write tool, with arguments that pass the schema. Mostly for something that does not exist. */
const WRITES: Record<WriteTool, [Action, () => Record<string, unknown>]> = {
  create_contact: ['contact.create', () => ({ company_name: 'Nieuw' })],
  update_contact: ['contact.update', () => ({ id: id(), city: 'Gouda' })],
  create_product: ['product.create', () => ({ name: 'Uur', unit_price_cents: 100, vat_code_id: ids.v21, revenue_account_id: ids.revenue })],
  update_product: ['product.update', () => ({ id: id(), name: 'x' })],
  create_sales_invoice_draft: ['sales_invoice.create_draft', () => ({ contact_id: id() })],
  update_sales_invoice_draft: ['sales_invoice.update_draft', () => ({ id: id(), notes: 'x' })],
  create_credit_note_draft: ['sales_invoice.create_credit_note_draft', () => ({ invoice_id: id() })],
  request_document_upload: ['purchase_document.request_upload', () => ({})],
  upload_purchase_document: ['purchase_document.upload', () => ({ filename: 'bon.pdf', content_base64: b64(`%PDF-1.4\n% ${id()}\n%%EOF`) })],
  update_purchase_document_draft: ['purchase_document.update', () => ({ id: id(), description: 'x' })],
  book_purchase_document: ['purchase_document.book', () => ({ id: id() })],
  register_private_payment: ['purchase_document.private_payment', () => ({ id: id() })],
  reverse_private_payment: ['purchase_document.reverse_private_payment', () => ({ id: id(), date: '2026-06-01' })],
  reverse_purchase_document: ['purchase_document.reverse', () => ({ id: id(), date: '2026-06-01' })],
  import_bank_file: ['bank_file.import', () => ({ filename: 'x.csv', content_base64: b64('geen bankbestand') })],
  confirm_bank_up_to_date: ['bank_account.confirm_through', () => ({ bank_account_id: id() })],
  book_bank_transaction: ['bank_transaction.book', () => ({ id: id(), booking: { type: 'private' } })],
  reverse_bank_booking: ['bank_transaction.reverse', () => ({ id: id() })],
  mark_bank_transaction_duplicate: ['bank_transaction.mark_duplicate', () => ({ id: id(), duplicate_of_id: id() })],
  unmark_bank_transaction_duplicate: ['bank_transaction.unmark_duplicate', () => ({ id: id() })],
  remove_entry_document: ['entry_document.remove', () => ({ id: id() })],
  create_booking_rule: ['booking_rule.create', () => ({ name: 'Regel', match_field: 'description', match_operator: 'contains', match_value: id(), action: 'private' })],
  update_booking_rule: ['booking_rule.update', () => ({ id: id(), name: 'x' })],
  confirm_booking_proposals: ['bank_transaction.confirm_proposals', () => ({})],
  create_manual_entry_draft: ['manual_entry.create_draft', () => ({ date: '2026-06-01', description: 'Concept', lines: [{ ledger_account_id: ids.cash, amount_cents: 100 }, { ledger_account_id: ids.costs, amount_cents: -100 }] })],
  update_manual_entry_draft: ['manual_entry.update_draft', () => ({ id: id(), description: 'x' })],
  create_result_appropriation_draft: ['result_appropriation.create_draft', () => ({ year: 2025, date: '2026-06-01' })],
  request_export: ['export.request', () => ({ kind: 'tables_csv' })],
};

const READ_ARGS: Partial<Record<ToolName, () => Record<string, unknown>>> = {
  get_sales_invoice: () => ({ id: ids.invoice }),
  get_document: () => ({ id: ids.document }),
  get_vat_report: () => ({ year: 2026, quarter: 2 }),
  get_period_status: () => ({ year: 2026 }),
  get_vat_quarter: () => ({ year: 2026, quarter: 2 }),
  get_partner_capital: () => ({ year: 2026 }),
  get_profit_and_loss: () => ({ from: '2026-01-01', to: '2026-12-31' }),
  get_balance_sheet: () => ({ date: '2026-12-31' }),
  get_trial_balance: () => ({ from: '2026-01-01', to: '2026-12-31' }),
  get_ledger_account_statement: () => ({ ledger_account_id: ids.cash, from: '2026-01-01', to: '2026-12-31' }),
};
/** Read tools for one thing by id: a role that may not look would get `forbidden`, not `not_found`. */
const BY_ID: ToolName[] = ['get_contact', 'get_purchase_document', 'get_bank_transaction', 'get_manual_entry'];

async function connect(who: { userId: string }, administrationId = T.administrationId): Promise<Client> {
  const token = await signAccessToken({ userId: who.userId, administrationId });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

beforeAll(async () => {
  server = await startAppServer();
  T = await tenantWithRoles('MCP Rollen');
  const { ctx } = T.people.owner;
  await completeSeller(ctx);
  const invoice = await finalInvoice(ctx, (await dutchCustomer(ctx)).id);
  const doc = await uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdfBytes(), extract: false });
  ids = {
    invoice: invoice.id,
    document: doc.documentId!,
    cash: await accountId(T.administrationId, '1000'),
    costs: await accountId(T.administrationId, '4900'),
    revenue: await accountId(T.administrationId, '8000'),
    v21: await vatCodeId(T.administrationId, 'V21'),
  };
});
afterAll(async () => {
  await server?.close();
  await closePools();
});

it('covers every tool, and no tool is about people, settings or closing', () => {
  const writes = Object.entries(TOOL_MANIFEST).filter(([, t]) => t.phase !== 0 && t.access === 'write').map(([n]) => n);
  expect(Object.keys(WRITES).sort()).toEqual(writes.sort());
  const actions = Object.values(WRITES).map(([a]) => a);
  for (const action of Object.keys(PERMISSIONS)) if (/^(member|administration|vat_quarter|fiscal_year|ledger_)/.test(action)) expect(actions).not.toContain(action);
});

describe.each(ROLES)('as %s', (role) => {
  let client: Client;
  beforeAll(async () => void (client = await connect(T.people[role])));
  afterAll(() => client.close());

  it.each(Object.keys(WRITES) as WriteTool[])('%s', async (tool) => {
    const [action, args] = WRITES[tool];
    const res = await client.callTool({ name: tool, arguments: { ...args(), idempotency_key: randomUUID() } });
    const text = JSON.stringify(res.content);
    expect(text, 'the arguments pass the schema').not.toMatch(/Input validation|Invalid arguments/i);
    if (PLANNED[action][role]) {
      expect(text).not.toContain('forbidden');
      expect(text).not.toContain(refusal(action));
    } else {
      expect(res.isError).toBe(true);
      expect(text).toContain('forbidden');
      expect(text).toContain(refusal(action));
    }
  });

  it('reads with every read tool', async () => {
    const reads = (Object.keys(TOOL_MANIFEST) as ToolName[]).filter((n) => TOOL_MANIFEST[n].phase !== 0 && TOOL_MANIFEST[n].access === 'read');
    for (const tool of reads) {
      const res = await client.callTool({ name: tool, arguments: BY_ID.includes(tool) ? { id: id() } : (READ_ARGS[tool]?.() ?? {}) });
      const text = JSON.stringify(res.content);
      if (BY_ID.includes(tool)) expect(text, tool).toContain('not_found');
      else expect(res.isError, `${tool}: ${text}`).toBeFalsy();
    }
  });
});

describe('in a read-only administration', () => {
  let client: Client;
  let since: string;
  beforeAll(async () => {
    since = (await switchReadOnly(T.administrationId, true)).since!.toISOString();
    client = await connect(T.people.owner);
  });
  afterAll(async () => {
    await client.close();
    await switchReadOnly(T.administrationId, false);
  });

  it.each(Object.keys(WRITES) as WriteTool[])('%s', async (tool) => {
    const res = await client.callTool({ name: tool, arguments: { ...WRITES[tool][1](), idempotency_key: randomUUID() } });
    const text = JSON.stringify(res.content);
    if (tool === 'request_export') expect(res.isError, text).toBeFalsy();
    else expect([res.isError, text]).toEqual([true, expect.stringContaining(`forbidden: ${READ_ONLY_REFUSAL}`)]);
  });

  it('reads with every read tool, and get_administration says since when', async () => {
    for (const tool of (Object.keys(TOOL_MANIFEST) as ToolName[]).filter((n) => TOOL_MANIFEST[n].phase !== 0 && TOOL_MANIFEST[n].access === 'read')) {
      const res = await client.callTool({ name: tool, arguments: BY_ID.includes(tool) ? { id: id() } : (READ_ARGS[tool]?.() ?? {}) });
      const text = JSON.stringify(res.content);
      if (BY_ID.includes(tool)) expect(text, tool).toContain('not_found');
      else expect(res.isError, `${tool}: ${text}`).toBeFalsy();
      if (tool === 'get_administration') expect(res.structuredContent).toMatchObject({ readOnlySince: since });
    }
  });
});

describe('list_audit_log', () => {
  it('says who did what, with paging, and nothing of another administration', async () => {
    const B = await createTenant('MCP Rollen B');
    await completeSeller(B.ctx, 'Geheim van B');
    const a = await connect(T.people.viewer);
    const first = (await a.callTool({ name: 'list_audit_log', arguments: { limit: 2 } })).structuredContent as { items: { action: string; actorName: string | null }[]; nextCursor: string | null };
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const all: typeof first.items = [];
    for (let cursor: string | undefined, more = true; more; ) {
      const page = (await a.callTool({ name: 'list_audit_log', arguments: { limit: 50, cursor } })).structuredContent as typeof first;
      all.push(...page.items);
      cursor = page.nextCursor ?? undefined;
      more = cursor !== undefined;
    }
    const count = await asOwner<{ n: number }>('select count(*)::int as n from audit_log where administration_id = $1', [T.administrationId]);
    expect(all).toHaveLength(count.rows[0]!.n);
    expect(all.some((i) => i.action === 'sales_invoice.finalize' && i.actorName === 'MCP Rollen')).toBe(true);
    expect(JSON.stringify(all)).not.toContain('Geheim van B');
    // A token for an administration this person has no access to.
    const stranger = await connect(T.people.owner, B.administrationId);
    const res = await stranger.callTool({ name: 'list_audit_log', arguments: {} });
    expect(res.isError).toBe(true);
    await Promise.all([a.close(), stranger.close()]);
  });

  it('shows the old and the new value of a changed contact, also when no tool or screen changed it', async () => {
    const T2 = await createTenant('MCP Historie');
    const client = await connect(T2, T2.administrationId);
    const items = async () => ((await client.callTool({ name: 'list_audit_log', arguments: { limit: 1 } })).structuredContent as { items: unknown[] }).items;
    const contact = (await client.callTool({ name: 'create_contact', arguments: { company_name: 'Klant', city: 'Utrecht', idempotency_key: randomUUID() } })).structuredContent as { id: string };
    await client.callTool({ name: 'update_contact', arguments: { id: contact.id, city: 'Gouda', idempotency_key: randomUUID() } });
    const change = (oldValue: string, newValue: string) => ({
      changeCount: 1,
      changes: [{ table: 'contacts', recordId: contact.id, record: 'Contact Klant', operation: 'update', fields: [{ column: 'city', name: 'Plaats', oldValue, newValue }] }],
    });
    expect(await items()).toMatchObject([{ action: 'contact.update', source: 'mcp', actorName: 'MCP Historie', ...change('Utrecht', 'Gouda') }]);
    await asOwner(`update contacts set city = 'Delft' where id = $1`, [contact.id]);
    expect(await items()).toMatchObject([{ action: 'master_data.change', source: 'system', actorName: null, ...change('Gouda', 'Delft') }]);
    await client.close();
  });
});
