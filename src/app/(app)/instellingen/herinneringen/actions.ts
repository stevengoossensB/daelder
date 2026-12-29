'use server';

import type { FormOutcome } from '@/components/action-form';
import type { InvoiceLanguage } from '@/core/invoice-language';
import type { MailText } from '@/core/invoice-mail';
import { MAX_REMINDER_DAYS, type ReminderKind } from '@/core/payment-reminder';
import { type ActionResult, runAction } from '@/lib/action';
import { text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { type ReminderTemplate, restoreReminderText, saveReminderDays, saveReminderText } from '@/services/payment-reminders';

function days(form: FormData, name: string): number {
  const typed = text(form, name).trim();
  const n = /^\d{1,3}$/.test(typed) ? Number(typed) : 0;
  if (n < 1 || n > MAX_REMINDER_DAYS) throw new ServiceError('validation', `Vul een aantal dagen in van 1 tot en met ${MAX_REMINDER_DAYS}.`);
  return n;
}

export async function saveDays(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await saveReminderDays(ctx, { firstDays: days(form, 'firstDays'), nextDays: days(form, 'nextDays') });
    return { message: 'Dagen opgeslagen.' };
  });
}

export async function saveText(values: { kind: ReminderKind; language: InvoiceLanguage } & MailText): Promise<ActionResult<ReminderTemplate>> {
  const ctx = await requireActionCtx();
  return runAction(() => saveReminderText(ctx, values));
}

export async function restoreText(values: { kind: ReminderKind; language: InvoiceLanguage }): Promise<ActionResult<ReminderTemplate>> {
  const ctx = await requireActionCtx();
  return runAction(() => restoreReminderText(ctx, values));
}
