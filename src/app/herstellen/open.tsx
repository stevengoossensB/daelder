'use server';

import type { ReactNode } from 'react';
import { AuthShell } from '@/components/auth-shell';
import { mailEnabled } from '@/lib/mail';
import { consumeForAddress } from '@/lib/rate-limit';
import { recoveryContext, resolveRecoveryToken } from '@/lib/recovery';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { RecoveryForm } from './recovery-form';

function Message({ title, text, again }: { title: string; text: string; again?: boolean }) {
  return (
    <AuthShell>
      <AuthColumn>
        <div role="alert">
          <h1 className={AUTH_TITLE}>{title}</h1>
          <p>{text}</p>
          {again && (
            <p className="mt-5">
              {/* Not a Link: that would leave the used code on this page. */}
              <a href="/herstellen" className="underline underline-offset-4">Vraag een nieuwe link</a>
            </p>
          )}
        </div>
      </AuthColumn>
    </AuthShell>
  );
}

/** What the page shows for the code in the address. For somebody who is not signed in, so limited per address. */
export async function openRecovery(token: string): Promise<ReactNode> {
  // As opening a registration link: per address.
  if (consumeForAddress('registration')) return <Message title="Te veel pogingen" text="Herstellinks zijn te vaak achter elkaar geopend. Wacht een paar minuten en open je link opnieuw." />;
  const value = typeof token === 'string' ? token : '';
  const user = value && mailEnabled() ? await resolveRecoveryToken(value) : null;
  if (!user) return <Message title="Link ongeldig" text="Deze link is ongeldig, verlopen of al gebruikt. Een link werkt 30 minuten en een keer." again />;
  return (
    <AuthShell>
      <RecoveryForm token={value} email={user.email} verified={user.verified} contexts={{ keep: recoveryContext(value, false), lost: recoveryContext(value, true) }} />
    </AuthShell>
  );
}
