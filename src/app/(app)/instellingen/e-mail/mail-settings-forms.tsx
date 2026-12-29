'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { MAIL_PROVIDER_NAMES, MAX_SENDER_NAME, type MailFolder } from '@/core/mail-settings';
import type { ActionResult } from '@/lib/action';
import { formatMoment } from '@/lib/moment';
import type { MailAccount, MailSettings } from '@/services/mail-accounts';
import { SettingsSection } from '../section';
import { addGmail, disconnect, findFolders, keepMailbox, keepSender, sendTest, startMicrosoft } from './actions';

interface Microsoft {
  status: 'ready' | 'no_app' | 'address';
  redirectUri: string | null;
}
interface Part {
  settings: MailSettings;
  show: (next: MailSettings) => void;
}

const accountName = (a: MailAccount) => `${a.email} (${MAIL_PROVIDER_NAMES[a.provider]})`;
const External = ({ href, children }: { href: string; children: React.ReactNode }) => <a className="text-foreground underline underline-offset-4" href={href} target="_blank" rel="noreferrer">{children}</a>;

export function MailSettingsForms({ settings: initial, microsoft, signIn }: { settings: MailSettings; microsoft: Microsoft; signIn: { ok: boolean; message: string } | null }) {
  const [settings, setSettings] = useState(initial);
  const part = { settings, show: setSettings };
  // The forms below start again when the accounts change, so that none keeps an account that is gone.
  const accounts = settings.accounts.map((a) => a.id).join();
  return (
    <>
      <Accounts {...part} microsoft={microsoft} signIn={signIn} />
      <SenderForm key={`sender-${accounts}`} {...part} />
      <MailboxForm key={`mailbox-${accounts}`} {...part} />
    </>
  );
}

/** The message and the busy state of one form. */
function useRun(first: { ok: boolean; message: string } | null = null) {
  const [error, setError] = useState<string | null>(first && !first.ok ? first.message : null);
  const [done, setDone] = useState<string | null>(first?.ok ? first.message : null);
  const [pending, start] = useTransition();
  function run<T>(call: () => Promise<ActionResult<T>>, then: (data: T) => string | null) {
    setError(null);
    setDone(null);
    start(async () => {
      const r = await call();
      if (r.ok) setDone(then(r.data));
      else setError(r.error);
    });
  }
  return { pending, run, messages: <><FormError error={error} /><FormSuccess message={done} /></> };
}

