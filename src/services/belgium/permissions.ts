/**
 * Who may do what in the Belgian part (docs/beslissingen-belgie.md BE45), with the same meaning as in
 * ../permissions.ts, which adds these lines to its own. Used in the browser too: no imports from the server.
 */
export const BELGIAN_PERMISSIONS = {
  // Drafts, uploading reports and receipts, reading documents again, writing down advice
  'accrual.create_draft': 'preparer',
  'accrual.delete_draft': 'preparer',
  'currency.movement': 'preparer',
  'currency.valuation': 'preparer',
  'document_review.start': 'preparer',
  'document_review.result': 'preparer',
  'purchase_batch.read': 'preparer',
  'fixed_asset.create_depreciation_draft': 'preparer',
  'fixed_asset.create_disposal_draft': 'preparer',
  'current_account.interest_draft': 'preparer',
  'dividend.create_draft': 'preparer',
  'dividend.create_grant_draft': 'preparer',
  'dividend.save_documents': 'preparer',
  'loan.year_end': 'preparer',
  'payroll.save': 'preparer',
  'pleo_receipt.attach': 'preparer',
  'stripe_payout.create_drafts': 'preparer',
  'tax_advice.save': 'preparer',
  'vat_correction.create_draft': 'preparer',
  // Fetching what suppliers sent through Peppol; it becomes drafts
  'peppol.receive': 'preparer',

  // Booking, closing a VAT period
  'accrual.post': 'bookkeeper',
  'accrual.reverse': 'bookkeeper',
  'vat_period.close': 'bookkeeper',
  // Past financial years from Expert/M
  'expertm.upload': 'bookkeeper',
  'expertm.import': 'bookkeeper',
  'expertm.list_paid': 'bookkeeper',
  // The registers and what is filled in for the filings of a year
  'annual_accounts.save': 'bookkeeper',
  'filing_contact.save': 'bookkeeper',
  'car.assign_costs': 'bookkeeper',
  'car.save': 'bookkeeper',
  'car.set_benefit': 'bookkeeper',
  'corporate_tax.save': 'bookkeeper',
  'currency.create_account': 'bookkeeper',
  'currency.statement': 'bookkeeper',
  'fee_slips.accounts': 'bookkeeper',
  'fee_slips.decide': 'bookkeeper',
  'fee_slips.identity': 'bookkeeper',
  'fee_slips.identity_delete': 'bookkeeper',
  'filed_accounts.delete': 'bookkeeper',
  'filed_accounts.import': 'bookkeeper',
  'fixed_asset.create': 'bookkeeper',
  'fixed_asset.delete': 'bookkeeper',
  'listed_states.add_country': 'bookkeeper',
  'listed_states.confirm': 'bookkeeper',
  'listed_states.remove_country': 'bookkeeper',
  'loan.create': 'bookkeeper',
  'loan.delete': 'bookkeeper',
  'loan.reschedule': 'bookkeeper',
  'payroll.explain': 'bookkeeper',
  'payroll.no_wages': 'bookkeeper',
  'sales_invoice.import': 'bookkeeper',
  // A final invoice to the customer
  'sales_invoice.send_peppol': 'bookkeeper',

  // Which part of the VAT on cars is deducted by default
  'administration.set_car_vat': 'owner',
  // The Peppol provider and its key
  'peppol_settings.save': 'owner',
  'peppol_settings.remove': 'owner',
} as const;

export type BelgianAction = keyof typeof BELGIAN_PERMISSIONS;
