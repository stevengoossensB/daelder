import { LoanError, loanPaymentLines } from './belgium/loans';
import { belgianDifferenceWarnings } from './belgium/bank-warnings';
import { type BookkeepingCountry } from './countries';
import { type JournalLineDraft, assertValidJournalLines, mergeLines } from './journal';
import { type RuleDirection } from './booking-rules';
import { type Cents, assertCents, formatEuro } from './money';
import { buildBankDirectEntry, buildPrivateBankEntry, buildSettlementEntry } from './postings';
import { type VatCodeDef } from './vat';

/**
 * Booking a bank transaction (PLAN.md fase 5): against one or more open invoices or purchase
 * documents (with an optional payment difference), directly on an account with a VAT code, private,
 * between own accounts, or as VAT payment. Every booking is one balanced journal entry whose bank
 * line equals the transaction amount.
 */

export class BankBookingError extends Error {}

export type DifferenceHandling = 'leave_open' | 'payment_difference' | 'fx_difference';

export interface ItemToSettle {
  key: string;
  /** Open amount in the direction of the bank: positive is to be received, negative to be paid. */
  openCents: Cents;
}

/**
 * Spreads a payment over open items, in the given order. Items in the other direction (a credit note
 * between invoices) are settled in full first. When less is paid, the last items stay (partly) open,
 * unless the difference is written off; when more is paid, the difference must be written off.
 * Returns the allocations (same sign convention as the items) and the difference to write off, with
 * allocations plus difference equal to the amount.
 */
export function allocatePayment(amountCents: Cents, items: readonly ItemToSettle[], handling: DifferenceHandling): { allocations: { key: string; amountCents: Cents }[]; differenceCents: Cents } {
  assertCents(amountCents);
  if (amountCents === 0) throw new BankBookingError('Een transactie van 0 kan niet worden gekoppeld.');
  if (items.length === 0) throw new BankBookingError('Kies minstens één factuur of bon.');
  const keys = new Set<string>();
  for (const i of items) {
    assertCents(i.openCents);
    if (keys.has(i.key)) throw new BankBookingError('Dezelfde factuur of bon is twee keer gekozen.');
    keys.add(i.key);
    if (i.openCents === 0) throw new BankBookingError('Op een gekozen factuur of bon staat niets open.');
  }
  const sign = Math.sign(amountCents);
  const total = items.reduce((a, i) => a + i.openCents, 0);
  if (Math.sign(total) !== sign) {
    throw new BankBookingError(sign > 0 ? 'Een ontvangst kan alleen facturen in die richting betalen (te ontvangen bedragen).' : 'Een betaling kan alleen stukken in die richting betalen (te betalen bedragen).');
  }
  if (handling !== 'leave_open' || amountCents === total) {
    return { allocations: items.map((i) => ({ key: i.key, amountCents: i.openCents })), differenceCents: amountCents - total };
  }
  if (Math.abs(amountCents) > Math.abs(total)) {
    throw new BankBookingError('Er is meer betaald dan er openstaat. Boek het verschil als betalingsverschil of kies meer facturen.');
  }
  // Partial payment: opposite items first in full, then the others in order until the amount is used.
  const allocations = new Map<string, Cents>();
  let left = amountCents;
  for (const i of items) {
    if (Math.sign(i.openCents) !== sign) {
      allocations.set(i.key, i.openCents);
      left -= i.openCents;
    }
  }
  for (const i of items) {
    if (Math.sign(i.openCents) !== sign) continue;
    const part = sign > 0 ? Math.min(i.openCents, left) : Math.max(i.openCents, left);
    if (part !== 0) allocations.set(i.key, part);
    left -= part;
  }
  return { allocations: items.flatMap((i) => (allocations.has(i.key) ? [{ key: i.key, amountCents: allocations.get(i.key)! }] : [])), differenceCents: 0 };
}

export interface BankBookingAccounts {
  vatPayable: string;
  vatReceivable: string;
  vatSettlement: string;
  /** Empty when the booking is not private: not every legal form has these accounts. */
  privateDeposits?: string;
  privateWithdrawals?: string;
  transfers: string;
}

export type BankBookingSpec =
  | { type: 'match'; allocations: readonly { key: string; accountId: string; amountCents: Cents }[]; difference?: { accountId: string; amountCents: Cents } }
  | { type: 'direct'; accountId: string; vatCode: string | null }
  | { type: 'private' }
  /** Paying back what a person paid in advance (B147); openCents is what is still owed from the day of the payment on, positive. */
  | { type: 'repay_advance'; accountId: string; openCents: Cents }
  /** Belgium: capital and interest of a loan (BE94). */
  | { type: 'loan_payment'; longAccountId: string; shortAccountId: string; interestAccountId: string; interestCents: Cents; shortBalanceCents: Cents }
  | { type: 'transfer' }
  | { type: 'vat_payment' };

