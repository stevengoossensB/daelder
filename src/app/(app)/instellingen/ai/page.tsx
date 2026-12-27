import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getAiSettings } from '@/services/ai-settings';
import { getBookkeepingCountry } from '@/services/country';
import { AiForm } from './ai-form';

export const metadata: Metadata = { title: 'AI-instellingen' };

/** Which AI reads the purchase documents of this administration (BE52). */
export default async function AiPage() {
  const ctx = await requireSessionCtx();
  const mayChange = await sessionCan('ai_settings.save');
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="AI-instellingen"
        description="Welke AI helpt bij het uitlezen van bonnen en facturen in deze administratie."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      {mayChange ? <AiForm key={ctx.administrationId} settings={await getAiSettings(ctx)} country={await getBookkeepingCountry(ctx)} /> : <RoleNotice>Alleen een eigenaar beheert de AI-instellingen.</RoleNotice>}
    </div>
  );
}
