import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { INVOICE_LANGUAGES, type InvoiceLanguage, languageChoices } from '@/core/invoice-language';
import { type MailText, mailTemplateErrors, normalizeMailText } from '@/core/invoice-mail';
import { DEFAULT_REMINDER_DAYS, MAX_REMINDER_DAYS, REMINDER_KINDS, type ReminderDays, type ReminderKind, type ReminderState, defaultReminderText, reminderState } from '@/core/payment-reminder';
import { today } from '@/core/today';
import { reminderSettings, reminderTexts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from './context';
import { countryOf } from './country';
import { invoiceLanguagesOf, requireLanguageOn } from './invoice-languages';
import { mutate, parseInput, read } from './run';

/**
 * Reminders for invoices that are not paid in time (docs/beslissingen-belgie.md BE78), for both countries: which
 * invoices, after how many days and with what text. A reminder itself is a mail about an invoice, so sending is in
 * invoice-mails.ts, with the same guards. Nothing goes out by itself.
 */

// ===== When =====

async function loadDays(tx: Tx, ctx: Ctx): Promise<ReminderDays> {
  const [row] = await tx.select({ firstDays: reminderSettings.firstDays, nextDays: reminderSettings.nextDays }).from(reminderSettings).where(eq(reminderSettings.administrationId, ctx.administrationId));
  return row ?? DEFAULT_REMINDER_DAYS;
}

export function getReminderDays(ctx: Ctx): Promise<ReminderDays> {
  return read(ctx, (tx) => loadDays(tx, ctx));
}

const days = z.number().int().min(1).max(MAX_REMINDER_DAYS);
export const saveReminderDaysInput = z.object({ firstDays: days, nextDays: days }).strict();

export async function saveReminderDays(ctx: Ctx, input: ReminderDays): Promise<ReminderDays> {
  const data = parseInput(saveReminderDaysInput, input);
  return mutate(ctx, { action: 'administration.mail_texts', entityType: 'administration', input: { reminderDays: data } }, async (tx) => {
    const set = { ...data, updatedByUserId: ctx.userId };
    await tx.insert(reminderSettings).values({ administrationId: ctx.administrationId, ...set }).onConflictDoUpdate({ target: reminderSettings.administrationId, set: { ...set, updatedAt: new Date() } });
    return { result: data, entityId: ctx.administrationId, summary: { reminderDays: data } };
  });
}

// ===== What it says =====

export interface ReminderTemplate extends MailText {
  kind: ReminderKind;
  language: InvoiceLanguage;
  isDefault: boolean;
}

export async function loadReminderText(tx: Tx, ctx: Ctx, kind: ReminderKind, language: InvoiceLanguage): Promise<ReminderTemplate> {
  const [own] = await tx
    .select({ subject: reminderTexts.subject, body: reminderTexts.body })
    .from(reminderTexts)
    .where(and(eq(reminderTexts.administrationId, ctx.administrationId), eq(reminderTexts.kind, kind), eq(reminderTexts.language, language)));
  return { kind, language, ...(own ?? defaultReminderText(await countryOf(tx, ctx.administrationId), kind, language)), isDefault: !own };
}

/** For the first and later reminders, in every language that is on. */
export function listReminderTexts(ctx: Ctx): Promise<ReminderTemplate[]> {
  return read(ctx, async (tx) => {
    const out: ReminderTemplate[] = [];
    for (const language of languageChoices(await invoiceLanguagesOf(tx, ctx.administrationId))) for (const kind of REMINDER_KINDS) out.push(await loadReminderText(tx, ctx, kind, language));
    return out;
  });
}

const which = { kind: z.enum(REMINDER_KINDS), language: z.enum(INVOICE_LANGUAGES) };
export const saveReminderTextInput = z.object({ ...which, subject: z.string().max(1000), body: z.string().max(20_000) }).strict();

export async function saveReminderText(ctx: Ctx, input: z.input<typeof saveReminderTextInput>): Promise<ReminderTemplate> {
  const { kind, language, ...typed } = parseInput(saveReminderTextInput, input);
  const text = normalizeMailText(typed);
  const errors = mailTemplateErrors(text);
  if (errors.length > 0) throw new ServiceError('validation', errors.join(' '));
  return storeText(ctx, kind, language, text);
}

export async function restoreReminderText(ctx: Ctx, input: { kind: ReminderKind; language: InvoiceLanguage }): Promise<ReminderTemplate> {
  const { kind, language } = parseInput(z.object(which).strict(), input);
  return storeText(ctx, kind, language, null);
}

/** The standard text is not stored, so that a better one in a later version applies. */
function storeText(ctx: Ctx, kind: ReminderKind, language: InvoiceLanguage, own: MailText | null): Promise<ReminderTemplate> {
  return mutate(ctx, { action: 'administration.mail_texts', entityType: 'administration', input: { reminder: kind, language, ...own } }, async (tx) => {
    await requireLanguageOn(tx, ctx.administrationId, language);
    const standard = defaultReminderText(await countryOf(tx, ctx.administrationId), kind, language);
    if (!own || (own.subject === standard.subject && own.body === standard.body)) {
      await tx.delete(reminderTexts).where(and(eq(reminderTexts.administrationId, ctx.administrationId), eq(reminderTexts.kind, kind), eq(reminderTexts.language, language)));
    } else {
      await tx
        .insert(reminderTexts)
        .values({ administrationId: ctx.administrationId, kind, language, ...own })
        .onConflictDoUpdate({ target: [reminderTexts.administrationId, reminderTexts.kind, reminderTexts.language], set: { ...own, updatedAt: new Date() } });
    }
    return { result: await loadReminderText(tx, ctx, kind, language), entityId: ctx.administrationId, summary: { reminder: kind, language } };
  });
}

// ===== Which invoices =====

export const bankStateSchema = z.object({
  until: z.string().nullable().describe('Laatste dag waarvan er banktransacties zijn; null zonder bankgegevens. Een betaling daarna kent de app nog niet.'),
  unprocessed: z.number().int().describe('Ontvangsten die nog niet zijn verwerkt; daar kan een betaling tussen zitten.'),
});
export type BankState = z.infer<typeof bankStateSchema>;

/** The app only knows a payment once the bank file is imported and the transaction is processed. */
export async function loadBankState(tx: Tx, ctx: Ctx): Promise<BankState> {
  const r = await tx.execute<{ until: string | null; unprocessed: number }>(sql`
    select greatest((select max(booking_date) from bank_transactions where administration_id = ${ctx.administrationId}),
                    (select max(period_end) from bank_imports where administration_id = ${ctx.administrationId}))::text as until,
           (select count(*)::int from bank_transactions where administration_id = ${ctx.administrationId} and journal_entry_id is null and amount_cents > 0) as unprocessed`);
  return { until: r.rows[0]?.until ?? null, unprocessed: r.rows[0]?.unprocessed ?? 0 };
}

interface Row extends Record<string, unknown> {
  id: string;
  number: string | null;
  kind: string;
  status: string;
  contact_id: string;
  name: string;
  email: string | null;
  due: string | null;
  total: string;
  open: string;
  reminders: number;
  last: string | null;
  has_pdf: boolean;
}

/** The invoices past their due date with something open. A reminder that failed did not go out and does not count. */
async function loadOverdue(tx: Tx, ctx: Ctx, invoiceId?: string): Promise<Row[]> {
  const r = await tx.execute<Row>(sql`
    select i.id, i.number, i.kind, i.status, i.contact_id, coalesce(i.buyer_snapshot ->> 'companyName', c.company_name) as name, c.email, i.due_date::text as due, i.total_cents::text as total, o.open::text, m.reminders, m.last::text,
           not i.is_imported or exists (select 1 from documents d where d.administration_id = i.administration_id and d.sales_invoice_id = i.id and d.kind = 'sales_pdf') as has_pdf
      from sales_invoices i
      join contacts c on c.administration_id = i.administration_id and c.id = i.contact_id
      cross join lateral (
        select coalesce(sum(l.amount_cents), 0) as open from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
         where l.administration_id = i.administration_id and l.sales_invoice_id = i.id and a.system_role = 'debtors') o
      cross join lateral (
        select count(*)::int as reminders, (max(e.created_at) at time zone 'Europe/Amsterdam')::date as last from invoice_emails e
         where e.administration_id = i.administration_id and e.sales_invoice_id = i.id and e.reminder_no is not null and e.status <> 'failed') m
     where i.administration_id = ${ctx.administrationId} and i.status = 'final' and i.kind = 'invoice' and i.due_date < ${today()}::date and o.open > 0
       ${invoiceId ? sql`and i.id = ${invoiceId}` : sql``}
     order by i.due_date, i.id`);
  return r.rows;
}

const stateOf = (r: Row, d: ReminderDays): ReminderState | null =>
  reminderState({ kind: r.kind, status: r.status, dueDate: r.due, openCents: Number(r.open), reminders: r.reminders, lastReminderOn: r.last }, d, today());

/** Null when this invoice needs no reminder: paid, credited or not past its due date. */
export async function loadReminderState(tx: Tx, ctx: Ctx, invoiceId: string): Promise<ReminderState | null> {
  const [row] = await loadOverdue(tx, ctx, invoiceId);
  return row ? stateOf(row, await loadDays(tx, ctx)) : null;
}

export const paymentRemindersSchema = z.object({
  firstDays: z.number().int().describe('Dagen na de vervaldatum voor de eerste herinnering.'),
  nextDays: z.number().int().describe('Dagen na een herinnering voor de volgende.'),
  bank: bankStateSchema,
  count: z.number().int().describe('Vervallen facturen waarop nog iets openstaat.'),
  dueCount: z.number().int().describe('Waarvan er nu een herinnering kan gaan volgens die dagen.'),
  openCents: z.number().int().describe('Wat er samen openstaat.'),
  items: z.array(
    z.object({
      invoiceId: z.uuid(),
      number: z.string().nullable(),
      contactId: z.uuid(),
      contactName: z.string(),
      address: z.string().nullable().describe('Het mailadres van de klant.'),
      dueDate: z.string(),
      daysLate: z.number().int(),
      totalCents: z.number().int(),
      openCents: z.number().int().describe('Nog open na betalingen en creditfacturen.'),
      remindersSent: z.number().int(),
      lastReminderOn: z.string().nullable(),
      nextNumber: z.number().int().describe('Het nummer van de volgende herinnering; 1 is de eerste.'),
      due: z.boolean(),
      from: z.string().describe('De eerste dag waarop die volgens de instellingen kan.'),
      hasPdf: z.boolean().describe('false: geïmporteerd zonder pdf, dus de app kan er geen herinnering voor mailen.'),
    }),
  ),
});
export type PaymentReminders = z.infer<typeof paymentRemindersSchema>;

export const listPaymentRemindersInput = z.object({ dueOnly: z.boolean().default(false), limit: z.number().int().min(1).max(200).default(100) }).strict();

/** The overdue invoices, the longest first, with the reminders that went out. */
export async function listPaymentReminders(ctx: Ctx, input: z.input<typeof listPaymentRemindersInput> = {}): Promise<PaymentReminders> {
  const q = parseInput(listPaymentRemindersInput, input);
  return read(ctx, async (tx) => {
    const d = await loadDays(tx, ctx);
    const all = (await loadOverdue(tx, ctx)).flatMap((r) => {
      const state = stateOf(r, d);
      if (!state) return [];
      return [{ invoiceId: r.id, number: r.number, contactId: r.contact_id, contactName: r.name, address: r.email, dueDate: r.due!, daysLate: state.daysLate, totalCents: Number(r.total), openCents: Number(r.open), remindersSent: r.reminders, lastReminderOn: r.last, nextNumber: state.number, due: state.due, from: state.from, hasPdf: r.has_pdf }];
    });
    return {
      ...d,
      bank: await loadBankState(tx, ctx),
      count: all.length,
      dueCount: all.filter((i) => i.due).length,
      openCents: all.reduce((n, i) => n + i.openCents, 0),
      items: all.filter((i) => i.due || !q.dueOnly).slice(0, q.limit),
    };
  });
}
