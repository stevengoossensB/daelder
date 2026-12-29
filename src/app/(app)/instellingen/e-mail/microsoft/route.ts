import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import type { MicrosoftProblem } from '@/core/mail-settings';
import { env } from '@/env';
import { MicrosoftError } from '@/lib/microsoft-mail';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { finishMicrosoftSignIn } from '@/services/mail-accounts';
import { SIGN_IN_COOKIE, SIGN_IN_PATH } from '../sign-in-cookie';

export const dynamic = 'force-dynamic';

/** Where Microsoft sends the browser after signing in (BE68). */
export async function GET(request: Request): Promise<Response> {
  const ctx = await requireSessionCtx();
  const params = new URL(request.url).searchParams;
  const jar = await cookies();
  const ticket = jar.get(SIGN_IN_COOKIE)?.value;
  jar.set(SIGN_IN_COOKIE, '', { path: SIGN_IN_PATH, maxAge: 0 });
  let outcome: MicrosoftProblem | 'gelukt' = 'gelukt';
  try {
    await finishMicrosoftSignIn(ctx, ticket, { code: params.get('code'), state: params.get('state'), error: params.get('error') });
    revalidatePath('/', 'layout');
  } catch (e) {
    if (e instanceof MicrosoftError) outcome = e.problem;
    else if (e instanceof ServiceError) outcome = 'failed';
    else throw e;
  }
  // Away from the address with the code.
  return new Response(null, { status: 303, headers: { location: `${env().APP_URL.replace(/\/$/, '')}/instellingen/e-mail?microsoft=${outcome}`, 'cache-control': 'no-store' } });
}
