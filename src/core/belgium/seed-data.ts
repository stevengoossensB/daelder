import { type LegalForm } from '../legal-forms';
import { type LedgerAccountDef } from '../ledger-chart';
import { type TestDocument } from '../seed-data';
import { type VatCodeDef } from '../vat';

/** `closesAtYearEnd` depends on the legal form: see chartForLegalForm. */
export interface BelgianAccountDef extends Omit<LedgerAccountDef, 'closesAtYearEnd'> {
  /** Set on an account that only this legal form uses; the other form gets it archived, without its role. */
  legalForm: LegalForm | null;
}

/**
 * Standard chart of accounts, following the Belgian minimum chart (MAR, KB 21-10-2018) with six
 * digits (docs/beslissingen-belgie.md BE8).
 */
export const BELGIAN_CHART: readonly BelgianAccountDef[] = [
  { code: '100000', name: 'Kapitaal', type: 'equity', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '100100', name: 'Privéstortingen', type: 'equity', systemRole: 'private_deposits', defaultVatCode: null, legalForm: 'sole_proprietorship' },
  { code: '100200', name: 'Privéopnames', type: 'equity', systemRole: 'private_withdrawals', defaultVatCode: null, legalForm: 'sole_proprietorship' },
  { code: '100300', name: 'Privé: personenbelasting', type: 'equity', systemRole: null, defaultVatCode: null, legalForm: 'sole_proprietorship' },
  { code: '111000', name: 'Inbreng buiten kapitaal', type: 'equity', systemRole: null, defaultVatCode: null, legalForm: 'company' },
  { code: '130000', name: 'Wettelijke reserve', type: 'equity', systemRole: null, defaultVatCode: null, legalForm: 'company' },
  { code: '133000', name: 'Beschikbare reserves', type: 'equity', systemRole: null, defaultVatCode: null, legalForm: 'company' },
  { code: '140000', name: 'Overgedragen winst of verlies', type: 'equity', systemRole: 'equity', defaultVatCode: null, legalForm: 'company' },
  { code: '173000', name: 'Leningen bij kredietinstellingen op meer dan een jaar', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '211000', name: 'Software en licenties', type: 'asset', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '211009', name: 'Afschrijvingen op software en licenties', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '230000', name: 'Installaties, machines en uitrusting', type: 'asset', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '230009', name: 'Afschrijvingen op installaties, machines en uitrusting', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '240000', name: 'Meubilair', type: 'asset', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '240009', name: 'Afschrijvingen op meubilair', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '240100', name: 'Kantoormateriaal en computers', type: 'asset', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '240109', name: 'Afschrijvingen op kantoormateriaal en computers', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '241000', name: 'Rollend materieel', type: 'asset', systemRole: null, defaultVatCode: 'I21A50', legalForm: null },
  { code: '241009', name: 'Afschrijvingen op rollend materieel', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '400000', name: 'Handelsdebiteuren', type: 'asset', systemRole: 'debtors', defaultVatCode: null, legalForm: null },
  { code: '411000', name: 'Terugvorderbare btw', type: 'asset', systemRole: 'vat_receivable', defaultVatCode: null, legalForm: null },
  { code: '416000', name: 'Diverse vorderingen', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '423000', name: 'Leningen die binnen het jaar vervallen', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '440000', name: 'Leveranciers', type: 'liability', systemRole: 'creditors', defaultVatCode: null, legalForm: null },
  { code: '450000', name: 'Geraamde belastingschulden', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '451000', name: 'Verschuldigde btw', type: 'liability', systemRole: 'vat_payable', defaultVatCode: null, legalForm: null },
  { code: '451200', name: 'Btw-rekening (te betalen of terug te krijgen)', type: 'liability', systemRole: 'vat_settlement', defaultVatCode: null, legalForm: null },
  { code: '453000', name: 'Ingehouden bedrijfsvoorheffing', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '454000', name: 'Rijksdienst voor Sociale Zekerheid', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '455000', name: 'Bezoldigingen', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '489000', name: 'Andere diverse schulden', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '489100', name: 'Rekening-courant bestuurder', type: 'liability', systemRole: 'shareholder_current_account', defaultVatCode: null, legalForm: 'company' },
  { code: '490000', name: 'Over te dragen kosten', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '491000', name: 'Verkregen opbrengsten', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '492000', name: 'Toe te rekenen kosten', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '493000', name: 'Over te dragen opbrengsten', type: 'liability', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '499000', name: 'Wachtrekening', type: 'asset', systemRole: 'suspense', defaultVatCode: null, legalForm: null },
  { code: '550000', name: 'Bank', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '570000', name: 'Kas', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '580000', name: 'Interne overboekingen', type: 'asset', systemRole: 'transfers', defaultVatCode: null, legalForm: null },
  { code: '580100', name: 'Stripe, nog uit te betalen', type: 'asset', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '600000', name: 'Aankoop van grondstoffen', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '602000', name: 'Aankoop van diensten, werk en studies (onderaanneming)', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '604000', name: 'Aankoop van handelsgoederen', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '610000', name: 'Huur en huurlasten', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '611000', name: 'Onderhoud en herstellingen', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '612000', name: 'Kantoorbenodigdheden', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '612100', name: 'Klein materiaal', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '612200', name: 'Telefoon en internet', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '612300', name: 'Software en abonnementen', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '612400', name: 'Hosting en domeinen', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '612500', name: 'Water, gas en elektriciteit', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '613000', name: 'Erelonen (boekhouder, advocaat, adviseur)', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '614000', name: 'Verzekeringen', type: 'expense', systemRole: null, defaultVatCode: 'IGEEN', legalForm: null },
  { code: '614100', name: 'Autokosten', type: 'expense', systemRole: null, defaultVatCode: 'I21A50', legalForm: null },
  { code: '614200', name: 'Autoverzekering en verkeersbelasting', type: 'expense', systemRole: null, defaultVatCode: 'IGEEN', legalForm: null },
  { code: '615000', name: 'Reclame en marketing', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '615100', name: 'Relatiegeschenken', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '615200', name: 'Restaurant en onthaal', type: 'expense', systemRole: null, defaultVatCode: 'INAFTR', legalForm: null },
  { code: '615300', name: 'Reis- en verblijfkosten', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '616000', name: 'Opleiding en vakliteratuur', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '617000', name: 'Uitzendkrachten', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '618000', name: 'Bezoldigingen van bestuurders', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: 'company' },
  { code: '618100', name: 'Sociale bijdragen zelfstandige', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '619000', name: 'Overige diensten en diverse goederen', type: 'expense', systemRole: null, defaultVatCode: 'I21', legalForm: null },
  { code: '620000', name: 'Bezoldigingen van personeel', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '621000', name: 'Werkgeversbijdragen voor sociale zekerheid', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '630200', name: 'Afschrijvingen op vaste activa', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '640000', name: 'Bedrijfsbelastingen', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '641000', name: 'Minderwaarden op de courante realisatie van vaste activa', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '643000', name: 'Betalingsverschillen', type: 'expense', systemRole: 'payment_differences', defaultVatCode: null, legalForm: null },
  { code: '650000', name: 'Rente op leningen', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '654000', name: 'Wisselresultaten', type: 'expense', systemRole: 'fx_differences', defaultVatCode: null, legalForm: null },
  { code: '655000', name: 'Omrekeningsverschillen vreemde valuta', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '657000', name: 'Bankkosten', type: 'expense', systemRole: null, defaultVatCode: 'IGEEN', legalForm: null },
  { code: '670000', name: 'Belgische belastingen op het resultaat', type: 'expense', systemRole: null, defaultVatCode: null, legalForm: 'company' },
  { code: '700000', name: 'Omzet', type: 'revenue', systemRole: null, defaultVatCode: 'V21', legalForm: null },
  { code: '700100', name: 'Omzet binnen de EU', type: 'revenue', systemRole: null, defaultVatCode: 'VEUD', legalForm: null },
  { code: '700200', name: 'Omzet buiten de EU', type: 'revenue', systemRole: null, defaultVatCode: 'VEXP', legalForm: null },
  { code: '741000', name: 'Meerwaarden op de courante realisatie van materiële vaste activa', type: 'revenue', systemRole: null, defaultVatCode: null, legalForm: null },
  { code: '743000', name: 'Diverse bedrijfsopbrengsten', type: 'revenue', systemRole: null, defaultVatCode: 'V21', legalForm: null },
  { code: '750000', name: 'Financiële opbrengsten', type: 'revenue', systemRole: null, defaultVatCode: null, legalForm: null },
];

