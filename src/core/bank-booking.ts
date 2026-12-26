import { type JournalLineDraft, assertValidJournalLines, mergeLines } from './journal';
import { type Cents, assertCents } from './money';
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
    case 'transfer':
      return buildSettlementEntry({ amountCents, bankAccountId, counterAccountId: accounts.transfers });
    case 'vat_payment':
      return buildSettlementEntry({ amountCents, bankAccountId, counterAccountId: accounts.vatSettlement });
  }
}

export interface BankBookingWarning {
  code: 'vat_without_document' | 'revenue_without_invoice' | 'sales_underpaid' | 'purchase_underpaid';
  message: string;
}

/**
 * A direct booking with VAT has no invoice or receipt behind it (PLAN.md fase 5). Input VAT is only
 * deductible with an invoice (B11); revenue with VAT belongs on a sales invoice.
 */
export function bankBookingWarnings(input: {
  type: BankBookingSpec['type'];
  vatCode: string | null;
  codes: ReadonlyMap<string, VatCodeDef>;
  /** For a match: the written-off difference (bank direction) and whether the items are purchases. */
  writtenOff?: { differenceCents: Cents; purchase: boolean };
}): BankBookingWarning[] {
  // B27: a payment difference changes no VAT. Less received or paid than invoiced: the VAT stays as booked.
  if (input.type === 'match' && input.writtenOff) {
    const { differenceCents, purchase } = input.writtenOff;
    if (!purchase && differenceCents < 0) {
      return [{ code: 'sales_underpaid', message: 'Het verschil is zonder btw afgeboekt. Moet de btw over het niet betaalde deel omlaag, maak dan een creditfactuur (B27).' }];
    }
    if (purchase && differenceCents > 0) {
      return [{ code: 'purchase_underpaid', message: 'Er is minder betaald dan op het inkoopstuk staat. Wordt het restant nooit betaald, dan moet de voorbelasting daarover mogelijk worden terugbetaald; vraag een creditnota aan de leverancier (B27, O11).' }];
    }
    return [];
  }
  if (input.type !== 'direct' || !input.vatCode) return [];
  const def = input.codes.get(input.vatCode);
  if (!def || (def.mechanism === 'none' && !def.baseRubric)) return [];
  if (def.direction === 'purchase') {
    return [{ code: 'vat_without_document', message: 'Btw geboekt zonder factuur of bon. Voorbelasting is alleen aftrekbaar met een factuur: upload het stuk bij Inkoop en koppel de betaling daaraan.' }];
  }
  return [{ code: 'revenue_without_invoice', message: 'Omzet met btw geboekt zonder verkoopfactuur. Maak een factuur en koppel de ontvangst daaraan, tenzij er geen factuurplicht is.' }];
}
