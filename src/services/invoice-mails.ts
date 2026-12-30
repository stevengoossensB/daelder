import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defaultMailText } from '@/core/belgium/invoice-mail';
import { type BookkeepingCountry } from '@/core/countries';
import { INVOICE_LANGUAGES, type InvoiceLanguage, languageChoices } from '@/core/invoice-language';
import {
  type InvoiceMailValues,
  MAIL_FAILURE_TEXTS,
  MAIL_KINDS,
  type MailKind,
  type MailStatus,
  type MailText,
  fillMailText,
  isMailAddress,
  mailTemplateErrors,
  mailTextErrors,
  normalizeMailText,
  placeholdersLeft,
  shownMailStatus,
} from '@/core/invoice-mail';
import { type ReminderState, reminderKind } from '@/core/payment-reminder';
import { administrations, contacts, documents, invoiceEmailTexts, invoiceEmails, salesInvoices } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type SendResult, sendInvoiceMail, senderName } from '@/lib/mail';
import type { BuyerSnapshot, SellerSnapshot } from '@/lib/pdf/invoice-html';
import { getEInvoice, getEInvoiceStatus } from './belgium/e-invoice';
import { updateContact } from './contacts';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf } from './country';
import { invoiceLanguagesOf, requireLanguageOn } from './invoice-languages';
import { type InvoiceSender, invoiceSender } from './mail-accounts';
import { type InvoiceMailWithText, loadInvoiceMails } from './invoice-mail-history';
import { type BankState, loadBankState, loadReminderState, loadReminderText } from './payment-reminders';
import { mutate, parseInput, read, requirePermission } from './run';
import { getSalesInvoicePdf, invoicePdfFilename, openAmounts } from './sales-invoices';

/**
 * Mailing a final invoice or credit note to the customer (PLAN.md fase 22). Only from the app, never through MCP
 * (SPEC.md point 12), and only what somebody saw first. A mail is stored as `sending` and committed, sent outside the
 * transaction, and then gets its result. Nothing is ever sent again by itself.
 */

const OFF = 'Facturen mailen staat op deze installatie niet aan.';
const NO_REPLY_ADDRESS = 'Vul eerst het e-mailadres van je bedrijf in bij Instellingen. Daar komen de antwoorden van je klant binnen.';

/** Whether this administration can mail invoices: through its own mail account (BE68) or the server of the installation. */
export const invoiceMailAvailable = async (ctx: Ctx): Promise<boolean> => (await invoiceSender(ctx)) !== null;

async function requireSetup(ctx: Ctx): Promise<InvoiceSender> {
  const setup = await invoiceSender(ctx);
  if (!setup) throw new ServiceError('validation', OFF);
  return setup;
}

// ===== The own texts =====

const which = { kind: z.enum(MAIL_KINDS), language: z.enum(INVOICE_LANGUAGES) };

export interface MailTemplate extends MailText {
  kind: MailKind;
  language: InvoiceLanguage;
  isDefault: boolean;
}

async function loadTemplate(tx: Tx, ctx: Ctx, kind: MailKind, language: InvoiceLanguage): Promise<MailTemplate> {
  const [own] = await tx
    .select({ subject: invoiceEmailTexts.subject, body: invoiceEmailTexts.body })
    .from(invoiceEmailTexts)
    .where(and(eq(invoiceEmailTexts.administrationId, ctx.administrationId), eq(invoiceEmailTexts.kind, kind), eq(invoiceEmailTexts.language, language)));
  return { kind, language, ...(own ?? defaultMailText(await countryOf(tx, ctx.administrationId), kind, language)), isDefault: !own };
}

/** For every kind of mail in every language that is on. */
export function listMailTemplates(ctx: Ctx): Promise<MailTemplate[]> {
  return read(ctx, async (tx) => {
    const languages = languageChoices(await invoiceLanguagesOf(tx, ctx.administrationId));
    const out: MailTemplate[] = [];
    for (const kind of MAIL_KINDS) for (const language of languages) out.push(await loadTemplate(tx, ctx, kind, language));
    return out;
  });
}

export const saveMailTemplateInput = z.object({ ...which, subject: z.string().max(1000), body: z.string().max(20_000) }).strict();

