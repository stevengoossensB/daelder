import { timingSafeEqual } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type MailFolder, type MailProvider, type Sender, appPassword, senderErrors } from '@/core/mail-settings';
import { MAIL_FAILURE_TEXTS, isMailAddress } from '@/core/invoice-mail';
import { users } from '@/db/schema/auth';
import { administrations, mailAccounts, mailSettings } from '@/db/schema/public';
import { inTurn } from '@/db/turns';
import { type Tx } from '@/db/types';
import { env } from '@/env';
import { type GmailLogin, checkGmailLogin, gmailFolders, gmailMailbox, gmailSmtpUrl } from '@/lib/gmail';
import { type InvoiceMailSetup, invoiceMailSetup, sendInvoiceMail } from '@/lib/mail';
import type { Mailbox } from '@/lib/mailbox';
import {
  type GraphToken, type MicrosoftAttempt, MicrosoftError, MicrosoftSessionEndedError, type MicrosoftTokens, exchangeMicrosoftCode, microsoftAuthorizeUrl, microsoftFolders, microsoftMailbox, microsoftStatus, newMicrosoftAttempt,
  redirectUri, refreshMicrosoftTokens,
} from '@/lib/microsoft-mail';
import { consume } from '@/lib/rate-limit';
import { openSecret, sealSecret } from '@/lib/secret-box';
import { type Ctx, ServiceError, notFound } from './context';
import { mutate, parseInput, read, requirePermission } from './run';

/**
 * The mail accounts of an administration, the sender of its invoices, and the mailbox with its purchase invoices
 * (docs/beslissingen-belgie.md BE68). Only an owner sees or changes this, and only in the app, so there is no MCP tool (SPEC.md).
 * Passwords and tokens stay in this file and in the calls to the provider: they are in no result, audit log or error. Mail
 * about signing in and invitations never goes through these accounts.
 */

export interface MailAccount {
  id: string;
  provider: MailProvider;
  email: string;
  mayRead: boolean;
  /** False: the provider ended the sign-in, or the secret can not be decrypted any more. */
  ready: boolean;
}

export interface MailSettings {
  accounts: MailAccount[];
  /** Null: invoices go through the server of the installation. */
  sender: (Sender & { accountId: string }) | null;
  /** Null: no mailbox is read. */
  mailbox: { accountId: string; mailbox: string | null; folder: MailFolder; processed: MailFolder; /** Collected every hour (BE72). */ collect: boolean; checkedAt: string | null; problem: string | null } | null;
  /** The sender of the installation; null when it mails no invoices. */
  serverFrom: string | null;
  /** The installation has turned mailing invoices off for everybody. */
  mailingOff: boolean;
  companyName: string;
  companyEmail: string | null;
  /** Where a test mail goes. */
  ownEmail: string;
}

type AccountRow = typeof mailAccounts.$inferSelect;
type SettingsRow = typeof mailSettings.$inferSelect;

const box = (ctx: Ctx, provider: MailProvider) => `${ctx.administrationId}:mail:${provider}`;
const secretOf = (ctx: Ctx, row: AccountRow) => openSecret(row.secretEncrypted, box(ctx, row.provider));

const settingsOf = async (tx: Tx, ctx: Ctx): Promise<SettingsRow | undefined> => (await tx.select().from(mailSettings).where(eq(mailSettings.administrationId, ctx.administrationId)))[0];
const accountOf = async (tx: Tx, ctx: Ctx, id: string): Promise<AccountRow | undefined> => (await tx.select().from(mailAccounts).where(and(eq(mailAccounts.administrationId, ctx.administrationId), eq(mailAccounts.id, id))))[0];

async function requireAccount(ctx: Ctx, id: string): Promise<AccountRow> {
  const row = await read(ctx, (tx) => accountOf(tx, ctx, id));
  if (!row) throw notFound('Mailaccount');
  return row;
}

