import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { aiSettings } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { AI_PROVIDERS, type ChatGptModel, DEFAULT_OPENAI_MODEL } from '@/lib/ai-models';
import { type ServerAi, type SavedAi, checkAiConnection, serverAi } from '@/lib/extraction';
import { consume } from '@/lib/rate-limit';
import { openSecret, sealSecret } from '@/lib/secret-box';
import { type ChatGptSession, chatGptToken, checkChatGpt, endSession, inSessionTurn, openSession } from './chatgpt';
import { type Ctx, ServiceError } from './context';
import { mutate, parseInput, read, requirePermission } from './run';

/**
 * Which AI reads the purchase documents of an administration (docs/beslissingen-belgie.md BE52). Without a choice here
 * the settings of the server count. Only an owner sees or changes this, and only in the app: a key does not belong in a
 * conversation with an assistant, so there is no MCP tool (SPEC.md). The key itself never leaves this file and the call to the
 * provider: not in a result, the audit log or an error. Instead of a key an owner can sign in with ChatGPT (chatgpt.ts, BE54).
 */

export interface AiSettings {
  /** What the owner chose here; null: the settings of the server count. */
  saved: {
    provider: SavedAi['provider'];
    model: string | null;
    keyLast4: string | null;
    /** The key or the ChatGPT session can still be decrypted. */
    keyReadable: boolean;
    /** Only when the owner signed in with ChatGPT. Not active: OpenAI does not accept the session any more. */
    chatGpt?: { email: string | null; active: boolean; models: ChatGptModel[] };
  } | null;
  server: ServerAi;
  /** A ChatGPT session was forgotten here, but OpenAI did not confirm that it ended. */
  stillAtOpenAi?: boolean;
}

const rowOf = async (tx: Tx, ctx: Ctx) => (await tx.select().from(aiSettings).where(eq(aiSettings.administrationId, ctx.administrationId)))[0];
const keyOf = (ctx: Ctx, row: { apiKeyEncrypted: string | null } | undefined) => (row?.apiKeyEncrypted ? openSecret(row.apiKeyEncrypted, ctx.administrationId) : null);
const sessionOf = (ctx: Ctx, row: { chatGptSessionEncrypted: string | null } | undefined): ChatGptSession | null => (row?.chatGptSessionEncrypted ? openSession(ctx, row.chatGptSessionEncrypted) : null);

export async function getAiSettings(ctx: Ctx): Promise<AiSettings> {
  await requirePermission(ctx, 'ai_settings.save');
  const row = await read(ctx, (tx) => rowOf(tx, ctx));
  if (!row) return { saved: null, server: serverAi() };
  const session = sessionOf(ctx, row);
  return {
    saved: {
      provider: row.provider,
      model: row.model,
      keyLast4: row.apiKeyLast4,
      keyReadable: row.provider === 'local' || session !== null || keyOf(ctx, row) !== null,
      ...(row.chatGptSessionEncrypted ? { chatGpt: { email: session?.email ?? null, active: !!session?.tokens, models: session?.models ?? [] } } : {}),
    },
    server: serverAi(),
  };
}

/** For reading a document, by whoever may do that. Holds the key, so never give this to a screen or a tool. */
export async function savedAi(ctx: Ctx): Promise<SavedAi | null> {
  const row = await read(ctx, (tx) => rowOf(tx, ctx));
  if (!row) return null;
  return { provider: row.provider, model: row.model, apiKey: keyOf(ctx, row), ...(row.chatGptSessionEncrypted ? { chatGpt: (refused?: string) => chatGptToken(ctx, refused) } : {}) };
}

export const aiSettingsInput = z
  .object({
    provider: z.enum(AI_PROVIDERS),
    /** Empty: the default of the app. */
    model: z.string().max(200).optional(),
    /** Empty: the key that is saved for this provider. */
    apiKey: z.string().max(1000).optional(),
  })
  .strict();
type Input = z.input<typeof aiSettingsInput>;

const NEEDS_KEY = 'Vul de API-sleutel van deze aanbieder in. Een sleutel van de server of van een andere aanbieder wordt niet overgenomen.';

