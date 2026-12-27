import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type LegalFormProfile, closesAtYearEnd, hasPrivateBooking } from '@/core/legal-form-profiles';
import { ledgerAccounts } from '@/db/schema/public';
import { type Ctx, ServiceError, notFound } from './context';
import { loadProfile } from './legal-form';
import { type ListInput, type Page, listInput } from './pagination';
import { mutate, parseInput, read } from './run';
import { acceptVatFields, vatDefaults } from './vat-period';

export const ledgerAccountSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
  systemRole: z.string().nullable(),
  defaultVatCodeId: z.uuid().nullable(),
  archived: z.boolean(),
  partnerId: z.uuid().optional().describe('Alleen bij de rekeningen van een vennoot (vof of maatschap).'),
});
export type LedgerAccount = z.infer<typeof ledgerAccountSchema>;

const columns = {
  id: ledgerAccounts.id,
  code: ledgerAccounts.code,
  name: ledgerAccounts.name,
  type: ledgerAccounts.type,
  systemRole: ledgerAccounts.systemRole,
  defaultVatCodeId: ledgerAccounts.defaultVatCodeId,
  archivedAt: ledgerAccounts.archivedAt,
  partnerId: ledgerAccounts.partnerId,
};

/** Their names follow the partner, and the import of an auditfile finds them by name. */
const PARTNER_ACCOUNT = 'Deze rekening hoort bij een vennoot. Pas de naam van de vennoot aan bij Instellingen; de rekening zelf blijft bestaan.';

type VatDefaults = Awaited<ReturnType<typeof vatDefaults>>;

function toDto(r: { archivedAt: Date | null; type: string; partnerId: string | null } & Omit<LedgerAccount, 'archived' | 'type' | 'partnerId'>, vat: VatDefaults): LedgerAccount {
  const { archivedAt, partnerId, ...rest } = r;
  return { ...rest, defaultVatCodeId: vat.stored ? rest.defaultVatCodeId : null, type: rest.type as LedgerAccount['type'], archived: archivedAt !== null, ...(partnerId ? { partnerId } : {}) };
}

/** Ledger accounts ordered by code; `cursor` is the last code of the previous page. */
export async function listLedgerAccounts(ctx: Ctx, input: ListInput = {}): Promise<Page<LedgerAccount>> {
  const q = parseInput(listInput, input);
  return read(ctx, async (tx) => {
    const rows = await tx
      .select(columns)
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), q.includeArchived ? undefined : isNull(ledgerAccounts.archivedAt), q.cursor ? gt(ledgerAccounts.code, q.cursor) : undefined))
      .orderBy(asc(ledgerAccounts.code))
      .limit(q.limit + 1);
    const defaults = await vatDefaults(tx, ctx.administrationId);
    const items = rows.slice(0, q.limit).map((r) => toDto(r, defaults));
    return { items, nextCursor: rows.length > q.limit ? (items.at(-1)?.code ?? null) : null };
  });
}

export async function getLedgerAccount(ctx: Ctx, id: string): Promise<LedgerAccount> {
  return read(ctx, async (tx) => {
    const [row] = await tx.select(columns).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, id)));
    if (!row) throw notFound('Grootboekrekening');
    return toDto(row, await vatDefaults(tx, ctx.administrationId));
  });
}

export const createLedgerAccountInput = z
  .object({
    code: z.string().regex(/^[0-9A-Za-z.-]{1,10}$/),
    name: z.string().trim().min(1).max(200),
    type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
    defaultVatCodeId: z.uuid().nullable().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

export async function createLedgerAccount(ctx: Ctx, input: z.input<typeof createLedgerAccountInput>): Promise<LedgerAccount> {
  const { idempotencyKey, ...data } = parseInput(createLedgerAccountInput, input);
  return mutate(ctx, { action: 'ledger_account.create', entityType: 'ledger_account', input: data, idempotencyKey }, async (tx) => {
    const accepted = await acceptVatFields(tx, ctx.administrationId, data, ['defaultVatCodeId']);
    const profile = await loadProfile(tx, ctx.administrationId);
    refusePrivateAccount(profile, data);
    const [row] = await tx
      .insert(ledgerAccounts)
      .values({ administrationId: ctx.administrationId, ...accepted, closesAtYearEnd: closesAtYearEnd(profile, data.type) })
      .returning(columns);
    if (!row) throw new Error('insert returned nothing');
    return { result: toDto(row, await vatDefaults(tx, ctx.administrationId)), entityId: row.id, summary: { code: row.code } };
  });
}

/** A stichting or vereniging has nothing private, so also no account for it, new or restored (B146). */
export const isPrivateAccount = (profile: LegalFormProfile, account: { name: string; type: string }): boolean =>
  !hasPrivateBooking(profile) && account.type === 'equity' && /(^|[^\p{L}])priv[eé]/iu.test(account.name);

function refusePrivateAccount(profile: LegalFormProfile, account: { name: string; type: string }) {
  if (isPrivateAccount(profile, account)) {
    throw new ServiceError('validation', 'Een stichting of vereniging heeft geen privérekeningen. Wat iemand voorschiet leg je vast bij het inkoopstuk.');
  }
}

export const updateLedgerAccountInput = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(200).optional(),
    defaultVatCodeId: z.uuid().nullable().optional(),
    archived: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

export async function updateLedgerAccount(ctx: Ctx, input: z.input<typeof updateLedgerAccountInput>): Promise<LedgerAccount> {
  const { idempotencyKey, id, archived, ...data } = parseInput(updateLedgerAccountInput, input);
  return mutate(ctx, { action: 'ledger_account.update', entityType: 'ledger_account', input: { id, archived, ...data }, idempotencyKey }, async (tx) => {
    const accepted = await acceptVatFields(tx, ctx.administrationId, data, ['defaultVatCodeId']);
    const [row] = await tx
      .update(ledgerAccounts)
      .set({ id, ...accepted, ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }) })
      .where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, id)))
      .returning(columns);
    if (!row) throw notFound('Grootboekrekening');
    if (data.name !== undefined || archived === false) refusePrivateAccount(await loadProfile(tx, ctx.administrationId), row);
    if (row.partnerId && (data.name !== undefined || archived)) throw new ServiceError('validation', PARTNER_ACCOUNT);
    return { result: toDto(row, await vatDefaults(tx, ctx.administrationId)), entityId: row.id, summary: { fields: Object.keys(data), archived } };
  });
}

/** Deletes an account without journal lines and without system role. */
export async function deleteLedgerAccount(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'ledger_account.delete', entityType: 'ledger_account', input: { id } }, async (tx) => {
    const [row] = await tx.delete(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, id))).returning({ id: ledgerAccounts.id, systemRole: ledgerAccounts.systemRole });
    if (!row) throw notFound('Grootboekrekening');
    if (row.systemRole) throw new ServiceError('validation', 'Een rekening met een systeemrol kan niet worden verwijderd.');
    return { result: { id: row.id }, entityId: row.id };
  });
}