function Accounts({ settings, show, microsoft, signIn }: Part & { microsoft: Microsoft; signIn: { ok: boolean; message: string } | null }) {
  const { pending, run, messages } = useRun(signIn);
  const [adding, setAdding] = useState<'microsoft' | 'gmail' | null>(settings.accounts.length === 0 ? 'microsoft' : null);
  const [read, setRead] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const toMicrosoft = (input: { read: boolean; accountId?: string }) =>
    run(() => startMicrosoft(input), (url) => {
      window.location.assign(url);
      return null;
    });

  function toGmail() {
    const form = new FormData();
    form.set('email', email);
    form.set('password', password);
    run(() => addGmail(form), (next) => {
      show(next);
      setEmail('');
      setPassword('');
      setAdding(null);
      return 'Gmail is gekoppeld. Kies hieronder waarvoor je het account gebruikt.';
    });
  }

  return (
    <SettingsSection title="Mailaccounts" description="Koppel het account waarmee je mailt. Dit geldt alleen voor deze administratie.">
      <div className="flex flex-col gap-4" data-testid="mail-accounts">
        {settings.accounts.length > 0 && (
          <ul className="border-t border-rule">
            {settings.accounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b py-2.5" data-testid="mail-account">
                <div className="flex flex-col text-sm">
                  <span>{a.email}</span>
                  {a.ready ? <span className="text-muted-foreground">{MAIL_PROVIDER_NAMES[a.provider]}, {a.mayRead ? 'versturen en mailbox lezen' : 'alleen versturen'}</span> : <span className="text-destructive">De aanmelding werkt niet meer. {a.provider === 'microsoft' ? 'Meld je opnieuw aan.' : 'Koppel Gmail opnieuw.'}</span>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {a.provider === 'microsoft' && microsoft.status === 'ready' && (
                    <>
                      <Button type="button" variant="outline" disabled={pending} onClick={() => toMicrosoft({ read: a.mayRead, accountId: a.id })}>Opnieuw aanmelden</Button>
                      {!a.mayRead && <Button type="button" variant="outline" disabled={pending} onClick={() => toMicrosoft({ read: true, accountId: a.id })}>Ook mailbox laten lezen</Button>}
                    </>
                  )}
                  <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => disconnect(a.id), (next) => { show(next); return `${a.email} is ontkoppeld.${a.provider === 'gmail' ? ' Verwijder het app-wachtwoord ook in je Google-account.' : ''}`; })}>Ontkoppelen</Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap gap-2">
          <Button type="button" variant={adding === 'microsoft' ? 'default' : 'outline'} aria-pressed={adding === 'microsoft'} onClick={() => setAdding('microsoft')}>Office 365 toevoegen</Button>
          <Button type="button" variant={adding === 'gmail' ? 'default' : 'outline'} aria-pressed={adding === 'gmail'} onClick={() => setAdding('gmail')}>Gmail toevoegen</Button>
        </div>

        {adding === 'microsoft' && (
          <div className="flex flex-col gap-3 text-sm" data-testid="add-microsoft">
            {microsoft.status === 'ready' ? (
              <>
                <p>Je meldt je aan bij Microsoft. Daelder krijgt je wachtwoord niet te zien. Verstuurde facturen staan ook bij je verzonden items.</p>
                <label htmlFor="microsoft-read" className="flex items-center gap-2">
                  <Choice id="microsoft-read" type="checkbox" className="size-4 shrink-0 accent-primary" checked={read} onChange={(e) => setRead(e.target.checked)} />
                  Dit account ook gebruiken om inkoopfacturen te lezen
                </label>
                {read && <p className="text-muted-foreground">Microsoft vraagt dan toestemming voor je hele mailbox. Daelder gebruikt alleen de mappen die je hieronder kiest.</p>}
                <div><Button type="button" disabled={pending} onClick={() => toMicrosoft({ read })}>Aanmelden bij Microsoft</Button></div>
              </>
            ) : microsoft.status === 'address' ? (
              <p>Office 365 koppelen kan alleen als Daelder op een https-adres draait, of op http://localhost. Dat eist Microsoft.</p>
            ) : (
              <>
                <p>Hiervoor is eerst één keer een app-registratie nodig bij Microsoft. De beheerder van de server doet dat zo:</p>
                <ol className="list-decimal pl-5">
                  <li>Open <External href="https://entra.microsoft.com/">Microsoft Entra</External>, ga naar App-registraties en maak een nieuwe registratie.</li>
                  <li>Kies bij omleidings-URI voor Web en vul dit adres in: <code className="break-all" data-testid="redirect-uri">{microsoft.redirectUri}</code></li>
                  <li>Maak een clientgeheim, en zet MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET en MICROSOFT_TENANT_ID in de instellingen van de server.</li>
                  <li>Start Daelder opnieuw. Alle stappen staan in docs/deploy.md.</li>
                </ol>
              </>
            )}
          </div>
        )}

        {adding === 'gmail' && (
          <form className="flex flex-col gap-3" data-testid="add-gmail" onSubmit={(e) => { e.preventDefault(); toGmail(); }}>
            <p className="text-sm">Voor Gmail en Google Workspace heb je een app-wachtwoord nodig. Dat maak je in je Google-account bij <External href="https://myaccount.google.com/apppasswords">App-wachtwoorden</External>. Verificatie in twee stappen moet aan staan. Niet elk account van een organisatie mag dit.</p>
            <FieldSheet>
              <Field label="E-mailadres" htmlFor="gmail-email" className="flex-[1_1_14rem]"><Input id="gmail-email" type="email" required maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></Field>
              <Field label="App-wachtwoord" htmlFor="gmail-password" className="flex-[1_1_14rem]" hint="16 letters. De app bewaart het versleuteld en toont het niet meer."><Input id="gmail-password" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" spellCheck={false} /></Field>
            </FieldSheet>
            <p className="text-sm text-muted-foreground">Met een app-wachtwoord kan een programma je hele mailbox lezen. Daelder gebruikt alleen de mappen die je hieronder kiest.</p>
            <div><Button type="submit" disabled={pending}>Gmail koppelen</Button></div>
          </form>
        )}
        {messages}
      </div>
    </SettingsSection>
  );
}

function SenderForm({ settings, show }: Part) {
  const { accounts, sender, serverFrom, mailingOff, companyName, companyEmail, ownEmail } = settings;
  const { pending, run, messages } = useRun();
  const [accountId, setAccountId] = useState(sender?.accountId ?? '');
  const [fromAddress, setFromAddress] = useState(sender?.fromAddress ?? '');
  const [fromName, setFromName] = useState(sender?.fromName ?? '');
  const [replyTo, setReplyTo] = useState(sender?.replyTo ?? '');
  const account = accounts.find((a) => a.id === accountId);
  const values = { accountId: accountId || null, fromAddress, fromName, replyTo };

  function choose(id: string) {
    setAccountId(id);
    // An address belongs to one account.
    setFromAddress(sender?.accountId === id ? sender.fromAddress : '');
  }

  return (
    <SettingsSection title="Facturen versturen" description="De afzender van de facturen die je mailt. Mails over inloggen en uitnodigingen gaan altijd via de server.">
      <form className="flex flex-col gap-4" data-testid="sender-form" onSubmit={(e) => { e.preventDefault(); run(() => keepSender(values), (next) => { show(next); if (next.sender) setFromAddress(next.sender.fromAddress); return 'Afzender opgeslagen.'; }); }}>
        <p className="text-sm" data-testid="sender-status">
          {mailingOff ? 'Facturen mailen staat op deze installatie uit.' : sender ? `Facturen gaan nu weg vanaf ${sender.fromAddress}.` : serverFrom ? `Facturen gaan nu weg via de server, vanaf ${serverFrom}.` : 'Je kunt nu geen facturen mailen. Kies een gekoppeld account.'}
        </p>
        <FieldSheet>
          <Field label="Versturen via" htmlFor="sender-account" className="flex-[1_1_100%]">
            <NativeSelect id="sender-account" value={accountId} onChange={(e) => choose(e.target.value)}>
              <option value="">{serverFrom ? `De server (${serverFrom})` : 'De server (niet ingesteld)'}</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{accountName(a)}</option>)}
            </NativeSelect>
          </Field>
          {account && (
            <>
              <Field label="Afzenderadres" htmlFor="sender-address" className="flex-[1_1_100%]" hint={`Leeg: ${account.email}. ${account.provider === 'microsoft' ? 'Een ander adres kan als dit account het recht Verzenden als heeft, of als het een alias is die je organisatie toestaat.' : 'Een ander adres moet eerst in Gmail staan bij E-mail verzenden als.'}`}>
                <Input id="sender-address" type="email" maxLength={320} value={fromAddress} onChange={(e) => setFromAddress(e.target.value)} placeholder={account.email} />
              </Field>
              <Field label="Naam van de afzender" htmlFor="sender-name" className="flex-[1_1_14rem]" hint={`Leeg: ${companyName}.${account.provider === 'microsoft' ? ' Office 365 kan de naam van de mailbox tonen.' : ''}`}>
                <Input id="sender-name" maxLength={MAX_SENDER_NAME} value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder={companyName} />
              </Field>
              <Field label="Antwoordadres" htmlFor="sender-reply" className="flex-[1_1_14rem]" hint={companyEmail ? `Leeg: ${companyEmail}.` : 'Vul dit in, of vul het e-mailadres van je bedrijf in.'}>
                <Input id="sender-reply" type="email" maxLength={320} value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder={companyEmail ?? undefined} />
              </Field>
            </>
          )}
        </FieldSheet>
        {messages}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending}>Afzender opslaan</Button>
          {account && <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => sendTest(values), (to) => `Testmail verstuurd naar ${to}. Kijk daar of de afzender klopt.`)}>Testmail naar {ownEmail}</Button>}
        </div>
      </form>
    </SettingsSection>
  );
}

