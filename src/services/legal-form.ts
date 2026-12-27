import { and, eq, inArray } from 'drizzle-orm';
import { type LedgerAccountDef } from '@/core/ledger-chart';
import { type LegalFormProfile, hasPrivateBooking, legalFormProfile, ownEquityToChange, planEquityAccounts } from '@/core/legal-form-profiles';
import { administrations, bookingRules, journalEntries, ledgerAccounts } from '@/db/schema/public';
import { insertAccounts } from '@/db/seed';
import { type Tx } from '@/db/types';
import { type Ctx, NOT_SET_UP, ServiceError, notFound } from './context';
import { read } from './run';

/** The legal form of the administration, and its profile (src/core/legal-form-profiles.ts). */

export async function loadProfile(tx: Tx, administrationId: string): Promise<LegalFormProfile> {
  const [row] = await tx.select({ legalForm: administrations.legalForm, country: administrations.bookkeepingCountry }).from(administrations).where(eq(administrations.id, administrationId));
  if (!row) throw notFound('Administratie');
  return legalFormProfile(row.legalForm, row.country);
}

export function getLegalFormProfile(ctx: Ctx): Promise<LegalFormProfile> {
  return read(ctx, (tx) => loadProfile(tx, ctx.administrationId));
}

/** The error for an account with a system role that is not there: before the setup that is because the setup is not done. */
export function missingAccount(name: string, isSetUp: boolean): ServiceError {
  return new ServiceError('validation', isSetUp ? `De rekening ${name} ontbreekt in het grootboekschema.` : NOT_SET_UP);
}

/**
 * Brings the equity accounts in line with the chosen legal form: adds what is missing and, when nothing is booked
 * yet, archives the equity part of the form before it and lets the user's own equity accounts close as the chosen
 * form does. The caller holds the period guard, so nothing is booked meanwhile.
 */
export async function applyLegalForm(tx: Tx, administrationId: string, chosen: LegalFormProfile, previous: LegalFormProfile): Promise<{ added: LedgerAccountDef[]; archived: string[] }> {
  const existing = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code, type: ledgerAccounts.type, systemRole: ledgerAccounts.systemRole, closesAtYearEnd: ledgerAccounts.closesAtYearEnd })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.administrationId, administrationId));
  const input = { chosen, previous, existing, booked: await hasBookings(tx, administrationId) };
  const { add, archive } = planEquityAccounts(input);
  const own = ownEquityToChange(input).map((a) => a.id);
  if (own.length > 0) await tx.update(ledgerAccounts).set({ closesAtYearEnd: chosen.ownEquityClosesAtYearEnd }).where(and(eq(ledgerAccounts.administrationId, administrationId), inArray(ledgerAccounts.id, own)));
  // An account with a system role cannot be archived, so it gives that up; the database allows it only here (0015).
  for (const a of archive) await tx.update(ledgerAccounts).set({ systemRole: null, archivedAt: new Date() }).where(and(eq(ledgerAccounts.administrationId, administrationId), eq(ledgerAccounts.id, a.id)));
  // Restored later in a vof or stichting, a private account of nobody would stop or change every year closing. Only once the role is gone.
  if ((chosen.hasPartners || !hasPrivateBooking(chosen)) && archive.length > 0) {
    await tx.update(ledgerAccounts).set({ closesAtYearEnd: false }).where(and(eq(ledgerAccounts.administrationId, administrationId), inArray(ledgerAccounts.id, archive.map((a) => a.id))));
  }
  // Rules from before the choice; the database refuses an active one from here on (0021).
  if (!hasPrivateBooking(chosen)) await tx.update(bookingRules).set({ isActive: false }).where(and(eq(bookingRules.administrationId, administrationId), eq(bookingRules.action, 'private')));
  if ((await insertAccounts(tx, administrationId, add)) !== add.length) throw new ServiceError('conflict', 'Er liep tegelijk een andere wijziging. Probeer het opnieuw.');
  return { added: add, archived: archive.map((a) => a.code) };
}

export async function hasBookings(tx: Tx, administrationId: string): Promise<boolean> {
  const rows = await tx.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.administrationId, administrationId)).limit(1);
  return rows.length > 0;
}

