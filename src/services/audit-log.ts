import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { auditLog } from '@/db/schema/public';
import { BELGIAN_ACTION_LABELS } from './belgium/action-labels';
import type { Ctx } from './context';
import { loadProfile } from './legal-form';
import { type Action, ROLES, ROLE_NAMES, type MembershipRole } from './permissions';
import { changesOf, recordChangeSchema } from './record-changes';
import { parseInput, read } from './run';
import { userNames } from './user-names';

/**
 * Who did what (PLAN.md fase 12): every change is in the audit log, with the person and the channel, and with the old
 * and new values of the master data that changed in the same transaction (B237).
 */

/**
 * Written outside `mutate`: accepting an invitation (0018_access.sql), scripts/reopen.ts and scripts/read-only.ts, and
 * by the database when master data changed without an audit row (0039_record_changes.sql).
 */
type OtherAction = 'master_data.change' | 'member.join' | 'fiscal_year.reopen' | 'vat_quarter.reopen' | 'vat_supplement.reopen' | 'vat_month.reopen' | 'administration.read_only_on' | 'administration.read_only_off';

export const ACTION_LABELS: Record<Action | OtherAction, string> = {
  'export.request': 'Export gemaakt',
  'sales_invoice.store_pdf': 'Pdf van factuur bewaard',
  'contact.create': 'Contact aangemaakt',
  'contact.update': 'Contact gewijzigd',
  'contact.check_vat_id': 'Btw-nummer nagekeken in VIES',
  'product.create': 'Product aangemaakt',
  'product.update': 'Product gewijzigd',
  'sales_invoice.create_draft': 'Conceptfactuur gemaakt',
  'sales_invoice.update_draft': 'Conceptfactuur gewijzigd',
  'sales_invoice.delete_draft': 'Conceptfactuur verwijderd',
  'sales_invoice.create_credit_note_draft': 'Concept-creditfactuur gemaakt',
  'sales_invoice.finalize': 'Factuur definitief gemaakt',
  // Whether it went out is with the invoice.
  'sales_invoice.mail': 'Factuur laten mailen',
  'manual_entry.create_draft': 'Memoriaalconcept gemaakt',
  'manual_entry.update_draft': 'Memoriaalconcept gewijzigd',
  'manual_entry.delete_draft': 'Memoriaalconcept verwijderd',
  'manual_entry.post': 'Memoriaal definitief gemaakt',
  'manual_entry.reverse': 'Memoriaal tegengeboekt',
  'result_appropriation.create_draft': 'Concept resultaatbestemming gemaakt',
  'purchase_document.request_upload': 'Uploadlink gevraagd',
  'purchase_document.upload': 'Bon geüpload',
  'purchase_document.extract': 'Bon uitgelezen',
  'purchase_document.update': 'Bon gewijzigd',
  'purchase_document.delete': 'Bon verwijderd',
  'purchase_document.book': 'Bon geboekt',
  'purchase_document.private_payment': 'Bon als privé betaald geboekt',
  'purchase_document.reverse_private_payment': 'Privébetaling teruggedraaid',
  'purchase_document.reverse': 'Bon tegengeboekt',
  'bank_file.import': 'Bankbestand geïmporteerd',
  'bank_account.confirm_through': 'Bevestigd dat de bank is bijgewerkt',
  'bank_transaction.book': 'Banktransactie geboekt',
  'bank_transaction.reverse': 'Banktransactie tegengeboekt',
  'bank_transaction.mark_duplicate': 'Banktransactie als dubbel gemarkeerd',
  'bank_transaction.unmark_duplicate': 'Markering als dubbel weggehaald',
  'bank_transaction.confirm_proposals': 'Voorstellen van regels bevestigd',
  'entry_document.attach': 'Stuk toegevoegd',
  'entry_document.remove': 'Stuk weggehaald',
  'booking_rule.create': 'Boekingsregel gemaakt',
  'booking_rule.update': 'Boekingsregel gewijzigd',
  'booking_rule.delete': 'Boekingsregel verwijderd',
  'booking_rule.dismiss_suggestion': 'Voorstel voor een boekingsregel afgewezen',
  'journal_entry.post': 'Journaalpost geboekt',
  'journal_entry.reverse': 'Journaalpost tegengeboekt',
  'vat_quarter.close': 'Btw-kwartaal afgesloten',
  'vat_quarter.reopen': 'Btw-kwartaal heropend',
  'vat_supplement.close': 'Btw-suppletie afgesloten',
  'vat_supplement.reopen': 'Btw-suppletie heropend',
  'vat_return.set_filed_on': 'Datum van de aangifte vastgelegd',
  'fiscal_year.close': 'Boekjaar afgesloten',
  'fiscal_year.reopen': 'Boekjaar heropend',
  'ledger_file.upload': 'Auditfile geüpload',
  'ledger_import.confirm': 'Auditfile geïmporteerd',
  'opening_balance.confirm': 'Beginbalans geboekt',
  'ledger_account.create': 'Grootboekrekening aangemaakt',
  'ledger_account.update': 'Grootboekrekening gewijzigd',
  'ledger_account.delete': 'Grootboekrekening verwijderd',
  'vat_code.create': 'Btw-code aangemaakt',
  'vat_code.update': 'Btw-code gewijzigd',
  'bank_account.create': 'Bankrekening toegevoegd',
  'bank_account.update': 'Bankrekening gewijzigd',
  'year_check.explain': 'Punt van de jaarcontrole uitgelegd',
  'year_check.withdraw': 'Uitleg bij de jaarcontrole ingetrokken',
  'vat_check.explain': 'Punt van de btw-controle uitgelegd',
  'vat_check.withdraw': 'Uitleg bij de btw-controle ingetrokken',
  'administration.update': 'Bedrijfsgegevens gewijzigd',
  'administration.upload_logo': 'Logo gewijzigd',
  'administration.remove_logo': 'Logo verwijderd',
  'administration.invoice_numbering': 'Factuurnummering gewijzigd',
  'administration.record_numbering': 'Klant- of productnummering gewijzigd',
  'administration.number_existing': 'Bestaande klanten of producten genummerd',
  'administration.onboard': 'Administratie ingericht',
  'administration.mail_texts': 'Tekst van mails aan klanten gewijzigd',
  'administration.read_only_on': 'Administratie op alleen-lezen gezet',
  'administration.read_only_off': 'Alleen-lezen opgeheven',
  'partner.update': 'Vennoten gewijzigd',
  'ai_settings.save': 'AI-instellingen gewijzigd',
  'ai_settings.remove': 'AI-instellingen gewist',
  'mail_account.connect': 'Mailaccount gekoppeld',
  'mail_account.disconnect': 'Mailaccount ontkoppeld',
  'mail_settings.save': 'E-mailinstellingen gewijzigd',
  'purchase_mail.collect': 'Mail met inkoopfactuur bekeken',
  'payment_file.create': 'Betaalbestand gemaakt',
  'payment_file.withdraw': 'Betaalbestand ingetrokken',
  'payment_document.attach': 'Bon toegevoegd bij een betaling',
  'payment_document.detach': 'Bon losgekoppeld van een betaling',
  'budget.save': 'Budget gewijzigd',
  'expected_payment.save': 'Verwacht bedrag bewaard',
  'expected_payment.delete': 'Verwacht bedrag verwijderd',
  'recurring_invoice.save': 'Terugkerende factuur gewijzigd',
  'recurring_invoice.prepare': 'Terugkerende factuur als concept klaargezet',
  'member.invite': 'Iemand uitgenodigd',
  'member.revoke_invitation': 'Uitnodiging ingetrokken',
  'member.change_role': 'Rol gewijzigd',
  'member.remove': 'Toegang ingetrokken',
  'member.join': 'Uitnodiging geaccepteerd',
  ...BELGIAN_ACTION_LABELS,
  'master_data.change': 'Gegevens gewijzigd buiten de app om',
};

