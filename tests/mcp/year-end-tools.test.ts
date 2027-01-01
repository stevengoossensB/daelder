import '../helpers/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setExtractor } from '../../src/lib/extraction';
import { importBankFile } from '../../src/services/bank';
import { createContact } from '../../src/services/contacts';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { belgianAnswer, bookedPurchase, createBelgianTenant } from '../helpers/belgium';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool as call, connectMcp, toolError } from '../helpers/mcp';
import { filedBytes } from '../helpers/nbb';
import { extractorAnswers, pdfBytes } from '../helpers/purchases';

// PLAN.md 8, row 0: the tools for the end of the year with the real MCP client. The read tools also run in
// belgium-tools.test.ts (another administration, a Dutch administration). A draft books nothing.

type Draft = { id: string; status: string; lines: { ledgerAccountId: string; amountCents: number }[] };
let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createBelgianTenant>>;
let N: Awaited<ReturnType<typeof createTenant>>;
const acc = (code: string) => accountId(A.administrationId, code);
const connect = (t: { userId: string; administrationId: string }, scope?: string) => connectMcp(server.url, t, scope);

/** A write tool needs the scope, a Belgian administration, and one of its own. */
async function refusesOthers(name: string, args: Record<string, unknown>) {
  const reader = await connect(A);
  expect(await toolError(reader, name, args), `${name} with a read token`).not.toBeNull();
  await reader.close();
  const dutch = await connect(N, 'read write');
  expect(await toolError(dutch, name, args), `${name} in a Dutch administration`).toMatch(/Belgische administratie/);
  await dutch.close();
}

beforeAll(async () => {
  server = await startAppServer();
  A = await createBelgianTenant('MCP jaareinde', 'owner', { legalForm: 'company' });
  N = await createTenant('MCP jaareinde NL');
});
afterAll(async () => {
  await server?.close();
});

describe('fixed assets (BE30)', () => {
  it('registers an asset, and prepares its depreciation and its sale as drafts', async () => {
    const bill = await bookedPurchase(A.ctx, { number: 'MCP-A1', date: '2025-01-01', accountCode: '240100', amountCents: 100_000 });
    const client = await connect(A, 'read write');
    const args = { name: 'Laptop', purchase_document_id: bill.id, asset_account_id: await acc('240100'), in_use_on: '2025-01-01', life_months: 48, idempotency_key: 'asset-1' };
    await refusesOthers('create_fixed_asset', args);
    const asset = await call<{ id: string }>(client, 'create_fixed_asset', args);
    expect(asset).toMatchObject({ costCents: 100_000, schedule: [{ year: 2025, chargeCents: 25_000 }, {}, {}, {}] });
    expect(await call(client, 'create_fixed_asset', args)).toMatchObject({ id: asset.id });

    const depreciation = { year: 2025, idempotency_key: 'dep-1' };
    await refusesOthers('create_depreciation_draft', depreciation);
    const draft = await call<Draft>(client, 'create_depreciation_draft', depreciation);
    expect(draft.status).toBe('draft');
    expect(draft.lines.map((l) => [l.ledgerAccountId, l.amountCents])).toEqual([[await acc('630200'), 25_000], [await acc('240109'), -25_000]]);
    expect(await call(client, 'list_fixed_assets', { year: 2025 })).toMatchObject({ dueCents: 25_000, draftCents: 25_000 });

    const sale = { id: asset.id, kind: 'sale', date: '2025-06-01', proceeds_cents: 90_000, idempotency_key: 'sale-1' };
    await refusesOthers('create_asset_disposal_draft', sale);
    expect(await toolError(client, 'create_asset_disposal_draft', sale)).toMatch(/als concept/);
    await client.close();
  });
});

describe('an amount over two years (BE31)', () => {
  it('prepares both entries as drafts', async () => {
    const bill = await bookedPurchase(A.ctx, { number: 'MCP-O1', date: '2025-12-01', accountCode: '614000', amountCents: 36_500, vatCode: 'IGEEN' });
    const args = { journal_entry_id: bill.journalEntryId, direction: 'next', period_from: '2025-12-01', period_to: '2026-11-30', idempotency_key: 'accrual-1' };
    await refusesOthers('create_accrual_draft', args);
    const client = await connect(A, 'read write');
    const a = await call<{ firstManualEntryId: string }>(client, 'create_accrual_draft', args);
    expect(a).toMatchObject({ year: 2025, amountCents: 33_400, status: 'draft' });
    expect(await call(client, 'list_accruals', { year: 2025 })).toMatchObject({ items: [{ amountCents: 33_400, sourceReversed: false }] });
    expect(await call(client, 'get_manual_entry', { id: a.firstManualEntryId })).toMatchObject({ status: 'draft', date: '2025-12-31' });
    expect(await toolError(client, 'create_accrual_draft', { ...args, period_to: undefined, idempotency_key: 'accrual-2' })).toMatch(/samen/);
    await client.close();
  });
});

