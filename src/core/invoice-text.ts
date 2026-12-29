import { type InvoiceLanguage, formatInvoiceDate, invoiceLabels, monthAndYear, quarterAndYear } from './invoice-language';

/** The invoice details a text can refer to (B195). */
export interface InvoiceTextValues {
  language: InvoiceLanguage;
  invoiceDate: string;
  dueDate: string;
  /** A draft has no number yet; pass what should stand there until then. */
  number: string;
  customer: string;
  attention: string | null;
}

/** Stands for the invoice number on a draft. */
export const draftNumber = (language: InvoiceLanguage) => invoiceLabels(language).draft;

const yearOf = (v: InvoiceTextValues) => Number(v.invoiceDate.slice(0, 4));
/** Months since year 0, so that adding and subtracting crosses a year by itself. */
const monthIndex = (v: InvoiceTextValues) => yearOf(v) * 12 + Number(v.invoiceDate.slice(5, 7)) - 1;
const month = (v: InvoiceTextValues, offset: number) => monthAndYear(v.language, (monthIndex(v) + offset) % 12, Math.floor((monthIndex(v) + offset) / 12));
const quarter = (v: InvoiceTextValues, offset: number) => quarterAndYear(v.language, (quarterIndex(v) + offset) % 4, Math.floor((quarterIndex(v) + offset) / 4));
const quarterIndex = (v: InvoiceTextValues) => Math.floor(monthIndex(v) / 3);

const PLACEHOLDERS = new Map<string, (v: InvoiceTextValues) => string>([
  ['maand', (v) => month(v, 0)],
  ['vorige_maand', (v) => month(v, -1)],
  ['volgende_maand', (v) => month(v, 1)],
  ['kwartaal', (v) => quarter(v, 0)],
  ['vorig_kwartaal', (v) => quarter(v, -1)],
  ['jaar', (v) => String(yearOf(v))],
  ['vorig_jaar', (v) => String(yearOf(v) - 1)],
  ['volgend_jaar', (v) => String(yearOf(v) + 1)],
  ['factuurnummer', (v) => v.number],
  ['factuurdatum', (v) => formatInvoiceDate(v.language, v.invoiceDate)],
  ['vervaldatum', (v) => formatInvoiceDate(v.language, v.dueDate)],
  ['klant', (v) => v.customer],
  ['contactpersoon', (v) => v.attention?.trim() || v.customer],
]);

/** Every placeholder with its braces, for the explanation in the app and in the MCP tools. */
export const PLACEHOLDER_NAMES = [...PLACEHOLDERS.keys()].map((name) => `{${name}}`);

/**
 * Fills in the placeholders of an invoice text. The text is read once, so a customer name with braces in it is never
 * filled in itself. What is not a known placeholder stays as typed.
 */
export function fillInvoiceText(text: string, values: InvoiceTextValues): string {
  return fillPlaceholders(text, (name) => invoiceTextValue(name, values));
}

/** What `{name}` stands for in the text of an invoice; undefined when it is no placeholder. */
export const invoiceTextValue = (name: string, values: InvoiceTextValues): string | undefined => PLACEHOLDERS.get(name)?.(values);

export const fillPlaceholders = (text: string, valueOf: (name: string) => string | null | undefined): string => text.replace(/\{([^{}]*)\}/g, (typed, name: string) => valueOf(name) ?? typed);

/** What looks like a placeholder but is not one, such as a typing error. Each once, with its braces. */
export function unknownPlaceholders(texts: readonly (string | null | undefined)[], known: readonly string[] = PLACEHOLDER_NAMES): string[] {
  const found = texts.flatMap((t) => [...(t ?? '').matchAll(/\{[\p{L}][\p{L}_ -]*\}/gu)]);
  return [...new Set(found.map((m) => m[0]).filter((name) => !known.includes(name)))];
}
