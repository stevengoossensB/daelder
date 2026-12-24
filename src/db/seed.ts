import { and, eq, inArray } from 'drizzle-orm';
import { type LegalForm, isSupportedLegalForm } from '@/core/legal-forms';
import { type VatPeriodKind } from '@/core/periods';
import { STANDARD_CHART, STANDARD_VAT_CODES, chartForLegalForm } from '@/core/seed-data';
import { buildTestAdministrationEntries } from '@/core/test-administration';
import { insertJournalEntry } from './journal-store';
import { administrations, ledgerAccounts, memberships, vatCodes } from './schema/public';
import { type Tx } from './types';

/** Loads the standard chart of accounts and VAT codes into an administration (owner role). Idempotent. */
export async function seedStandardSchema(tx: Tx, administrationId: string): Promise<void> {
  const [adm] = await tx.select({ legalForm: administrations.legalForm }).from(administrations).where(eq(administrations.id, administrationId));
  if (!adm || !isSupportedLegalForm(adm.legalForm)) throw new Error(`No administration ${administrationId} with a supported legal form`);
  await tx
    .insert(vatCodes)
    .values(
      STANDARD_VAT_CODES.map((c) => ({
        administrationId,
        code: c.code,
        name: c.name,
        direction: c.direction,
        rateBps: c.rateBps,
        mechanism: c.mechanism,
        baseRubric: c.baseRubric,
        vatRubric: c.vatRubric,
        deductionRubric: c.deductionRubric,
        deductibleBps: c.deductibleBps,
        periodBasis: c.periodBasis,
        requiresCustomerVatId: c.requiresCustomerVatId,
        invoiceNote: c.invoiceNote,
      })),
    )
    .onConflictDoNothing();
  const codes = await tx.select({ id: vatCodes.id, code: vatCodes.code }).from(vatCodes).where(eq(vatCodes.administrationId, administrationId));
  const codeId = new Map(codes.map((c) => [c.code, c.id]));
  await tx
    .insert(ledgerAccounts)
    .values(
      chartForLegalForm(adm.legalForm).map((a) => ({
        administrationId,
        code: a.code,
        name: a.name,
        type: a.type,
        systemRole: a.systemRole,
        defaultVatCodeId: a.defaultVatCode ? (codeId.get(a.defaultVatCode) ?? null) : null,
        archivedAt: a.archived ? new Date() : null,
      })),
    )
    .onConflictDoNothing();
}

/**
 * Gives the equity and private accounts the roles of the chosen legal form and archives those of the
 * other one (BE7). Only before the first booking: the database refuses it afterwards.
 */
export async function applyLegalForm(tx: Tx, administrationId: string, form: LegalForm): Promise<void> {
  const own = eq(ledgerAccounts.administrationId, administrationId);
  await tx
    .update(ledgerAccounts)
    .set({ systemRole: null })
    .where(and(own, inArray(ledgerAccounts.systemRole, ['equity', 'private_deposits', 'private_withdrawals'])));
  const formSpecific = new Set(STANDARD_CHART.filter((a) => a.legalForm !== null).map((a) => a.code));
  for (const a of chartForLegalForm(form)) {
    const role = a.systemRole === 'equity' || a.systemRole === 'private_deposits' || a.systemRole === 'private_withdrawals' ? a.systemRole : null;
    if (!formSpecific.has(a.code) && role === null) continue;
    await tx
      .update(ledgerAccounts)
      .set({ ...(role ? { systemRole: role } : {}), ...(formSpecific.has(a.code) ? { archivedAt: a.archived ? new Date() : null } : {}) })
      .where(and(own, eq(ledgerAccounts.code, a.code)));
  }
}

/** Creates an administration with the standard schema, optionally with an owner. */
export async function createAdministration(
  tx: Tx,
  input: { id?: string; name: string; ownerUserId?: string; bookkeepingStartDate?: string; legalForm?: LegalForm; vatPeriod?: VatPeriodKind },
): Promise<string> {
  const [row] = await tx
    .insert(administrations)
    .values({ ...(input.id ? { id: input.id } : {}), name: input.name, bookkeepingStartDate: input.bookkeepingStartDate ?? null, legalForm: input.legalForm ?? 'company', vatPeriod: input.vatPeriod ?? 'quarter' })
    .returning({ id: administrations.id });
  if (!row) throw new Error('administration insert returned nothing');
  await seedStandardSchema(tx, row.id);
  if (input.ownerUserId) await tx.insert(memberships).values({ administrationId: row.id, userId: input.ownerUserId, role: 'owner' });
  return row.id;
}

/** Books the fixed test administration documents (src/core/seed-data.ts) as journal entries. */
export async function bookTestAdministration(tx: Tx, administrationId: string): Promise<void> {
  const accounts = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.administrationId, administrationId));
  const accountId = new Map(accounts.map((a) => [a.code, a.id]));
  const codes = await tx.select({ id: vatCodes.id, code: vatCodes.code }).from(vatCodes).where(eq(vatCodes.administrationId, administrationId));
  const codeId = new Map(codes.map((c) => [c.code, c.id]));
  const resolve = (code: string) => {
    const id = accountId.get(code);
    if (!id) throw new Error(`Unknown account ${code}`);
    return id;
  };
  for (const { document, lines } of buildTestAdministrationEntries(resolve)) {
    await insertJournalEntry(tx, administrationId, {
      date: document.date,
      description: `${document.ref} ${document.description}`,
      sourceType: 'manual',
      createdVia: 'system',
      lines: lines.map((l) => ({
        ledgerAccountId: l.accountId,
        amountCents: l.amountCents,
        vatCodeId: l.vatCode ? (codeId.get(l.vatCode) ?? null) : null,
        vatRubric: l.vatRubric ?? null,
        vatComponent: l.vatComponent ?? null,
      })),
    });
  }
}

export const TEST_ADMINISTRATION_ID = '01900000-0000-7000-8000-000000000001';