/** The same actions in a stichting or vereniging, where nothing is private (B147). */
const ADVANCE_LABELS: Partial<Record<string, string>> = {
  'purchase_document.private_payment': 'Bon als voorgeschoten geboekt',
  'purchase_document.reverse_private_payment': 'Voorgeschoten bon teruggedraaid',
};

export const auditLogItemSchema = z.object({
  id: z.uuid(),
  occurredAt: z.string(),
  actorName: z.string().nullable().describe('Wie het deed; null als de gebruiker niet bekend is.'),
  source: z.enum(['ui', 'mcp', 'system']).describe('ui: in de app, mcp: via een gekoppelde app, system: met een script of een update op de server.'),
  oauthClientId: z.string().nullable().describe('De gekoppelde app, bij source mcp.'),
  action: z.string(),
  description: z.string(),
  details: z.string().nullable(),
  entityType: z.string(),
  entityId: z.string().nullable(),
  changes: z.array(recordChangeSchema).describe('Wat er toen veranderde aan stamgegevens, zoals contacten, producten, rekeningen en bedrijfsgegevens. Leeg bij andere wijzigingen en bij wijzigingen van voor de update die dit ging bewaren.'),
  changeCount: z.number().int().describe('Hoeveel gegevens er veranderden. Is dit meer dan er in changes staan, dan staat de rest in de export (record_changes.csv).'),
});
export type AuditLogItem = z.infer<typeof auditLogItemSchema>;

