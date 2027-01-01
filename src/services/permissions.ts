/**
 * Who may do what (PLAN.md fase 12, B80). Every action that `mutate` knows has a line here with the lowest role
 * that may do it; an action without a line is refused. Also used in the browser, to leave out buttons, so this
 * file imports nothing from the server.
 */

import { BELGIAN_PERMISSIONS } from './belgium/permissions';

/** From few rights to many: every role may do what the one before it may. */
export const ROLES = ['viewer', 'preparer', 'bookkeeper', 'owner'] as const;
export type MembershipRole = (typeof ROLES)[number];

/** The roles an invitation can give; an owner makes somebody co-owner by changing the role afterwards. */
export const INVITABLE_ROLES = ['bookkeeper', 'preparer', 'viewer'] as const;
export const DEFAULT_INVITED_ROLE = 'bookkeeper';

export const PERMISSIONS = {
  // Look at everything, reports and exports
  'export.request': 'viewer',
  // Keeps the PDF of a final invoice the first time somebody opens it
  'sales_invoice.store_pdf': 'viewer',

  // Contacts, products, drafts, uploading receipts and bank files
  'contact.create': 'preparer',
  'contact.update': 'preparer',
  'contact.check_vat_id': 'preparer',
  'product.create': 'preparer',
  'product.update': 'preparer',
  'sales_invoice.create_draft': 'preparer',
  'sales_invoice.update_draft': 'preparer',
  'sales_invoice.delete_draft': 'preparer',
  'sales_invoice.create_credit_note_draft': 'preparer',
  'manual_entry.create_draft': 'preparer',
  'manual_entry.update_draft': 'preparer',
  'manual_entry.delete_draft': 'preparer',
  'result_appropriation.create_draft': 'preparer',
  'purchase_document.request_upload': 'preparer',
  'purchase_document.upload': 'preparer',
  'purchase_document.extract': 'preparer',
  'purchase_document.update': 'preparer',
  'purchase_document.delete': 'preparer',
  'bank_file.import': 'preparer',
  // Taking purchase invoices out of the mailbox (BE72)
  'purchase_mail.collect': 'preparer',
  // A receipt with a payment that is already booked; books nothing (BE73)
  'payment_document.attach': 'preparer',
  'payment_document.detach': 'preparer',
  // Recurring invoices only make drafts (BE74)
  'recurring_invoice.save': 'preparer',
  'recurring_invoice.prepare': 'preparer',
  // A plan, never a booking (BE97)
  'budget.save': 'preparer',
  // For the cash forecast, never a booking (BE98)
  'expected_payment.save': 'preparer',
  'expected_payment.delete': 'preparer',
  // "Nothing happened after the last file": says something about the files, books nothing (B219)
  'bank_account.confirm_through': 'preparer',

  // Booking and reversing receipts and bank transactions, booking rules
  'purchase_document.book': 'bookkeeper',
  'purchase_document.private_payment': 'bookkeeper',
  'purchase_document.reverse_private_payment': 'bookkeeper',
  'purchase_document.reverse': 'bookkeeper',
  'bank_transaction.book': 'bookkeeper',
  'bank_transaction.reverse': 'bookkeeper',
  'bank_transaction.mark_duplicate': 'bookkeeper',
  'bank_transaction.unmark_duplicate': 'bookkeeper',
  'bank_transaction.confirm_proposals': 'bookkeeper',
  // Evidence with a manual entry or a bank transaction, booked or not (B238)
  'entry_document.attach': 'bookkeeper',
  'entry_document.remove': 'bookkeeper',
  // A file for the bank, only from the app; books nothing (BE92)
  'payment_file.create': 'bookkeeper',
  'payment_file.withdraw': 'bookkeeper',
  'booking_rule.create': 'bookkeeper',
  'booking_rule.update': 'bookkeeper',
  'booking_rule.delete': 'bookkeeper',
  'booking_rule.dismiss_suggestion': 'bookkeeper',
  // Final invoices and manual entries
  'sales_invoice.finalize': 'bookkeeper',
  // Only from the app: SPEC.md point 12
  'sales_invoice.mail': 'bookkeeper',
  'manual_entry.post': 'bookkeeper',
  'manual_entry.reverse': 'bookkeeper',
  'journal_entry.post': 'bookkeeper',
  'journal_entry.reverse': 'bookkeeper',
  // Closing, and starting with an auditfile or an opening balance
  'vat_quarter.close': 'bookkeeper',
  'vat_supplement.close': 'bookkeeper',
  'vat_return.set_filed_on': 'bookkeeper',
  'fiscal_year.close': 'bookkeeper',
  'ledger_file.upload': 'bookkeeper',
  'ledger_import.confirm': 'bookkeeper',
  'opening_balance.confirm': 'bookkeeper',
  // The ledger, with the bank accounts that belong to it (B125), and VAT codes
  'ledger_account.create': 'bookkeeper',
  'ledger_account.update': 'bookkeeper',
  'ledger_account.delete': 'bookkeeper',
  'vat_code.create': 'bookkeeper',
  'vat_code.update': 'bookkeeper',
  'bank_account.create': 'bookkeeper',
  'bank_account.update': 'bookkeeper',

  // Explaining a point of the yearly check
  'year_check.explain': 'bookkeeper',
  'year_check.withdraw': 'bookkeeper',
  // The same for the check before a VAT return (BE77)
  'vat_check.explain': 'bookkeeper',
  'vat_check.withdraw': 'bookkeeper',

  // Company details, IBAN, logo, numbers, onboarding
  'administration.update': 'owner',
  'administration.upload_logo': 'owner',
  'administration.remove_logo': 'owner',
  'administration.invoice_numbering': 'owner',
  'administration.record_numbering': 'owner',
  'administration.number_existing': 'owner',
  'administration.onboard': 'owner',
  'administration.mail_texts': 'owner',
  // The partners of a vof or maatschap and their percentages; dividing a result is part of fiscal_year.close
  'partner.update': 'owner',
  // The AI that reads purchase documents, and its key (BE52)
  'ai_settings.save': 'owner',
  'ai_settings.remove': 'owner',
  // The mail accounts for sending invoices and collecting purchase invoices (BE68)
  'mail_account.connect': 'owner',
  'mail_account.disconnect': 'owner',
  'mail_settings.save': 'owner',
  // Who has access
  'member.invite': 'owner',
  'member.revoke_invitation': 'owner',
  'member.change_role': 'owner',
  'member.remove': 'owner',

  // Belgium (BE45)
  ...BELGIAN_PERMISSIONS,
} as const satisfies Record<string, MembershipRole>;

