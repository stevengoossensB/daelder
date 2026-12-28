import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/auth-shell';
import { mailEnabled } from '@/lib/mail';
import { getSession } from '@/lib/session';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Inloggen' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  // A signed-in visitor outside an OAuth flow has nothing to do here.
  if (!('sig' in params) && (await getSession())) redirect('/');
  return (
    <AuthShell>
      <LoginForm mail={mailEnabled()} />
    </AuthShell>
  );
}
