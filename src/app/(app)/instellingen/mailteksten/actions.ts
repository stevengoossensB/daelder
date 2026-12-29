'use server';

import type { InvoiceLanguage } from '@/core/invoice-language';
import type { MailKind, MailText } from '@/core/invoice-mail';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { type MailTemplate, restoreMailTemplate, saveMailTemplate } from '@/services/invoice-mails';

export async function saveText(values: { kind: MailKind; language: InvoiceLanguage } & MailText): Promise<ActionResult<MailTemplate>> {
  const ctx = await requireActionCtx();
  return runAction(() => saveMailTemplate(ctx, values));
}

export async function restoreText(values: { kind: MailKind; language: InvoiceLanguage }): Promise<ActionResult<MailTemplate>> {
  const ctx = await requireActionCtx();
  return runAction(() => restoreMailTemplate(ctx, values));
}
