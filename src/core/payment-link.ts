import { centsAsDecimal } from './money';

/**
 * The link on an invoice with which a customer pays online (PLAN.md fase 24, B223): a fixed one from the settings, or
 * one that was pasted on the draft. The app only prints it. It never opens a link itself.
 */

export const MAX_PAYMENT_LINK = 1000;

export interface PaymentLinkValues {
  totalCents: number;
  number: string;
}

const FIELDS = new Map<string, (v: PaymentLinkValues) => string>([
  ['bedrag', (v) => centsAsDecimal(v.totalCents)],
  ['bedrag_centen', (v) => String(v.totalCents)],
  ['factuurnummer', (v) => v.number],
]);

export const PAYMENT_LINK_FIELDS: readonly string[] = [...FIELDS.keys()].map((name) => `{${name}}`);
const FIELD = /\{([^{}]*)\}/g;

/** As it is stored. A browser that copies an address writes the braces as %7B and %7D. */
export const normalizePaymentLink = (typed: string): string => typed.trim().replace(/%7B([a-z_]+)%7D/gi, '{$1}');

/** Fills in the fields, each encoded for use in an address, and writes the link as a browser would. */
export function fillPaymentLink(link: string, values: PaymentLinkValues): string {
  return new URL(link.replace(FIELD, (typed, name: string) => (FIELDS.has(name) ? encodeURIComponent(FIELDS.get(name)!(values)) : typed))).href;
}

/** Whether the amount of the invoice comes in the link. If not, somebody has to look whether the link asks the right amount. */
export const hasPaymentAmount = (link: string): boolean => /\{bedrag(_centen)?\}/.test(link);

const EXAMPLE: PaymentLinkValues = { totalCents: 12100, number: '2026-0042' };

function parse(link: string): URL | null {
  try {
    return new URL(fillPaymentLink(link, EXAMPLE));
  } catch {
    return null;
  }
}

/** Where the link goes, for whoever has to trust it; letters that only look like others show as xn--. */
export const paymentLinkHost = (link: string): string | null => parse(link)?.host || null;

/** What is wrong with a link, for whoever typed it. A final invoice cannot be repaired, so this is strict. */
export function paymentLinkErrors(link: string): string[] {
  if (link.length > MAX_PAYMENT_LINK) return [`De betaallink mag niet langer zijn dan ${MAX_PAYMENT_LINK} tekens.`];
  if (!/^https:\/\//i.test(link)) return ['De betaallink moet beginnen met https://.'];
  // A browser skips extra slashes, and takes what comes after them for the site.
  if (!/^https:\/\/[^/?#\\]/i.test(link)) return ['De betaallink is geen geldig adres.'];
  // A browser silently drops some of these.
  if (/[\s\p{C}\\]/u.test(link)) return ['In de betaallink staat een spatie of een ander teken dat er niet in hoort.'];
  if (/[{}]/.test(/^https:\/\/[^/?#]*/i.exec(link)![0])) return ['Invulvelden kunnen niet in het eerste deel van de betaallink staan, voor de eerste /.'];
  const unknown = [...new Set([...link.matchAll(FIELD)].filter((m) => !FIELDS.has(m[1]!)).map((m) => m[0]))];
  if (unknown.length > 0) return [`Onbekend invulveld in de betaallink: ${unknown.join(', ')}. Je kunt ${PAYMENT_LINK_FIELDS.join(', ')} gebruiken.`];
  if (/[{}]/.test(link.replace(FIELD, ''))) return ['In de betaallink staat een losse accolade.'];
  const url = parse(link);
  if (url?.username || url?.password) return ['In de betaallink mag geen gebruikersnaam of wachtwoord staan.'];
  // A name without a point, such as localhost, exists only on the own network. An IP address says nothing to a customer.
  if (!url || !/\.[^.]*[^.\d][^.]*$/.test(url.hostname) || url.hostname.startsWith('[')) return ['De betaallink is geen geldig adres.'];
  return [];
}

/** The link that is printed on an invoice that becomes final: the one of the draft, or the fixed one. Nothing to pay is no link. */
export function printedPaymentLink(p: PaymentLinkValues & { kind: 'invoice' | 'credit_note'; pasted: string | null; fixed: string | null }): string | null {
  const link = p.pasted ?? p.fixed;
  return link && p.kind === 'invoice' && p.totalCents > 0 ? fillPaymentLink(link, p) : null;
}

/** Version 15 with level M. A larger code gets modules that are too small to scan from paper at the size on the invoice. */
export const PAYMENT_LINK_QR_VERSION = 15;
const MAX_QR_BYTES = 412;

/** What the QR code holds, or null when the link is too long for one. */
export const paymentLinkQrText = (link: string): string | null => (new TextEncoder().encode(link).length <= MAX_QR_BYTES ? link : null);
