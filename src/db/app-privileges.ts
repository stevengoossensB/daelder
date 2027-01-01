/**
 * The privileges of the app role (frugalbird_app) on every table in schema public (PLAN.md 4.1, 4.2).
 * This is the specification the migrations must match: the catalog test compares the database with
 * it exactly and fails on any table that is missing here. A new table gets its line here, in the same
 * change as its migration. Journal, audit log and period locks are append-only (SELECT, INSERT).
 */
export type Privilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

const READ_ONLY: Privilege[] = ['SELECT'];
const APPEND_ONLY: Privilege[] = ['INSERT', 'SELECT'];
const NO_DELETE: Privilege[] = ['INSERT', 'SELECT', 'UPDATE'];
const FULL: Privilege[] = ['DELETE', 'INSERT', 'SELECT', 'UPDATE'];

export const APP_PRIVILEGES: Record<string, Privilege[]> = {
  // Phase 2
  administrations: ['SELECT', 'UPDATE'],
  memberships: READ_ONLY,
  ledger_accounts: FULL,
  vat_codes: FULL,
  number_sequences: NO_DELETE,
  journal_entries: APPEND_ONLY,
  journal_lines: APPEND_ONLY,
  period_locks: APPEND_ONLY,
  audit_log: APPEND_ONLY,
  idempotency_keys: APPEND_ONLY,
  // Phase 3
  documents: APPEND_ONLY,
  contacts: NO_DELETE,
  products: NO_DELETE,
  sales_invoices: FULL,
  sales_invoice_lines: FULL,
  // Phase 4
  extractions: NO_DELETE,
  purchase_documents: FULL,
  purchase_document_lines: FULL,
  // Phase 5
  bank_accounts: NO_DELETE,
  bank_imports: APPEND_ONLY,
  bank_transactions: NO_DELETE,
  booking_rules: FULL,
  contact_ibans: NO_DELETE,
  // Phase 6
  // The filing date can be set once after closing (0008); everything else is immutable.
  vat_returns: NO_DELETE,
  // Where a correction is declared can be set once (0042); a trigger refuses every other change.
  vat_corrections: NO_DELETE,
  fiscal_year_closings: APPEND_ONLY,
  manual_entries: FULL,
  ledger_imports: APPEND_ONLY,
  // Belgium, after phase 12
  fixed_assets: ['DELETE', 'INSERT', 'SELECT'],
  fixed_asset_bookings: APPEND_ONLY,
  accruals: ['DELETE', 'INSERT', 'SELECT'],
  // Loans; a schedule never changes, a new one takes over from its date (Belgium, BE94).
  loans: ['DELETE', 'INSERT', 'SELECT'],
  loan_schedules: APPEND_ONLY,
  loan_instalments: APPEND_ONLY,
  loan_payments: APPEND_ONLY,
  loan_bookings: APPEND_ONLY,
  filed_accounts: ['DELETE', 'INSERT', 'SELECT'],
  // What the user fills in per year for a filing (Belgium, BE34).
  year_inputs: ['INSERT', 'SELECT', 'UPDATE'],
  // The cars of a company and the car a cost belongs to (Belgium, BE35).
  cars: ['INSERT', 'SELECT', 'UPDATE'],
  car_costs: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  // Accounts in a foreign currency; a movement never changes (Belgium, BE39).
  currency_accounts: ['INSERT', 'SELECT'],
  currency_movements: ['INSERT', 'SELECT'],
  // Payouts of Stripe and receipts of Pleo; a deleted draft takes its row along (Belgium, BE40, BE41).
  stripe_payout_entries: ['INSERT', 'SELECT'],
  pleo_receipts: ['INSERT', 'SELECT'],
  // A sample of purchase documents that was read again; each result comes in later (Belgium, BE43).
  document_reviews: ['INSERT', 'SELECT'],
  document_review_items: ['INSERT', 'SELECT', 'UPDATE'],
  // Versions of a tax advice never change (Belgium, BE44).
  tax_advices: ['INSERT', 'SELECT'],
  // Personal data for the slips 281.50; it must be possible to delete it (Belgium, BE37).
  fee_beneficiaries: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  // An import of past sales invoices never changes (Belgium, BE55).
  sales_invoice_imports: APPEND_ONLY,
  // For both countries
  year_check_explanations: ['DELETE', 'INSERT', 'SELECT'],
  // The AI that reads purchase documents, with its encrypted key (BE52)
  ai_settings: FULL,
  // The Peppol provider with its encrypted key, and what went out and came in; a trigger keeps what was sent as it was (Belgium, BE67)
  peppol_settings: FULL,
  peppol_deliveries: NO_DELETE,
  peppol_receipts: NO_DELETE,
  // The mail accounts with their encrypted tokens, and what they are used for (BE68)
  mail_accounts: FULL,
  mail_settings: FULL,
  // The mails that were collected; what came out of a mail stays as it was (BE72)
  mail_receipts: NO_DELETE,
  mail_receipt_documents: ['INSERT', 'SELECT'],
  // A receipt with a payment that is already booked: added or taken away, never changed (BE73)
  payment_documents: ['DELETE', 'INSERT', 'SELECT'],
  // Recurring invoices: stopped but never deleted, and a period that had its draft stays known (BE74)
  recurring_invoices: NO_DELETE,
  recurring_invoice_lines: ['DELETE', 'INSERT', 'SELECT'],
  recurring_invoice_periods: ['INSERT', 'SELECT'],
  // What VIES said, kept as proof (BE75)
  vat_id_checks: ['INSERT', 'SELECT'],
  // A suggested booking rule that was not wanted stays away (BE76)
  dismissed_rule_suggestions: ['INSERT', 'SELECT'],
  // Belgium: reminders for invoices, for both countries (BE78)
  reminder_settings: NO_DELETE,
  reminder_texts: FULL,
  // SEPA payment files: only withdrawn afterwards, which a trigger guards (BE92)
  payment_files: NO_DELETE,
  payment_file_payments: ['INSERT', 'SELECT'],
  payment_file_documents: ['INSERT', 'SELECT'],
  // Budgets: a plan that only changes (BE97)
  budget_months: NO_DELETE,
  // What the user expects on the bank account (BE98)
  expected_payments: FULL,
  // Phase 12: written by the functions of 0018_access.sql, which check who asks
  invitations: READ_ONLY,
  // Phase 14: the division of the result is fixed with its year closing
  partners: NO_DELETE,
  profit_distributions: APPEND_ONLY,
  // Phase 16: switched by scripts/read-only.ts under the owner role
  read_only_administrations: READ_ONLY,
  // Phase 16: written by app.delete_administration under the owner role; RLS shows the app no row of it
  deleted_administrations: READ_ONLY,
  // Phase 16: written by the functions of 0025_management.sql, for the role of the management link
  management_commands: READ_ONLY,
  // Phase 22: a mail gets its result once after it was stored; a trigger refuses every other change
  invoice_emails: NO_DELETE,
  invoice_email_texts: FULL,
  // Phase 27: written by the triggers of 0039_record_changes.sql (src/db/record-history.ts)
  record_changes: READ_ONLY,
  // Phase 27: a link is made or taken away, never changed; a trigger keeps it once something was booked with it
  entry_documents: ['DELETE', 'INSERT', 'SELECT'],
};

/** Tables that may never get UPDATE or DELETE for the app role, whatever the spec above says. */
export const APPEND_ONLY_TABLES = ['journal_entries', 'journal_lines', 'audit_log', 'period_locks', 'documents', 'fiscal_year_closings', 'ledger_imports', 'profit_distributions'] as const;