export type Action = keyof typeof PERMISSIONS;

export function can(role: MembershipRole, action: Action): boolean {
  const lowest: MembershipRole | undefined = Object.hasOwn(PERMISSIONS, action) ? PERMISSIONS[action] : undefined;
  const have = ROLES.indexOf(role);
  return lowest !== undefined && have >= 0 && have >= ROLES.indexOf(lowest);
}

/** What still can be done in an administration that is read-only (SPEC.md point 14): taking data out and access away. */
export const READ_ONLY_ACTIONS: readonly Action[] = ['export.request', 'sales_invoice.store_pdf', 'member.revoke_invitation', 'member.remove'];

/** `can`, but also with the state of the administration. For the screens; run.ts asks both by itself. */
export function canNow(access: { role: MembershipRole; readOnly: boolean }, action: Action): boolean {
  return can(access.role, action) && (!access.readOnly || READ_ONLY_ACTIONS.includes(action));
}

export const READ_ONLY_REFUSAL = 'Deze administratie staat op alleen-lezen. Bekijken, exporteren en downloaden kan nog, wijzigen niet.';

export const ROLE_NAMES: Record<MembershipRole, string> = { owner: 'Eigenaar', bookkeeper: 'Volledig', preparer: 'Klaarzetten', viewer: 'Alleen lezen' };

export const ROLE_DESCRIPTIONS: Record<MembershipRole, string> = {
  owner: 'Alles, ook de bedrijfsgegevens en de toegang van anderen.',
  bookkeeper: 'Alles in de boekhouding, ook definitief maken en afsluiten. Niet de bedrijfsgegevens en de toegang van anderen.',
  preparer: 'Concepten maken, en bonnen en bankbestanden uploaden. Niets boeken of definitief maken.',
  viewer: 'Alles bekijken en exporteren, niets wijzigen.',
};

/** What to tell somebody whose role is too low. */
export function refusal(action: Action): string {
  const lowest: MembershipRole | undefined = Object.hasOwn(PERMISSIONS, action) ? PERMISSIONS[action] : undefined;
  if (lowest === undefined) return 'Deze actie is niet toegestaan.';
  if (lowest === 'owner') return 'Alleen een eigenaar mag dit wijzigen.';
  return `Hiervoor heb je de rol ${ROLE_NAMES[lowest]} of hoger nodig. Een eigenaar kan je rol wijzigen.`;
}
