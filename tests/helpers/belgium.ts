import { type LegalForm } from '../../src/core/legal-forms';
import { type VatPeriodKind } from '../../src/core/belgium/periods';
import { type BelgianExtractionAnswer } from '../../src/core/purchase';
import { BELGIAN_MOCK_ANSWER } from '../../src/lib/extraction';
import { updateAdministration } from '../../src/services/administration';
import { createContact } from '../../src/services/contacts';
import { type Ctx } from '../../src/services/context';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { accountId, createTenant, vatCodeId } from './db';
import { type UblOptions, ublBytes } from './ubl';

/**
 * A Belgian administration with the standard schema. A sole proprietorship with quarterly returns
 * unless the test asks otherwise: its chart has the private accounts.
 */
export async function createBelgianTenant(name: string, role: 'owner' | 'viewer' = 'owner', options: { legalForm?: LegalForm; vatPeriod?: VatPeriodKind } = {}) {
  return createTenant(name, role, { country: 'BE', legalForm: options.legalForm ?? 'sole_proprietorship', vatPeriod: options.vatPeriod ?? 'quarter' });
}

/** Complete seller details, needed before an invoice can be final. The numbers are invented. */
export async function completeBelgianSeller(ctx: Ctx, name = 'Frugal Test') {
  return updateAdministration(ctx, {
    name,
    legalName: `${name} Eenmanszaak`,
    addressLine1: 'Kanaalweg 1',
    postalCode: '3000',
    city: 'Leuven',
    enterpriseNumber: '0999999922',
    vatId: 'BE0999999922',
    iban: 'NL91ABNA0417164300',
    email: 'factuur@example.test',
  });
}

export async function belgianCustomer(ctx: Ctx, over: Partial<Parameters<typeof createContact>[1]> = {}) {
  return createContact(ctx, { companyName: 'Klant BV', addressLine1: 'Marktplein 2', postalCode: '9000', city: 'Gent', countryCode: 'BE', ...over });
}

/** The Belgian mock answer of the extraction with overrides (invented supplier data). */
export function belgianAnswer(overrides: Partial<BelgianExtractionAnswer> = {}): BelgianExtractionAnswer {
  return { ...structuredClone(BELGIAN_MOCK_ANSWER), ...overrides };
}

/** A booked purchase invoice with one line, without AI: an e-invoice whose line gets this account and VAT code. */
export async function bookedPurchase(ctx: Ctx, o: { number: string; date: string; accountCode: string; amountCents: number; vatCode?: string; description?: string; ubl?: UblOptions }) {
  const doc = await uploadPurchaseDocument(ctx, { filename: 'factuur.xml', bytes: ublBytes({ id: o.number, issueDate: o.date, buyer: { vatId: null }, ...o.ubl }) });
  await updatePurchaseDocumentDraft(ctx, {
    id: doc.id,
    ...(doc.contactId ? {} : { newSupplier: { companyName: 'Drukkerij Voorbeeld BV', vatId: 'BE0876543270', enterpriseNumber: '0876543270', countryCode: 'BE' } }),
    dueDate: o.date,
    description: o.description ?? 'Aankoop',
    lines: [{ description: o.description ?? 'Aankoop', ledgerAccountId: await accountId(ctx.administrationId, o.accountCode), vatCodeId: await vatCodeId(ctx.administrationId, o.vatCode ?? 'I21'), amountCents: o.amountCents }],
  });
  return bookPurchaseDocument(ctx, { id: doc.id });
}

/** The tables that only a Belgian administration uses (src/db/migrations-belgium). */
export const BELGIAN_TABLES = [
  'accruals', 'ai_settings', 'budget_months', 'car_costs', 'cars', 'currency_accounts', 'currency_movements', 'dismissed_rule_suggestions', 'document_review_items', 'document_reviews', 'expected_payments', 'fee_beneficiaries', 'filed_accounts',
  'fixed_asset_bookings', 'fixed_assets', 'loan_bookings', 'loan_instalments', 'loan_payments', 'loan_schedules', 'loans', 'mail_accounts', 'mail_receipt_documents', 'mail_receipts', 'mail_settings', 'payment_documents', 'payment_file_documents', 'payment_file_payments', 'payment_files', 'peppol_deliveries', 'peppol_receipts', 'peppol_settings', 'pleo_receipts', 'recurring_invoice_lines', 'recurring_invoice_periods', 'recurring_invoices', 'reminder_settings', 'reminder_texts', 'sales_invoice_imports', 'stripe_payout_entries', 'tax_advices', 'vat_id_checks', 'year_check_explanations', 'year_inputs',
];
