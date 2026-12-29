import { createHash, randomBytes } from 'node:crypto';
import { type MailFailure, isMailAddress } from '@/core/invoice-mail';
import type { MailFolder, MicrosoftProblem } from '@/core/mail-settings';
import { env } from '@/env';
import type { Limits, SendResult } from './mail';
import { MAILBOX_TIMEOUT_MS, MAX_MAIL_BYTES, type Mailbox, MailboxError } from './mailbox';

/**
 * Office 365 for an administration (docs/beslissingen-belgie.md BE68): an owner signs in at Microsoft, and the app sends and
 * looks in the mailbox through Microsoft Graph. Not through SMTP, because many organisations have that turned off for every
 * mailbox. Only the calls to Microsoft are here; services/mail-accounts.ts keeps the tokens.
 */

export const MICROSOFT_CALLBACK_PATH = '/instellingen/e-mail/microsoft';
const TIMEOUT_MS = 15_000;

/** Tests put a local stand-in here. */
const loginUrl = () => process.env.MICROSOFT_LOGIN_URL || 'https://login.microsoftonline.com';
const graphUrl = () => process.env.MICROSOFT_GRAPH_URL || 'https://graph.microsoft.com';

const SEND = ['Mail.Send', 'Mail.Send.Shared'];
/** Writing too, because a mail that was collected moves to another folder. */
const READ = ['Mail.ReadWrite', 'Mail.ReadWrite.Shared'];
const scopes = (read: boolean) => ['offline_access', ...['User.Read', ...SEND, ...(read ? READ : [])].map((s) => `https://graph.microsoft.com/${s}`)].join(' ');

export class MicrosoftError extends Error {
  constructor(public readonly problem: MicrosoftProblem) {
    super(problem);
  }
}

/** The tokens are of no use any more: only signing in again helps. */
export class MicrosoftSessionEndedError extends Error {}

export interface MicrosoftTokens {
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
}

/** Whether an owner can sign in: the installation has an app registration, and Microsoft accepts its address. */
export function microsoftStatus(): 'ready' | 'no_app' | 'address' {
  if (redirectUri() === null) return 'address';
  return env().MICROSOFT_CLIENT_ID ? 'ready' : 'no_app';
}

/** Where Microsoft sends the browser. Only the browser has to reach it. Null: Microsoft wants https, except on localhost. */
export function redirectUri(): string | null {
  const url = new URL(env().APP_URL);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') return null;
  return `${env().APP_URL.replace(/\/$/, '')}${MICROSOFT_CALLBACK_PATH}`;
}

export interface MicrosoftAttempt {
  state: string;
  verifier: string;
}
const random = () => randomBytes(32).toString('base64url');
export const newMicrosoftAttempt = (): MicrosoftAttempt => ({ state: random(), verifier: random() });

const oauth = (path: 'authorize' | 'token') => `${loginUrl()}/${env().MICROSOFT_TENANT_ID}/oauth2/v2.0/${path}`;

export function microsoftAuthorizeUrl(attempt: MicrosoftAttempt, redirect: string, read: boolean, email: string | null): string {
  const url = new URL(oauth('authorize'));
  url.search = new URLSearchParams({
    client_id: env().MICROSOFT_CLIENT_ID!,
    response_type: 'code',
    response_mode: 'query',
    redirect_uri: redirect,
    scope: scopes(read),
    state: attempt.state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
    // Otherwise the browser goes on with the account that happens to be signed in.
    prompt: 'select_account',
    ...(email ? { login_hint: email } : {}),
  }).toString();
  return url.toString();
}