export async function saveMailTemplate(ctx: Ctx, input: z.input<typeof saveMailTemplateInput>): Promise<MailTemplate> {
  const { kind, language, ...typed } = parseInput(saveMailTemplateInput, input);
  const text = normalizeMailText(typed);
  const errors = mailTemplateErrors(text);
  if (errors.length > 0) throw new ServiceError('validation', errors.join(' '));
  return storeTemplate(ctx, kind, language, text);
}

export const restoreMailTemplateInput = z.object(which).strict();

export async function restoreMailTemplate(ctx: Ctx, input: z.input<typeof restoreMailTemplateInput>): Promise<MailTemplate> {
  const { kind, language } = parseInput(restoreMailTemplateInput, input);
  return storeTemplate(ctx, kind, language, null);
}

/** The standard text is not stored, so that a better one in a later version applies. */
function storeTemplate(ctx: Ctx, kind: MailKind, language: InvoiceLanguage, own: MailText | null): Promise<MailTemplate> {
  return mutate(ctx, { action: 'administration.mail_texts', entityType: 'administration', input: { kind, language, ...own } }, async (tx) => {
    await requireLanguageOn(tx, ctx.administrationId, language);
    const standard = defaultMailText(await countryOf(tx, ctx.administrationId), kind, language);
    const text = own ?? standard;
    if (text.subject === standard.subject && text.body === standard.body) {
      await tx.delete(invoiceEmailTexts).where(and(eq(invoiceEmailTexts.administrationId, ctx.administrationId), eq(invoiceEmailTexts.kind, kind), eq(invoiceEmailTexts.language, language)));
    } else {
      await tx
        .insert(invoiceEmailTexts)
        .values({ administrationId: ctx.administrationId, kind, language, ...text })
        .onConflictDoUpdate({ target: [invoiceEmailTexts.administrationId, invoiceEmailTexts.kind, invoiceEmailTexts.language], set: { ...text, updatedAt: new Date() } });
    }
    return { result: await loadTemplate(tx, ctx, kind, language), entityId: ctx.administrationId, summary: { kind, language } };
  });
}

// ===== What is mailed about =====

interface Mailable {
  kind: MailKind;
  language: InvoiceLanguage;
  country: BookkeepingCountry;
  number: string;
  contactId: string;
  contactEmail: string | null;
  replyTo: string | null;
  needsPeppol: boolean;
  /** Belgium: the customer has no VAT number (BE78). */
  belgianConsumer: boolean;
  values: InvoiceMailValues;
}

async function hasPdf(tx: Tx, ctx: Ctx, invoiceId: string): Promise<boolean> {
  const [row] = await tx.select({ id: documents.id }).from(documents).where(and(eq(documents.administrationId, ctx.administrationId), eq(documents.salesInvoiceId, invoiceId), eq(documents.kind, 'sales_pdf'))).limit(1);
  return row !== undefined;
}