/** The standard chart for one legal form: which accounts are in use and what role they have. */
export function chartForLegalForm(form: LegalForm): (LedgerAccountDef & { archived: boolean })[] {
  return BELGIAN_CHART.map(({ legalForm, ...a }) => {
    const archived = legalForm !== null && legalForm !== form;
    // The result of a sole proprietorship ends up in the capital itself.
    const systemRole = archived ? null : a.code === '100000' && form === 'sole_proprietorship' ? 'equity' : a.systemRole;
    // A company keeps its capital and reserves (BE7); a sole proprietorship closes its private accounts.
    const closesAtYearEnd = a.type === 'revenue' || a.type === 'expense' || (a.type === 'equity' && form === 'sole_proprietorship' && systemRole !== 'equity');
    return { ...a, systemRole, closesAtYearEnd, archived };
  });
}

// Wording on the invoice (KB nr. 1 art. 5; docs/beslissingen-belgie.md BE9).
export const NOTE_COCONTRACTANT =
  'Verlegging van heffing. Bij gebrek aan schriftelijke betwisting binnen een termijn van één maand na de ontvangst van de factuur, wordt de afnemer geacht te erkennen dat hij een belastingplichtige is gehouden tot de indiening van periodieke aangiften. Als die voorwaarde niet vervuld is, is de afnemer ten aanzien van die voorwaarde aansprakelijk voor de betaling van de verschuldigde belasting, interesten en geldboeten.';