describe('annual accounts filed last year (BE33)', () => {
  it('prepares the opening balance as a draft', async () => {
    const T = await createBelgianTenant('MCP beginbalans', 'owner', { legalForm: 'company' });
    const number = '0999999922';
    await asOwner('update administrations set enterprise_number = $2 where id = $1', [T.administrationId, number]);
    const args = { filename: 'jaarrekening.xbrl', content_base64: Buffer.from(filedBytes({ enterpriseNumber: number })).toString('base64'), idempotency_key: 'filing-1' };
    await refusesOthers('create_opening_balance_draft', args);
    const client = await connect(T, 'read write');
    const filed = await call<{ opening: { manualEntryId: string } }>(client, 'create_opening_balance_draft', args);
    expect(filed).toMatchObject({ fiscalYear: 2024, opening: { status: 'draft', differences: [] } });
    expect(await call(client, 'get_manual_entry', { id: filed.opening.manualEntryId })).toMatchObject({ status: 'draft', date: '2025-01-01', differenceCents: 0 });
    expect(await call(client, 'list_filed_accounts', {})).toMatchObject({ items: [{ fiscalYear: 2024 }] });
    expect(await toolError(client, 'create_opening_balance_draft', { ...args, content_base64: '%%%%%%%%%%%%%%%%', idempotency_key: 'filing-2' })).toMatch(/base64/);
    await client.close();
  });
});

describe('annual accounts for the National Bank (BE34)', () => {
  it('fills in what the books do not tell, and names what is missing', async () => {
    const args = { year: 2025, details: { court: 'Leuven', valuationRules: 'Afschrijving lineair.' }, idempotency_key: 'accounts-1' };
    await refusesOthers('set_annual_accounts_details', args);
    const client = await connect(A, 'read write');
    const v = await call<{ missing: string[] }>(client, 'set_annual_accounts_details', args);
    expect(v).toMatchObject({ saved: true, input: { court: 'Leuven', legalForm: 'bv' } });
    expect(v.missing.join(' ')).toMatch(/Sluit eerst boekjaar 2025 af/);
    expect(await call(client, 'get_annual_accounts', { year: 2025 })).toMatchObject({ input: { valuationRules: 'Afschrijving lineair.' } });
    expect(await toolError(client, 'request_export', { kind: 'annual_accounts_xbrl', year: 2025, idempotency_key: 'accounts-file' })).toMatch(/nog niet volledig/);
    expect(await call(client, 'request_export', { kind: 'annual_accounts_pdf', year: 2025, idempotency_key: 'accounts-pdf' })).toMatchObject({ mimeType: 'application/pdf' });
    await client.close();
  });
});

describe('the contact person for filings (BE120)', () => {
  it('is saved, read back and taken away', async () => {
    const contact = { office: 'Voorbeeld Accountants', enterpriseNumber: '0123456749', firstName: 'Bo', lastName: 'Voorbeeld', position: 'Accountant', street: 'Dorp', number: '3', postalCode: '9000', city: 'Gent', email: 'bo@voorbeeld.example', phone: '09 000 00 00', filesVat: false };
    await refusesOthers('set_filing_contact', { contact, idempotency_key: 'contact-1' });
    const client = await connect(A, 'read write');
    expect(await call(client, 'set_filing_contact', { contact, idempotency_key: 'contact-1' })).toEqual({ contact });
    expect(await call(client, 'get_filing_contact', {})).toEqual({ contact });
    expect(await toolError(client, 'set_filing_contact', { contact: { ...contact, phone: '' }, idempotency_key: 'contact-2' })).toMatch(/telefoonnummer/);
    expect(await call(client, 'set_filing_contact', { contact: null, idempotency_key: 'contact-3' })).toEqual({ contact: null });
    await client.close();
  });
});

