import { authPool } from '@/db/pools';
import { env } from '@/env';
import { ROLE_NAMES, type MembershipRole } from '@/services/permissions';
import { type Mail, mailEnabled, plainName, sendMailLater } from './mail';
import { oneTimeLink } from './one-time-link';

/** The mails about accounts (PLAN.md fase 18). A notice links to the page where somebody can act, never to the act itself. */

const NOT_YOU = 'Was jij dit niet? Kies dan op de inlogpagina "Lukt inloggen niet?" en geef aan dat je een apparaat kwijt bent. Daarmee log je iedereen uit.';
const LOGIN = () => ({ label: 'Naar de inlogpagina', url: new URL('/login', env().APP_URL).toString() });

export const codeMail = (to: string, code: string): Mail => ({
  to,
  subject: 'Je code voor Daelder',
  paragraphs: [`Je code is ${code}.`, 'Vul hem in op de pagina waar je net je wachtwoord gebruikte. De code werkt 10 minuten.', 'Heb je niet geprobeerd in te loggen? Dan kent iemand je wachtwoord. Geef de code aan niemand, en maak een nieuw wachtwoord via "Lukt inloggen niet?" op de inlogpagina.'],
});

export const recoveryMail = (to: string, token: string, minutes: number): Mail => ({
  to,
  subject: 'Weer inloggen bij Daelder',
  paragraphs: ['Je kunt met de link hieronder een nieuw wachtwoord of een nieuwe passkey maken.', `De link werkt één keer en ${minutes} minuten. Een oudere link werkt niet meer.`, 'Heb je dit niet gevraagd? Dan hoef je niets te doen. Geef de link aan niemand.'],
  link: { label: 'Maak een nieuw wachtwoord of een nieuwe passkey', url: oneTimeLink(env().APP_URL, '/herstellen', token) },
});

export const invitationMail = (to: string, i: { invitedBy: string; administrationName: string; role: MembershipRole; token: string; expiresOn: string }): Mail => ({
  to,
  subject: 'Uitnodiging voor een administratie in Daelder',
  paragraphs: [
    `${plainName(i.invitedBy)} nodigt je uit voor de administratie "${plainName(i.administrationName)}". Je rol wordt ${ROLE_NAMES[i.role]}.`,
    `De link werkt één keer, tot en met ${i.expiresOn}. Hij is alleen voor jou: wie de link heeft, kan bij de administratie.`,
    'Ken je deze persoon niet, of verwacht je dit niet? Dan hoef je niets te doen.',
  ],
  link: { label: 'Bekijk de uitnodiging', url: oneTimeLink(env().APP_URL, '/uitnodiging', i.token) },
});

export const acceptedMail = (to: string, i: { name: string; email: string; administrationName: string; role: MembershipRole }): Mail => ({
  to,
  subject: 'Je uitnodiging is geaccepteerd',
  paragraphs: [`${plainName(i.name)} (${i.email}) heeft nu toegang tot de administratie "${plainName(i.administrationName)}", met de rol ${ROLE_NAMES[i.role]}.`, 'Klopt dit niet? Trek de toegang dan in bij Instellingen, Mensen met toegang.'],
  link: LOGIN(),
});

const NOTICES = {
  recovered: ['Je kunt weer inloggen bij Daelder', 'Er is via je mail een nieuwe manier gemaakt om in te loggen. Je bent op alle andere apparaten uitgelogd.'],
  password_added: ['Je hebt nu een wachtwoord voor Daelder', 'Er is een wachtwoord aan je account toegevoegd.'],
  password_changed: ['Je wachtwoord voor Daelder is gewijzigd', 'Je wachtwoord is gewijzigd. Je bent op alle andere apparaten uitgelogd.'],
  password_removed: ['Je wachtwoord voor Daelder is verwijderd', 'Je wachtwoord is verwijderd. Je logt nu alleen nog in met een passkey.'],
  passkey_added: ['Nieuwe passkey voor Daelder', 'Er is een passkey aan je account toegevoegd.'],
  passkey_removed: ['Passkey voor Daelder verwijderd', 'Er is een passkey van je account verwijderd.'],
  new_device: ['Nieuwe inlog bij Daelder', 'Er is met je wachtwoord en een code uit je mail ingelogd op een apparaat dat Daelder niet kende.'],
} as const;
export type Notice = keyof typeof NOTICES;

export const noticeMail = (to: string, notice: Notice): Mail => ({ to, subject: NOTICES[notice][0], paragraphs: [NOTICES[notice][1], NOT_YOU], link: LOGIN() });

/**
 * Mails a notice to the address of the account itself. Not about the very first way in, and not about the first sign-in
 * of an account that was made less than 15 minutes ago: that is no news to anybody.
 */
export async function notify(userId: string, notice: Notice): Promise<void> {
  if (!mailEnabled()) return;
  const r = await authPool().query<{ email: string }>(
    `select email from auth.users u where id = $1
        and ($2 <> 'passkey_added' or exists (select 1 from auth.passkeys p where p.user_id = u.id) or exists (select 1 from auth.accounts a where a.user_id = u.id and a.password is not null))
        and ($2 <> 'new_device' or u.created_at < now() at time zone 'UTC' - interval '15 minutes' or (select count(*) from auth.sessions s where s.user_id = u.id) > 1)`,
    [userId, notice],
  );
  if (r.rows[0]) sendMailLater(noticeMail(r.rows[0].email, notice));
}
