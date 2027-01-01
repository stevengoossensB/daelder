import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type Action, type MembershipRole } from '../../src/services/permissions';

/**
 * The table of PLAN.md fase 12, read from the plan itself, with the actions that belong to each line. This is
 * the specification: src/services/permissions.ts must give the same answer for every action and role.
 */
const LINES: Record<string, Action[]> = {
  'Alles bekijken, rapporten, exporteren': ['export.request', 'sales_invoice.store_pdf'],
  'Contacten, producten, concepten, bonnen en bankbestanden uploaden': [
    'contact.create', 'contact.update', 'contact.check_vat_id', 'product.create', 'product.update',
    'sales_invoice.create_draft', 'sales_invoice.update_draft', 'sales_invoice.delete_draft', 'sales_invoice.create_credit_note_draft',
    'manual_entry.create_draft', 'manual_entry.update_draft', 'manual_entry.delete_draft', 'result_appropriation.create_draft',
    'purchase_document.request_upload', 'purchase_document.upload', 'purchase_document.extract', 'purchase_document.update', 'purchase_document.delete',
    'bank_file.import', 'bank_account.confirm_through', 'purchase_mail.collect', 'payment_document.attach', 'payment_document.detach', 'recurring_invoice.save', 'recurring_invoice.prepare', 'budget.save', 'expected_payment.save', 'expected_payment.delete',
  ],
  'Bonnen en banktransacties boeken en tegenboeken, boekingsregels': [
    'purchase_document.book', 'purchase_document.private_payment', 'purchase_document.reverse_private_payment', 'purchase_document.reverse',
    'bank_transaction.book', 'bank_transaction.reverse', 'bank_transaction.confirm_proposals', 'bank_transaction.mark_duplicate', 'bank_transaction.unmark_duplicate',
    'booking_rule.create', 'booking_rule.update', 'booking_rule.delete', 'booking_rule.dismiss_suggestion', 'payment_file.create', 'payment_file.withdraw',
    'entry_document.attach', 'entry_document.remove',
  ],
  'Facturen en memoriaal definitief maken, facturen mailen': ['sales_invoice.finalize', 'sales_invoice.mail', 'manual_entry.post', 'manual_entry.reverse', 'journal_entry.post', 'journal_entry.reverse'],
  'Kwartaal en jaar afsluiten, auditfile importeren, beginbalans boeken': ['vat_quarter.close', 'vat_supplement.close', 'vat_return.set_filed_on', 'fiscal_year.close', 'ledger_file.upload', 'ledger_import.confirm', 'opening_balance.confirm'],
  'Grootboekschema en btw-codes': ['ledger_account.create', 'ledger_account.update', 'ledger_account.delete', 'vat_code.create', 'vat_code.update', 'bank_account.create', 'bank_account.update'],
  'België: concepten, rapporten en bonnen uploaden, steekproef, advies (BE45)': [
    'accrual.create_draft', 'accrual.delete_draft', 'currency.movement', 'currency.valuation', 'document_review.start', 'document_review.result',
    'fixed_asset.create_depreciation_draft', 'fixed_asset.create_disposal_draft', 'current_account.interest_draft', 'loan.year_end', 'dividend.create_draft', 'dividend.create_grant_draft', 'dividend.save_documents', 'payroll.save', 'peppol.receive', 'pleo_receipt.attach', 'stripe_payout.create_drafts',
    'purchase_batch.read',
    'tax_advice.save', 'vat_correction.create_draft',
  ],
  'België: registers, gegevens voor aangiften, btw-periode afsluiten; jaarcontrole uitleggen in beide landen (BE45)': [
    'accrual.post', 'accrual.reverse', 'vat_period.close', 'annual_accounts.save', 'filing_contact.save', 'car.assign_costs', 'car.save', 'car.set_benefit', 'corporate_tax.save',
    'currency.create_account', 'currency.statement', 'expertm.import', 'expertm.list_paid', 'expertm.upload', 'fee_slips.accounts', 'fee_slips.decide', 'fee_slips.identity', 'fee_slips.identity_delete',
    'filed_accounts.delete', 'filed_accounts.import', 'fixed_asset.create', 'fixed_asset.delete', 'loan.create', 'loan.delete', 'loan.reschedule', 'payroll.explain', 'payroll.no_wages', 'sales_invoice.import', 'sales_invoice.send_peppol',
    'year_check.explain', 'year_check.withdraw', 'vat_check.explain', 'vat_check.withdraw',
    'listed_states.add_country', 'listed_states.confirm', 'listed_states.remove_country',
  ],
  'Bedrijfsgegevens, IBAN, logo, factuurnummering, mailteksten, onboarding': ['administration.mail_texts', 'administration.update', 'administration.upload_logo', 'administration.remove_logo', 'administration.invoice_numbering', 'administration.record_numbering', 'administration.number_existing', 'administration.onboard', 'partner.update', 'administration.set_car_vat'],
  'AI-instellingen en de sleutel van de AI-aanbieder (BE52)': ['ai_settings.save', 'ai_settings.remove'],
  'België: Peppol-koppeling en haar sleutel (BE67)': ['peppol_settings.save', 'peppol_settings.remove'],
  'E-mailinstellingen en de gekoppelde mailaccounts (BE68)': ['mail_account.connect', 'mail_account.disconnect', 'mail_settings.save'],
  'Mensen uitnodigen, rol wijzigen, toegang intrekken': ['member.invite', 'member.revoke_invitation', 'member.change_role', 'member.remove'],
};

const COLUMNS: MembershipRole[] = ['owner', 'bookkeeper', 'preparer', 'viewer'];

function planTable(): Map<string, Record<MembershipRole, boolean>> {
  const plan = readFileSync(path.resolve(import.meta.dirname, '../../PLAN.md'), 'utf8');
  const [, table = ''] = plan.split('| Wat | Eigenaar | Volledig | Klaarzetten | Alleen lezen |\n');
  const out = new Map<string, Record<MembershipRole, boolean>>();
  for (const line of table.split('\n').slice(1)) {
    if (!line.startsWith('|')) break;
    const [what = '', ...cells] = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length !== 4 || cells.some((c) => c !== 'ja' && c !== 'nee')) throw new Error(`Unexpected line in PLAN.md: ${line}`);
    out.set(what, Object.fromEntries(COLUMNS.map((role, i) => [role, cells[i] === 'ja'])) as Record<MembershipRole, boolean>);
  }
  return out;
}

/** For every action: which roles may do it according to the plan. */
export const PLANNED: Record<Action, Record<MembershipRole, boolean>> = (() => {
  const table = planTable();
  if (JSON.stringify([...table.keys()]) !== JSON.stringify(Object.keys(LINES))) throw new Error('The table of fase 12 in PLAN.md has other lines than this helper');
  return Object.fromEntries(Object.entries(LINES).flatMap(([what, actions]) => actions.map((a) => [a, table.get(what)!]))) as Record<Action, Record<MembershipRole, boolean>>;
})();
