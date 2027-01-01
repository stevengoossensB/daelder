'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import {
  type BankBookingInput,
  type BankImportResult,
  type BankTransaction,
  type BankTransactionSummary,
  type BookingRule,
  MAX_BANK_FILE_BYTES,
  bookBankTransaction,
  confirmRuleProposals,
  createBookingRule,
  deleteBookingRule,
  getBankTransaction,
  importBankAccounts,
  listBankTransactions,
  markBankTransactionDuplicate,
  reverseBankBooking,
  unmarkBankTransactionDuplicate,
  updateBankAccount,
  updateBookingRule,
} from '@/services/bank';
import { confirmBankUpToDate } from '@/services/bank-round';
import type { UpdateReminder } from '@/core/bank-round';
import { type RuleSuggestion, dismissRuleSuggestion } from '@/services/rule-suggestions';
import { ServiceError } from '@/services/context';

export interface ImportOutcome {
  filename: string;
  /** Only set when the file holds more than one account. */
  iban?: string;
  result: BankImportResult | null;
  error: string | null;
}

/**
 * Imports one bank file, with an outcome per account in it. A broken file is reported per file, so a batch can go on
 * with the others.
 */
export async function importFile(formData: FormData): Promise<ImportOutcome[]> {
  const ctx = await requireActionCtx();
  const file = formData.get('file');
  const filename = file instanceof File ? file.name || 'bankbestand' : 'bankbestand';
  const r = await runAction(async () => {
    if (!(file instanceof File) || file.size === 0) throw new ServiceError('validation', 'Kies een bestand om te importeren.');
    if (file.size > MAX_BANK_FILE_BYTES) throw new ServiceError('validation', 'Het bestand is groter dan 10 MB.');
    return importBankAccounts(ctx, { filename, bytes: new Uint8Array(await file.arrayBuffer()) });
  });
  if (!r.ok) return [{ filename, result: null, error: r.error }];
  revalidatePath('/bank');
  revalidatePath('/bank/bijwerken');
  return r.data.map(({ iban, result, error }) => ({ filename, iban: r.data.length > 1 ? iban : undefined, result, error }));
}

/** "Nothing happened after the last file" (B219). */
export async function confirmUpToDate(bankAccountId: string): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await confirmBankUpToDate(ctx, { bankAccountId });
  });
  if (r.ok) revalidatePath('/bank/bijwerken');
  return r;
}

export async function saveUpdateReminder(id: string, updateReminder: UpdateReminder): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await updateBankAccount(ctx, { id, updateReminder });
  });
  if (r.ok) revalidatePath('/bank/bijwerken');
  return r;
}

export interface ConfirmAllOutcome {
  booked: number;
  failed: { id: string; message: string }[];
  /** Warnings of the bookings (e.g. VAT without a document), each message with how often it occurred. */
  warnings: { message: string; count: number }[];
}

export async function confirmAllProposals(bankAccountId?: string): Promise<ActionResult<ConfirmAllOutcome>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    const res = await confirmRuleProposals(ctx, { bankAccountId });
    const counts = new Map<string, number>();
    for (const b of res.booked) for (const w of b.warnings) counts.set(w.message, (counts.get(w.message) ?? 0) + 1);
    return { booked: res.booked.length, failed: res.failed, warnings: [...counts].map(([message, count]) => ({ message, count })) };
  });
  if (r.ok) revalidatePath('/bank');
  return r;
}

export async function saveBankAccount(id: string, name: string, importStartDate: string): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await updateBankAccount(ctx, { id, name, importStartDate: importStartDate.trim() === '' ? null : importStartDate });
  });
  if (r.ok) revalidatePath('/bank');
  return r;
}

/** Archives a bank account (or brings it back): an archived account is hidden and imports nothing. */
export async function archiveBankAccount(id: string, archived: boolean): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await updateBankAccount(ctx, { id, archived });
  });
  if (r.ok) revalidatePath('/bank');
  return r;
}