describe('the full model of the annual accounts (BE111)', () => {
  it('lists the codes to fill in, keeps what is given and takes it away with null', async () => {
    const client = await connect(A, 'read write');
    type View = { full: { notes: { code: string; section: string; current: number | null }[]; lineTables: { id: string }[] } | null };
    const set = (details: Record<string, unknown>, key: string) => call<View>(client, 'set_annual_accounts_details', { year: 2025, details, idempotency_key: key });
    expect(await set({ modelSize: 'full' }, 'full-1')).toMatchObject({ input: { modelSize: 'full' } });
    const form = await call<View>(client, 'get_annual_accounts', { year: 2025, form: true });
    expect(form.full!.notes).toContainEqual(expect.objectContaining({ code: '9087', section: '6.10' }));
    expect(form.full!.lineTables.length).toBeGreaterThan(5);
    const filled = await set({ full: { values: { '9087': 25 }, lines: { '6.14-9': [{ title: 'Borg voor de huur', amountCents: 10_000 }] } } }, 'full-2');
    expect(filled.full!.notes).toContainEqual(expect.objectContaining({ code: '9087', current: 25 }));
    expect(await set({ full: { values: { '9087': null } } }, 'full-3')).toMatchObject({ input: { full: { values: {}, lines: { '6.14-9': [{ title: 'Borg voor de huur' }] } } } });
    expect(await toolError(client, 'set_annual_accounts_details', { year: 2025, details: { full: { values: { '99999': 1 } } }, idempotency_key: 'full-4' })).toMatch(/99999/);
    expect((await set({ modelSize: 'micro' }, 'full-5')).full).toBeNull();
    await client.close();
  });
});

describe('cars (BE35)', () => {
  it('registers a car, its costs and its benefit in kind', async () => {
    await bookedPurchase(A.ctx, { number: 'MCP-W1', date: '2026-02-01', accountCode: '614100', amountCents: 100_000, vatCode: 'IGEEN' });
    const client = await connect(A, 'read write');
    const args = { name: 'Diesel', fuel: 'diesel', co2: 100, ordered_on: '2022-01-01', in_use_from: '2022-01-01', idempotency_key: 'car-1' };
    await refusesOthers('save_car', args);
    const car = await call<{ id: string }>(client, 'save_car', args);
    const v = await call<{ lines: { id: string }[] }>(client, 'list_cars', { year: 2026 });
    expect(v).toMatchObject({ rejectedCents: 30_000, lines: [{ carId: car.id, chosen: false }] });
    const assign = { line_ids: [v.lines[0]!.id], car_id: car.id, fuel: true, idempotency_key: 'car-2' };
    await refusesOthers('assign_car_costs', assign);
    expect(await call(client, 'assign_car_costs', assign)).toEqual({ count: 1 });
    const benefit = { year: 2026, car_id: car.id, benefit_cents: 100_000, private_fuel: false, idempotency_key: 'car-3' };
    await refusesOthers('set_car_benefit', benefit);
    await call(client, 'set_car_benefit', benefit);
    expect(await call(client, 'list_cars', { year: 2026 })).toMatchObject({ rejectedCents: 0, benefitRejectedCents: 17_000 });
    await client.close();
  });
});

describe('corporate tax (BE36)', () => {
  it('saves the choices and gives the codes', async () => {
    const args = { year: 2026, details: { smallCompany: true, smallReason: 'Onder elke grens' }, idempotency_key: 'tax-1' };
    await refusesOthers('set_corporate_tax_details', args);
    const client = await connect(A, 'read write');
    expect(await call(client, 'set_corporate_tax_details', args)).toMatchObject({ saved: true, input: { smallCompany: true } });
    const v = await call<{ lines: { code: string }[]; provisional: string[] }>(client, 'get_corporate_tax', { year: 2026 });
    expect(v.lines.map((l) => l.code)).toContain('1460');
    expect(v.provisional.length).toBeGreaterThan(0);
    await client.close();
  });
});

