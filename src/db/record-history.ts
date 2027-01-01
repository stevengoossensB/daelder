/**
 * Which tables of schema public hold master data, of which the database keeps every earlier value in record_changes
 * (B237, 0039_record_changes.sql). Every table is here: the catalog test compares this file exactly with the triggers in
 * the database, so a new table gets its line in the same change as its migration.
 *
 * No secret may get in: what is recorded can be read by every role, and goes along in the export. None of these tables
 * has one; a column that would be one is not to be recorded with its value.
 *
 * For a later migration: all pending migrations run in one transaction, and a change of master data leaves a deferred
 * trigger event on record_changes until commit. A migration that changes master data and then alters record_changes or
 * audit_log in the same run is refused by Postgres ("pending trigger events") unless it runs
 * `SET CONSTRAINTS ALL IMMEDIATE` in between.
 */
export type RecordHistory =
  | {
      /** The columns that name a row. */
      key: readonly string[];
      /** Counters, progress and the moments of the row itself: not something somebody set. Deleted rows are kept whole. */
      leftOut: readonly string[];
    }
  /** Why this table has no history. */
  | { none: string };

const OF_ROW = { key: ['id'], leftOut: ['created_at'] };

export const RECORD_HISTORY: Record<string, RecordHistory> = {
  // onboarded_at: when the first setup was done.
  administrations: { key: ['id'], leftOut: ['created_at', 'onboarded_at'] },
  memberships: { key: ['user_id'], leftOut: ['created_at'] },
  ledger_accounts: OF_ROW,
  vat_codes: OF_ROW,
  partners: OF_ROW,
  contacts: OF_ROW,
  contact_ibans: OF_ROW,
  products: OF_ROW,
  // confirmed_through: up to which day the bank is up to date.
  bank_accounts: { key: ['id'], leftOut: ['created_at', 'confirmed_through'] },
  booking_rules: { key: ['id'], leftOut: ['created_at', 'updated_at'] },
  invoice_email_texts: { key: ['kind', 'language'], leftOut: ['updated_at'] },

  number_sequences: { none: 'Counters; the numbers themselves are on the records.' },
  journal_entries: { none: 'Bookings never change.' },
  journal_lines: { none: 'Bookings never change.' },
  period_locks: { none: 'Never changes, except for one release with its moment and user.' },
  audit_log: { none: 'Is a log itself and never changes.' },
  record_changes: { none: 'Is the history itself and never changes.' },
  idempotency_keys: { none: 'Technical: answers to repeated calls, never changed.' },
  documents: { none: 'Files never change.' },
  sales_invoices: { none: 'Transactions: a draft is work in progress, a final invoice never changes.' },
  sales_invoice_lines: { none: 'Transactions: fixed with their invoice.' },
  extractions: { none: 'What was read from a document, written once with its result.' },
  purchase_documents: { none: 'Transactions: a draft is work in progress, a booked one never changes.' },
  purchase_document_lines: { none: 'Transactions: fixed with their document.' },
  bank_imports: { none: 'What was in a bank file, never changed.' },
  bank_transactions: { none: 'Data of the bank, never changed; only its booking and duplicate mark are, both in the audit log.' },
  vat_returns: { none: 'Closed periods; the filing date is set once.' },
  vat_corrections: { none: 'Fixed with their booking; where one is declared is set once, by closing.' },
  fiscal_year_closings: { none: 'Closed periods never change, except for one reopening with its reason.' },
  profit_distributions: { none: 'Fixed with the closing of the year.' },
  manual_entries: { none: 'Transactions: a draft is work in progress, a posted one never changes.' },
  ledger_imports: { none: 'What was imported, never changed.' },
  entry_documents: { none: 'Evidence with a booking: made or taken away, both in the audit log.' },
  invitations: { none: 'A step towards access, used or revoked once; who has access is in memberships.' },
  read_only_administrations: { none: 'Switched by whoever runs the server, with a line in the audit log each time.' },
  deleted_administrations: { none: 'What is left of an administration that is gone.' },
  management_commands: { none: 'What the management link carried out, written once.' },
  invoice_emails: { none: 'What was mailed, written once with its result.' },

  // Belgium and the tables that only this series has (src/db/migrations-belgium, docs/beslissingen-belgie.md BE116)
  cars: OF_ROW,
  reminder_settings: { key: ['id'], leftOut: ['updated_at', 'updated_by_user_id'] },
  reminder_texts: { key: ['kind', 'language'], leftOut: ['updated_at'] },
  // Secrets: an encrypted key or token may not get in.
  ai_settings: { none: 'Holds the encrypted key of the AI; each change is in the audit log.' },
  peppol_settings: { none: 'Holds the encrypted key of the Peppol provider; each change is in the audit log.' },
  mail_accounts: { none: 'Holds the encrypted tokens of a mail account; each change is in the audit log.' },
  mail_settings: { none: 'Which mail account does what; each change is in the audit log.' },
  // Every role can read the history, and deleting this data has to be possible.
  fee_beneficiaries: { none: 'Personal data, such as a national number, that has to be gone once it is deleted.' },
  fixed_assets: { none: 'Never changed, only deleted as long as nothing was booked.' },
  fixed_asset_bookings: { none: 'Fixed with their booking.' },
  accruals: { none: 'Fixed with their bookings.' },
  loans: { none: 'Never changed, only deleted as long as nothing was booked.' },
  loan_schedules: { none: 'Never change; a new one takes over from its date.' },
  loan_instalments: { none: 'Fixed with their schedule.' },
  loan_payments: { none: 'Fixed with their booking.' },
  loan_bookings: { none: 'Fixed with their booking.' },
  year_check_explanations: { none: 'Why a finding is right, never changed; made or taken away, both in the audit log.' },
  filed_accounts: { none: 'What was read from filed annual accounts, never changed.' },
  year_inputs: { none: 'Figures for one filing, work in progress until the year is closed.' },
  car_costs: { none: 'The car a booked cost belongs to, chosen with the figures of a year.' },
  currency_accounts: { none: 'Never changed.' },
  currency_movements: { none: 'Fixed with their booking.' },
  stripe_payout_entries: { none: 'What was in a payout, never changed.' },
  pleo_receipts: { none: 'What was in a file of Pleo, never changed.' },
  document_reviews: { none: 'A sample that was read again, never changed.' },
  document_review_items: { none: 'What was read again, written once with its result.' },
  tax_advices: { none: 'Versions of an advice, never changed.' },
  sales_invoice_imports: { none: 'What was imported, never changed.' },
  peppol_deliveries: { none: 'What was sent, written once with its result.' },
  peppol_receipts: { none: 'What came in, written once with its result.' },
  mail_receipts: { none: 'The mails that were collected, written once with their result.' },
  mail_receipt_documents: { none: 'What came out of a mail, never changed.' },
  payment_documents: { none: 'Evidence with a payment: made or taken away, both in the audit log.' },
  recurring_invoices: { none: 'A schedule that moves on by itself; each change is in the audit log.' },
  recurring_invoice_lines: { none: 'Lines of a recurring invoice, replaced with it.' },
  recurring_invoice_periods: { none: 'Which period had its draft, never changed.' },
  vat_id_checks: { none: 'What VIES said, never changed.' },
  dismissed_rule_suggestions: { none: 'A suggestion that was not wanted, never changed.' },
  payment_files: { none: 'What went to the bank, never changed; only withdrawn once.' },
  payment_file_payments: { none: 'Fixed with their payment file.' },
  payment_file_documents: { none: 'Fixed with their payment file.' },
  budget_months: { none: 'A plan, which changes nothing in the books.' },
  expected_payments: { none: 'An expectation, which changes nothing in the books.' },
};
