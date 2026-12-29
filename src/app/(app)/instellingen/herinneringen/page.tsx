import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { Field, FieldSheet, PageHeader } from '@/components/form-bits';
import { Button, ButtonGroup } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LANGUAGE_NAMES } from '@/core/invoice-language';
import { MAIL_PLACEHOLDER_NAMES } from '@/core/invoice-mail';
import { MAX_REMINDER_DAYS } from '@/core/payment-reminder';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getReminderDays, listReminderTexts } from '@/services/payment-reminders';
import { SettingsSection } from '../section';
import { saveDays } from './actions';
import { ReminderTextForm } from './reminder-text-form';

export const metadata: Metadata = { title: 'Herinneringen' };

/** After how many days a reminder is due, and the texts (BE78). */
export default async function ReminderSettingsPage({ searchParams }: { searchParams: Promise<{ taal?: string | string[] }> }) {
  const ctx = await requireSessionCtx();
  const [days, texts, mayChange] = await Promise.all([getReminderDays(ctx), listReminderTexts(ctx), sessionCan('administration.mail_texts')]);
  const languages = [...new Set(texts.map((t) => t.language))];
  const { taal } = await searchParams;
  const language = languages.find((l) => l === taal) ?? 'nl';
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Herinneringen"
        description="Wanneer een herinnering aan de beurt is en welke tekst klaarstaat. Je kijkt elke herinnering na en verstuurt ze zelf; per mail kun je de tekst nog aanpassen."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/verkoop/herinneringen" />}>Naar de herinneringen</Button>}
      />
      <SettingsSection title="Dagen" description="Een herinnering vraagt alleen het openstaande bedrag. Daelder rekent geen kosten of interest.">
        <ActionForm action={saveDays} needs="administration.mail_texts" submit="Dagen opslaan" variant="outline" testId="reminder-days" keepValues>
          <FieldSheet>
            <Field label="Eerste herinnering, dagen na de vervaldatum" htmlFor="firstDays"><Input id="firstDays" name="firstDays" type="number" min={1} max={MAX_REMINDER_DAYS} required disabled={!mayChange} defaultValue={days.firstDays} /></Field>
            <Field label="Volgende herinnering, dagen na de vorige" htmlFor="nextDays"><Input id="nextDays" name="nextDays" type="number" min={1} max={MAX_REMINDER_DAYS} required disabled={!mayChange} defaultValue={days.nextDays} /></Field>
          </FieldSheet>
        </ActionForm>
      </SettingsSection>
      {languages.length > 1 && (
        <nav aria-label="Taal van de herinneringen" className="my-6">
          <ButtonGroup>
            {languages.map((l) => (
              <Button key={l} variant={l === language ? 'default' : 'outline'} nativeButton={false} render={<Link href={`/instellingen/herinneringen?taal=${l}`} aria-current={l === language ? 'page' : undefined} />}>
                {LANGUAGE_NAMES[l]}
              </Button>
            ))}
          </ButtonGroup>
        </nav>
      )}
      {texts.filter((t) => t.language === language).map((t) => <ReminderTextForm key={`${t.kind}-${t.language}`} template={t} mayChange={mayChange} />)}
      <p className="text-sm text-muted-foreground">Invulvelden: {MAIL_PLACEHOLDER_NAMES.join(', ')}.</p>
    </div>
  );
}