function MailboxForm({ settings, show }: Part) {
  const { accounts, mailbox: saved } = settings;
  const { pending, run, messages } = useRun();
  const [accountId, setAccountId] = useState(saved?.accountId ?? '');
  const [mailbox, setMailbox] = useState(saved?.mailbox ?? '');
  // Until they are asked for again, only the two that were chosen are known.
  const [folders, setFolders] = useState<MailFolder[]>(saved ? [saved.folder, saved.processed] : []);
  const [folderId, setFolderId] = useState(saved?.folder.id ?? '');
  const [processedFolderId, setProcessedFolderId] = useState(saved?.processed.id ?? '');
  const [collect, setCollect] = useState(saved?.collect ?? true);
  const account = accounts.find((a) => a.id === accountId);

  function elsewhere(id: string, box: string) {
    setAccountId(id);
    setMailbox(box);
    setFolders([]);
    setFolderId('');
    setProcessedFolderId('');
  }

  const folderSelect = (id: string, value: string, set: (v: string) => void) => (
    <NativeSelect id={id} required value={value} onChange={(e) => set(e.target.value)}>
      <option value="">Kies een map</option>
      {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
    </NativeSelect>
  );

  return (
    <SettingsSection title="Mailbox voor inkoopfacturen" description="Waar de facturen van je leveranciers binnenkomen.">
      <form className="flex flex-col gap-4" data-testid="mailbox-form" onSubmit={(e) => { e.preventDefault(); run(() => keepMailbox({ accountId: accountId || null, mailbox, folderId, processedFolderId, collect }), (next) => { show(next); return next.mailbox ? `Mailbox opgeslagen.${next.mailbox.collect ? ' Daelder kijkt elk uur in de map.' : ''}` : 'Er is geen mailbox meer gekozen.'; }); }}>
        <p className="text-sm" data-testid="mailbox-notice">
          {!saved && 'Neem een map waar alleen facturen in komen, bijvoorbeeld met een regel in je mailprogramma. Daelder leest elke mail in die map, ook de oude, en zet de bijlagen als concept bij Inkoop. Er wordt niets geboekt.'}
          {saved && !saved.collect && 'Ophalen staat uit. Daelder kijkt niet in de mailbox.'}
          {saved?.collect && <>Daelder kijkt elk uur in de map. {saved.checkedAt ? `Laatst gekeken: ${formatMoment(saved.checkedAt)}.` : 'Er is nog niet gekeken.'} <Link className="underline underline-offset-4" href="/inkoop/mail">Bekijk wat er is opgehaald</Link>.</>}
        </p>
        {saved?.problem && <p className="text-sm text-destructive" data-testid="mailbox-problem">{saved.problem}</p>}
        <FieldSheet>
          <Field label="Account" htmlFor="mailbox-account" className="flex-[1_1_14rem]">
            <NativeSelect id="mailbox-account" value={accountId} onChange={(e) => elsewhere(e.target.value, '')}>
              <option value="">Geen mailbox lezen</option>
              {accounts.map((a) => <option key={a.id} value={a.id} disabled={!a.mayRead}>{accountName(a)}{a.mayRead ? '' : ', mag niet lezen'}</option>)}
            </NativeSelect>
          </Field>
          {account?.provider === 'microsoft' && (
            <Field label="Gedeelde mailbox" htmlFor="mailbox-shared" className="flex-[1_1_14rem]" hint={`Leeg: de mailbox van ${account.email}.`}>
              <Input id="mailbox-shared" type="email" maxLength={320} value={mailbox} onChange={(e) => elsewhere(accountId, e.target.value)} />
            </Field>
          )}
          {account && folders.length > 0 && (
            <>
              <Field label="Map met facturen" htmlFor="mailbox-folder" className="flex-[1_1_14rem]">{folderSelect('mailbox-folder', folderId, setFolderId)}</Field>
              <Field label="Map voor verwerkte mails" htmlFor="mailbox-processed" className="flex-[1_1_14rem]" hint="Bestaat die nog niet, maak hem dan eerst in je mailprogramma.">{folderSelect('mailbox-processed', processedFolderId, setProcessedFolderId)}</Field>
            </>
          )}
        </FieldSheet>
        {account && (
          <div className="flex flex-col gap-1 text-sm">
            <label htmlFor="mailbox-collect" className="flex items-center gap-2">
              <Choice id="mailbox-collect" type="checkbox" checked={collect} onChange={(e) => setCollect(e.target.checked)} className="size-4 shrink-0 accent-primary" aria-describedby="mailbox-collect-hint" />
              Elk uur nieuwe facturen ophalen
            </label>
            <p id="mailbox-collect-hint" className="text-muted-foreground">Een mail waar een concept uit komt, gaat naar de map voor verwerkte mails. Andere mails blijven staan.</p>
          </div>
        )}
        {messages}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending || (!!account && folders.length === 0)}>Mailbox opslaan</Button>
          {account && <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => findFolders({ accountId, mailbox }), (found) => { setFolders(found); return `De verbinding werkt: ${found.length} mappen gevonden. In de mailbox is niets veranderd.`; })}>Verbinding testen en mappen ophalen</Button>}
        </div>
      </form>
    </SettingsSection>
  );
}
