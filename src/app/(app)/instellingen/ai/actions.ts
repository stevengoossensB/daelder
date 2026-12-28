'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { type ActionResult, runAction } from '@/lib/action';
import type { AiProvider } from '@/lib/ai-models';
import { requireActionCtx } from '@/lib/session';
import { type AiSettings, removeAiSettings, saveAiSettings, testAiSettings } from '@/services/ai-settings';
import { TICKET_SECONDS, startChatGptSignIn } from '@/services/chatgpt';
import { SIGN_IN_COOKIE, SIGN_IN_PATH } from './sign-in-cookie';

/** FormData, because the development server prints the plain arguments of an action, and one of these is a key. */
function values(form: FormData) {
  const text = (name: string) => {
    const v = form.get(name);
    return typeof v === 'string' ? v : undefined;
  };
  // The service refuses a provider it does not know.
  return { provider: text('provider') as AiProvider, model: text('model'), apiKey: text('apiKey') };
}

export async function saveAi(form: FormData): Promise<ActionResult<AiSettings>> {
  const ctx = await requireActionCtx();
  const result = await runAction(() => saveAiSettings(ctx, values(form)));
  // The review of purchases names the model.
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

export async function removeAi(): Promise<ActionResult<AiSettings>> {
  const ctx = await requireActionCtx();
  const result = await runAction(() => removeAiSettings(ctx));
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

export async function testAi(form: FormData): Promise<ActionResult<AiSettings>> {
  const ctx = await requireActionCtx();
  return runAction(() => testAiSettings(ctx, values(form)));
}

/** The address at OpenAI where the owner signs in. What belongs to this attempt waits in a cookie that no script can read. */
export async function startSignIn(): Promise<ActionResult<string>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const { url, ticket } = await startChatGptSignIn(ctx);
    // Lax: the browser comes back from another site. Not `secure`: this only works on http://localhost.
    (await cookies()).set(SIGN_IN_COOKIE, ticket, { httpOnly: true, sameSite: 'lax', path: SIGN_IN_PATH, maxAge: TICKET_SECONDS });
    return url;
  });
}