export const NOTE_EU_SERVICES = 'Btw verlegd: artikel 44 en 196 van richtlijn 2006/112/EG';
export const NOTE_EU_GOODS = 'Vrijgestelde intracommunautaire levering: artikel 39bis van het Btw-wetboek';
const NOTE_EXPORT = 'Niet onderworpen aan Belgische btw of vrijgesteld wegens uitvoer';
export const NOTE_EXEMPT = 'Vrijgesteld van btw: artikel 44 van het Btw-wetboek';

/** Standard VAT codes and their grids (docs/beslissingen-belgie.md BE1-BE4). */
export const BELGIAN_VAT_CODES: readonly VatCodeDef[] = [
  { code: 'V21', name: 'Verkoop 21%', direction: 'sales', rateBps: 2100, mechanism: 'charged', baseRubric: '03', vatRubric: '54', deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'V12', name: 'Verkoop 12%', direction: 'sales', rateBps: 1200, mechanism: 'charged', baseRubric: '02', vatRubric: '54', deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'V6', name: 'Verkoop 6%', direction: 'sales', rateBps: 600, mechanism: 'charged', baseRubric: '01', vatRubric: '54', deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'V0', name: 'Verkoop 0% binnenland', direction: 'sales', rateBps: 0, mechanism: 'none', baseRubric: '00', vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'VVERL', name: 'Verkoop medecontractant, btw verlegd', direction: 'sales', rateBps: 0, mechanism: 'none', baseRubric: '45', vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: true, invoiceNote: NOTE_COCONTRACTANT },
  { code: 'VEUD', name: 'Verkoop diensten EU, btw verlegd', direction: 'sales', rateBps: 0, mechanism: 'none', baseRubric: '44', vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'delivery_date', requiresCustomerVatId: true, invoiceNote: NOTE_EU_SERVICES },
  { code: 'VEUG', name: 'Verkoop goederen EU, vrijgesteld', direction: 'sales', rateBps: 0, mechanism: 'none', baseRubric: '46', vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: true, invoiceNote: NOTE_EU_GOODS },
  { code: 'VEXP', name: 'Uitvoer en verkoop buiten de EU', direction: 'sales', rateBps: 0, mechanism: 'none', baseRubric: '47', vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: NOTE_EXPORT },
  { code: 'VVRIJ', name: 'Verkoop vrijgesteld (artikel 44)', direction: 'sales', rateBps: 0, mechanism: 'none', baseRubric: null, vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: NOTE_EXEMPT },
  { code: 'VGEEN', name: 'Verkoop buiten de btw', direction: 'sales', rateBps: 0, mechanism: 'none', baseRubric: null, vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'I21', name: 'Aankoop 21%', direction: 'purchase', rateBps: 2100, mechanism: 'charged', baseRubric: 'IN', vatRubric: null, deductionRubric: '59', deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'I12', name: 'Aankoop 12%', direction: 'purchase', rateBps: 1200, mechanism: 'charged', baseRubric: 'IN', vatRubric: null, deductionRubric: '59', deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'I6', name: 'Aankoop 6%', direction: 'purchase', rateBps: 600, mechanism: 'charged', baseRubric: 'IN', vatRubric: null, deductionRubric: '59', deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'I21A50', name: 'Aankoop 21%, btw 50% aftrekbaar (auto)', direction: 'purchase', rateBps: 2100, mechanism: 'charged', baseRubric: 'IN', vatRubric: null, deductionRubric: '59', deductibleBps: 5000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'I21A35', name: 'Aankoop 21%, btw 35% aftrekbaar (auto, forfait)', direction: 'purchase', rateBps: 2100, mechanism: 'charged', baseRubric: 'IN', vatRubric: null, deductionRubric: '59', deductibleBps: 3500, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'INAFTR', name: 'Aankoop, btw niet aftrekbaar (bedrag inclusief btw)', direction: 'purchase', rateBps: 0, mechanism: 'none', baseRubric: 'IN', vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'I0', name: 'Aankoop 0%', direction: 'purchase', rateBps: 0, mechanism: 'none', baseRubric: 'IN', vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'IGEEN', name: 'Aankoop zonder btw', direction: 'purchase', rateBps: 0, mechanism: 'none', baseRubric: null, vatRubric: null, deductionRubric: null, deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'IVERL', name: 'Aankoop medecontractant, btw verlegd', direction: 'purchase', rateBps: 2100, mechanism: 'reverse_charge', baseRubric: '87', vatRubric: '56', deductionRubric: '59', deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'IVERL6', name: 'Aankoop medecontractant 6%, btw verlegd', direction: 'purchase', rateBps: 600, mechanism: 'reverse_charge', baseRubric: '87', vatRubric: '56', deductionRubric: '59', deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'IEUD', name: 'Aankoop diensten EU, btw verlegd', direction: 'purchase', rateBps: 2100, mechanism: 'reverse_charge', baseRubric: '88', vatRubric: '55', deductionRubric: '59', deductibleBps: 10000, periodBasis: 'delivery_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'IEUG', name: 'Aankoop goederen EU', direction: 'purchase', rateBps: 2100, mechanism: 'reverse_charge', baseRubric: '86', vatRubric: '55', deductionRubric: '59', deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'IBEUD', name: 'Aankoop diensten buiten EU, btw verlegd', direction: 'purchase', rateBps: 2100, mechanism: 'reverse_charge', baseRubric: '87', vatRubric: '56', deductionRubric: '59', deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
  { code: 'IINV', name: 'Invoer met verlegging van btw (ET 14.000)', direction: 'purchase', rateBps: 2100, mechanism: 'reverse_charge', baseRubric: '87', vatRubric: '57', deductionRubric: '59', deductibleBps: 10000, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null },
];

/**
 * The fixed test administration (PLAN.md fase 2): at least one booking per VAT code, a sales and a
 * purchase credit note, a rounding case and an invoice with two rates. Credit notes are given with
 * positive amounts; the builder flips the signs. Expected outcomes are calculated by hand in tests/fixtures/verwacht.
 */
export const BELGIAN_TEST_DOCUMENTS: readonly TestDocument[] = [
  { ref: 'V-01', date: '2026-01-05', kind: 'sales', documentKind: 'invoice', description: 'Advieswerk januari', lines: [{ accountCode: '700000', amountCents: 100000, vatCode: 'V21' }] },
  { ref: 'V-02', date: '2026-01-12', kind: 'sales', documentKind: 'invoice', description: 'Boeken', lines: [{ accountCode: '700000', amountCents: 20000, vatCode: 'V6' }] },
  { ref: 'V-03', date: '2026-01-19', kind: 'sales', documentKind: 'invoice', description: 'Levering 0%', lines: [{ accountCode: '700000', amountCents: 5000, vatCode: 'V0' }] },
  { ref: 'V-04', date: '2026-01-26', kind: 'sales', documentKind: 'invoice', description: 'Werk in onroerende staat, btw verlegd', lines: [{ accountCode: '700000', amountCents: 30000, vatCode: 'VVERL' }] },
  { ref: 'V-05', date: '2026-02-02', kind: 'sales', documentKind: 'invoice', description: 'Dienst aan EU-klant', lines: [{ accountCode: '700100', amountCents: 40000, vatCode: 'VEUD' }] },
  { ref: 'V-06', date: '2026-02-09', kind: 'sales', documentKind: 'invoice', description: 'Vrijgestelde dienst', lines: [{ accountCode: '700000', amountCents: 6000, vatCode: 'VVRIJ' }] },
  { ref: 'V-07', date: '2026-02-16', kind: 'sales', documentKind: 'invoice', description: 'Verkoop zonder btw', lines: [{ accountCode: '700000', amountCents: 7000, vatCode: 'VGEEN' }] },
  { ref: 'V-08', date: '2026-02-23', kind: 'sales', documentKind: 'credit_note', description: 'Creditnota deel V-01', lines: [{ accountCode: '700000', amountCents: 10000, vatCode: 'V21' }] },
  { ref: 'V-09', date: '2026-03-02', kind: 'sales', documentKind: 'invoice', description: 'Afrondingsgeval', lines: [{ accountCode: '700000', amountCents: 1250, vatCode: 'V21' }] },
  {
    ref: 'V-10',
    date: '2026-03-09',
    kind: 'sales',
    documentKind: 'invoice',
    description: 'Twee tarieven op een factuur',
    lines: [
      { accountCode: '700000', amountCents: 250, vatCode: 'V21' },
      { accountCode: '700000', amountCents: 250, vatCode: 'V21' },
      { accountCode: '700000', amountCents: 250, vatCode: 'V21' },
      { accountCode: '700000', amountCents: 1150, vatCode: 'V6' },
    ],
  },
  { ref: 'I-01', date: '2026-01-07', kind: 'purchase', documentKind: 'invoice', description: 'Software 21%', lines: [{ accountCode: '612300', amountCents: 5000, vatCode: 'I21' }] },
  { ref: 'I-02', date: '2026-01-14', kind: 'purchase', documentKind: 'invoice', description: 'Vakboek 6%', lines: [{ accountCode: '616000', amountCents: 2000, vatCode: 'I6' }] },
  { ref: 'I-03', date: '2026-01-21', kind: 'purchase', documentKind: 'invoice', description: 'Bankkosten', lines: [{ accountCode: '657000', amountCents: 1500, vatCode: 'IGEEN' }] },
  { ref: 'I-04', date: '2026-01-28', kind: 'purchase', documentKind: 'invoice', description: 'Onderaannemer, btw verlegd', lines: [{ accountCode: '602000', amountCents: 10000, vatCode: 'IVERL' }] },
  { ref: 'I-05', date: '2026-02-04', kind: 'purchase', documentKind: 'invoice', description: 'SaaS uit Ierland', lines: [{ accountCode: '612300', amountCents: 8000, vatCode: 'IEUD' }] },
  { ref: 'I-06', date: '2026-02-11', kind: 'purchase', documentKind: 'invoice', description: 'Toetsenbord uit Duitsland', lines: [{ accountCode: '612100', amountCents: 4000, vatCode: 'IEUG' }] },
  { ref: 'I-07', date: '2026-02-18', kind: 'purchase', documentKind: 'invoice', description: 'Hosting uit de VS', lines: [{ accountCode: '612400', amountCents: 2500, vatCode: 'IBEUD' }] },
  { ref: 'I-08', date: '2026-03-11', kind: 'purchase', documentKind: 'credit_note', description: 'Creditnota SaaS uit Ierland', lines: [{ accountCode: '612300', amountCents: 1000, vatCode: 'IEUD' }] },
];
