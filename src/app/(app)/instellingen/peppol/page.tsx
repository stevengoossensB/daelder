import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field, FieldSheet, PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { formatMoment } from '@/lib/moment';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { type PeppolSettings, getPeppolSettings } from '@/services/belgium/peppol-settings';
import { getBookkeepingCountry } from '@/services/country';
import { SettingsSection } from '../section';
import { removePeppol, savePeppol } from './actions';

export const metadata: Metadata = { title: 'Peppol' };

const LINK = 'text-foreground underline underline-offset-4';

/** The Peppol provider of this administration (BE67). */
export default async function PeppolPage() {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const mayChange = await sessionCan('peppol_settings.save');
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Peppol"
        description="E-facturen versturen naar klanten en ontvangen van leveranciers, via je account bij Peppyrus."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      {mayChange ? <Settings saved={await getPeppolSettings(ctx)} /> : <RoleNotice>Alleen een eigenaar beheert de Peppol-koppeling.</RoleNotice>}
    </div>
  );
}

function Settings({ saved }: { saved: PeppolSettings | null }) {
  return (
    <>
      <SettingsSection title="Koppeling" description="Geldt alleen voor deze administratie.">
        <div className="flex flex-col gap-4">
          <p className="text-sm" data-testid="peppol-status">{saved ? `Gekoppeld met Peppyrus als ${saved.participantId}${saved.environment === 'test' ? ', in de testomgeving' : ''}. Ontvangen staat ${saved.receive ? 'aan' : 'uit'}.` : 'Nog niet gekoppeld.'}</p>
          {saved && !saved.keyReadable && <p className="text-sm text-destructive">De bewaarde sleutel is niet meer te lezen, bijvoorbeeld omdat BETTER_AUTH_SECRET op de server is veranderd. Vul de sleutel opnieuw in.</p>}
          {saved?.receive && saved.checkedAt && <p className="text-sm text-muted-foreground" data-testid="peppol-checked">Laatst opgehaald: {formatMoment(saved.checkedAt)}.</p>}
          {saved?.problem && <p className="text-sm text-destructive" data-testid="peppol-problem">Het ophalen lukte de laatste keer niet. {saved.problem}</p>}
          {/* The key of the form makes it start again with what was saved. */}
          <ActionForm key={saved?.updatedAt ?? 'new'} action={savePeppol} needs="peppol_settings.save" submit="Verbinding testen en opslaan" testId="peppol-form" keepValues>
            <FieldSheet>
              <Field label="Omgeving" htmlFor="peppol-environment" className="flex-[1_1_14rem]" hint="In de testomgeving gaat er niets naar je klanten.">
                <NativeSelect id="peppol-environment" name="environment" defaultValue={saved?.environment ?? 'production'}>
                  <option value="production">Echt</option>
                  <option value="test">Test</option>
                </NativeSelect>
              </Field>
              <Field label="API-sleutel" htmlFor="peppol-key" className="flex-[2_1_18rem]" hint={saved ? `Er is een sleutel bewaard die eindigt op ${saved.keyLast4}. Laat dit leeg om hem te houden.` : 'De app bewaart hem versleuteld en toont hem niet meer.'}>
                <Input id="peppol-key" name="apiKey" type="password" autoComplete="new-password" spellCheck={false} />
              </Field>
            </FieldSheet>
            <label className="flex items-start gap-3">
              <input type="checkbox" name="receive" defaultChecked={saved?.receive ?? false} className="mt-1" />
              <span>Facturen van leveranciers ontvangen. Daelder haalt ze elk uur op en zet ze als concept bij Inkoop. Er wordt niets geboekt.</span>
            </label>
          </ActionForm>
          {saved && <ActionForm action={removePeppol} needs="peppol_settings.remove" submit="Koppeling wissen" testId="peppol-remove" variant="outline" />}
        </div>
      </SettingsSection>
      <SettingsSection title="Voor je begint">
        <Alert data-testid="peppol-switch">
          <AlertDescription>
            <p>Ontvangen kan maar bij één aanbieder tegelijk. Krijg je je Peppol-facturen nu via een ander programma, zoals ClearFacts of dat van je boekhouder, dan moet je je daar eerst laten afmelden. Bespreek dat vooraf met je boekhouder: die krijgt nieuwe facturen dan niet meer vanzelf.</p>
            <p>Versturen kan wel naast een andere aanbieder.</p>
          </AlertDescription>
        </Alert>
        <ol className="mt-4 list-decimal pl-5 text-sm text-muted-foreground">
          <li>Maak een account bij <a className={LINK} href="https://www.peppyrus.be/nl" target="_blank" rel="noreferrer">Peppyrus</a> en rond daar de registratie van je onderneming af.</li>
          <li>Maak daar een API-sleutel. Een sleutel hoort bij één omgeving: echt of test.</li>
          <li>Plak de sleutel hierboven. Daelder kijkt na of hij bij je ondernemingsnummer hoort.</li>
        </ol>
      </SettingsSection>
    </>
  );
}
