import { belgianCustomerRefusal } from './belgium/customer';
import { type CorrectionGrid } from './belgium/vat-correction';
import { type BookkeepingCountry } from './countries';
import { type JournalLineDraft, validateJournalLines } from './journal';
import { type Cents } from './money';
import { normalizeVatId } from './reports';
import { type PartyForInvoice, customerRefusal } from './sales-invoice';
import { type VatCodeDef, needsCustomerVatId } from './vat';

/**
 * Memoriaal (manual entry) lines (PLAN.md 5.4, B31). The user picks an account, an amount and
 * optionally a VAT code and a document; rubric and component follow from the code and the account,
 * so a manual entry keeps the same invariants as every other posting:
 * - the VAT accounts hold exactly the VAT of the rubrics (what the VAT closing relies on), apart from a
 *   VAT transfer between the VAT accounts and Btw-afdracht (B38);
 * - debtors and creditors lines refer to the invoice or document they belong to (open items);
 * - a sale that needs the customer's VAT id names the customer, and the line keeps that VAT id for the ICP return.
 */

export interface ManualAccount {
  id: string;
  type: string;
  systemRole: string | null;
}

export interface ManualLineSpec {
  account: ManualAccount;
  amountCents: Cents;
  description?: string | null;
  vatCode?: VatCodeDef | null;
  /** Belgium: a VAT correction in this grid instead of a VAT code (BE28). */
  vatGrid?: CorrectionGrid | null;
  salesInvoiceId?: string | null;
  purchaseDocumentId?: string | null;
  /** The person who is owed the amount, on the account for advances (B147), or the customer of a VAT code that needs their VAT id. */
  contactId?: string | null;
  /** The contact of `contactId` as it is now; only read for a customer. */
  customer?: Pick<PartyForInvoice, 'name' | 'countryCode' | 'vatId'> | null;
}

export interface ManualJournalLine extends JournalLineDraft {
  contactId?: string;
  /** Only on a line with a VAT code that needs it. */
  customerVatId?: string;
  salesInvoiceId: string | null;
  purchaseDocumentId: string | null;
}

export type ManualEntryErrorCode =
  | 'invalid_entry'
  | 'vat_account_needs_vat_code'
  | 'vat_code_not_for_account'
  | 'sales_code_needs_revenue_account'
  | 'purchase_code_needs_cost_account'
  | 'debtors_needs_sales_invoice'
  | 'creditors_needs_purchase_document'
  | 'reference_on_wrong_account'
  | 'correction_on_wrong_account'
  | 'correction_on_wrong_side'
  | 'correction_with_vat_code'
  | 'contact_on_wrong_account'
  | 'customer_missing'
  | 'customer_vat_id';

/** For `customer_missing` and `customer_vat_id` the message is the Dutch text for the user. */
export class ManualEntryError extends Error {
  constructor(
    public readonly code: ManualEntryErrorCode,
    public readonly line: number | null,
    message: string,
  ) {
    super(message);
  }
}

const VAT_ACCOUNT_ROLES = new Set(['vat_payable', 'vat_receivable']);
const TRANSFER_ROLES = new Set(['vat_payable', 'vat_receivable', 'vat_settlement']);

/**
 * A VAT transfer (B38): every line is on Te betalen btw, Te vorderen btw or Btw-afdracht without VAT
 * (no code, no rubric), and at least one is on a VAT account. It only moves balances between those
 * accounts (for example balances carried over from an earlier package, O12) and has no effect on a
 * VAT return; the VAT closing leaves it out (app.is_vat_transfer in 0008 is the same rule).
 */
export function isVatTransfer(lines: readonly { systemRole: string | null; hasVat: boolean }[]): boolean {
  return lines.some((l) => l.systemRole !== null && VAT_ACCOUNT_ROLES.has(l.systemRole)) && lines.every((l) => !l.hasVat && l.systemRole !== null && TRANSFER_ROLES.has(l.systemRole));
}