describe('fee slips (BE37)', () => {
  it('confirms a payee without ever showing a national number', async () => {
    const contact = await createContact(A.ctx, { companyName: 'Jan Voorbeeld', isSupplier: true, countryCode: 'BE' });
    const client = await connect(A, 'read write');
    const confirm = { year: 2026, contact_id: contact.id, slip: 'auto', benefit_cents: 30_000, idempotency_key: 'fee-1' };
    await refusesOthers('confirm_fee_slip', confirm);
    expect(await call(client, 'confirm_fee_slip', confirm)).toMatchObject({ ready: false, totalCents: 30_000 });
    const who = { contact_id: contact.id, kind: 'individual', name: 'Voorbeeld', first_name: 'Jan', street: 'Markt', number: '1', postal_code: '9000', city: 'Gent', idempotency_key: 'fee-2' };
    await refusesOthers('set_fee_beneficiary', who);
    await call(client, 'set_fee_beneficiary', who);
    expect(await toolError(client, 'set_fee_beneficiary', { ...who, national_number: '85073003328' })).toMatch(/national_number/);
    const v = await call<{ items: { identity: object }[] }>(client, 'list_fee_slips', { year: 2026 });
    expect(v.items[0]!.identity).toMatchObject({ hasNationalNumber: false });
    const accounts = { year: 2026, accounts: ['613000'], idempotency_key: 'fee-3' };
    await refusesOthers('set_fee_accounts', accounts);
    expect(await call(client, 'set_fee_accounts', accounts)).toMatchObject({ accounts: ['613000'] });
    await client.close();
  });
});

describe('interest on the current account (BE93)', () => {
  it('asks for a rate that is not published and prepares nothing without interest', async () => {
    const client = await connect(A, 'read write');
    const v = await call<{ referenceRateBps: number | null; debitRateBps: number | null }>(client, 'get_current_account_interest', { year: 2026 });
    expect(v).toMatchObject({ referenceRateBps: null, debitRateBps: null });
    expect(await call(client, 'get_current_account_interest', { year: 2025, debit_rate_bps: 300 })).toMatchObject({ referenceRateBps: 557, debitRateBps: 300 });
    await refusesOthers('create_current_account_interest_draft', { year: 2025, debit_rate_bps: 557, idempotency_key: 'rc-1' });
    expect(await toolError(client, 'create_current_account_interest_draft', { year: 2025, debit_rate_bps: 557, idempotency_key: 'rc-1' })).toBeTruthy();
    await client.close();
  });
});

describe('dividend (BE95)', () => {
  it('shows the test, refuses a dividend that fails it and prepares the division', async () => {
    const client = await connect(A, 'read write');
    const v = await call<{ availableCents: number; roomCents: number; reserves: { id: string; label: string }[]; tests: object }>(client, 'get_dividend', { year: 2027, date: '2027-12-31', legal_form: 'nv' });
    expect(v.tests).toEqual({ netAssets: true, liquidity: false });
    const reserve = v.reserves.find((r) => r.label.startsWith('133'))!;
    const args = { year: 2025, date: '2025-12-31', dividend_cents: 1_000_000_000, idempotency_key: 'div-1' };
    await refusesOthers('create_dividend_draft', args);
    expect(await toolError(client, 'create_dividend_draft', args)).toContain('validation');
    expect(await toolError(client, 'create_dividend_draft', { year: 2025, date: '2025-12-31', reserves: [{ ledger_account_id: reserve.id, amount_cents: -1 }], idempotency_key: 'div-2' })).toContain('validation');
    const grant = { year: 2025, id: reserve.id, granted_on: '2026-06-01', parts: [{ kind: 'liquidation_reserve', cents: 100, reserve_year: 2020 }], idempotency_key: 'div-3' };
    await refusesOthers('create_dividend_grant_draft', grant);
    expect(await toolError(client, 'create_dividend_grant_draft', grant)).toContain('not_found');
    const texts = { year: 2025, id: reserve.id, minutes: 'Tekst', idempotency_key: 'div-4' };
    await refusesOthers('save_dividend_documents', texts);
    expect(await toolError(client, 'save_dividend_documents', texts)).toContain('not_found');
    await client.close();
  });
});

