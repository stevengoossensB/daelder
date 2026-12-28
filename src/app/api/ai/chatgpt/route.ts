import { env } from '@/env';

export const dynamic = 'force-dynamic';

const PASSED_ON = ['code', 'state', 'client_id', 'scope', 'error'];

/**
 * Where OpenAI sends the browser after signing in with ChatGPT: always 127.0.0.1 (BE54). The app may be open on localhost,
 * and that name has the session. So this only sends the browser on to the address of the app itself, which checks everything.
 */
export function GET(request: Request): Response {
  const given = new URL(request.url).searchParams;
  const next = new URLSearchParams();
  for (const name of PASSED_ON) if (given.has(name)) next.set(name, given.get(name)!);
  return new Response(null, { status: 303, headers: { location: `${env().APP_URL.replace(/\/$/, '')}/instellingen/ai/chatgpt?${next}`, 'cache-control': 'no-store' } });
}
