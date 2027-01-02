import { type VatCodeDef } from '../vat';
import { isEuCountry, isValidVatId } from './identifiers';

export interface BelgianCustomer {
  countryCode: string | null;
  vatId: string | null;
}

/**
 * What is wrong with the customer of a Belgian sale with these VAT codes: on an invoice, and on a general journal entry
 * that names the customer (BE122). Whether a VAT number is needed at all is decided by the caller.
 */
export function belgianCustomerErrors(customer: BelgianCustomer, defs: readonly Pick<VatCodeDef, 'baseRubric'>[]): { code: 'buyer_vat_id' | 'buyer_country'; message: string }[] {
  const errors: ReturnType<typeof belgianCustomerErrors> = [];
  const vatId = (customer.vatId ?? '').replace(/[\s.]/g, '').toUpperCase();
  if (vatId !== '' && !isValidVatId(vatId)) errors.push({ code: 'buyer_vat_id', message: 'Het btw-nummer van de klant klopt niet. Verbeter het bij het contact.' });
  if (defs.some((d) => d.baseRubric === '45') && vatId !== '' && !vatId.startsWith('BE')) {
    errors.push({ code: 'buyer_vat_id', message: 'De verlegging naar de medecontractant vereist een klant met een Belgisch btw-nummer.' });
  }
  if (defs.some((d) => d.baseRubric === '44' || d.baseRubric === '46')) {
    // Goods to Northern Ireland are still intra-Community, services are not (BE26).
    const northernIreland = vatId.startsWith('XI') && (customer.countryCode === 'GB' || customer.countryCode === 'XI') && !defs.some((d) => d.baseRubric === '44');
    if (!northernIreland && (customer.countryCode === 'BE' || !isEuCountry(customer.countryCode))) errors.push({ code: 'buyer_country', message: 'Diensten en leveringen binnen de EU vereisen een klant in een ander EU-land.' });
    if (vatId.startsWith('BE')) errors.push({ code: 'buyer_vat_id', message: 'Voor een verkoop binnen de EU is een btw-nummer van een ander EU-land nodig.' });
  }
  return errors;
}

/** Why a sale outside an invoice cannot name this customer, or null when it can. For a code that needs the customer's VAT number. */
export function belgianCustomerRefusal(def: Pick<VatCodeDef, 'code' | 'baseRubric'>, customer: BelgianCustomer & { name: string | null }): string | null {
  if (!(customer.vatId ?? '').replace(/[\s./-]/g, '')) return `Btw-code ${def.code} vraagt het btw-nummer van de klant, en bij ${customer.name ?? 'dit contact'} staat er geen. Vul het in bij het contact.`;
  return belgianCustomerErrors(customer, [def])[0]?.message ?? null;
}
