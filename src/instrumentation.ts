/**
 * Runs once when the Next.js server starts: refuse to run with an unsafe database role (PLAN.md 4.1), and
 * put the guard in front of the server (addresses, security headers, large requests; fase 8).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { guardFromEnvironment, installHttpGuard } = await import('@/lib/http-guard');
  const { getAuth } = await import('@/lib/auth');
  installHttpGuard(guardFromEnvironment(async (cookie) => (await getAuth().api.getSession({ headers: new Headers({ cookie }) }))?.user.id ?? null));
  const { installLanguages } = await import('@/i18n/server');
  installLanguages();
  const { assertSafeAppRole } = await import('@/db/tenant');
  await assertSafeAppRole();
  const { systemNotices } = await import('@/lib/system-notices');
  for (const n of await systemNotices()) console.warn(`${n.title}. ${n.message}`);
  const { startPeppolRounds } = await import('@/services/belgium/peppol-round');
  startPeppolRounds();
  const { startMailRounds } = await import('@/services/mail-round');
  startMailRounds();
  const { startRecurringRounds } = await import('@/services/recurring-round');
  startRecurringRounds();
}