/** The invoice with everything a mail about it needs, or a refusal. */
async function loadMailable(tx: Tx, ctx: Ctx, id: string, reminder = false): Promise<Mailable> {
  const [row] = await tx
    .select({ invoice: salesInvoices, contactEmail: contacts.email, contactName: contacts.companyName, companyName: sql<string>`coalesce(${administrations.legalName}, ${administrations.name})`, companyEmail: administrations.email, country: administrations.bookkeepingCountry, iban: administrations.iban })
    .from(salesInvoices)
    .innerJoin(contacts, and(eq(contacts.administrationId, salesInvoices.administrationId), eq(contacts.id, salesInvoices.contactId)))
    .innerJoin(administrations, eq(administrations.id, salesInvoices.administrationId))
    .where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.id, id)));
  if (!row) throw notFound('Factuur');
  const { invoice } = row;
  if (invoice.status !== 'final') throw new ServiceError('validation', 'Maak de factuur eerst definitief. Een concept kun je niet mailen.');
  // A reminder may go with the original PDF of an imported invoice, if that came along (BE55, BE78).
  if (reminder && invoice.isImported && !(await hasPdf(tx, ctx, id))) throw new ServiceError('validation', 'Deze factuur is geïmporteerd zonder pdf. Stuur de herinnering vanuit het programma waar ze vandaan komt.');
  if (!reminder && (invoice.isImported || invoice.importTreatment !== null)) throw new ServiceError('validation', 'Deze factuur is geïmporteerd en heeft geen pdf van Daelder. Mail hem vanuit het programma waar hij vandaan komt.');
  // What the customer reads in the mail is what is on the invoice, also when the contact or the company changed since.
  // An imported invoice may have neither.
  const [seller, buyer] = [invoice.sellerSnapshot as SellerSnapshot | null, invoice.buyerSnapshot as BuyerSnapshot | null];
  const open = (await openAmounts(tx, ctx.administrationId, [id])).get(id) ?? 0;
  return {
    kind: invoice.kind as MailKind,
    language: invoice.language,
    country: row.country,
    number: invoice.number!,
    contactId: invoice.contactId,
    contactEmail: row.contactEmail,
    replyTo: row.companyEmail && isMailAddress(row.companyEmail) ? row.companyEmail : null,
    belgianConsumer: row.country === 'BE' && buyer?.countryCode === 'BE' && !buyer.vatId,
    needsPeppol: seller?.bookkeepingCountry === 'BE' && Boolean(seller.vatId) && buyer?.countryCode === 'BE' && Boolean(buyer.vatId),
    values: {
      language: invoice.language,
      invoiceDate: invoice.invoiceDate,
      dueDate: invoice.dueDate!,
      number: invoice.number!,
      customer: buyer?.companyName ?? row.contactName,
      attention: buyer?.attention ?? null,
      totalCents: invoice.totalCents!,
      openCents: Math.abs(open),
      iban: seller?.iban ?? row.iban,
      paymentLink: invoice.paymentLink,
      companyName: seller?.name ?? row.companyName,
    },
  };
}

// ===== Looking at it first =====

export interface InvoiceMailPreview extends MailText {
  invoiceId: string;
  kind: MailKind;
  number: string;
  from: string;
  fromName: string;
  /** Null: the company has no address yet, and nothing can be sent. */
  replyTo: string | null;
  attachment: string;
  /** The e-invoice (UBL) goes along: a Belgian invoice of which one can be made (BE66). */
  eInvoice: boolean;
  /** The address of the contact, or empty. */
  to: string;
  /** The contact has no address yet, so the one that is typed can be kept. */
  canSaveAddress: boolean;
  /** Nothing is open on this invoice, while the standard text asks for a payment. */
  settled: boolean;
  /** Between two Belgian companies with a VAT number a PDF is no longer enough (BE64). */
  needsPeppol: boolean;
  /** Goes back with `sendInvoiceMail`, which refuses when another mail went out in between. */
  sequenceNo: number;
  /** Only for a reminder (BE78). `openCents` goes back with `mailInvoice`, which refuses when a payment came in. */
  reminder?: ReminderState & { openCents: number; belgianConsumer: boolean; bank: BankState };
  /** The last one, whatever became of it. */
  previous: Pick<InvoiceMailWithText, 'to' | 'status' | 'createdAt'> | null;
}

/** A paid or credited invoice never gets a reminder, nor one that is not due yet. */
async function requireReminder(tx: Tx, ctx: Ctx, id: string): Promise<ReminderState> {
  const state = await loadReminderState(tx, ctx, id);
  if (!state) throw new ServiceError('validation', 'Voor deze factuur is geen herinnering nodig: ze is betaald, gecrediteerd of nog niet vervallen.');
  return state;
}

/** The mail as it would go out, with the text of the administration filled in. */
export async function previewInvoiceMail(ctx: Ctx, invoiceId: string, { reminder = false }: { reminder?: boolean } = {}): Promise<InvoiceMailPreview> {
  const id = parseInput(z.uuid(), invoiceId);
  await requirePermission(ctx, 'sales_invoice.mail');
  const setup = await requireSetup(ctx);
  const eInvoice = !reminder && (await getEInvoiceStatus(ctx, id))?.problem === null;
  return read(ctx, async (tx) => {
    const m = await loadMailable(tx, ctx, id, reminder);
    const state = reminder ? await requireReminder(tx, ctx, id) : null;
    const text = fillMailText(state ? await loadReminderText(tx, ctx, reminderKind(state.number), m.language) : await loadTemplate(tx, ctx, m.kind, m.language), m.values);
    const [last] = await loadInvoiceMails(tx, ctx, id);
    return {
      invoiceId: id,
      kind: m.kind,
      number: m.number,
      from: setup.from,
      fromName: senderName(setup.fromName ?? m.values.companyName),
      replyTo: setup.replyTo ?? m.replyTo,
      attachment: invoicePdfFilename(m, m.country),
      eInvoice,
      to: m.contactEmail ?? '',
      canSaveAddress: m.contactEmail === null,
      settled: m.kind === 'invoice' && m.values.openCents === 0,
      needsPeppol: !reminder && m.needsPeppol,
      ...(state && { reminder: { ...state, openCents: m.values.openCents, belgianConsumer: m.belgianConsumer, bank: await loadBankState(tx, ctx) } }),
      sequenceNo: (last?.sequenceNo ?? 0) + 1,
      previous: last ? { to: last.to, status: last.status, createdAt: last.createdAt } : null,
      ...text,
    };
  });
}