describe('loans (BE94)', () => {
  it('registers a loan, gives it a new schedule and prepares the end of the year', async () => {
    const client = await connect(A, 'read write');
    const args = { name: 'Machine', lender: 'Voorbeeldbank', start_on: '2026-01-31', principal_cents: 1_200_000, method: 'equal_instalments', rate_milli: 3_125, count: 60, first_due_on: '2026-02-28', idempotency_key: 'loan-1' };
    await refusesOthers('create_loan', args);
    const made = await call<{ id: string; instalments: { dueOn: string; balanceCents: number }[] }>(client, 'create_loan', args);
    expect(made.instalments.at(-1)).toMatchObject({ dueOn: '2031-01-28', balanceCents: 0 });
    const again = { id: made.id, from_on: '2026-02-01', method: 'own', instalments: [{ due_on: '2032-06-30', principal_cents: 1_200_000, interest_cents: 100 }], idempotency_key: 'loan-2' };
    await refusesOthers('reschedule_loan', again);
    await call(client, 'reschedule_loan', again);
    const v = await call<{ items: { id: string; schedules: object[] }[]; overFiveYearsCents: number }>(client, 'list_loans', { year: 2026 });
    expect(v.items.find((l) => l.id === made.id)!.schedules).toHaveLength(2);
    expect(v.overFiveYearsCents).toBe(1_200_000);
    await refusesOthers('create_loan_year_end_drafts', { year: 2026, idempotency_key: 'loan-3' });
    expect((await call<{ manualEntryIds: string[] }>(client, 'create_loan_year_end_drafts', { year: 2026, idempotency_key: 'loan-3' })).manualEntryIds).toHaveLength(2);
    // The booking type of the bank is there; the transaction is not.
    const booking = { type: 'loan_payment', loan_id: made.id, instalment_id: null };
    expect(await toolError(client, 'book_bank_transaction', { id: made.id, booking, idempotency_key: 'loan-4' })).toContain('not_found');
    await client.close();
  });
});

describe('payroll (BE38)', () => {
  it('prepares the entry and keeps an explanation', async () => {
    const none = { year: 2030, no_wages: true, idempotency_key: 'pay-0' };
    await refusesOthers('set_no_wages', none);
    const client = await connect(A, 'read write');
    expect(await call(client, 'set_no_wages', none)).toMatchObject({ done: true });
    const args = { period: '2026-05', staff_gross_cents: 1_000, withholding_cents: 200, net_cents: 800, idempotency_key: 'pay-1' };
    await refusesOthers('create_payroll_draft', args);
    expect(await call(client, 'create_payroll_draft', args)).toMatchObject({ statements: [{ status: 'draft' }] });
    const explain = { year: 2026, key: '620000', difference_cents: -1_000, name: 'An', text: 'Nog een concept', idempotency_key: 'pay-2' };
    await refusesOthers('explain_payroll_difference', explain);
    await call(client, 'explain_payroll_difference', explain);
    const v = await call<{ rows: { key: string; explanation: unknown }[] }>(client, 'get_payroll', { year: 2026 });
    expect(v.rows.find((r) => r.key === '620000')!.explanation).toEqual({ name: 'An', text: 'Nog een concept' });
    await client.close();
  });
});

describe('foreign currency (BE39)', () => {
  it('keeps an account, a movement, a statement and a valuation', async () => {
    const args = { name: 'Dollar via MCP', kind: 'bank', currency: 'USD', idempotency_key: 'fx-1' };
    await refusesOthers('create_currency_account', args);
    const client = await connect(A, 'read write');
    const { id } = await call<{ id: string }>(client, 'create_currency_account', args);
    const movement = { account_id: id, date: '2026-04-01', description: 'Omwisseling', direction: 'in', foreign_cents: 10_000, transfer: true, euro_cents: 9_000, idempotency_key: 'fx-2' };
    await refusesOthers('create_currency_movement_draft', movement);
    expect(await call(client, 'create_currency_movement_draft', movement)).toMatchObject({ accounts: [{ id, costCents: 9_000 }] });
    const statement = { account_id: id, date: '2026-04-30', foreign_cents: 10_000, idempotency_key: 'fx-3' };
    await refusesOthers('set_currency_statement', statement);
    expect(await call(client, 'set_currency_statement', statement)).toMatchObject({ accounts: [{ statement: { differenceCents: 0 } }] });
    const valuation = { year: 2026, currency: 'USD', rate: { rate_e6: 1_250_000, source: 'ECB' }, idempotency_key: 'fx-4' };
    await refusesOthers('create_currency_valuation_draft', valuation);
    await call(client, 'create_currency_valuation_draft', valuation);
    expect(await call(client, 'list_currency_accounts', { year: 2026 })).toMatchObject({ valuations: [{ status: 'draft', netCents: -1_000 }] });
    await client.close();
  });
});