/** Microsoft's own error codes stay out of the logs together with the rest of the answer: it can name the account. */
async function tokenRequest(fields: Record<string, string>): Promise<MicrosoftTokens & { scope: string }> {
  const { MICROSOFT_CLIENT_ID: id, MICROSOFT_CLIENT_SECRET: secret } = env();
  if (!id || !secret) throw new MicrosoftError('app');
  let res: Response;
  let body: Record<string, unknown> | null;
  try {
    res = await fetch(oauth('token'), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), body: new URLSearchParams({ ...fields, client_id: id, client_secret: secret }) });
    body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  } catch {
    throw new MicrosoftError('unreachable');
  }
  if (!res.ok) {
    const error = body?.error;
    if (error === 'invalid_client' || error === 'unauthorized_client') throw new MicrosoftError('app');
    if (fields.grant_type === 'refresh_token' && (error === 'invalid_grant' || error === 'interaction_required')) throw new MicrosoftSessionEndedError('The refresh token is not valid any more');
    throw new MicrosoftError(res.status >= 500 ? 'unreachable' : 'failed');
  }
  const { access_token: accessToken, refresh_token: refreshToken, expires_in: seconds, scope } = body ?? {};
  if (typeof accessToken !== 'string' || !accessToken) throw new MicrosoftError('failed');
  // A new refresh token does not always come along; then the old one goes on.
  const kept = typeof refreshToken === 'string' && refreshToken ? refreshToken : fields.refresh_token;
  if (!kept) throw new MicrosoftError('failed');
  return { accessToken, refreshToken: kept, expiresAt: Date.now() + (typeof seconds === 'number' ? seconds : 3600) * 1000, scope: typeof scope === 'string' ? scope : '' };
}

export interface MicrosoftSignedIn {
  tokens: MicrosoftTokens;
  email: string;
}

/** Trades the code for tokens, and asks who signed in. */
export async function exchangeMicrosoftCode(input: { code: string; redirectUri: string; attempt: MicrosoftAttempt; read: boolean }): Promise<MicrosoftSignedIn> {
  const { scope, ...tokens } = await tokenRequest({ grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.attempt.verifier });
  const granted = new Set(scope.toLowerCase().split(' ').map((s) => s.slice(s.lastIndexOf('/') + 1)));
  if (![...SEND, ...(input.read ? READ : [])].every((s) => granted.has(s.toLowerCase()))) throw new MicrosoftError('incomplete');
  const me = await graph(tokens.accessToken, '/v1.0/me?$select=mail,userPrincipalName');
  if (!me.ok) throw new MicrosoftError(me.status === 0 || me.status >= 500 ? 'unreachable' : 'failed');
  const email = [me.body.mail, me.body.userPrincipalName].find((a): a is string => typeof a === 'string' && isMailAddress(a));
  if (!email) throw new MicrosoftError('mailbox');
  return { tokens, email: email.toLowerCase() };
}

export async function refreshMicrosoftTokens(refreshToken: string): Promise<MicrosoftTokens> {
  const { accessToken, refreshToken: next, expiresAt } = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  return { accessToken, refreshToken: next, expiresAt };
}

type GraphAnswer = { ok: true; body: Record<string, unknown> } | { ok: false; status: number };

