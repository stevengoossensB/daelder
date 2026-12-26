import { type Client } from '@modelcontextprotocol/client';
import { type ExtractionAnswer } from '../../src/core/purchase';
import { createBankAccount } from '../../src/services/bank';
import { type Ctx } from '../../src/services/context';
import { postManualEntry } from '../../src/services/manual-entries';
import { type PurchaseDocument } from '../../src/services/purchases';
import { type SalesInvoice, finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { ingCsv } from './bank';
import { accountId } from './db';
import { answer, extractorAnswers, pdfBytes } from './purchases';

/**
 * The second fixed test administration: 2025 without VAT returns (PLAN.md fase 10). Invented documents; the
 * outcomes are worked out by hand in tests/fixtures/verwacht/zonder-btw.json. Everything goes through the MCP
 * client, except what only the app can do: finalizing an invoice, adding a bank account and posting a memoriaal.
 */

let key = 0;
export async function callTool<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(r.content)}`);
  return r.structuredContent as T;
}
const write = (args: Record<string, unknown>) => ({ ...args, idempotency_key: `zonder-btw-${++key}` });

export interface WithoutVatPurchase {
  ref: string;
  account: string;
  answer: Partial<ExtractionAnswer>;
  /** What the lines must add up to, in euro cents including VAT. */
  totalCents: number;
  /** Text in the warning about a separate return; null when there may be none. */
  warning: string | null;
  fxRateE6?: number;
}

const supplier = (name: string, country: string) => ({ name, vat_id: null, kvk_number: null, country_code: country, iban: null });
const vat21 = (base: string, vat: string) => [{ rate_percent: '21', base_amount: base, vat_amount: vat }];

export const PURCHASES: WithoutVatPurchase[] = [
  { ref: 'P1', account: '4220', totalCents: 12100, warning: null, answer: { supplier: supplier('Hosting Voorbeeld', 'NL'), invoice_number: 'P1', invoice_date: '2025-01-15', total_amount: '121.00', vat_lines: vat21('100.00', '21.00') } },
  {
    ref: 'P2', account: '4200', totalCents: 7870, warning: null,
    answer: { supplier: supplier('Kantoor Voorbeeld', 'NL'), invoice_number: 'P2', invoice_date: '2025-03-10', total_amount: '78.70', vat_lines: [{ rate_percent: '9', base_amount: '50.00', vat_amount: '4.50' }, ...vat21('20.00', '4.20')] },
  },
  { ref: 'P3', account: '0100', totalCents: 119000, warning: 'EUR 10.000', answer: { supplier: supplier('Beispiel Technik', 'DE'), invoice_number: 'P3', invoice_date: '2025-04-20', total_amount: '1190.00', vat_lines: [{ rate_percent: '19', base_amount: '1000.00', vat_amount: '190.00' }], vat_treatment: 'foreign_vat', supply_type: 'goods' } },
  { ref: 'P4', account: '4210', totalCents: 3000, warning: 'EUR 10.000', answer: { supplier: supplier('Example Software', 'IE'), invoice_number: 'P4', invoice_date: '2025-06-05', total_amount: '30.00', vat_lines: [], vat_treatment: 'reverse_charge' } },
  { ref: 'P5', account: '4220', totalCents: -1210, warning: null, answer: { document_type: 'credit_note', supplier: supplier('Hosting Voorbeeld', 'NL'), invoice_number: 'P5', invoice_date: '2025-07-01', total_amount: '12.10', vat_lines: vat21('10.00', '2.10') } },
  { ref: 'P6', account: '4700', totalCents: 50000, warning: 'verlegd', answer: { supplier: supplier('Bouw Voorbeeld', 'NL'), invoice_number: 'P6', invoice_date: '2025-09-01', total_amount: '500.00', vat_lines: [], vat_treatment: 'reverse_charge' } },
  { ref: 'P7', account: '4400', totalCents: 968, warning: null, answer: { document_type: 'receipt', supplier: supplier('Parkeren Voorbeeld', 'NL'), invoice_number: null, invoice_date: '2025-10-10', total_amount: '9.68', vat_lines: vat21('8.00', '1.68'), customer_details_on_document: false } },
  { ref: 'P8', account: '4210', totalCents: 1600, warning: 'buiten de EU', fxRateE6: 1_250_000, answer: { supplier: supplier('Example Cloud', 'US'), invoice_number: 'P8', invoice_date: '2025-11-01', total_amount: '20.00', currency: 'USD', vat_lines: [], vat_treatment: 'none' } },
];

export const IBAN = 'NL13TEST0123456789';

/** Books the year up to its closing. Returns the documents, with the purchases as they were before booking. */
export async function bookYearWithoutVat(ctx: Ctx, client: Client): Promise<{ drafts: Map<string, PurchaseDocument>; invoices: SalesInvoice[] }> {
  const account = (code: string) => accountId(ctx.administrationId, code);
  const drafts = new Map<string, PurchaseDocument>();
  const suppliers = new Map<string, string>();
  const purchase = new Map<string, string>();

  for (const p of PURCHASES) {
    extractorAnswers(answer({ due_date: null, description: p.ref, ...p.answer }));
    let d = await callTool<PurchaseDocument>(client, 'upload_purchase_document', write({ filename: `${p.ref}.pdf`, content_base64: Buffer.from(pdfBytes()).toString('base64') }));
    const { name, country_code } = p.answer.supplier!;
    d = await callTool<PurchaseDocument>(client, 'update_purchase_document_draft', write({
      id: d.id,
      ...(suppliers.has(name!) ? { contact_id: suppliers.get(name!) } : { new_supplier: { company_name: name, country_code } }),
      ...(p.fxRateE6 ? { fx_rate_e6: p.fxRateE6 } : {}),
    }));
    suppliers.set(name!, d.contactId!);
    const category = await account(p.account);
    // The proposed amounts stay; only the category is chosen, and no VAT code is given.
    d = await callTool<PurchaseDocument>(client, 'update_purchase_document_draft', write({
      id: d.id,
      lines: d.lines.map((l) => ({ description: l.description, ledger_account_id: category, ...(l.foreignAmountCents === null ? { amount_cents: l.amountCents } : { foreign_amount_cents: l.foreignAmountCents }) })),
    }));
    drafts.set(p.ref, d);
    const booked = await callTool<PurchaseDocument>(client, 'book_purchase_document', write({ id: d.id }));
    purchase.set(p.ref, booked.id);
  }
  await callTool(client, 'register_private_payment', write({ id: purchase.get('P7'), date: '2025-10-10' }));

  const customer = await callTool<{ id: string }>(client, 'create_contact', write({ company_name: 'Klant Voorbeeld', address_line1: 'Marktplein 2', postal_code: '2801 AA', city: 'Gouda', country_code: 'NL' }));
  const product = await callTool<{ id: string }>(client, 'create_product', write({ name: 'Cursusdag', unit_price_cents: 50000, revenue_account_id: await account('8000') }));
  const finalize = async (d: { id: string }) => finalizeSalesInvoice(ctx, { id: d.id });
  const s1 = await finalize(await callTool(client, 'create_sales_invoice_draft', write({ contact_id: customer.id, invoice_date: '2025-02-01', lines: [{ product_id: product.id, quantity_milli: 3000 }] })));
  const s2 = await finalize(await callTool(client, 'create_sales_invoice_draft', write({ contact_id: customer.id, invoice_date: '2025-05-15', lines: [{ description: 'Advies', unit_price_cents: 75000 }] })));
  const credit = await callTool<{ id: string }>(client, 'create_credit_note_draft', write({ invoice_id: s2.id, invoice_date: '2025-05-20' }));
  await callTool(client, 'update_sales_invoice_draft', write({ id: credit.id, lines: [{ description: 'Korting advies', unit_price_cents: 25000 }] }));
  const s3 = await finalize(credit);
  const s4 = await finalize(await callTool(client, 'create_sales_invoice_draft', write({ contact_id: customer.id, invoice_date: '2025-12-10', lines: [{ description: 'Workshop', unit_price_cents: 40000 }] })));

  const match = (kind: 'sales_invoice' | 'purchase_document', id: string) => ({ type: 'match', items: [{ kind, id }] });
  const bank: { date: string; amountCents: number; name: string; booking: Record<string, unknown> | 'rule' }[] = [
    { date: '2025-01-02', amountCents: 200000, name: 'Eigenaar', booking: { type: 'private' } },
    { date: '2025-01-20', amountCents: -12100, name: 'Hosting Voorbeeld', booking: match('purchase_document', purchase.get('P1')!) },
    { date: '2025-02-20', amountCents: 150000, name: 'Klant Voorbeeld', booking: match('sales_invoice', s1.id) },
    { date: '2025-03-12', amountCents: -7870, name: 'Kantoor Voorbeeld', booking: match('purchase_document', purchase.get('P2')!) },
    { date: '2025-04-22', amountCents: -119000, name: 'Beispiel Technik', booking: match('purchase_document', purchase.get('P3')!) },
    { date: '2025-06-06', amountCents: -3000, name: 'Example Software', booking: match('purchase_document', purchase.get('P4')!) },
    { date: '2025-06-10', amountCents: 50000, name: 'Klant Voorbeeld', booking: match('sales_invoice', s2.id) },
    { date: '2025-07-10', amountCents: 1210, name: 'Hosting Voorbeeld', booking: match('purchase_document', purchase.get('P5')!) },
    { date: '2025-08-01', amountCents: -30000, name: 'Eigenaar', booking: { type: 'private' } },
    { date: '2025-09-10', amountCents: -50000, name: 'Bouw Voorbeeld', booking: match('purchase_document', purchase.get('P6')!) },
    { date: '2025-10-01', amountCents: -10500, name: 'Belastingdienst', booking: { type: 'direct', ledger_account_id: await account('4700') } },
    { date: '2025-12-31', amountCents: -990, name: 'Bank Voorbeeld', booking: 'rule' },
  ];
  await callTool(client, 'create_booking_rule', write({ name: 'Bankkosten', match_field: 'counterparty_name', match_value: 'Bank Voorbeeld', ledger_account_id: await account('4520'), vat_code_id: null }));
  await createBankAccount(ctx, { iban: IBAN, name: 'Zakelijke rekening', ledgerAccountId: await account('1000') });
  await callTool(client, 'import_bank_file', write({ filename: 'bank.csv', content_base64: Buffer.from(ingCsv(IBAN, bank, 0)).toString('base64') }));
  const { items } = await callTool<{ items: { id: string; bookingDate: string }[] }>(client, 'list_bank_transactions', { status: 'unprocessed' });
  const byRule: string[] = [];
  for (const b of bank) {
    const t = items.find((i) => i.bookingDate === b.date)!;
    if (b.booking === 'rule') byRule.push(t.id);
    else await callTool(client, 'book_bank_transaction', write({ id: t.id, booking: b.booking }));
  }
  await callTool(client, 'confirm_booking_proposals', write({ ids: byRule }));

  const depreciation = await callTool<{ id: string }>(client, 'create_manual_entry_draft', write({
    date: '2025-12-31',
    description: 'Afschrijving laptop',
    lines: [{ ledger_account_id: await account('4800'), amount_cents: 20000 }, { ledger_account_id: await account('0110'), amount_cents: -20000 }],
  }));
  await postManualEntry(ctx, { id: depreciation.id });
  return { drafts, invoices: [s1, s2, s3, s4] };
}
