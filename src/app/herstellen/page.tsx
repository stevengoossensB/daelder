import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AuthShell } from '@/components/auth-shell';
import { OneTimeLink } from '@/components/auth/one-time-link';
import { mailEnabled } from '@/lib/mail';
import { openRecovery } from './open';
import { RequestForm } from './request-form';

export const metadata: Metadata = { title: 'Toegang herstellen', robots: { index: false, follow: false } };

/** Public, and only there when the app sends mail. */
export default function RecoveryPage() {
  if (!mailEnabled()) notFound();
  return (
    <OneTimeLink
      open={openRecovery}
      without={
        <AuthShell>
          <RequestForm />
        </AuthShell>
      }
    />
  );
}