describe('Stripe and Pleo (BE40, BE41)', () => {
  const b64 = (text: string) => Buffer.from(text).toString('base64');

  it('makes drafts of a payout and attaches a receipt', async () => {
    const args = {
      content_base64: b64('automatic_payout_id,automatic_payout_effective_at,balance_transaction_id,created_utc,currency,gross,fee,net,reporting_category\npo_M,2026-05-02,t1,2026-05-01,eur,10.00,1.00,9.00,charge\n'),
      sales_account_id: await accountId(A.administrationId, '700000'),
      sales_vat_code_id: await vatCodeId(A.administrationId, 'V21'),
      fees_account_id: await accountId(A.administrationId, '657000'),
      fees_vat_code_id: await vatCodeId(A.administrationId, 'IEUD'),
      idempotency_key: 'stripe-1',
    };
    await refusesOthers('create_stripe_payout_drafts', args);
    const client = await connect(A, 'read write');
    expect(await call(client, 'create_stripe_payout_drafts', args)).toMatchObject({ created: [{ payoutId: 'po_M', netCents: 900 }] });
    await importBankFile(A.ctx, { filename: 'pleo.csv', bytes: new TextEncoder().encode('Date,Receipt,Text,Amount,Currency,Source description,Current balance\n02.05.2026,2000001,Papier,5.00,EUR,Winkel,95.00\n03.05.2026,2000002,Pen,1.00,EUR,Winkel,94.00') });
    const receipts = { files: [{ filename: '2000001.pdf', content_base64: b64('%PDF-1.4\n% bon via MCP\n%%EOF\n') }], idempotency_key: 'pleo-1' };
    await refusesOthers('attach_pleo_receipts', receipts);
    expect(await call(client, 'attach_pleo_receipts', receipts)).toMatchObject({ attached: [{ name: '2000001.pdf' }], skipped: [] });
    expect(await call(client, 'get_payment_services', { year: 2026 })).toMatchObject({ stripe: { payouts: [{ payoutId: 'po_M' }] }, pleo: [{ receiptNumber: '2000002' }, { receiptNumber: '2000001', purchaseStatus: 'draft' }] });
    await client.close();
  });
});

describe('sample of purchase documents (BE43)', () => {
  it('reads a booked document again', async () => {
    extractorAnswers(belgianAnswer());
    const doc = await uploadPurchaseDocument(A.ctx, { filename: 'hosting.pdf', bytes: pdfBytes('via mcp') });
    await updatePurchaseDocumentDraft(A.ctx, { id: doc.id, newSupplier: { companyName: 'Voorbeeld Hosting' }, lines: [{ description: 'Hosting', ledgerAccountId: await accountId(A.administrationId, '612400'), vatCodeId: await vatCodeId(A.administrationId, 'I21'), amountCents: 10_000 }] });
    await bookPurchaseDocument(A.ctx, { id: doc.id });
    extractorAnswers({ ...belgianAnswer({ invoice_date: '2026-03-20' }), buyer: { name: null, vat_id: null } });
    const args = { year: 2026, sample_size: 1, idempotency_key: 'review-1' };
    await refusesOthers('start_document_review', args);
    const client = await connect(A, 'read write');
    expect(await call(client, 'start_document_review', args)).toMatchObject({ reviews: [{ items: [{ status: 'doubt', findings: [{ field: 'date' }] }] }] });
    expect(await call(client, 'list_document_reviews', { year: 2026 })).toMatchObject({ universeSize: 1, reviews: [{ sampleSize: 1 }] });
    await client.close();
    setExtractor(null);
  });
});

describe('tax advice (BE44)', () => {
  it('gives the figures and keeps the text', async () => {
    const args = { year: 2026, summary: 'Betaal vooraf.', recommendations: [{ title: 'Voorafbetalen', text: 'Voor het vierde kwartaal.', legal_basis: 'Art. 218 WIB 92', amount_cents: 100_000, deadline: '2026-12-20' }], idempotency_key: 'advice-1' };
    await refusesOthers('save_tax_advice', args);
    const client = await connect(A, 'read write');
    expect(await call(client, 'save_tax_advice', args)).toMatchObject({ advices: [{ summary: 'Betaal vooraf.', recommendations: [{ legalBasis: 'Art. 218 WIB 92', amountCents: 100_000 }] }] });
    expect(await call(client, 'get_tax_advice', { year: 2026 })).toMatchObject({ year: 2026, advices: [{ assumptions: '' }] });
    await client.close();
  });
});
