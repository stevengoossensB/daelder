/**
 * Every MCP tool with its phase and access (PLAN.md 8). The MCP tests compare tools/list with this
 * manifest exactly and check it against the table in PLAN.md 8. A new tool gets its line here in the
 * same change that registers it. Write tools need the `write` scope and an idempotency key.
 */
export type ToolAccess = 'read' | 'write';

export const TOOL_MANIFEST = {
  // Phase 2
  get_administration: { phase: 2, access: 'read' },
  list_ledger_accounts: { phase: 2, access: 'read' },
  list_vat_codes: { phase: 2, access: 'read' },
  // Phase 3
  list_contacts: { phase: 3, access: 'read' },
  get_contact: { phase: 3, access: 'read' },
  list_products: { phase: 3, access: 'read' },
  list_sales_invoices: { phase: 3, access: 'read' },
  get_sales_invoice: { phase: 3, access: 'read' },
  get_document: { phase: 3, access: 'read' },
  create_contact: { phase: 3, access: 'write' },
  update_contact: { phase: 3, access: 'write' },
  create_product: { phase: 3, access: 'write' },
  update_product: { phase: 3, access: 'write' },
  create_sales_invoice_draft: { phase: 3, access: 'write' },
  update_sales_invoice_draft: { phase: 3, access: 'write' },
  create_credit_note_draft: { phase: 3, access: 'write' },
  // Phase 4
  list_purchase_documents: { phase: 4, access: 'read' },
  get_purchase_document: { phase: 4, access: 'read' },
  request_document_upload: { phase: 4, access: 'write' },
  upload_purchase_document: { phase: 4, access: 'write' },
  update_purchase_document_draft: { phase: 4, access: 'write' },
  book_purchase_document: { phase: 4, access: 'write' },
  register_private_payment: { phase: 4, access: 'write' },
  reverse_purchase_document: { phase: 4, access: 'write' },
  // Phase 5
  list_bank_accounts: { phase: 5, access: 'read' },
  list_bank_transactions: { phase: 5, access: 'read' },
  get_bank_transaction: { phase: 5, access: 'read' },
  list_booking_rules: { phase: 5, access: 'read' },
  import_bank_file: { phase: 5, access: 'write' },
  book_bank_transaction: { phase: 5, access: 'write' },
  reverse_bank_booking: { phase: 5, access: 'write' },
  create_booking_rule: { phase: 5, access: 'write' },
  update_booking_rule: { phase: 5, access: 'write' },
  confirm_booking_proposals: { phase: 5, access: 'write' },
  // Phase 6
  get_vat_report: { phase: 6, access: 'read' },
  get_profit_and_loss: { phase: 6, access: 'read' },
  get_balance_sheet: { phase: 6, access: 'read' },
  list_open_items: { phase: 6, access: 'read' },
  get_ledger_account_statement: { phase: 6, access: 'read' },
  list_journal_entries: { phase: 6, access: 'read' },
  get_dashboard: { phase: 6, access: 'read' },
  get_period_status: { phase: 6, access: 'read' },
  get_trial_balance: { phase: 6, access: 'read' },
  list_manual_entries: { phase: 6, access: 'read' },
  get_manual_entry: { phase: 6, access: 'read' },
  get_vat_quarter: { phase: 6, access: 'read' },
  create_manual_entry_draft: { phase: 6, access: 'write' },
  update_manual_entry_draft: { phase: 6, access: 'write' },
  request_export: { phase: 6, access: 'write' },
  // Phase 11, and the fixes before 0.4.0
  create_result_appropriation_draft: { phase: 11, access: 'write' },
  reverse_private_payment: { phase: 11, access: 'write' },
  // Phase 12
  list_audit_log: { phase: 12, access: 'read' },
  // Phase 14
  list_partners: { phase: 14, access: 'read' },
  get_partner_capital: { phase: 14, access: 'read' },
  // For both countries, after the comparison with Komptine: also outside the numbered phases
  get_year_check: { phase: 0, access: 'read' },
  list_purchase_mails: { phase: 0, access: 'read' },
  collect_purchase_mails: { phase: 0, access: 'write' },
  list_payments_without_document: { phase: 0, access: 'read' },
  attach_payment_document: { phase: 0, access: 'write' },
  // Belgium as a second country: outside the numbered phases, 0 in the table of PLAN.md 8
  get_belgian_vat_report: { phase: 0, access: 'read' },
  get_belgian_vat_period: { phase: 0, access: 'read' },
  get_intra_listing: { phase: 0, access: 'read' },
  get_client_listing: { phase: 0, access: 'read' },
  get_sales_e_invoice: { phase: 0, access: 'read' },
  list_peppol_documents: { phase: 0, access: 'read' },
  fetch_peppol_documents: { phase: 0, access: 'write' },
  create_vat_correction_draft: { phase: 0, access: 'write' },
  list_fixed_assets: { phase: 0, access: 'read' },
  create_fixed_asset: { phase: 0, access: 'write' },
  create_depreciation_draft: { phase: 0, access: 'write' },
  create_asset_disposal_draft: { phase: 0, access: 'write' },
  list_accruals: { phase: 0, access: 'read' },
  list_filed_accounts: { phase: 0, access: 'read' },
  create_opening_balance_draft: { phase: 0, access: 'write' },
  get_annual_accounts: { phase: 0, access: 'read' },
  set_annual_accounts_details: { phase: 0, access: 'write' },
  list_cars: { phase: 0, access: 'read' },
  get_corporate_tax: { phase: 0, access: 'read' },
  set_corporate_tax_details: { phase: 0, access: 'write' },
  list_fee_slips: { phase: 0, access: 'read' },
  confirm_fee_slip: { phase: 0, access: 'write' },
  set_fee_beneficiary: { phase: 0, access: 'write' },
  set_fee_accounts: { phase: 0, access: 'write' },
  get_payroll: { phase: 0, access: 'read' },
  create_payroll_draft: { phase: 0, access: 'write' },
  set_no_wages: { phase: 0, access: 'write' },
  explain_payroll_difference: { phase: 0, access: 'write' },
  list_currency_accounts: { phase: 0, access: 'read' },
  create_currency_account: { phase: 0, access: 'write' },
  create_currency_movement_draft: { phase: 0, access: 'write' },
  set_currency_statement: { phase: 0, access: 'write' },
  create_currency_valuation_draft: { phase: 0, access: 'write' },
  get_payment_services: { phase: 0, access: 'read' },
  create_stripe_payout_drafts: { phase: 0, access: 'write' },
  attach_pleo_receipts: { phase: 0, access: 'write' },
  preview_past_sales_invoices: { phase: 0, access: 'read' },
  store_past_sales_invoices: { phase: 0, access: 'write' },
  list_document_reviews: { phase: 0, access: 'read' },
  start_document_review: { phase: 0, access: 'write' },
  get_tax_advice: { phase: 0, access: 'read' },
  save_tax_advice: { phase: 0, access: 'write' },
  save_car: { phase: 0, access: 'write' },
  assign_car_costs: { phase: 0, access: 'write' },
  set_car_benefit: { phase: 0, access: 'write' },
  create_accrual_draft: { phase: 0, access: 'write' },
} as const satisfies Record<string, { phase: number; access: ToolAccess }>;

export type ToolName = keyof typeof TOOL_MANIFEST;

export const WRITE_TOOLS: ReadonlySet<string> = new Set(
  Object.entries(TOOL_MANIFEST)
    .filter(([, t]) => t.access === 'write')
    .map(([name]) => name),
);
