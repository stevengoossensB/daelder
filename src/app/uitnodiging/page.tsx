import type { Metadata } from 'next';
import { OneTimeLink } from '@/components/auth/one-time-link';
import { openInvitation } from './open';

export const metadata: Metadata = { title: 'Uitnodiging' };

/** Public: the link of an invitation. Nothing here redirects to an address taken from the URL. */
export default function InvitationPage() {
  return <OneTimeLink open={openInvitation} />;
}