function parse(input: Input): { provider: SavedAi['provider']; model: string | null; apiKey: string | null } {
  const data = parseInput(aiSettingsInput, input);
  if (data.provider === 'local') return { provider: 'local', model: null, apiKey: null };
  const model = data.model?.trim() || null;
  if (model && !/^[A-Za-z0-9][\w.:-]{0,99}$/.test(model)) throw new ServiceError('validation', 'De naam van het model bestaat uit letters, cijfers, punten en streepjes, zonder spaties.');
  const apiKey = data.apiKey?.trim() || null;
  // What does not fit in a header would come back in the error of the request.
  if (apiKey && !/^[\x21-\x7e]{20,500}$/.test(apiKey)) throw new ServiceError('validation', 'Dit is geen geldige API-sleutel. Kopieer de hele sleutel, zonder spaties.');
  return { provider: data.provider, model, apiKey };
}

export async function saveAiSettings(ctx: Ctx, input: Input): Promise<AiSettings> {
  const { provider, model, apiKey } = parse(input);
  const save = () => mutate<ChatGptSession | null>(ctx, { action: 'ai_settings.save', entityType: 'ai_settings', input: { provider, model } }, async (tx) => {
    const old = await rowOf(tx, ctx);
    // Without a new key the sign-in stays, also one that has to be renewed.
    const session = provider === 'openai' && !apiKey ? (old?.chatGptSessionEncrypted ?? null) : null;
    let key: { apiKeyEncrypted: string | null; apiKeyLast4: string | null } = { apiKeyEncrypted: null, apiKeyLast4: null };
    if (apiKey) key = { apiKeyEncrypted: sealSecret(apiKey, ctx.administrationId), apiKeyLast4: apiKey.slice(-4) };
    else if (provider !== 'local' && !session) {
      if (old?.provider !== provider || keyOf(ctx, old) === null) throw new ServiceError('validation', NEEDS_KEY);
      key = { apiKeyEncrypted: old.apiKeyEncrypted, apiKeyLast4: old.apiKeyLast4 };
    }
    const values = { provider, model, ...key, chatGptSessionEncrypted: session, updatedByUserId: ctx.userId, updatedAt: new Date() };
    const [row] = await tx.insert(aiSettings).values({ administrationId: ctx.administrationId, ...values }).onConflictDoUpdate({ target: aiSettings.administrationId, set: values }).returning({ id: aiSettings.id });
    return { result: session ? null : sessionOf(ctx, old), entityId: row!.id, summary: { provider, model, newKey: apiKey !== null } };
  });
  return afterEnding(ctx, await inSessionTurn(ctx, save));
}

/** Forgets the choice and the key: from now on the settings of the server count again. */
export async function removeAiSettings(ctx: Ctx): Promise<AiSettings> {
  const remove = () => mutate<ChatGptSession | null>(ctx, { action: 'ai_settings.remove', entityType: 'ai_settings', input: {} }, async (tx) => {
    const [row] = await tx.delete(aiSettings).where(eq(aiSettings.administrationId, ctx.administrationId)).returning();
    return { result: sessionOf(ctx, row), entityId: row?.id ?? null };
  });
  return afterEnding(ctx, await inSessionTurn(ctx, remove));
}

/** The settings now, after also ending at OpenAI what was forgotten here. */
async function afterEnding(ctx: Ctx, session: ChatGptSession | null): Promise<AiSettings> {
  const ended = await endSession(session);
  return { ...(await getAiSettings(ctx)), ...(ended ? {} : { stillAtOpenAi: true }) };
}

/** Asks the provider about the model with this key, before or after saving. Sends no document and costs nothing. */
export async function testAiSettings(ctx: Ctx, input: Input): Promise<AiSettings> {
  const { provider, model, apiKey } = parse(input);
  await requirePermission(ctx, 'ai_settings.save');
  if (provider === 'local') throw new ServiceError('validation', 'Lezen op deze computer heeft geen verbinding nodig.');
  const row = await read(ctx, (tx) => rowOf(tx, ctx));
  const limit = () => {
    if (consume('aiConnection', ctx.administrationId)) throw new ServiceError('rate_limited', 'Je hebt de verbinding te vaak achter elkaar getest. Probeer het later opnieuw.');
  };
  if (!apiKey && provider === 'openai' && row?.chatGptSessionEncrypted) {
    limit();
    const problem = await checkChatGpt(ctx, model ?? DEFAULT_OPENAI_MODEL);
    if (problem) throw new ServiceError('validation', problem);
    return getAiSettings(ctx);
  }
  const key = apiKey ?? (row?.provider === provider ? keyOf(ctx, row) : null);
  if (!key) throw new ServiceError('validation', NEEDS_KEY);
  limit();
  const problem = await checkAiConnection({ provider, model, apiKey: key });
  if (problem) throw new ServiceError('validation', problem);
  return getAiSettings(ctx);
}
