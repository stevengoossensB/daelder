import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import type { SignInProblem } from '@/lib/ai-models';
import { SignInError } from '@/lib/chatgpt';
import { env } from '@/env';
import { requireSessionCtx } from '@/lib/session';
import { finishChatGptSignIn } from '@/services/chatgpt';
import { ServiceError } from '@/services/context';
import { SIGN_IN_COOKIE, SIGN_IN_PATH } from '../sign-in-cookie';

export const dynamic = 'force-dynamic';

/** The last step of signing in with ChatGPT, on the address with the session of the app (see api/ai/chatgpt). */
export async function GET(request: Request): Promise<Response> {
  const ctx = await requireSessionCtx();
  const params = new URL(request.url).searchParams;
  const jar = await cookies();
  const ticket = jar.get(SIGN_IN_COOKIE)?.value;
  jar.set(SIGN_IN_COOKIE, '', { path: SIGN_IN_PATH, maxAge: 0 });
  let outcome: SignInProblem | 'gelukt' = 'gelukt';
  try {
    await finishChatGptSignIn(ctx, ticket, { code: params.get('code'), state: params.get('state'), clientId: params.get('client_id'), scope: params.get('scope'), error: params.get('error') });
    revalidatePath('/', 'layout');
  } catch (e) {
    if (e instanceof SignInError) outcome = e.problem;
    else if (e instanceof ServiceError) outcome = 'failed';
    else throw e;
  }
  // Away from the address with the code.
  return new Response(null, { status: 303, headers: { location: `${env().APP_URL.replace(/\/$/, '')}/instellingen/ai?chatgpt=${outcome}`, 'cache-control': 'no-store' } });
}