export async function getMailSettings(ctx: Ctx): Promise<MailSettings> {
  await requirePermission(ctx, 'mail_settings.save');
  return read(ctx, async (tx) => {
    const accounts = await tx.select().from(mailAccounts).where(eq(mailAccounts.administrationId, ctx.administrationId)).orderBy(asc(mailAccounts.id));
    const s = await settingsOf(tx, ctx);
    const [company] = await tx.select({ name: administrations.name, email: administrations.email }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    const [person] = await tx.select({ email: users.email }).from(users).where(eq(users.id, ctx.userId));
    return {
      accounts: accounts.map((a) => ({ id: a.id, provider: a.provider, email: a.email, mayRead: a.mayRead, ready: !a.ended && secretOf(ctx, a) !== null })),
      sender: s?.sendAccountId ? { accountId: s.sendAccountId, fromAddress: s.fromAddress!, fromName: s.fromName, replyTo: s.replyTo } : null,
      mailbox: s?.readAccountId ? { accountId: s.readAccountId, mailbox: s.readMailbox, folder: { id: s.readFolderId!, name: s.readFolderName! }, processed: { id: s.processedFolderId!, name: s.processedFolderName! }, collect: s.collect, checkedAt: s.collectedAt?.toISOString() ?? null, problem: s.collectProblem } : null,
      serverFrom: invoiceMailSetup()?.from ?? null,
      mailingOff: env().INVOICE_MAILS_PER_DAY === 0,
      companyName: company!.name,
      companyEmail: company!.email,
      ownEmail: person!.email,
    };
  });
}

function limit(ctx: Ctx): void {
  if (consume('mailConnection', ctx.administrationId)) throw new ServiceError('rate_limited', 'Je hebt dit te vaak achter elkaar geprobeerd. Probeer het later opnieuw.');
}

// ===== Connecting an account =====

const MAX_ACCOUNTS = 5;

/** The same account again gets its new secret and keeps what it is used for. */
async function keepAccount(ctx: Ctx, account: { provider: MailProvider; email: string; mayRead: boolean; secret: string }): Promise<void> {
  const { provider, email, mayRead } = account;
  await mutate(ctx, { action: 'mail_account.connect', entityType: 'mail_account', input: { provider, email, mayRead } }, async (tx) => {
    const rows = await tx.select({ provider: mailAccounts.provider, email: mailAccounts.email }).from(mailAccounts).where(eq(mailAccounts.administrationId, ctx.administrationId));
    if (rows.length >= MAX_ACCOUNTS && !rows.some((r) => r.provider === provider && r.email === email)) throw new ServiceError('validation', `Je kunt ${MAX_ACCOUNTS} mailaccounts koppelen. Ontkoppel er eerst een.`);
    const values = { mayRead, secretEncrypted: sealSecret(account.secret, box(ctx, provider)), ended: false, updatedByUserId: ctx.userId, updatedAt: new Date() };
    const [row] = await tx
      .insert(mailAccounts)
      .values({ administrationId: ctx.administrationId, provider, email, ...values })
      .onConflictDoUpdate({ target: [mailAccounts.administrationId, mailAccounts.provider, mailAccounts.email], set: values })
      .returning({ id: mailAccounts.id });
    return { result: null, entityId: row!.id, summary: { provider, mayRead } };
  });
}

export const connectGmailInput = z.object({ email: z.string().max(320), password: z.string().max(200) }).strict();

export async function connectGmail(ctx: Ctx, input: z.input<typeof connectGmailInput>): Promise<MailSettings> {
  const typed = parseInput(connectGmailInput, input);
  await requirePermission(ctx, 'mail_account.connect');
  const email = typed.email.trim().toLowerCase();
  if (!isMailAddress(email)) throw new ServiceError('validation', 'Vul het e-mailadres van je Google-account in.');
  const password = appPassword(typed.password);
  if (!password) throw new ServiceError('validation', 'Een app-wachtwoord van Google bestaat uit 16 letters. Je gewone wachtwoord werkt hier niet.');
  limit(ctx);
  const problem = await checkGmailLogin({ email, password });
  if (problem) throw new ServiceError('validation', GMAIL_TEXTS[problem]);
  await keepAccount(ctx, { provider: 'gmail', email, mayRead: true, secret: password });
  return getMailSettings(ctx);
}

const GMAIL_TEXTS = {
  login: 'Google accepteert deze aanmelding niet. Controleer het adres en maak zo nodig een nieuw app-wachtwoord.',
  unreachable: 'De mailserver van Google is niet bereikbaar. Controleer de internetverbinding van de server.',
};

/** What the browser keeps while the owner is at Microsoft, sealed for this owner and this administration. */
interface Ticket extends MicrosoftAttempt {
  expiresAt: number;
  redirectUri: string;
  read: boolean;
}
export const TICKET_SECONDS = 10 * 60;
const ticketBox = (ctx: Ctx) => `${ctx.administrationId}:microsoft-sign-in:${ctx.userId}`;

const startInput = z.object({ read: z.boolean(), accountId: z.uuid().optional() }).strict();

/** `accountId`: signing in again with that account. */
export async function startMicrosoftSignIn(ctx: Ctx, input: z.input<typeof startInput>): Promise<{ url: string; ticket: string }> {
  const { read: mayRead, accountId } = parseInput(startInput, input);
  await requirePermission(ctx, 'mail_account.connect');
  const redirect = redirectUri();
  if (!redirect || microsoftStatus() !== 'ready') throw new ServiceError('validation', 'Office 365 koppelen kan pas als deze installatie een app-registratie bij Microsoft heeft en op een https-adres draait.');
  limit(ctx);
  const email = accountId ? (await requireAccount(ctx, accountId)).email : null;
  const ticket: Ticket = { ...newMicrosoftAttempt(), redirectUri: redirect, read: mayRead, expiresAt: Date.now() + TICKET_SECONDS * 1000 };
  return { url: microsoftAuthorizeUrl(ticket, redirect, mayRead, email), ticket: sealSecret(JSON.stringify(ticket), ticketBox(ctx)) };
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The owner is back from Microsoft. Throws MicrosoftError when nothing was connected; then nothing changed. */
export async function finishMicrosoftSignIn(ctx: Ctx, sealed: string | undefined, answer: { code: string | null; state: string | null; error: string | null }): Promise<void> {
  await requirePermission(ctx, 'mail_account.connect');
  const text = sealed ? openSecret(sealed, ticketBox(ctx)) : null;
  const ticket = text === null ? null : (JSON.parse(text) as Ticket);
  if (!ticket || ticket.expiresAt < Date.now() || !answer.state || !same(answer.state, ticket.state)) throw new MicrosoftError('expired');
  if (answer.error) throw new MicrosoftError(/^(access_denied|consent_required)$/.test(answer.error) ? 'declined' : 'failed');
  if (!answer.code) throw new MicrosoftError('failed');
  // Microsoft takes a code once, and only with the verifier of this ticket.
  const { tokens, email } = await exchangeMicrosoftCode({ code: answer.code, redirectUri: ticket.redirectUri, attempt: ticket, read: ticket.read });
  await keepAccount(ctx, { provider: 'microsoft', email, mayRead: ticket.read, secret: JSON.stringify(tokens) });
}

const idInput = z.object({ id: z.uuid() }).strict();

/** Forgets the account and everything it was used for. Invoices go through the server of the installation again, when it has one. */
export async function disconnectMailAccount(ctx: Ctx, input: z.input<typeof idInput>): Promise<MailSettings> {
  const { id } = parseInput(idInput, input);
  await mutate(ctx, { action: 'mail_account.disconnect', entityType: 'mail_account', input: { id } }, async (tx) => {
    const of = eq(mailSettings.administrationId, ctx.administrationId);
    const changed = { updatedByUserId: ctx.userId, updatedAt: new Date() };
    await tx.update(mailSettings).set({ ...NO_SENDER, ...changed }).where(and(of, eq(mailSettings.sendAccountId, id)));
    await tx.update(mailSettings).set({ ...NO_MAILBOX, ...changed }).where(and(of, eq(mailSettings.readAccountId, id)));
    const [row] = await tx.delete(mailAccounts).where(and(eq(mailAccounts.administrationId, ctx.administrationId), eq(mailAccounts.id, id))).returning({ provider: mailAccounts.provider });
    if (!row) throw notFound('Mailaccount');
    return { result: null, entityId: id, summary: { provider: row.provider } };
  });
  return getMailSettings(ctx);
}

// ===== Using an account =====

const again = (email: string) => `De aanmelding van ${email} werkt niet meer. Een eigenaar meldt zich opnieuw aan bij Instellingen, E-mail.`;

/** The Microsoft tokens of an account, renewed when needed. One at a time, because every renewal replaces the tokens. */
const graphToken = (ctx: Ctx, id: string): GraphToken => (refused) =>
  inTurn(`mail-account:${id}`, 1, async () => {
    const row = await requireAccount(ctx, id);
    const secret = row.ended ? null : secretOf(ctx, row);
    if (secret === null) throw new ServiceError('validation', again(row.email));
    const tokens = JSON.parse(secret) as MicrosoftTokens;
    if (tokens.expiresAt - 60_000 > Date.now() && tokens.accessToken !== refused) return tokens.accessToken;
    // Not a change of the settings but a part of using them, so whoever mails an invoice may cause it, and it is not logged.
    // Only over the tokens it came from: an owner can sign in again at the same time.
    const keep = (values: Partial<AccountRow>) =>
      read(ctx, (tx) => tx.update(mailAccounts).set(values).where(and(eq(mailAccounts.administrationId, ctx.administrationId), eq(mailAccounts.id, id), eq(mailAccounts.secretEncrypted, row.secretEncrypted))));
    try {
      const next = await refreshMicrosoftTokens(tokens.refreshToken);
      await keep({ secretEncrypted: sealSecret(JSON.stringify(next), box(ctx, 'microsoft')) });
      return next.accessToken;
    } catch (e) {
      if (e instanceof MicrosoftSessionEndedError) {
        await keep({ ended: true });
        throw new ServiceError('validation', again(row.email));
      }
      if (e instanceof MicrosoftError) throw new ServiceError('validation', e.problem === 'app' ? 'Microsoft herkent de app-registratie van deze installatie niet meer. Mogelijk is het clientgeheim verlopen. De beheerder van de server past dat aan.' : 'De aanmelding bij Microsoft kon niet worden vernieuwd. Probeer het later opnieuw.');
      throw e;
    }
  });

function gmailLogin(ctx: Ctx, row: AccountRow): GmailLogin {
  const password = secretOf(ctx, row);
  if (password === null) throw new ServiceError('validation', again(row.email));
  return { email: row.email, password };
}

/** In development and tests with MAIL_DIR nothing goes to a provider. */
const mailUrl = (ctx: Ctx, row: AccountRow): InvoiceMailSetup['url'] => (env().MAIL_DIR ? null : row.provider === 'microsoft' ? graphToken(ctx, row.id) : gmailSmtpUrl(gmailLogin(ctx, row)));

export interface InvoiceSender extends InvoiceMailSetup {
  /** Null: the name and the address of the company. */
  fromName: string | null;
  replyTo: string | null;
  /** Throws a message for the user when the account cannot be used. */
  check: () => Promise<void>;
}

/**
 * How the invoices of this administration are mailed: with its own account, or else with the server of the installation.
 * An account that does not work never falls back to that server. Holds a secret, so never give this to a screen or a tool.
 */
export async function invoiceSender(ctx: Ctx): Promise<InvoiceSender | null> {
  const perDay = env().INVOICE_MAILS_PER_DAY;
  if (perDay === 0) return null;
  const own = await read(ctx, async (tx) => {
    const settings = await settingsOf(tx, ctx);
    return settings?.sendAccountId ? { settings, account: (await accountOf(tx, ctx, settings.sendAccountId))! } : null;
  });
  if (!own) {
    const server = invoiceMailSetup();
    return server && { ...server, fromName: null, replyTo: null, check: async () => undefined };
  }
  const { settings, account } = own;
  const usable = !account.ended && secretOf(ctx, account) !== null;
  return {
    url: usable ? mailUrl(ctx, account) : null,
    from: settings.fromAddress!,
    perDay,
    fromName: settings.fromName,
    replyTo: settings.replyTo,
    check: async () => {
      if (!usable) throw new ServiceError('validation', again(account.email));
      if (account.provider === 'microsoft' && !env().MAIL_DIR) await graphToken(ctx, account.id)();
    },
  };
}

// ===== The sender of invoices =====

const NO_SENDER = { sendAccountId: null, fromAddress: null, fromName: null, replyTo: null };
const NO_MAILBOX = { readAccountId: null, readMailbox: null, readFolderId: null, readFolderName: null, processedFolderId: null, processedFolderName: null, collect: false, collectedAt: null, collectProblem: null };

export const senderInput = z
  .object({
    /** Null: the server of the installation. */
    accountId: z.uuid().nullable(),
    fromAddress: z.string().max(1000).default(''),
    fromName: z.string().max(1000).default(''),
    replyTo: z.string().max(1000).default(''),
  })
  .strict();

/** Empty: the address of the account itself, the name of the company and the address of the company. */
async function parseSender(ctx: Ctx, input: z.input<typeof senderInput>): Promise<{ account: AccountRow; sender: Sender } | null> {
  const { accountId, ...typed } = parseInput(senderInput, input);
  if (accountId === null) return null;
  const account = await requireAccount(ctx, accountId);
  const sender: Sender = { fromAddress: typed.fromAddress.trim() || account.email, fromName: typed.fromName.trim() || null, replyTo: typed.replyTo.trim() || null };
  const errors = senderErrors(sender);
  if (errors.length > 0) throw new ServiceError('validation', errors.join(' '));
  return { account, sender };
}

export async function saveSender(ctx: Ctx, input: z.input<typeof senderInput>): Promise<MailSettings> {
  const chosen = await parseSender(ctx, input);
  const values = chosen ? { sendAccountId: chosen.account.id, ...chosen.sender } : NO_SENDER;
  await store(ctx, values, { sender: chosen?.account.provider ?? 'server' });
  return getMailSettings(ctx);
}

function store(ctx: Ctx, values: Partial<typeof mailSettings.$inferInsert>, summary: Record<string, unknown>): Promise<null> {
  return mutate(ctx, { action: 'mail_settings.save', entityType: 'mail_settings', input: values }, async (tx) => {
    const set = { ...values, updatedByUserId: ctx.userId, updatedAt: new Date() };
    const [row] = await tx.insert(mailSettings).values({ administrationId: ctx.administrationId, ...set }).onConflictDoUpdate({ target: mailSettings.administrationId, set }).returning({ id: mailSettings.id });
    return { result: null, entityId: row!.id, summary };
  });
}

/** Mails the owner who asks for it, with these settings, before or after saving. Returns where the mail went. */
export async function testSender(ctx: Ctx, input: z.input<typeof senderInput>): Promise<string> {
  await requirePermission(ctx, 'mail_settings.save');
  const chosen = await parseSender(ctx, input);
  if (!chosen) throw new ServiceError('validation', 'Kies eerst een gekoppeld account.');
  const { account, sender } = chosen;
  if (account.ended) throw new ServiceError('validation', again(account.email));
  const { ownEmail, companyName, companyEmail } = await getMailSettings(ctx);
  limit(ctx);
  const url = mailUrl(ctx, account);
  if (typeof url === 'function') await url();
  const text = `Dit is een testmail van Daelder.\n\nDeze mail hoort te komen van ${sender.fromAddress}. Staat er bij de afzender een ander adres, dan heeft de mailprovider het vervangen. Controleer dan of het account ${account.email} vanaf dat adres mag versturen.\n\nEen antwoord op een factuur gaat naar ${sender.replyTo ?? companyEmail ?? 'het e-mailadres van je bedrijf. Dat is nog niet ingevuld'}.`;
  const result = await sendInvoiceMail({ url, from: sender.fromAddress, perDay: 1 }, { to: ownEmail, fromName: sender.fromName ?? companyName, replyTo: sender.replyTo ?? sender.fromAddress, subject: 'Testmail van Daelder', text });
  if (result.status === 'sent') return ownEmail;
  if (result.failure === 'sender') throw new ServiceError('validation', `${account.email} mag niet versturen vanaf ${sender.fromAddress}. ${account.provider === 'microsoft' ? 'Een beheerder van Office 365 geeft daarvoor het recht Verzenden als.' : 'Voeg dat adres eerst toe in de instellingen van Gmail.'}`);
  throw new ServiceError('validation', result.failure === 'recipient' ? 'De mailserver accepteert je eigen adres niet.' : MAIL_FAILURE_TEXTS[result.failure]);
}

// ===== The mailbox with purchase invoices =====

const listInput = z.object({ accountId: z.uuid(), /** Empty: the mailbox of the account itself. */ mailbox: z.string().max(1000).default('') }).strict();

/** Looks which folders there are, and changes nothing. Also the test of the connection. */
export async function listMailFolders(ctx: Ctx, input: z.input<typeof listInput>): Promise<MailFolder[]> {
  const { accountId, mailbox: typed } = parseInput(listInput, input);
  await requirePermission(ctx, 'mail_settings.save');
  const account = await requireAccount(ctx, accountId);
  const mailbox = typed.trim().toLowerCase();
  if (mailbox && !isMailAddress(mailbox)) throw new ServiceError('validation', 'Vul bij Gedeelde mailbox één geldig e-mailadres in, of laat het leeg.');
  if (mailbox && account.provider !== 'microsoft') throw new ServiceError('validation', 'Een gedeelde mailbox kan alleen bij Office 365. Koppel de andere mailbox van Gmail als apart account.');
  if (!account.mayRead) throw new ServiceError('validation', `Daelder mag de mailbox van ${account.email} niet lezen. Koppel het account opnieuw, met inkoopfacturen lezen aangevinkt.`);
  limit(ctx);
  if (account.provider === 'gmail') {
    const found = await gmailFolders(gmailLogin(ctx, account));
    if (!found.ok) throw new ServiceError('validation', GMAIL_TEXTS[found.problem]);
    return found.folders;
  }
  const found = await microsoftFolders(graphToken(ctx, account.id), mailbox || null);
  if (found.ok) return found.folders;
  const { status } = found;
  if (status === 0) throw new ServiceError('validation', 'Microsoft is niet bereikbaar. Controleer de internetverbinding van de server.');
  if (status === 403 || status === 404) throw new ServiceError('validation', mailbox ? `${account.email} heeft geen toegang tot de mailbox ${mailbox}, of die bestaat niet.` : `Het account ${account.email} heeft geen mailbox die Daelder kan lezen.`);
  throw new ServiceError('validation', `Microsoft gaf de mappen niet (foutcode ${status}). Probeer het later opnieuw.`);
}

export const mailboxInput = z
  .object({
    /** Null: read no mailbox. */
    accountId: z.uuid().nullable(),
    mailbox: z.string().max(1000).default(''),
    folderId: z.string().max(2000).default(''),
    processedFolderId: z.string().max(2000).default(''),
    /** Take the purchase invoices out of the folder, every hour and on request. */
    collect: z.boolean().default(false),
  })
  .strict();

export async function saveMailbox(ctx: Ctx, input: z.input<typeof mailboxInput>): Promise<MailSettings> {
  const { accountId, mailbox, folderId, processedFolderId, collect } = parseInput(mailboxInput, input);
  if (accountId === null) {
    await store(ctx, NO_MAILBOX, { mailbox: false });
    return getMailSettings(ctx);
  }
  const folders = await listMailFolders(ctx, { accountId, mailbox });
  const folder = folders.find((f) => f.id === folderId);
  const processed = folders.find((f) => f.id === processedFolderId);
  if (!folder || !processed) throw new ServiceError('validation', 'Kies de map met facturen en de map voor verwerkte mails.');
  if (folder.id === processed.id) throw new ServiceError('validation', 'Kies voor verwerkte mails een andere map dan die met facturen.');
  await store(ctx, { readAccountId: accountId, readMailbox: mailbox.trim().toLowerCase() || null, readFolderId: folder.id, readFolderName: folder.name, processedFolderId: processed.id, processedFolderName: processed.name, collect, collectedAt: null, collectProblem: null }, { mailbox: true, collect });
  return getMailSettings(ctx);
}

/** What every role may know: whether the mailbox is read. */
export function mailCollecting(ctx: Ctx): Promise<{ checkedAt: string | null; problem: string | null } | null> {
  return read(ctx, async (tx) => {
    const s = await settingsOf(tx, ctx);
    return s?.collect ? { checkedAt: s.collectedAt?.toISOString() ?? null, problem: s.collectProblem } : null;
  });
}

/** The folder with purchase invoices, for services/mail-collect.ts. Opens the mailbox, so never give this to a screen or a tool. */
export async function openPurchaseMailbox(ctx: Ctx): Promise<{ box: Mailbox; key: string }> {
  const found = await read(ctx, async (tx) => {
    const settings = await settingsOf(tx, ctx);
    return settings?.collect && settings.readAccountId ? { settings, account: (await accountOf(tx, ctx, settings.readAccountId))! } : null;
  });
  if (!found) throw new ServiceError('validation', 'Facturen ophalen uit de mailbox staat uit. Een eigenaar zet het aan bij Instellingen, E-mail.');
  const { settings: s, account } = found;
  if (account.ended) throw new ServiceError('validation', again(account.email));
  const box = account.provider === 'microsoft' ? microsoftMailbox(graphToken(ctx, account.id), s.readMailbox, s.readFolderId!, s.processedFolderId!) : await gmailMailbox(gmailLogin(ctx, account), s.readFolderId!, s.processedFolderId!);
  // The same mailbox after connecting it again; the numbers of Gmail only mean something within one folder.
  return { box, key: JSON.stringify([account.provider, s.readMailbox ?? account.email, account.provider === 'gmail' ? s.readFolderId : null]) };
}

/** Remembers when the mailbox was looked at and what went wrong, for the screens. */
export async function noteMailCheck(ctx: Ctx, problem: string | null): Promise<void> {
  await read(ctx, (tx) => tx.update(mailSettings).set({ collectedAt: new Date(), collectProblem: problem }).where(eq(mailSettings.administrationId, ctx.administrationId)));
}