/** Everything mailed about an invoice, with the texts, for its screen. */
export async function listInvoiceMails(ctx: Ctx, invoiceId: string): Promise<InvoiceMailWithText[]> {
  const id = parseInput(z.uuid(), invoiceId);
  return read(ctx, (tx) => loadInvoiceMails(tx, ctx, id));
}

// ===== Sending =====

export const mailInvoiceInput = z
  .object({
    invoiceId: z.uuid(),
    to: z.string().trim().max(1000),
    subject: z.string().max(1000),
    body: z.string().max(20_000),
    sequenceNo: z.number().int().min(1),
    /** Keep the address with the contact, when that has none. */
    saveAddress: z.boolean().default(false),
    /** Makes it a reminder: the open amount that the screen showed (BE78). */
    reminderOpenCents: z.number().int().positive().optional(),
  })
  .strict();

export interface MailInvoiceResult {
  status: Exclude<MailStatus, 'sending'>;
  problem: string | null;
}

export async function mailInvoice(ctx: Ctx, input: z.input<typeof mailInvoiceInput>): Promise<MailInvoiceResult> {
  const { invoiceId, to, sequenceNo, saveAddress, reminderOpenCents, ...typed } = parseInput(mailInvoiceInput, input);
  if (ctx.source === 'mcp') throw new ServiceError('forbidden', 'Een factuur mailen kan alleen in de app.');
  await requirePermission(ctx, 'sales_invoice.mail');
  const setup = await requireSetup(ctx);
  const reminder = reminderOpenCents !== undefined;
  const text = normalizeMailText(typed);
  const left = placeholdersLeft(text);
  const errors = [
    ...(isMailAddress(to) ? [] : ['Vul één geldig e-mailadres in.']),
    ...mailTextErrors(text),
    // Otherwise the customer reads "{iban}".
    ...(left.length > 0 ? [`In de mail staat nog ${left.join(', ')}. Vervang dat of haal het weg.`] : []),
  ];
  if (errors.length > 0) throw new ServiceError('validation', errors.join(' '));

  const mailable = await read(ctx, (tx) => loadMailable(tx, ctx, invoiceId, reminder));
  const replyTo = setup.replyTo ?? mailable.replyTo;
  if (!replyTo) throw new ServiceError('validation', NO_REPLY_ADDRESS);
  // An account that needs a new sign-in is told now, and not as a mail that failed.
  await setup.check();
  // Before the mail is stored: making the PDF the first time takes a moment and can fail.
  const pdf = await getSalesInvoicePdf(ctx, invoiceId);
  const eInvoice = !reminder && (await getEInvoiceStatus(ctx, invoiceId))?.problem === null ? await getEInvoice(ctx, { id: invoiceId, withPdf: true }) : undefined;

  const mailId = await mutate(ctx, { action: 'sales_invoice.mail', entityType: 'sales_invoice', input: { invoiceId, to, sequenceNo, ...text, ...(reminder && { reminderOpenCents }) } }, async (tx) => {
    // One at a time for this administration: the count and the number below stay right until the commit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('daelder.invoice_mail:' || ${ctx.administrationId}::text, 0))`);
    const [last] = await tx
      .select({ id: invoiceEmails.id, sequenceNo: invoiceEmails.sequenceNo, status: invoiceEmails.status, createdAt: invoiceEmails.createdAt })
      .from(invoiceEmails)
      .where(and(eq(invoiceEmails.administrationId, ctx.administrationId), eq(invoiceEmails.salesInvoiceId, invoiceId)))
      .orderBy(desc(invoiceEmails.sequenceNo))
      .limit(1);
    if ((last?.sequenceNo ?? 0) + 1 !== sequenceNo) throw new ServiceError('conflict', 'Deze factuur is intussen al gemaild. Kijk bij de factuur wat er is verstuurd voordat je hem nog een keer mailt.');
    if (last?.status === 'sending') {
      if (shownMailStatus(last.status, last.createdAt, new Date()) === 'sending') throw new ServiceError('conflict', 'Er wordt al een mail over deze factuur verstuurd.');
      // The app stopped halfway that one. What became of it stays unknown.
      await finish(tx, ctx, last.id, { status: 'unknown', failure: 'interrupted' });
    }
    // A payment or a credit note that came in while the screen was open holds the reminder back.
    const reminderNo = reminder ? (await requireReminder(tx, ctx, invoiceId)).number : null;
    if (reminder && (await openAmounts(tx, ctx.administrationId, [invoiceId])).get(invoiceId) !== reminderOpenCents) {
      throw new ServiceError('conflict', 'Het openstaande bedrag is intussen veranderd. Open de herinnering opnieuw.');
    }
    // Every mail the server got to see, so that nobody can try addresses without end.
    const [sent] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(invoiceEmails)
      .where(and(eq(invoiceEmails.administrationId, ctx.administrationId), gt(invoiceEmails.createdAt, sql`now() - interval '24 hours'`), sql`coalesce(${invoiceEmails.failure}, '') not in ('connection', 'tls', 'login')`));
    if (sent!.n >= setup.perDay) throw new ServiceError('rate_limited', `Je kunt per 24 uur ${setup.perDay} facturen mailen. Dat aantal is bereikt. Probeer het later opnieuw.`);
    const [row] = await tx
      .insert(invoiceEmails)
      .values({ administrationId: ctx.administrationId, salesInvoiceId: invoiceId, sequenceNo, kind: mailable.kind, recipient: to, ...text, documentId: pdf.documentId!, withEInvoice: Boolean(eInvoice), reminderNo, createdByUserId: ctx.userId })
      .returning({ id: invoiceEmails.id });
    return { result: row!.id, entityId: invoiceId, summary: { number: mailable.number, ...(eInvoice && { eInvoice: true }), ...(reminderNo !== null && { reminder: reminderNo }) } };
  });

  const result = await sendInvoiceMail(setup, { to, fromName: setup.fromName ?? mailable.values.companyName, replyTo, subject: text.subject, text: text.body, attachment: pdf, eInvoice }).catch((): SendResult => ({ status: 'unknown', failure: 'interrupted' }));
  try {
    await read(ctx, (tx) => finish(tx, ctx, mailId, result));
  } catch {
    // It stays "sending" and counts as unknown after a while. Who sent it hears the real result now.
    console.error(`The result of invoice mail ${mailId} was not stored (${result.status})`);
  }
  if (saveAddress && result.status === 'sent') await keepAddress(ctx, invoiceId, to, reminder);
  return { status: result.status, problem: result.status === 'sent' ? null : MAIL_FAILURE_TEXTS[result.failure] };
}

/** Only an address that worked, and only for a contact that still has none. */
async function keepAddress(ctx: Ctx, invoiceId: string, email: string, reminder: boolean): Promise<void> {
  try {
    const { contactId, contactEmail } = await read(ctx, (tx) => loadMailable(tx, ctx, invoiceId, reminder));
    if (contactEmail === null) await updateContact(ctx, { id: contactId, email });
  } catch {
    // The mail went out, and that is what has to be told. The next time the address is asked again.
    console.error('The address of an invoice mail was not kept with the contact');
  }
}

async function finish(tx: Tx, ctx: Ctx, id: string, result: SendResult): Promise<void> {
  await tx
    .update(invoiceEmails)
    .set({ status: result.status, failure: result.status === 'sent' ? null : result.failure, finishedAt: new Date() })
    .where(and(eq(invoiceEmails.administrationId, ctx.administrationId), eq(invoiceEmails.id, id), eq(invoiceEmails.status, 'sending')));
}
