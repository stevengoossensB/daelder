'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import type { MailFolder } from '@/core/mail-settings';
import { env } from '@/env';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { type MailSettings, TICKET_SECONDS, connectGmail, disconnectMailAccount, listMailFolders, saveMailbox, saveSender, startMicrosoftSignIn, testSender } from '@/services/mail-accounts';
import { SIGN_IN_COOKIE, SIGN_IN_PATH } from './sign-in-cookie';

async function change(fn: () => Promise<MailSettings>): Promise<ActionResult<MailSettings>> {
  const result = await runAction(fn);
  // Whether an invoice has the button to mail it depends on this.
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

/** The address at Microsoft where the owner signs in. What belongs to this attempt waits in a cookie that no script can read. */
export async function startMicrosoft(input: { read: boolean; accountId?: string }): Promise<ActionResult<string>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const { url, ticket } = await startMicrosoftSignIn(ctx, input);
    // Lax: the browser comes back from another site.
    (await cookies()).set(SIGN_IN_COOKIE, ticket, { httpOnly: true, sameSite: 'lax', secure: env().APP_URL.startsWith('https:'), path: SIGN_IN_PATH, maxAge: TICKET_SECONDS });
    return url;
  });
}

/** FormData, because the development server prints the plain arguments of an action, and one of these is a password. */
export async function addGmail(form: FormData): Promise<ActionResult<MailSettings>> {
  const ctx = await requireActionCtx();
  return change(() => connectGmail(ctx, { email: String(form.get('email') ?? ''), password: String(form.get('password') ?? '') }));
}

export async function disconnect(id: string): Promise<ActionResult<MailSettings>> {
  const ctx = await requireActionCtx();
  return change(() => disconnectMailAccount(ctx, { id }));
}

export async function keepSender(input: Parameters<typeof saveSender>[1]): Promise<ActionResult<MailSettings>> {
  const ctx = await requireActionCtx();
  return change(() => saveSender(ctx, input));
}

export async function sendTest(input: Parameters<typeof testSender>[1]): Promise<ActionResult<string>> {
  const ctx = await requireActionCtx();
  return runAction(() => testSender(ctx, input));
}

export async function findFolders(input: Parameters<typeof listMailFolders>[1]): Promise<ActionResult<MailFolder[]>> {
  const ctx = await requireActionCtx();
  return runAction(() => listMailFolders(ctx, input));
}

export async function keepMailbox(input: Parameters<typeof saveMailbox>[1]): Promise<ActionResult<MailSettings>> {
  const ctx = await requireActionCtx();
  return change(() => saveMailbox(ctx, input));
}