/** Builds the journal lines of a memoriaal; throws ManualEntryError on the first invalid line. */
export function buildManualEntryLines(specs: readonly ManualLineSpec[], country: BookkeepingCountry = 'NL'): ManualJournalLine[] {
  const transfer = isVatTransfer(specs.map((s) => ({ systemRole: s.account.systemRole, hasVat: !!s.vatCode || !!s.vatGrid })));
  const lines = specs.map((s, i): ManualJournalLine => {
    const role = s.account.systemRole;
    const fail = (code: ManualEntryErrorCode, message: string) => new ManualEntryError(code, i, message);
    const salesInvoiceId = s.salesInvoiceId ?? null;
    const purchaseDocumentId = s.purchaseDocumentId ?? null;
    if (role === 'debtors') {
      if (purchaseDocumentId) throw fail('reference_on_wrong_account', 'A purchase document belongs on a creditors line');
      if (!salesInvoiceId) throw fail('debtors_needs_sales_invoice', 'A debtors line refers to a sales invoice');
    } else if (role === 'creditors') {
      if (salesInvoiceId) throw fail('reference_on_wrong_account', 'A sales invoice belongs on a debtors line');
      if (!purchaseDocumentId) throw fail('creditors_needs_purchase_document', 'A creditors line refers to a purchase document');
    } else if (salesInvoiceId || purchaseDocumentId) {
      throw fail('reference_on_wrong_account', 'Only debtors and creditors lines refer to a document');
    }

    const contactId = s.contactId ?? null;
    const code = s.vatCode ?? null;
    const ofCustomer = code !== null && needsCustomerVatId(code);
    if (contactId && !ofCustomer && role !== 'advances_payable') throw fail('contact_on_wrong_account', 'Only a line on the account for advances or with a code that needs a customer names a contact');
    let vatRubric: JournalLineDraft['vatRubric'] = null;
    let vatComponent: JournalLineDraft['vatComponent'] = null;
    if (s.vatGrid) {
      if (code) throw fail('correction_with_vat_code', 'A VAT correction has no VAT code');
      if (role !== (s.vatGrid === '61' ? 'vat_payable' : 'vat_receivable')) throw fail('correction_on_wrong_account', `A correction in grid ${s.vatGrid} is not on this account`);
      if (s.vatGrid === '61' ? s.amountCents > 0 : s.amountCents < 0) throw fail('correction_on_wrong_side', `Grid ${s.vatGrid} would be negative`);
      vatRubric = s.vatGrid;
      vatComponent = 'vat';
    } else if (transfer) {
      // Rubric-less on purpose: a transfer between the VAT accounts is no VAT posting.
    } else if (role === 'vat_payable' || role === 'vat_receivable') {
      if (!code) throw fail('vat_account_needs_vat_code', 'A line on a VAT account needs a VAT code');
      vatRubric = role === 'vat_payable' ? code.vatRubric : code.deductionRubric;
      if (!vatRubric) throw fail('vat_code_not_for_account', `VAT code ${code.code} has no rubric for this VAT account`);
      vatComponent = 'vat';
    } else if (code) {
      if (role === 'debtors' || role === 'creditors') throw fail('vat_code_not_for_account', 'Debtors and creditors lines carry no VAT code');
      if (code.direction === 'sales' && s.account.type !== 'revenue') throw fail('sales_code_needs_revenue_account', `Sales code ${code.code} belongs on a revenue account`);
      if (code.direction === 'purchase' && s.account.type !== 'expense' && s.account.type !== 'asset') {
        throw fail('purchase_code_needs_cost_account', `Purchase code ${code.code} belongs on an expense or asset account`);
      }
      vatRubric = code.baseRubric;
      vatComponent = vatRubric ? 'base' : null;
    }
    let customerVatId: string | null = null;
    if (ofCustomer) {
      if (!contactId || !s.customer) throw fail('customer_missing', `Btw-code ${code.code} vraagt het ${country === 'BE' ? 'btw-nummer' : 'btw-id'} van de klant. Kies bij deze regel de klant.`);
      const refusal = country === 'BE' ? belgianCustomerRefusal(code, s.customer) : customerRefusal(code, s.customer);
      if (refusal) throw fail('customer_vat_id', refusal);
      customerVatId = normalizeVatId(s.customer.vatId);
    }
    return {
      accountId: s.account.id,
      amountCents: s.amountCents,
      description: s.description ?? null,
      vatCode: code?.code ?? null,
      vatRubric,
      vatComponent,
      ...(contactId ? { contactId } : {}),
      ...(customerVatId ? { customerVatId } : {}),
      salesInvoiceId,
      purchaseDocumentId,
    };
  });
  const errors = validateJournalLines(lines);
  if (errors.length > 0) throw new ManualEntryError('invalid_entry', null, `Invalid manual entry: ${errors.map((e) => e.code).join(', ')}`);
  return lines;
}
