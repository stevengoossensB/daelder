import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { Button, ButtonGroup } from '@/components/ui/button';
import { LANGUAGE_NAMES } from '@/core/invoice-language';
import { BELGIAN_MAIL_NOTE } from '@/core/belgium/invoice-mail';
import { EXAMPLE_VALUES, MAIL_PLACEHOLDER_NAMES, fillMailText } from '@/core/invoice-mail';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { invoiceMailAvailable, listMailTemplates } from '@/services/invoice-mails';
import { SettingsSection } from '../section';
import { TextForm } from './text-form';

export const metadata: Metadata = { title: 'Mailteksten' };

export default async function MailtekstenPage({ searchParams }: { searchParams: Promise<{ taal?: string | string[] }> }) {
  const ctx = await requireSessionCtx();
  if (!(await invoiceMailAvailable(ctx))) notFound();
  const [templates, mayChange, country] = await Promise.all([listMailTemplates(ctx), sessionCan('administration.mail_texts'), getBookkeepingCountry(ctx)]);
  const languages = [...new Set(templates.map((t) => t.language))];
  const { taal } = await searchParams;
  const language = languages.find((l) => l === taal) ?? 'nl';
  const example = (name: string) => fillMailText({ subject: name, body: '' }, { ...EXAMPLE_VALUES, language }).subject;
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Mailteksten"
        description="De tekst die klaarstaat als je een factuur mailt. Per mail kun je hem nog aanpassen."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      <p className="mb-6 text-sm text-muted-foreground">Je mag een factuur alleen digitaal sturen als je klant dat goedvindt. Daelder houdt dat niet per klant bij.{country === 'BE' && ` ${BELGIAN_MAIL_NOTE}`}</p>
      {languages.length > 1 && (
        <nav aria-label="Taal van de mailteksten" className="mb-6">
          <ButtonGroup>
            {languages.map((l) => (
              <Button key={l} variant={l === language ? 'default' : 'outline'} nativeButton={false} render={<Link href={`/instellingen/mailteksten?taal=${l}`} aria-current={l === language ? 'page' : undefined} />}>
                {LANGUAGE_NAMES[l]}
              </Button>
            ))}
          </ButtonGroup>
        </nav>
      )}
      {templates.filter((t) => t.language === language).map((t) => <TextForm key={`${t.kind}-${t.language}`} template={t} mayChange={mayChange} />)}
      <SettingsSection title="Invulvelden" description="Daelder vult deze in als je een mail opent. Rechts staat een voorbeeld.">
        <ul className="border-t border-rule" data-testid="placeholders">
          {MAIL_PLACEHOLDER_NAMES.map((name) => (
            <li key={name} className="grid grid-cols-2 gap-x-4 border-b py-1.5 text-sm"><span>{name}</span><span className="min-w-0 text-muted-foreground wrap-anywhere">{example(name)}</span></li>
          ))}
        </ul>
      </SettingsSection>
    </div>
  );
}