export async function listTransactions(status: 'unprocessed' | 'processed', cursor?: string, search?: string): Promise<ActionResult<{ items: BankTransactionSummary[]; nextCursor: string | null }>> {
  const ctx = await requireActionCtx();
  return runAction(() => listBankTransactions(ctx, { status, cursor, search: search?.trim() || undefined, limit: 100 }));
}

export async function loadTransaction(id: string): Promise<ActionResult<BankTransaction>> {
  const ctx = await requireActionCtx();
  return runAction(() => getBankTransaction(ctx, id));
}

/** `vatCorrection`: the user confirmed that the booking corrects a closed VAT return (B250). */
export async function bookTransaction(id: string, booking: BankBookingInput, vatCorrection: boolean): Promise<ActionResult<BankTransaction>> {
  const ctx = await requireActionCtx();
  const r = await runAction(() => bookBankTransaction(ctx, { id, booking, vatCorrection }));
  if (r.ok) revalidatePath('/bank');
  // What is still owed to a person or on a loan, shown on the processing page, changed.
  if (r.ok && (booking.type === 'repay_advance' || booking.type === 'loan_payment')) revalidatePath('/bank/verwerken');
  return r;
}

/** Reverses the booking on the date of the transaction (B28). `vatCorrection`: as with booking (B254). */
export async function reverseTransaction(id: string, vatCorrection: boolean): Promise<ActionResult<BankTransaction>> {
  const ctx = await requireActionCtx();
  const r = await runAction(() => reverseBankBooking(ctx, { id, vatCorrection }));
  if (r.ok) revalidatePath('/bank');
  return r;
}

/** Marks a transaction as a duplicate of another one (B231), or takes that mark away with null. */
export async function setDuplicateOf(id: string, duplicateOfId: string | null): Promise<ActionResult<BankTransaction>> {
  const ctx = await requireActionCtx();
  const r = await runAction(() => (duplicateOfId ? markBankTransactionDuplicate(ctx, { id, duplicateOfId }) : unmarkBankTransactionDuplicate(ctx, { id })));
  if (r.ok) {
    revalidatePath('/bank');
    revalidatePath('/bank/bijwerken');
  }
  return r;
}

// ===== Rules =====

export interface RuleValues {
  name: string;
  priority: number;
  matchField: BookingRule['matchField'];
  matchOperator: BookingRule['matchOperator'];
  matchValue: string;
  direction: BookingRule['direction'];
  action: BookingRule['action'];
  ledgerAccountId: string | null;
  vatCodeId: string | null;
  partnerId: string | null;
  isActive: boolean;
}

export async function saveRule(id: string | null, values: RuleValues): Promise<ActionResult<BookingRule>> {
  const ctx = await requireActionCtx();
  const { partnerId, ...rest } = values;
  // The partner only goes along with a private rule of a vof or maatschap.
  const data = rest.action === 'private' ? { ...rest, ledgerAccountId: null, vatCodeId: null, ...(partnerId ? { partnerId } : {}) } : rest;
  const r = await runAction(() => (id ? updateBookingRule(ctx, { id, ...data }) : createBookingRule(ctx, data)));
  if (r.ok) revalidatePath('/bank/regels');
  return r;
}

export async function setRuleActive(id: string, isActive: boolean): Promise<ActionResult<BookingRule>> {
  const ctx = await requireActionCtx();
  const r = await runAction(() => updateBookingRule(ctx, { id, isActive }));
  if (r.ok) revalidatePath('/bank/regels');
  return r;
}

export async function removeRule(id: string): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await deleteBookingRule(ctx, { id });
  });
  if (r.ok) revalidatePath('/bank/regels');
  return r;
}

export async function dismissSuggestion(key: Pick<RuleSuggestion, 'matchField' | 'matchValue' | 'direction'>): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await dismissRuleSuggestion(ctx, { matchField: key.matchField, matchValue: key.matchValue, direction: key.direction });
  });
  if (r.ok) revalidatePath('/bank/regels');
  return r;
}
