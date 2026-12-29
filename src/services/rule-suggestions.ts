import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type BookedTransaction, SUGGEST_AFTER, type SuggestionKey, bookedAs, comparableValue, suggestRules } from '@/core/rule-suggestions';
import type { BookingRuleDef } from '@/core/booking-rules';
import { ownerBooking } from '@/core/legal-form-profiles';
import { today } from '@/core/today';
import { bankAccounts, bookingRules, dismissedRuleSuggestions, ledgerAccounts, vatCodes } from '@/db/schema/public';
import { type Ctx } from './context';
import { loadProfile } from './legal-form';
import { loadPartnerAccounts } from './partners';
import { mutate, parseInput, read } from './run';
import { loadVatPeriod } from './vat-period';

/** Booking rules that the app suggests from earlier bookings (docs/beslissingen-belgie.md BE76). Accepting one is createBookingRule. */

const keyFields = {
  matchField: z.enum(['counterparty_iban', 'counterparty_name']),
  matchValue: z.string().trim().min(1).max(200),
  direction: z.enum(['in', 'out']),
};

export const ruleSuggestionSchema = z.object({
  name: z.string().describe('De tegenpartij, ook de naam voor de regel.'),
  ...keyFields,
  action: z.enum(['book', 'private']),
  ledgerAccountId: z.uuid().nullable(),
  vatCodeId: z.uuid().nullable(),
  partnerId: z.uuid().nullable().describe('Alleen bij een privéregel van een vof of maatschap: de vennoot.'),
  count: z.number().int().describe('Op hoeveel gelijke boekingen het voorstel steunt.'),
  lastDate: z.string().describe('De datum van de laatste van die transacties.'),
});
export type RuleSuggestion = z.infer<typeof ruleSuggestionSchema>;

/** Older habits do not count. */
const MONTHS = 24;

export function listRuleSuggestions(ctx: Ctx): Promise<{ items: RuleSuggestion[] }> {
  return read(ctx, async (tx) => {
    const accounts = await tx.select({ id: ledgerAccounts.id, role: ledgerAccounts.systemRole, archivedAt: ledgerAccounts.archivedAt }).from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId));
    const withRole = (...roles: string[]) => accounts.filter((a) => a.role && roles.includes(a.role)).map((a) => a.id);
    const own = ownerBooking(await loadProfile(tx, ctx.administrationId));
    const sets = {
      bank: new Set((await tx.select({ id: bankAccounts.ledgerAccountId }).from(bankAccounts).where(eq(bankAccounts.administrationId, ctx.administrationId))).map((r) => r.id)),
      vat: new Set(withRole('vat_payable', 'vat_receivable')),
      private: new Map([...(own ? withRole(own.deposits, own.withdrawals) : []).map((id) => [id, null] as const), ...(await loadPartnerAccounts(tx, ctx.administrationId)).map((a) => [a.accountId, a.partnerId] as const)]),
      other: new Set(withRole('debtors', 'creditors', 'advances_payable', 'transfers', 'vat_settlement')),
    };
    // The current booking only: a reversed one is not the booking of its transaction any more.
    const rows = await tx.execute<{ date: string; amount: string; name: string | null; iban: string | null; description: string | null; lines: { a: string; v: string | null; c: string | null; m: boolean }[] }>(sql`
      select t.booking_date::text as date, t.amount_cents::text as amount, t.counterparty_name as name, t.counterparty_iban as iban, t.description,
             (select json_agg(json_build_object('a', l.ledger_account_id, 'v', l.vat_code_id, 'c', l.vat_component, 'm', l.sales_invoice_id is not null or l.purchase_document_id is not null))
                from journal_lines l where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id) as lines
        from bank_transactions t
       where t.administration_id = ${ctx.administrationId} and t.journal_entry_id is not null and t.booking_date > ${today()}::date - make_interval(months => ${MONTHS})
       order by t.booking_date, t.id`);
    if (rows.rows.length < SUGGEST_AFTER) return { items: [] };
    const booked = rows.rows.map((r): BookedTransaction => ({
      date: r.date,
      amountCents: Number(r.amount),
      counterpartyName: r.name,
      counterpartyIban: r.iban,
      description: r.description,
      booking: bookedAs(r.lines.map((l) => ({ accountId: l.a, vatCodeId: l.v, vatComponent: l.c, isMatched: l.m })), sets),
    }));
    const rules = (await tx.select().from(bookingRules).where(eq(bookingRules.administrationId, ctx.administrationId))) as BookingRuleDef[];
    const dismissed = (await tx.select().from(dismissedRuleSuggestions).where(eq(dismissedRuleSuggestions.administrationId, ctx.administrationId))) as SuggestionKey[];
    const codes = await tx.select({ id: vatCodes.id, archivedAt: vatCodes.archivedAt }).from(vatCodes).where(eq(vatCodes.administrationId, ctx.administrationId));
    const usable = (list: readonly { id: string; archivedAt: Date | null }[], id: string | null) => id === null || list.some((x) => x.id === id && !x.archivedAt);
    // Without VAT returns an earlier code has no use any more.
    const withVat = (await loadVatPeriod(tx, ctx.administrationId)) !== 'none';
    return { items: suggestRules(booked, rules, dismissed).filter((s) => usable(accounts, s.ledgerAccountId) && usable(codes, s.vatCodeId) && (withVat || !s.vatCodeId)) };
  });
}

const dismissInput = z.object({ ...keyFields, idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** The user does not want a rule for this counterparty and direction; it is never suggested again. */
export function dismissRuleSuggestion(ctx: Ctx, input: z.input<typeof dismissInput>): Promise<SuggestionKey> {
  const { idempotencyKey, ...key } = parseInput(dismissInput, input);
  return mutate(ctx, { action: 'booking_rule.dismiss_suggestion', entityType: 'booking_rule', input: key, idempotencyKey }, async (tx) => {
    const row = { ...key, matchValue: comparableValue(key) };
    await tx.insert(dismissedRuleSuggestions).values({ administrationId: ctx.administrationId, createdByUserId: ctx.userId, ...row }).onConflictDoNothing();
    return { result: key, summary: { direction: key.direction } };
  });
}
