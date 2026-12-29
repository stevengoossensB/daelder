import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { MICROSOFT_PROBLEMS } from '@/core/mail-settings';
import { microsoftStatus, redirectUri } from '@/lib/microsoft-mail';
import type { SearchParams } from '@/lib/query-params';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getMailSettings } from '@/services/mail-accounts';
import { MailSettingsForms } from './mail-settings-forms';

export const metadata: Metadata = { title: 'E-mail' };

/** What the last step of signing in put in the address; anything else is ignored. */
function signInResult(value: string | string[] | undefined): { ok: boolean; message: string } | null {
  if (value === 'gelukt') return { ok: true, message: 'Office 365 is gekoppeld. Kies hieronder waarvoor je het account gebruikt.' };
  return typeof value === 'string' && Object.hasOwn(MICROSOFT_PROBLEMS, value) ? { ok: false, message: MICROSOFT_PROBLEMS[value as keyof typeof MICROSOFT_PROBLEMS] } : null;
}

/** The mail accounts of this administration, the sender of its invoices and the mailbox with purchase invoices (BE68). */
export default async function MailPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { microsoft } = await searchParams;
  const ctx = await requireSessionCtx();
  const mayChange = await sessionCan('mail_settings.save');
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="E-mail"
        description="Vanaf welk adres je facturen mailt, en in welke mailbox je inkoopfacturen binnenkomen."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      {mayChange ? <MailSettingsForms key={ctx.administrationId} settings={await getMailSettings(ctx)} microsoft={{ status: microsoftStatus(), redirectUri: redirectUri() }} signIn={signInResult(microsoft)} /> : <RoleNotice>Alleen een eigenaar beheert de e-mailinstellingen.</RoleNotice>}
    </div>
  );
}