export type BankLine = JournalLineDraft & { itemKey?: string };

export function buildBankBookingEntry(input: {
  amountCents: Cents;
  bankAccountId: string;
  booking: BankBookingSpec;
  codes: ReadonlyMap<string, VatCodeDef>;
  accounts: BankBookingAccounts;
}): BankLine[] {
  const { amountCents, bankAccountId, booking, accounts } = input;
  assertCents(amountCents);
  if (amountCents === 0) throw new BankBookingError('Een transactie van 0 kan niet worden geboekt.');
  switch (booking.type) {
    case 'match': {
      // One line per item, never merged: each line carries its own open-item reference.
      const lines: BankLine[] = [{ accountId: bankAccountId, amountCents }];
      for (const a of booking.allocations) {
        assertCents(a.amountCents);
        if (a.amountCents !== 0) lines.push({ accountId: a.accountId, amountCents: -a.amountCents, itemKey: a.key });
      }
      if (booking.difference && booking.difference.amountCents !== 0) lines.push({ accountId: booking.difference.accountId, amountCents: -booking.difference.amountCents });
      const sum = lines.reduce((s, l) => s + l.amountCents, 0);
      if (sum !== 0) throw new BankBookingError('De gekoppelde bedragen en het verschil tellen niet op tot het bedrag van de transactie.');
      assertValidJournalLines(lines);
      return lines;
    }
    case 'direct': {
      if (!booking.vatCode) return buildSettlementEntry({ amountCents, bankAccountId, counterAccountId: booking.accountId });
      if (!input.codes.has(booking.vatCode)) throw new BankBookingError(`Onbekende btw-code ${booking.vatCode}.`);
      return mergeLines(buildBankDirectEntry({ grossCents: amountCents, bankAccountId, accountId: booking.accountId, vatCode: booking.vatCode, codes: input.codes, accounts }));
    }
    case 'private': {
      const { privateDeposits, privateWithdrawals } = accounts;
      if (!privateDeposits || !privateWithdrawals) throw new BankBookingError('Er zijn geen rekeningen voor een privéboeking.');
      return buildPrivateBankEntry({ amountCents, bankAccountId, accounts: { privateDeposits, privateWithdrawals } });
    }
    case 'repay_advance': {
      assertCents(booking.openCents);
      if (amountCents > 0) throw new BankBookingError('Terugbetalen kan alleen met een betaling, niet met een ontvangst.');
      if (booking.openCents <= 0) throw new BankBookingError('Op of na de datum van deze betaling staat er voor deze persoon niets meer open. Is de bon later gedateerd, zet de voorgeschoten bon dan op een eerdere datum.');
      if (-amountCents > booking.openCents) throw new BankBookingError(`Dit is meer dan er aan deze persoon nog terug te betalen is (${formatEuro(booking.openCents)}).`);
      return buildSettlementEntry({ amountCents, bankAccountId, counterAccountId: booking.accountId });
    }
    case 'loan_payment':
      try {
        return loanPaymentLines({ amountCents, interestCents: booking.interestCents, shortBalanceCents: booking.shortBalanceCents, accounts: { bank: bankAccountId, long: booking.longAccountId, short: booking.shortAccountId, interest: booking.interestAccountId } });
      } catch (e) {
        if (e instanceof LoanError) throw new BankBookingError('Een aflossing is een betaling, en de rente is niet hoger dan het betaalde bedrag.');
        throw e;
      }
    case 'transfer':
      return buildSettlementEntry({ amountCents, bankAccountId, counterAccountId: accounts.transfers });
    case 'vat_payment':
      return buildSettlementEntry({ amountCents, bankAccountId, counterAccountId: accounts.vatSettlement });
  }
}

export interface BankBookingWarning {
  code: 'vat_without_document' | 'revenue_without_invoice' | 'sales_underpaid' | 'sales_overpaid' | 'purchase_underpaid';
  message: string;
}

const INVOICE_FOR: Record<RuleDirection, string> = {
  in: 'verkoopfactuur voor deze klant',
  out: 'creditfactuur voor deze klant',
  any: 'verkoopfactuur voor deze klant, of een creditfactuur als je geld terugbetaalt,',
};

/**
 * Why a VAT code cannot be used in a direct booking, or null when it can. A sale with the customer's VAT id is reported
 * per customer: rubric 3b in the EC sales list, 1e on an invoice with that VAT id. A bank transaction has no customer,
 * and an invoice is required, also for a prepayment (B245). Money that goes back to the customer needs a credit invoice.
 * `money` is the direction of the transaction, or of the booking rule.
 */
