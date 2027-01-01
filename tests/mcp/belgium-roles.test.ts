import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools } from '../../src/db/pools';
import { TOOL_MANIFEST, type ToolName } from '../../src/mcp/tool-manifest';
import { type Action, type MembershipRole, READ_ONLY_REFUSAL, ROLES, refusal } from '../../src/services/permissions';
import { belgianCustomer, completeBelgianSeller } from '../helpers/belgium';
import { accountId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { tenantWithRoles } from '../helpers/members';
import { switchReadOnly } from '../helpers/read-only';
import { PLANNED } from '../helpers/roles';
import { finalInvoice } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';

// BE45: every tool of row 0 of PLAN.md 8 with every role, with the real client.

type Belgian = { [N in ToolName]: (typeof TOOL_MANIFEST)[N] extends { phase: 0 } ? N : never }[ToolName];
type WriteTool = { [N in Belgian]: (typeof TOOL_MANIFEST)[N]['access'] extends 'write' ? N : never }[Belgian];
const b64 = (s: string) => Buffer.from(s).toString('base64');
const id = () => randomUUID();
const rate = { rate_e6: 1_085_000, source: 'ECB' };

let server: Awaited<ReturnType<typeof startAppServer>>;
let T: Awaited<ReturnType<typeof tenantWithRoles>>;
let costs: string;

/** The action behind every write tool, with arguments that pass the schema. Mostly for something that does not exist. */
const WRITES: Record<WriteTool, [Action, () => Record<string, unknown>]> = {
  create_vat_correction_draft: ['vat_correction.create_draft', () => ({ grid: '61', date: '2026-06-01', amount_cents: 100, ledger_account_id: costs, reason: 'Vergissing' })],
  create_fixed_asset: ['fixed_asset.create', () => ({ name: 'Machine', asset_account_id: id(), cost_cents: 100000, in_use_on: '2025-01-01', life_months: 60 })],
  create_depreciation_draft: ['fixed_asset.create_depreciation_draft', () => ({ year: 2020 })],
  create_asset_disposal_draft: ['fixed_asset.create_disposal_draft', () => ({ id: id(), kind: 'scrapping', date: '2025-06-01' })],
  create_opening_balance_draft: ['filed_accounts.import', () => ({ filename: 'jaarrekening.xbrl', content_base64: b64('geen jaarrekening') })],
  set_annual_accounts_details: ['annual_accounts.save', () => ({ year: 2025, details: {} })],
  set_filing_contact: ['filing_contact.save', () => ({ contact: null })],
  set_corporate_tax_details: ['corporate_tax.save', () => ({ year: 2025, details: {} })],
  confirm_fee_slip: ['fee_slips.decide', () => ({ year: 2025, contact_id: id(), slip: 'auto' })],
  set_fee_beneficiary: ['fee_slips.identity', () => ({ contact_id: id(), kind: 'company', name: 'Voorbeeld' })],
  fetch_peppol_documents: ['peppol.receive', () => ({})],
  collect_purchase_mails: ['purchase_mail.collect', () => ({})],
  save_budget: ['budget.save', () => ({ year: 2026, lines: [{ ledger_account_id: id(), year_cents: 1200 }] })],
  save_expected_payment: ['expected_payment.save', () => ({ description: 'Huur', amount_cents: -1, first_on: '2099-01-01' })],
  start_budget_from_last_year: ['budget.save', () => ({ year: 2026 })],
  create_recurring_invoice: ['recurring_invoice.save', () => ({ invoice_id: id(), interval_months: 1, next_date: '2099-01-01' })],
  update_recurring_invoice: ['recurring_invoice.save', () => ({ id: id(), status: 'paused' })],
  prepare_recurring_invoices: ['recurring_invoice.prepare', () => ({})],
  dismiss_booking_rule_suggestion: ['booking_rule.dismiss_suggestion', () => ({ match_field: 'counterparty_name', match_value: id(), direction: 'out' })],
  check_vat_number: ['contact.check_vat_id', () => ({ contact_id: id() })],
  attach_payment_document: ['payment_document.attach', () => ({ bank_transaction_id: id(), filename: 'bon.pdf', content_base64: b64('%PDF-1.4 een bon') })],
  set_fee_accounts: ['fee_slips.accounts', () => ({ year: 2025, accounts: ['699999'] })],
  create_current_account_interest_draft: ['current_account.interest_draft', () => ({ year: 2024, debit_rate_bps: 0 })],
  create_dividend_draft: ['dividend.create_draft', () => ({ year: 2025, date: '2025-12-31' })],
  create_dividend_grant_draft: ['dividend.create_grant_draft', () => ({ year: 2025, id: id(), granted_on: '2026-06-01', parts: [{ kind: 'ordinary', cents: 100 }] })],
  save_dividend_documents: ['dividend.save_documents', () => ({ year: 2025, id: id(), minutes: 'x' })],
  create_loan: ['loan.create', () => ({ name: 'Lening', lender: 'Bank', start_on: '2025-01-01', principal_cents: 1000, method: 'own', instalments: [] })],
  reschedule_loan: ['loan.reschedule', () => ({ id: id(), from_on: '2025-01-01', method: 'own', instalments: [] })],
  create_loan_year_end_drafts: ['loan.year_end', () => ({ year: 2020 })],
  create_payroll_draft: ['payroll.save', () => ({ period: '2024-01', staff_gross_cents: 10000, net_cents: 10000 })],
  set_no_wages: ['payroll.no_wages', () => ({ year: 2020, no_wages: true })],
  explain_payroll_difference: ['payroll.explain', () => ({ year: 2025, key: '620000', difference_cents: 1, name: 'Iemand', text: 'Klopt zo' })],
  create_currency_account: ['currency.create_account', () => ({ name: 'Dollar', kind: 'bank', currency: 'USD', ledger_account_id: id() })],
  create_currency_movement_draft: ['currency.movement', () => ({ account_id: id(), date: '2026-06-01', description: 'Kosten', direction: 'out', foreign_cents: 100, transfer: true, rate })],
  set_currency_statement: ['currency.statement', () => ({ account_id: id(), date: '2026-06-01', foreign_cents: 100 })],
  create_currency_valuation_draft: ['currency.valuation', () => ({ year: 2025, currency: 'USD', rate })],
  confirm_payee_country: ['listed_states.confirm', () => ({ year: 2025, key: 'x', country: 'AE' })],
  add_listed_state: ['listed_states.add_country', () => ({ year: 2025, country: 'MT', source: 'Lijst van Staten' })],
  create_stripe_payout_drafts: ['stripe_payout.create_drafts', () => ({ content_base64: b64('geen rapport'), sales_account_id: id(), sales_vat_code_id: id(), fees_account_id: id(), fees_vat_code_id: id() })],
  attach_pleo_receipts: ['pleo_receipt.attach', () => ({ files: [{ filename: '1.pdf', content_base64: b64('%PDF-1.4') }] })],
  store_past_sales_invoices: ['sales_invoice.import', () => ({ files: [{ filename: 'facturen.csv', content_base64: b64('geen tabel') }], token: '0'.repeat(64), numbers: ['1'] })],
  start_document_review: ['document_review.start', () => ({ year: 2025, sample_size: 1 })],
  read_purchase_batch: ['purchase_batch.read', () => ({ max_usd_cents: 0, max_documents: 0 })],
  save_tax_advice: ['tax_advice.save', () => ({ year: 2025, summary: 'Samenvatting van het advies', assumptions: '', recommendations: [{ title: 'Voorafbetalen', text: 'Betaal op tijd vooraf.', legal_basis: 'art. 218 WIB 92', amount_cents: 100, deadline: '2026-04-10' }] })],
  save_car: ['car.save', () => ({ id: id(), name: 'Auto', fuel: 'electric', ordered_on: '2025-01-01', in_use_from: '2025-01-01' })],
  assign_car_costs: ['car.assign_costs', () => ({ line_ids: [id()], car_id: null })],
  set_car_benefit: ['car.set_benefit', () => ({ year: 2025, car_id: id(), benefit_cents: 0, private_fuel: false })],
  create_accrual_draft: ['accrual.create_draft', () => ({ journal_entry_id: id(), direction: 'next', amount_cents: 100 })],
};

const READ_ARGS: Partial<Record<Belgian, Record<string, unknown>>> = {
  get_belgian_vat_report: { year: 2026, quarter: 2 },
  get_belgian_vat_period: { year: 2026, quarter: 2 },
  get_intra_listing: { year: 2026, quarter: 2 },
  list_filed_accounts: {},
  get_filing_contact: {},
  list_peppol_documents: {},
  list_purchase_mails: {},
  list_recurring_invoices: {},
  list_payment_reminders: {},
  list_payable_invoices: {},
  get_cash_forecast: {},
  list_payment_files: {},
  list_booking_rule_suggestions: {},
  get_purchase_reading_batch: {},
  preview_past_sales_invoices: { files: [{ filename: 'facturen.csv', content_base64: b64('geen tabel') }] },
};

beforeAll(async () => {
  server = await startAppServer();
  T = await tenantWithRoles('MCP Rollen België', { country: 'BE', legalForm: 'company', vatPeriod: 'quarter' });
  costs = await accountId(T.administrationId, '610000');
  const { ctx } = T.people.owner;
  await completeBelgianSeller(ctx);
  const customer = await belgianCustomer(ctx, { vatId: 'BE0876543270' });
  READ_ARGS.get_sales_e_invoice = { id: (await finalInvoice(ctx, customer.id)).id };
  READ_ARGS.get_vat_number_status = { contact_id: customer.id };
});
afterAll(async () => {
  await server?.close();
  await closePools();
});

async function connect(role: MembershipRole): Promise<Client> {
  const token = await signAccessToken({ userId: T.people[role].userId, administrationId: T.administrationId });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

it('covers every Belgian tool that writes', () => {
  const writes = Object.entries(TOOL_MANIFEST).filter(([, t]) => t.phase === 0 && t.access === 'write').map(([n]) => n);
  expect(Object.keys(WRITES).sort()).toEqual(writes.sort());
});

describe.each(ROLES)('as %s', (role) => {
  let client: Client;
  beforeAll(async () => void (client = await connect(role)));
  afterAll(() => client.close());

  it.each(Object.keys(WRITES) as WriteTool[])('%s', async (tool) => {
    const [action, args] = WRITES[tool];
    const res = await client.callTool({ name: tool, arguments: { ...args(), idempotency_key: randomUUID() } });
    const text = JSON.stringify(res.content);
    expect(text, 'the arguments pass the schema').not.toMatch(/Input validation|Invalid arguments/i);
    if (PLANNED[action][role]) {
      expect(text).not.toContain('forbidden');
    } else {
      expect(res.isError).toBe(true);
      expect(text).toContain('forbidden');
      expect(text).toContain(refusal(action));
    }
  });

  it('reads with every read tool', async () => {
    for (const tool of (Object.keys(TOOL_MANIFEST) as ToolName[]).filter((n): n is Belgian => TOOL_MANIFEST[n].phase === 0 && TOOL_MANIFEST[n].access === 'read')) {
      const res = await client.callTool({ name: tool, arguments: READ_ARGS[tool] ?? { year: 2025 } });
      expect(res.isError, `${tool}: ${JSON.stringify(res.content)}`).toBeFalsy();
    }
  });
});

// BE50, as in roles.test.ts for the other tools.
describe('in a read-only administration', () => {
  let client: Client;
  beforeAll(async () => {
    await switchReadOnly(T.administrationId, true);
    client = await connect('owner');
  });
  afterAll(async () => {
    await client.close();
    await switchReadOnly(T.administrationId, false);
  });

  it.each(Object.keys(WRITES) as WriteTool[])('%s is refused', async (tool) => {
    const res = await client.callTool({ name: tool, arguments: { ...WRITES[tool][1](), idempotency_key: randomUUID() } });
    expect([res.isError, JSON.stringify(res.content)]).toEqual([true, expect.stringContaining(`forbidden: ${READ_ONLY_REFUSAL}`)]);
  });
});
