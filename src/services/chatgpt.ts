import { timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { inTurn } from '@/db/turns';
import { aiSettings } from '@/db/schema/public';
import { type ChatGptModel, DEFAULT_OPENAI_MODEL } from '@/lib/ai-models';
import { type Attempt, SessionEndedError, SignInError, type Tokens, authorizeUrl, callbackUrl, exchangeCode, listModels, newAttempt, refreshTokens, revokeTokens } from '@/lib/chatgpt';
import { ExtractionError } from '@/lib/extraction';
import { consume } from '@/lib/rate-limit';
import { openSecret, sealSecret } from '@/lib/secret-box';
import { type Ctx, ServiceError } from './context';
import { mutate, read, requirePermission } from './run';

/**
 * The connection with a ChatGPT plan instead of an API key (docs/beslissingen-belgie.md BE54). The tokens stay in this file,
 * in lib/chatgpt.ts and in the call that reads a document; like the key they are in no result, audit log or error. There is no
 * MCP tool for this (SPEC.md).
 */

export interface ChatGptSession {
  clientId: string;
  /** Who signed in; signing in again must be the same account. */
  subject: string;
  email: string | null;
  idToken: string;
  /** Null when OpenAI does not accept them any more: the owner signs in again. */
  tokens: Tokens | null;
  models: ChatGptModel[];
}

const ENDED = 'De aanmelding bij ChatGPT is verlopen of ingetrokken. Een eigenaar meldt zich opnieuw aan bij Instellingen, AI-instellingen.';

const box = (ctx: Ctx) => `${ctx.administrationId}:chatgpt`;
export const sealSession = (ctx: Ctx, session: ChatGptSession) => sealSecret(JSON.stringify(session), box(ctx));

export function openSession(ctx: Ctx, sealed: string): ChatGptSession | null {
  const text = openSecret(sealed, box(ctx));
  return text === null ? null : (JSON.parse(text) as ChatGptSession);
}

/** Everything that uses or replaces the tokens waits for the other, because a refresh token works only once. */
export const inSessionTurn = <T>(ctx: Ctx, fn: () => Promise<T>) => inTurn(`chatgpt:${ctx.administrationId}`, 1, fn);

async function storedSession(ctx: Ctx): Promise<ChatGptSession | null> {
  const [row] = await read(ctx, (tx) => tx.select({ sealed: aiSettings.chatGptSessionEncrypted }).from(aiSettings).where(eq(aiSettings.administrationId, ctx.administrationId)));
  return row?.sealed ? openSession(ctx, row.sealed) : null;
}

/** Not a change of the settings but a part of using them, so whoever uploads a document may cause it, and it is not logged. */
const keep = (ctx: Ctx, session: ChatGptSession) =>
  read(ctx, (tx) => tx.update(aiSettings).set({ chatGptSessionEncrypted: sealSession(ctx, session) }).where(eq(aiSettings.administrationId, ctx.administrationId)));

/** The session with an access token that still works for a while. `refused` is one that OpenAI did not accept. */
async function freshSession(ctx: Ctx, refused?: string): Promise<ChatGptSession & { tokens: Tokens }> {
  const session = await storedSession(ctx);
  if (!session) throw new ExtractionError('De bewaarde aanmelding bij ChatGPT is er niet meer of is niet te lezen. Een eigenaar meldt zich opnieuw aan bij Instellingen, AI-instellingen.');
  const { tokens } = session;
  if (!tokens) throw new ExtractionError(ENDED);
  if (tokens.expiresAt - 60_000 > Date.now() && tokens.accessToken !== refused) return { ...session, tokens };
  try {
    const { idToken, ...next } = await refreshTokens(session.clientId, tokens.refreshToken);
    const renewed = { ...session, idToken: idToken ?? session.idToken, tokens: next };
    await keep(ctx, renewed);
    return renewed;
  } catch (e) {
    if (e instanceof SessionEndedError) {
      await keep(ctx, { ...session, tokens: null });
      throw new ExtractionError(ENDED);
    }
    console.error('Refreshing the ChatGPT session failed:', e instanceof Error ? e.message : 'unknown');
    throw new ExtractionError('De aanmelding bij ChatGPT kon niet worden vernieuwd. Probeer het later opnieuw.');
  }
}

/** For reading a document, by whoever may do that. */
export const chatGptToken = (ctx: Ctx, refused?: string): Promise<string> => inSessionTurn(ctx, async () => (await freshSession(ctx, refused)).tokens.accessToken);

/** Asks for the models of the account again. Null when it works and the model is there, otherwise what is wrong. */
export function checkChatGpt(ctx: Ctx, model: string): Promise<string | null> {
  return inSessionTurn(ctx, async () => {
    let session: ChatGptSession & { tokens: Tokens };
    try {
      session = await freshSession(ctx);
      let found = await listModels(session.tokens.accessToken);
      if (!found.ok && found.status === 401) {
        session = await freshSession(ctx, session.tokens.accessToken);
        found = await listModels(session.tokens.accessToken);
      }
      if (!found.ok) return found.status === 0 ? 'OpenAI is niet bereikbaar. Controleer de internetverbinding van de server.' : `De controle bij OpenAI is mislukt (foutcode ${found.status}). Probeer het later opnieuw.`;
      await keep(ctx, { ...session, models: found.models });
      return found.models.some((m) => m.slug === model) ? null : `Je ChatGPT-account kent het model ${model} niet. Kies een ander model.`;
    } catch (e) {
      if (e instanceof ExtractionError) return e.message;
      throw e;
    }
  });
}

/** What the browser keeps while the owner is at OpenAI, sealed for this owner and this administration. */
interface Ticket extends Attempt {
  expiresAt: number;
  redirectUri: string;
  known: { clientId: string; subject: string } | null;
}
export const TICKET_SECONDS = 10 * 60;
const ticketBox = (ctx: Ctx) => `${ctx.administrationId}:chatgpt-sign-in:${ctx.userId}`;

const g = globalThis as unknown as { __daelderUsedSignIns?: Map<string, number> };
/** Whether this attempt comes back for the first time. */
function firstUse(ticket: Ticket): boolean {
  const used = (g.__daelderUsedSignIns ??= new Map());
  for (const [state, until] of used) if (until < Date.now()) used.delete(state);
  if (used.has(ticket.state)) return false;
  used.set(ticket.state, ticket.expiresAt);
  return true;
}

export async function startChatGptSignIn(ctx: Ctx): Promise<{ url: string; ticket: string }> {
  await requirePermission(ctx, 'ai_settings.save');
  const redirectUri = callbackUrl();
  if (!redirectUri) throw new ServiceError('validation', 'Aanmelden met ChatGPT kan alleen als Daelder op deze computer draait, op http://localhost. Gebruik hier een API-sleutel.');
  if (consume('aiConnection', ctx.administrationId)) throw new ServiceError('rate_limited', 'Je hebt dit te vaak achter elkaar geprobeerd. Probeer het later opnieuw.');
  const session = await storedSession(ctx);
  const ticket: Ticket = { ...newAttempt(), redirectUri, expiresAt: Date.now() + TICKET_SECONDS * 1000, known: session && { clientId: session.clientId, subject: session.subject } };
  return { url: authorizeUrl(ticket, redirectUri, session), ticket: sealSecret(JSON.stringify(ticket), ticketBox(ctx)) };
}

export interface SignInAnswer {
  code?: string | null;
  state?: string | null;
  clientId?: string | null;
  scope?: string | null;
  error?: string | null;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The owner is back from OpenAI. Throws SignInError when nothing was connected; then nothing changed. */
export async function finishChatGptSignIn(ctx: Ctx, sealed: string | undefined, answer: SignInAnswer): Promise<void> {
  await requirePermission(ctx, 'ai_settings.save');
  const text = sealed ? openSecret(sealed, ticketBox(ctx)) : null;
  const ticket = text === null ? null : (JSON.parse(text) as Ticket);
  if (!ticket || ticket.expiresAt < Date.now() || !answer.state || !/^[\w-]+$/.test(answer.state) || !same(answer.state, ticket.state) || !firstUse(ticket)) throw new SignInError('expired');
  if (answer.error) throw new SignInError(answer.error === 'access_denied' ? 'declined' : 'failed');
  const { known } = ticket;
  const clientId = known?.clientId ?? answer.clientId;
  if (!answer.code || !clientId || (answer.clientId && answer.clientId !== clientId)) throw new SignInError('failed');

  const { accessToken, refreshToken, expiresAt, idToken, subject, email, mayUsePlan } = await exchangeCode({ code: answer.code, clientId, redirectUri: ticket.redirectUri, attempt: ticket, callbackScope: answer.scope ?? null });
  if ((known && known.subject !== subject) || !mayUsePlan) {
    await revokeTokens(clientId, refreshToken);
    throw new SignInError(mayUsePlan ? 'other_account' : 'no_plan');
  }
  // Without the list the connection works too; "Verbinding testen" asks for it again.
  const found = await listModels(accessToken);
  const models = found.ok ? found.models : [];
  const session: ChatGptSession = { clientId, subject, email, idToken, tokens: { accessToken, refreshToken, expiresAt }, models };
  await inSessionTurn(ctx, () =>
    mutate(ctx, { action: 'ai_settings.save', entityType: 'ai_settings', input: { provider: 'openai', connection: 'chatgpt' } }, async (tx) => {
      const [old] = await tx.select({ provider: aiSettings.provider, model: aiSettings.model }).from(aiSettings).where(eq(aiSettings.administrationId, ctx.administrationId));
      const has = (slug: string | null | undefined) => !!slug && models.some((m) => m.slug === slug);
      const chosen = old?.provider === 'openai' ? old.model : null;
      // Empty is the default of the app, which a plan does not always have.
      const model = has(chosen) ? chosen : has(DEFAULT_OPENAI_MODEL) ? null : (models[0]?.slug ?? chosen);
      const values = { provider: 'openai' as const, model, apiKeyEncrypted: null, apiKeyLast4: null, chatGptSessionEncrypted: sealSession(ctx, session), updatedByUserId: ctx.userId, updatedAt: new Date() };
      const [row] = await tx.insert(aiSettings).values({ administrationId: ctx.administrationId, ...values }).onConflictDoUpdate({ target: aiSettings.administrationId, set: values }).returning({ id: aiSettings.id });
      return { result: null, entityId: row!.id, summary: { provider: 'openai', model, connection: 'chatgpt' } };
    }),
  );
}

/** Ends a session that was removed here. False when OpenAI did not confirm it. */
export const endSession = async (session: ChatGptSession | null): Promise<boolean> => !session?.tokens || revokeTokens(session.clientId, session.tokens.refreshToken);