const roleName = (v: unknown): string | null => ((ROLES as readonly unknown[]).includes(v) ? ROLE_NAMES[v as MembershipRole] : null);

/** The part of the summary that says which one: a person and role, a file, a number, a period, a reason. */
function detailsOf(summary: unknown): string | null {
  const s = (summary && typeof summary === 'object' ? summary : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
  // Closing a quarter keeps it as 2025-Q1.
  const quarter = /^(\d{4})-Q([1-4])$/.exec(text(s.period) ?? '');
  const parts = [
    text(s.name),
    s.previousRole ? [roleName(s.previousRole), roleName(s.role)].filter(Boolean).join(' wordt ') : roleName(s.role),
    text(s.filename),
    text(s.number),
    typeof s.year === 'number' ? `${typeof s.quarter === 'number' ? `kwartaal ${s.quarter} van ` : ''}${s.year}` : null,
    quarter && `kwartaal ${quarter[2]} van ${quarter[1]}`,
    text(s.filedOn) && `ingediend op ${text(s.filedOn)!.split('-').reverse().join('-')}`,
    text(s.reason),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ').slice(0, 300) : null;
}

export const listAuditLogInput = z
  .object({
    from: z.iso.date().optional(),
    /** Up to and including this day. */
    to: z.iso.date().optional(),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.uuid().optional(),
  })
  .strict();

/** The changes in this administration, newest first; for every role, like everything there is to look at. */
export async function listAuditLog(ctx: Ctx, input: z.input<typeof listAuditLogInput> = {}): Promise<{ items: AuditLogItem[]; nextCursor: string | null }> {
  const q = parseInput(listAuditLogInput, input);
  return read(ctx, async (tx) => {
    const day = (d: string) => sql`(${d}::date::timestamp at time zone 'Europe/Amsterdam')`;
    const rows = await tx
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.administrationId, ctx.administrationId),
          q.from ? gte(auditLog.occurredAt, day(q.from)) : undefined,
          q.to ? lt(auditLog.occurredAt, sql`((${q.to}::date + 1)::timestamp at time zone 'Europe/Amsterdam')`) : undefined,
          q.cursor ? lt(auditLog.id, q.cursor) : undefined,
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const names = await userNames(tx, page.map((r) => r.actorUserId));
    const changes = await changesOf(tx, ctx.administrationId, page.map((r) => r.id));
    const own = (await loadProfile(tx, ctx.administrationId)).advancesAccount ? ADVANCE_LABELS : {};
    const items = page.map((r) => ({
      id: r.id,
      occurredAt: r.occurredAt.toISOString(),
      actorName: r.actorUserId ? (names.get(r.actorUserId) ?? null) : null,
      source: r.source as AuditLogItem['source'],
      oauthClientId: r.oauthClientId,
      action: r.action,
      description: own[r.action] ?? ACTION_LABELS[r.action as Action] ?? r.action,
      details: detailsOf(r.summary),
      entityType: r.entityType,
      entityId: r.entityId,
      ...(changes.get(r.id) ?? { changes: [], changeCount: 0 }),
    }));
    return { items, nextCursor: rows.length > q.limit ? page.at(-1)!.id : null };
  });
}