export function directCodeRefusal(def: Pick<VatCodeDef, 'code' | 'direction' | 'baseRubric' | 'requiresCustomerVatId'>, money: RuleDirection): string | null {
  if (def.direction !== 'sales' || !(def.requiresCustomerVatId || def.baseRubric === '3b')) return null;
  return `Btw-code ${def.code} vraagt het btw-id van de klant, en een banktransactie heeft geen klant. Maak een ${INVOICE_FOR[money]} en koppel de transactie daaraan.`;
}

/**
 * A direct booking with VAT has no invoice or receipt behind it (PLAN.md fase 5). Input VAT is only
 * deductible with an invoice (B11); revenue with VAT belongs on a sales invoice.
 */
export function bankBookingWarnings(input: {
  type: BankBookingSpec['type'];
  vatCode: string | null;
  codes: ReadonlyMap<string, VatCodeDef>;
  /** For a match: the written-off difference (bank direction), whether the items are purchases, and whether money came in. */
  writtenOff?: { differenceCents: Cents; purchase: boolean; received?: boolean };
  /** Belgium has its own texts about a difference (BE48). */
  country?: BookkeepingCountry;
}): BankBookingWarning[] {
  // B27: a payment difference is booked without VAT. When the VAT does change, the user corrects it (B158).
  if (input.type === 'match' && input.writtenOff) {
    if (input.country === 'BE') return belgianDifferenceWarnings(input.writtenOff);
    const { differenceCents, purchase, received } = input.writtenOff;
    // The VAT in it is less than half a cent, also at 21% (B158).
    if (Math.abs(differenceCents) <= 2) return [];
    if (!purchase && differenceCents < 0) {
      return [{ code: 'sales_underpaid', message: 'Het verschil is zonder btw afgeboekt. Dat klopt als een bank kosten inhield. Gaf je korting of betaalt de klant de rest niet, dan mag de btw daarover omlaag: maak een creditfactuur.' }];
    }
    if (!purchase && received && differenceCents > 0) {
      return [{ code: 'sales_overpaid', message: 'Het verschil is zonder btw afgeboekt. Betaalde de klant bewust meer voor deze levering of dienst, dan ben je over dat bedrag ook btw verschuldigd: maak er een aanvullende factuur voor. Was het een vergissing, betaal het dan terug.' }];
    }
    if (purchase && differenceCents > 0) {
      return [{ code: 'purchase_underpaid', message: 'Er is minder betaald dan op het inkoopstuk staat. Betaal je het restant niet, dan moet je de btw die je daarover hebt afgetrokken terugbetalen, uiterlijk een jaar nadat je had moeten betalen. Vraag de leverancier om een creditnota. Was het een korting voor snel betalen, dan is dat alleen nodig als je er een creditnota voor krijgt.' }];
    }
    return [];
  }
  if (input.type !== 'direct' || !input.vatCode) return [];
  const def = input.codes.get(input.vatCode);
  if (!def || (def.mechanism === 'none' && !def.baseRubric)) return [];
  if (def.direction === 'purchase') {
    // A service from abroad: the VAT belongs to the quarter in which it was supplied, and this entry has only the day of
    // the payment (B166, B232, B245).
    if (def.mechanism === 'reverse_charge' && def.periodBasis === 'delivery_date') {
      const belgian = input.country === 'BE';
      const [part, period] = belgian ? ['roosters', 'de periode'] : ['rubriek', 'het kwartaal'];
      const rubrics = [def.vatRubric ?? def.baseRubric, def.deductionRubric].filter((r) => r !== null).join(' en ');
      return [
        {
          code: 'vat_without_document',
          message:
            `Btw geboekt zonder factuur of bon. Deze btw (${part} ${rubrics}) telt nu mee in ${period} van de betaling. ` +
            `Is de dienst in een ${belgian ? 'andere periode' : 'ander kwartaal'} geleverd, maak deze boeking dan ongedaan, zet het stuk bij Inkoop met de leverdatum en koppel de betaling daaraan. ${belgian ? 'De btw' : 'Voorbelasting'} is alleen aftrekbaar met een factuur.`,
        },
      ];
    }
    return [{ code: 'vat_without_document', message: 'Btw geboekt zonder factuur of bon. Voorbelasting is alleen aftrekbaar met een factuur: upload het stuk bij Inkoop en koppel de betaling daaraan.' }];
  }
  return [{ code: 'revenue_without_invoice', message: 'Omzet met btw geboekt zonder verkoopfactuur. Maak een factuur en koppel de ontvangst daaraan, tenzij er geen factuurplicht is.' }];
}
