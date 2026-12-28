import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { SIGN_IN_PROBLEMS } from '@/lib/ai-models';
import { callbackUrl } from '@/lib/chatgpt';
import type { SearchParams } from '@/lib/query-params';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getAiSettings } from '@/services/ai-settings';
import { getBookkeepingCountry } from '@/services/country';
import { AiForm } from './ai-form';

export const metadata: Metadata = { title: 'AI-instellingen' };

/** What the last step of signing in put in the address; anything else is ignored. */
function signInResult(value: string | string[] | undefined): { ok: boolean; message: string } | null {
  if (value === 'gelukt') return { ok: true, message: 'Aangemeld met ChatGPT. Het volgende stuk wordt met je abonnement gelezen.' };
  return typeof value === 'string' && Object.hasOwn(SIGN_IN_PROBLEMS, value) ? { ok: false, message: SIGN_IN_PROBLEMS[value as keyof typeof SIGN_IN_PROBLEMS] } : null;
}

/** Which AI reads the purchase documents of this administration (BE52). */
export default async function AiPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { chatgpt } = await searchParams;
  const ctx = await requireSessionCtx();
  const mayChange = await sessionCan('ai_settings.save');
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="AI-instellingen"
        description="Welke AI helpt bij het uitlezen van bonnen en facturen in deze administratie."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      {mayChange ? <AiForm key={ctx.administrationId} settings={await getAiSettings(ctx)} country={await getBookkeepingCountry(ctx)} canSignIn={callbackUrl() !== null} signIn={signInResult(chatgpt)} /> : <RoleNotice>Alleen een eigenaar beheert de AI-instellingen.</RoleNotice>}
    </div>
  );
}
