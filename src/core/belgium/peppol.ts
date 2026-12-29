import { XmlError, type XmlElement, child, parseXml, textAt } from '../xml';
import { isValidEnterpriseNumber, normalizeEnterpriseNumber } from './identifiers';

/**
 * What Daelder has to know about Peppol itself, whoever the provider is (BE67 in docs/beslissingen-belgie.md): the
 * identifiers of an invoice in BIS Billing 3.0, addresses, and when two e-invoices are the same one.
 */

export const PEPPOL_ENVIRONMENTS = ['test', 'production'] as const;
export type PeppolEnvironment = (typeof PEPPOL_ENVIRONMENTS)[number];

/**
 * sending: on its way to the provider. accepted: the provider has it. sent: the access point of the customer took it.
 * failed: certainly not delivered. unknown: nobody knows yet, so it may not go out again.
 */
export const PEPPOL_STATUSES = ['sending', 'accepted', 'sent', 'failed', 'unknown'] as const;
export type PeppolStatus = (typeof PEPPOL_STATUSES)[number];
export const PEPPOL_STATUS_NAMES: Record<PeppolStatus, string> = { sending: 'Wordt verstuurd', accepted: 'Onderweg', sent: 'Afgeleverd', failed: 'Mislukt', unknown: 'Niet bekend' };

/** Longer than a request to the provider can take: the app stopped halfway. */
const INTERRUPTED_AFTER_MS = 5 * 60_000;
export const shownPeppolStatus = (status: PeppolStatus, createdAt: Date, now: Date): PeppolStatus => (status === 'sending' && now.getTime() - createdAt.getTime() > INTERRUPTED_AFTER_MS ? 'unknown' : status);

const DOCUMENT_SCHEME = 'busdox-docid-qns::';
const PROCESS_SCHEME = 'cenbii-procid-ubl::';
const documentType = (root: string) => `urn:oasis:names:specification:ubl:schema:xsd:${root}-2::${root}##urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0::2.1`;
const DOCUMENT_TYPES = { invoice: documentType('Invoice'), credit_note: documentType('CreditNote') };
const BILLING = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';

const without = (value: string, scheme: string) => (value.startsWith(scheme) ? value.slice(scheme.length) : value);

/** The identifiers to send this kind of document with, or null when the customer does not receive it. */
export function billingService(services: readonly { documentType: string; process: string }[], kind: 'invoice' | 'credit_note'): { documentType: string; processType: string } | null {
  const found = services.some((s) => without(s.documentType, DOCUMENT_SCHEME) === DOCUMENT_TYPES[kind] && without(s.process, PROCESS_SCHEME) === BILLING);
  return found ? { documentType: DOCUMENT_SCHEME + DOCUMENT_TYPES[kind], processType: PROCESS_SCHEME + BILLING } : null;
}

/** The Belgian enterprise number in a Peppol address: `0208:<number>`, or the older `9925:be<number>`. */
export function companyOf(participantId: string): string | null {
  const m = /^(?:iso6523-actorid-upis::)?(?:0208:|9925:be)(\d{10})$/i.exec(participantId.trim());
  return m && isValidEnterpriseNumber(m[1]!) ? normalizeEnterpriseNumber(m[1]!) : null;
}

export class PeppolAddressError extends Error {}

const endpointOf = (root: XmlElement, party: string): string | null => {
  const el = child(root, party, 'Party', 'EndpointID');
  const id = el?.text.trim();
  return id && el?.attributes.schemeID ? `${el.attributes.schemeID}:${id}` : null;
};

/** Who sends the e-invoice and who gets it, as the file itself says. */
export function eInvoiceAddresses(xml: string): { sender: string; recipient: string } {
  const root = parseXml(xml);
  const [sender, recipient] = [endpointOf(root, 'AccountingSupplierParty'), endpointOf(root, 'AccountingCustomerParty')];
  if (!sender || !recipient) throw new PeppolAddressError('In deze e-factuur ontbreekt het Peppol-adres van jou of van je klant.');
  return { sender, recipient };
}

const identity = (xml: string) => {
  const root = parseXml(xml);
  return [root.name, textAt(root, 'ID'), textAt(root, 'IssueDate'), endpointOf(root, 'AccountingSupplierParty')].join('|');
};

/** Whether the provider already has this e-invoice. Null when its version cannot be read: then nobody knows. */
export function isSameEInvoice(own: string, other: string): boolean | null {
  const mine = identity(own);
  try {
    return identity(other) === mine;
  } catch (e) {
    if (e instanceof XmlError) return null;
    throw e;
  }
}
