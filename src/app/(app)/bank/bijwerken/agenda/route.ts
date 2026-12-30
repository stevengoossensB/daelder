import { randomUUID } from 'node:crypto';
import { bankRoundCalendar } from '@/core/bank-round';
import { today } from '@/core/today';
import { env } from '@/env';
import { contentDisposition } from '@/lib/content-disposition';
import { requireSessionCtx } from '@/lib/session';

export const dynamic = 'force-dynamic';

const REMINDERS = { maand: 'monthly', kwartaal: 'quarterly' } as const;

/** A calendar file with the repeating appointment of the round, for the calendar of the user (B221). */
export async function GET(request: Request): Promise<Response> {
  await requireSessionCtx();
  const param = new URL(request.url).searchParams.get('herinnering');
  if (param !== 'maand' && param !== 'kwartaal') return new Response('Onbekende herinnering', { status: 400 });
  const calendar = bankRoundCalendar({ reminder: REMINDERS[param], today: today(), url: new URL('/bank/bijwerken', env().APP_URL).toString(), uid: randomUUID(), stamp: new Date() });
  return new Response(calendar, {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': contentDisposition('attachment', 'bank-bijwerken.ics'),
      'cache-control': 'private, no-store',
    },
  });
}