/** Status 0: not reachable. */
async function graph(accessToken: string, path: string): Promise<GraphAnswer> {
  try {
    const res = await fetch(`${graphUrl()}${path}`, { headers: { authorization: `Bearer ${accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, body: (await res.json()) as Record<string, unknown> };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** Gives an access token; with `refused` a new one, because Microsoft did not accept that one. */
export type GraphToken = (refused?: string) => Promise<string>;

/** A mailbox with more folders than this shows the first ones. */
const MAX_FOLDER_REQUESTS = 60;

/** The folders of the account itself, or of another mailbox it may open. */
export async function microsoftFolders(token: GraphToken, mailbox: string | null): Promise<{ ok: true; folders: MailFolder[] } | { ok: false; status: number }> {
  const root = mailbox === null ? '/v1.0/me/mailFolders' : `/v1.0/users/${encodeURIComponent(mailbox)}/mailFolders`;
  const query = '?$top=100&$select=id,displayName,childFolderCount';
  let accessToken = await token();
  const folders: MailFolder[] = [];
  const waiting: { path: string; parent: string }[] = [{ path: `${root}${query}`, parent: '' }];
  for (let n = 0; waiting.length > 0 && n < MAX_FOLDER_REQUESTS; n++) {
    const { path, parent } = waiting.shift()!;
    let found = await graph(accessToken, path);
    if (!found.ok && found.status === 401) {
      accessToken = await token(accessToken);
      found = await graph(accessToken, path);
    }
    if (!found.ok) return found;
    const { value, '@odata.nextLink': next } = found.body;
    for (const f of (Array.isArray(value) ? value : []) as { id?: unknown; displayName?: unknown; childFolderCount?: unknown }[]) {
      if (typeof f.id !== 'string' || typeof f.displayName !== 'string') continue;
      const name = `${parent}${f.displayName}`;
      folders.push({ id: f.id, name });
      if (typeof f.childFolderCount === 'number' && f.childFolderCount > 0) waiting.push({ path: `${root}/${encodeURIComponent(f.id)}/childFolders${query}`, parent: `${name} / ` });
    }
    // Only further on at Microsoft: the token goes along.
    if (typeof next === 'string' && next.startsWith(`${graphUrl()}/`)) waiting.unshift({ path: next.slice(graphUrl().length), parent });
  }
  return { ok: true, folders };
}

/** A folder with more mails than this that stay in it is not looked through to the end. */
const MAX_LIST_REQUESTS = 40;

/** One folder of the account itself, or of another mailbox it may open. */
export function microsoftMailbox(token: GraphToken, mailbox: string | null, folderId: string, processedId: string): Mailbox {
  const root = mailbox === null ? '/v1.0/me' : `/v1.0/users/${encodeURIComponent(mailbox)}`;

  /** The id of a mail changes when it moves, unless we ask for the other kind. */
  async function ask(path: string, init: { method?: string; body?: string } = {}): Promise<Response> {
    const once = async (accessToken: string) => {
      try {
        return await fetch(`${graphUrl()}${path}`, {
          ...init,
          headers: { authorization: `Bearer ${accessToken}`, prefer: 'IdType="ImmutableId"', ...(init.body ? { 'content-type': 'application/json' } : {}) },
          redirect: 'error',
          signal: AbortSignal.timeout(MAILBOX_TIMEOUT_MS),
        });
      } catch {
        throw new MailboxError('Microsoft is niet bereikbaar. Controleer de internetverbinding van de server.');
      }
    };
    const accessToken = await token();
    const res = await once(accessToken);
    if (res.status !== 401) return res;
    await res.body?.cancel();
    return once(await token(accessToken));
  }
  const refused = (status: number) =>
    status === 429 || status >= 500
      ? new MailboxError('Microsoft is druk of heeft een storing. Daelder probeert het later opnieuw.')
      : status === 401 || status === 403 || status === 404
        ? new MailboxError('Daelder kan de gekozen map niet meer lezen. Een eigenaar kiest de mappen opnieuw bij Instellingen, E-mail.')
        : new MailboxError(`Microsoft gaf de mails niet (foutcode ${status}).`);
  const message = (id: string) => `${root}/messages/${encodeURIComponent(id)}`;

  return {
    async list(known, max) {
      const found: string[] = [];
      let path: string | null = `${root}/mailFolders/${encodeURIComponent(folderId)}/messages?$select=id&$orderby=receivedDateTime%20asc&$top=250`;
      for (let n = 0; path !== null && n < MAX_LIST_REQUESTS && found.length < max; n++) {
        const res: Response = await ask(path);
        if (!res.ok) throw refused(res.status);
        const body = (await res.json().catch(() => null)) as { value?: unknown; '@odata.nextLink'?: unknown } | null;
        for (const m of (Array.isArray(body?.value) ? body.value : []) as { id?: unknown }[]) if (typeof m.id === 'string' && !known.has(m.id)) found.push(m.id);
        const next = body?.['@odata.nextLink'];
        // Only further on at Microsoft: the token goes along.
        path = typeof next === 'string' && next.startsWith(`${graphUrl()}/`) ? next.slice(graphUrl().length) : null;
      }
      return found.slice(0, max);
    },
    async raw(id) {
      const res = await ask(`${message(id)}/$value`);
      if (res.status === 404) throw new MailboxError('Een mail was weg voordat Daelder hem kon lezen.', true);
      if (!res.ok) throw refused(res.status);
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          size += chunk.length;
          if (size > MAX_MAIL_BYTES) return null;
          chunks.push(chunk);
        }
      } catch {
        throw new MailboxError('Een mail kwam niet helemaal binnen. Daelder probeert het later opnieuw.');
      }
      return new Uint8Array(Buffer.concat(chunks));
    },
    async move(id) {
      const res = await ask(`${message(id)}/move`, { method: 'POST', body: JSON.stringify({ destinationId: processedId }) });
      await res.body?.cancel();
      if (!res.ok && res.status !== 404) throw refused(res.status);
    },
    close: () => undefined,
  };
}

export interface GraphMail {
  from: { name: string; address: string };
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  attachments: { filename: string; content: Buffer; contentType: string }[];
}

/**
 * Sends one mail to one address and keeps it with the sent items. Never throws, like `sendInvoiceMail`: `failed` means
 * that the mail certainly did not go out.
 */
export async function sendWithGraph(token: GraphToken, mail: GraphMail, limits: Limits): Promise<SendResult> {
  const address = (a: string, name?: string) => ({ emailAddress: { address: a, ...(name ? { name } : {}) } });
  const body = JSON.stringify({
    message: {
      subject: mail.subject,
      body: { contentType: 'text', content: mail.text },
      from: address(mail.from.address, mail.from.name),
      toRecipients: [address(mail.to)],
      replyTo: [address(mail.replyTo)],
      attachments: mail.attachments.map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.filename, contentType: a.contentType, contentBytes: a.content.toString('base64') })),
    },
  });
  const post = (accessToken: string) =>
    fetch(`${graphUrl()}/v1.0/me/sendMail`, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(limits.totalMs) });
  let accessToken: string;
  try {
    accessToken = await token();
  } catch {
    return { status: 'failed', failure: 'login' };
  }
  try {
    let res = await post(accessToken);
    if (res.status === 401) {
      // Not accepted, so not sent. A token can stop working before its time.
      const next = await token(accessToken).catch(() => null);
      if (next === null) return { status: 'failed', failure: 'login' };
      res = await post(next);
    }
    if (res.ok) return { status: 'sent' };
    // Microsoft, or something in between, may have taken the mail before this went wrong.
    if (res.status >= 500) return { status: 'unknown', failure: 'interrupted' };
    const code = ((await res.json().catch(() => null)) as { error?: { code?: unknown } } | null)?.error?.code;
    return { status: 'failed', failure: graphFailure(res.status, typeof code === 'string' ? code : '') };
  } catch (e) {
    const code = causeOf(e);
    if (/^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT)$/.test(code)) return { status: 'failed', failure: 'connection' };
    if (/CERT|SELF_SIGNED|UNABLE_TO|^ERR_(SSL|TLS)/.test(code)) return { status: 'failed', failure: 'tls' };
    return { status: 'unknown', failure: 'interrupted' };
  }
}

function graphFailure(status: number, code: string): MailFailure {
  if (/SendAsDenied|SendOnBehalf/i.test(code)) return 'sender';
  if (/Recipient/i.test(code)) return 'recipient';
  return status === 401 || status === 403 ? 'login' : 'refused';
}

const causeOf = (e: unknown): string => {
  const cause = (e as { cause?: { code?: unknown } }).cause;
  return typeof cause?.code === 'string' ? cause.code : '';
};
