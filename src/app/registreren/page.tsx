import type { Metadata } from 'next';
import { OneTimeLink } from '@/components/auth/one-time-link';
import { mailEnabled } from '@/lib/mail';
import { openRegistration } from './open';

export const generateMetadata = (): Metadata => ({ title: mailEnabled() ? 'Registreren' : 'Passkey aanmaken' });

export default function RegisterPage() {
  return <OneTimeLink open={openRegistration} />;
}
