export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
/** `equity` is the account the result goes to when a fiscal year is closed, whatever its name is for a legal form. */
export type SystemRole =
  | 'debtors'
  | 'creditors'
  | 'vat_receivable'
  | 'vat_payable'
  | 'vat_settlement'
  | 'equity'
  | 'private_deposits'
  | 'private_withdrawals'
  | 'transfers'
  | 'suspense'
  | 'payment_differences'
  | 'fx_differences'
  | 'vat_rounding'
  // Only for a bv (legal-form-profiles.ts).
  | 'other_reserves'
  | 'shareholder_current_account'
  | 'group_current_account'
  | 'corporate_tax_payable'
  | 'dividend_payable'
  | 'dividend_tax_payable'
  | 'corporate_income_tax'
  // Only for a stichting or vereniging.
  | 'advances_payable';

/**
 * Accounts that are a debt or a claim depending on their balance, like a current account. The balance sheet
 * shows them on the side of their balance (B118).
 */
export const EITHER_SIDE_ROLES: ReadonlySet<string> = new Set<SystemRole>(['shareholder_current_account', 'group_current_account', 'corporate_tax_payable']);

export interface LedgerAccountDef {
  code: string;
  name: string;
  type: AccountType;
  systemRole: SystemRole | null;
  defaultVatCode: string | null;
  /** Whether closing a fiscal year brings the account to 0 (ledger_accounts.closes_at_year_end). */
  closesAtYearEnd: boolean;
}

type SharedAccount = Omit<LedgerAccountDef, 'type' | 'closesAtYearEnd'> & { type: Exclude<AccountType, 'equity'> };

const SHARED: readonly SharedAccount[] = [
  { code: '0100', name: 'Computers en apparatuur', type: 'asset', systemRole: null, defaultVatCode: 'I21' },
  { code: '0110', name: 'Afschrijving computers en apparatuur', type: 'asset', systemRole: null, defaultVatCode: null },
  { code: '0120', name: 'Inventaris', type: 'asset', systemRole: null, defaultVatCode: 'I21' },
  { code: '0130', name: 'Afschrijving inventaris', type: 'asset', systemRole: null, defaultVatCode: null },
  { code: '1000', name: 'Bank', type: 'asset', systemRole: null, defaultVatCode: null },
  { code: '1090', name: 'Kruisposten', type: 'asset', systemRole: 'transfers', defaultVatCode: null },
  { code: '1100', name: 'Debiteuren', type: 'asset', systemRole: 'debtors', defaultVatCode: null },
  { code: '1190', name: 'Overige vorderingen', type: 'asset', systemRole: null, defaultVatCode: null },
  { code: '1400', name: 'Te vorderen btw', type: 'asset', systemRole: 'vat_receivable', defaultVatCode: null },
  { code: '1500', name: 'Te betalen btw', type: 'liability', systemRole: 'vat_payable', defaultVatCode: null },
  { code: '1550', name: 'Btw-afdracht', type: 'liability', systemRole: 'vat_settlement', defaultVatCode: null },
  { code: '1600', name: 'Crediteuren', type: 'liability', systemRole: 'creditors', defaultVatCode: null },
  { code: '1690', name: 'Overige schulden', type: 'liability', systemRole: null, defaultVatCode: null },
  { code: '1990', name: 'Vraagposten', type: 'asset', systemRole: 'suspense', defaultVatCode: null },
  { code: '4100', name: 'Huisvesting en werkruimte', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4200', name: 'Kantoorkosten', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4210', name: 'Software en abonnementen', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4220', name: 'Hosting en domeinen', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4230', name: 'Telefoon en internet', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4240', name: 'Kleine apparatuur (tot EUR 450)', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4300', name: 'Reclame en marketing', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4310', name: 'Representatie en relatiegeschenken', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4320', name: 'Eten en drinken zakelijk', type: 'expense', systemRole: null, defaultVatCode: 'IGEEN' },
  { code: '4400', name: 'Reis- en verblijfkosten', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4500', name: 'Administratie en advies', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4510', name: 'Verzekeringen', type: 'expense', systemRole: null, defaultVatCode: 'IGEEN' },
  { code: '4520', name: 'Bankkosten', type: 'expense', systemRole: null, defaultVatCode: 'IGEEN' },
  { code: '4600', name: 'Opleiding en vakliteratuur', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4700', name: 'Uitbesteed werk', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4800', name: 'Afschrijvingskosten', type: 'expense', systemRole: null, defaultVatCode: null },
  { code: '4900', name: 'Overige kosten', type: 'expense', systemRole: null, defaultVatCode: 'I21' },
  { code: '4910', name: 'Betalingsverschillen', type: 'expense', systemRole: 'payment_differences', defaultVatCode: null },
  { code: '4920', name: 'Koersverschillen', type: 'expense', systemRole: 'fx_differences', defaultVatCode: null },
  { code: '4930', name: 'Afrondingsverschillen btw-aangifte', type: 'expense', systemRole: 'vat_rounding', defaultVatCode: null },
  { code: '8000', name: 'Omzet', type: 'revenue', systemRole: null, defaultVatCode: 'V21' },
  { code: '8100', name: 'Omzet EU (btw verlegd)', type: 'revenue', systemRole: null, defaultVatCode: 'VEUD' },
  { code: '8900', name: 'Overige opbrengsten', type: 'revenue', systemRole: null, defaultVatCode: 'V21' },
];

/** The accounts every legal form has. The equity part is in legal-form-profiles.ts. */
export const SHARED_CHART: readonly LedgerAccountDef[] = SHARED.map((a) => ({ ...a, closesAtYearEnd: a.type === 'revenue' || a.type === 'expense' }));
