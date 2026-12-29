import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { formatEnterpriseNumber, isValidEnterpriseNumber, normalizeEnterpriseNumber } from '@/core/belgium/identifiers';
import { PEPPOL_ENVIRONMENTS, type PeppolEnvironment, companyOf } from '@/core/belgium/peppol';
import { administrations, peppolSettings } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type PeppolAccount, type PeppolProvider, type PeppolProviderName, PeppolProviderError, peppolProvider } from '@/lib/peppol';
import { consume } from '@/lib/rate-limit';
import { openSecret, sealSecret } from '@/lib/secret-box';
import { type Ctx, ServiceError } from '../context';
import { countryOf, requireCountry } from '../country';
import { mutate, parseInput, read, requirePermission } from '../run';

/**
 * The Peppol provider of a Belgian administration (docs/beslissingen-belgie.md BE67). As with the AI settings only an
 * owner sees or changes this, only in the app, and the key never leaves this file and the call to the provider.
 */

export interface PeppolSettings {
  provider: PeppolProviderName;
  environment: PeppolEnvironment;
  keyLast4: string;
  /** The key can still be decrypted. */
  keyReadable: boolean;
  participantId: string;
  receive: boolean;
  checkedAt: string | null;
  problem: string | null;
  updatedAt: string;
}

const PROVIDER: PeppolProviderName = 'peppyrus';
const rowOf = async (tx: Tx, ctx: Ctx) => (await tx.select().from(peppolSettings).where(eq(peppolSettings.administrationId, ctx.administrationId)))[0];

export const NO_PEPPOL = 'Er is nog geen Peppol-aanbieder ingesteld. Een eigenaar doet dat bij Instellingen, Peppol.';
const KEY_UNREADABLE = 'De sleutel van je Peppol-aanbieder is niet meer te lezen. Een eigenaar vult hem opnieuw in bij Instellingen, Peppol.';

/** An error of the provider as one for the user. Others pass through. */
export function peppolError(e: unknown): unknown {
  return e instanceof PeppolProviderError ? new ServiceError('validation', e.message) : e;
}

/** For a screen or a click; the hourly round does not count. */
export function limitPeppol(ctx: Ctx): void {
  if (ctx.source !== 'system' && consume('peppol', ctx.administrationId)) throw new ServiceError('rate_limited', 'Er zijn te veel verzoeken naar je Peppol-aanbieder gegaan. Probeer het later opnieuw.');
}

export async function getPeppolSettings(ctx: Ctx): Promise<PeppolSettings | null> {
  await requirePermission(ctx, 'peppol_settings.save');
  const row = await read(ctx, (tx) => rowOf(tx, ctx));
  if (!row) return null;
  return {
    provider: row.provider,
    environment: row.environment,
    keyLast4: row.apiKeyLast4,
    keyReadable: openSecret(row.apiKeyEncrypted, ctx.administrationId) !== null,
    participantId: row.participantId,
    receive: row.receive,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    problem: row.problem,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** What every role may know: whether there is a provider, and what it does. Null in a Dutch administration too. */
export function peppolStatus(ctx: Ctx): Promise<{ environment: PeppolEnvironment; receive: boolean } | null> {
  return read(ctx, async (tx) => {
    if ((await countryOf(tx, ctx.administrationId)) !== 'BE') return null;
    const row = await rowOf(tx, ctx);
    return row ? { environment: row.environment, receive: row.receive } : null;
  });
}

export interface Connection {
  api: PeppolProvider;
  provider: PeppolProviderName;
  environment: PeppolEnvironment;
  participantId: string;
  receive: boolean;
}

/** For sending and receiving, by whoever may do that. Can use the key, so never give this to a screen or a tool. */
export async function peppolConnection(ctx: Ctx): Promise<Connection> {
  const row = await read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', 'Peppol');
    return rowOf(tx, ctx);
  });
  if (!row) throw new ServiceError('validation', NO_PEPPOL);
  const apiKey = openSecret(row.apiKeyEncrypted, ctx.administrationId);
  if (!apiKey) throw new ServiceError('validation', KEY_UNREADABLE);
  return { api: peppolProvider(row.provider, { environment: row.environment, apiKey }), provider: row.provider, environment: row.environment, participantId: row.participantId, receive: row.receive };
}

export const peppolSettingsInput = z
  .object({
    environment: z.enum(PEPPOL_ENVIRONMENTS),
    /** Empty: the key that is saved for this environment. */
    apiKey: z.string().max(1000).optional(),
    receive: z.boolean(),
  })
  .strict();

/** The key belongs to this company, and the provider lets it send and receive. */
function checkAccount(account: PeppolAccount, own: string, environment: PeppolEnvironment, receive: boolean): string {
  if (!account.participantId) throw new ServiceError('validation', 'Je onderneming heeft bij Peppyrus nog geen Peppol-adres. Rond daar eerst je registratie af.');
  // The test environment works with an invented company.
  if (environment === 'test') return account.participantId;
  const numbers = [companyOf(account.participantId), account.vatNumber ? normalizeEnterpriseNumber(account.vatNumber) : null].filter((n) => n !== null);
  if (numbers.length === 0 || numbers.some((n) => n !== own)) {
    throw new ServiceError('validation', `Deze sleutel hoort bij ${account.companyName ?? 'een andere onderneming'} (${account.participantId}) en niet bij de onderneming van deze administratie, met nummer ${formatEnterpriseNumber(own)}.`);
  }
  if (!account.canSend) throw new ServiceError('validation', 'Je kan bij Peppyrus nog niet versturen. Rond daar eerst je registratie af.');
  if (receive && !account.canReceive) throw new ServiceError('validation', 'Bij Peppyrus staat ontvangen nog niet aan. Zet het daar eerst aan. Dat kan pas als je afgemeld bent bij je vorige aanbieder.');
  return account.participantId;
}

/** Saves only what works: the provider accepts the key and knows this company. */
export async function savePeppolSettings(ctx: Ctx, input: z.input<typeof peppolSettingsInput>): Promise<void> {
  const data = parseInput(peppolSettingsInput, input);
  const typed = data.apiKey?.trim() || null;
  // What does not fit in a header would come back in the error of the request.
  if (typed && !/^[\x21-\x7e]{8,500}$/.test(typed)) throw new ServiceError('validation', 'Dit is geen geldige API-sleutel. Kopieer de hele sleutel, zonder spaties.');
  await requirePermission(ctx, 'peppol_settings.save');
  const { old, own } = await read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', 'Peppol');
    const [a] = await tx.select({ enterpriseNumber: administrations.enterpriseNumber }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    return { old: await rowOf(tx, ctx), own: a?.enterpriseNumber ?? '' };
  });
  if (!isValidEnterpriseNumber(own)) throw new ServiceError('validation', 'Vul bij Instellingen eerst het ondernemingsnummer van je onderneming in.');
  const apiKey = typed ?? (old?.environment === data.environment ? openSecret(old.apiKeyEncrypted, ctx.administrationId) : null);
  if (!apiKey) throw new ServiceError('validation', 'Vul de API-sleutel van Peppyrus voor deze omgeving in.');
  limitPeppol(ctx);
  const account = await peppolProvider(PROVIDER, { environment: data.environment, apiKey }).account().catch((e: unknown) => {
    throw peppolError(e);
  });
  const participantId = checkAccount(account, own, data.environment, data.receive);
  await mutate(ctx, { action: 'peppol_settings.save', entityType: 'peppol_settings', input: { environment: data.environment, receive: data.receive } }, async (tx) => {
    const values = {
      provider: PROVIDER,
      environment: data.environment,
      apiKeyEncrypted: sealSecret(apiKey, ctx.administrationId),
      apiKeyLast4: apiKey.slice(-4),
      participantId,
      receive: data.receive,
      problem: null,
      updatedByUserId: ctx.userId,
      updatedAt: new Date(),
    };
    const [row] = await tx.insert(peppolSettings).values({ administrationId: ctx.administrationId, ...values }).onConflictDoUpdate({ target: peppolSettings.administrationId, set: values }).returning({ id: peppolSettings.id });
    return { result: null, entityId: row!.id, summary: { provider: PROVIDER, environment: data.environment, receive: data.receive, newKey: typed !== null } };
  });
}

/** Forgets the provider and the key. What was sent and received stays. */
export async function removePeppolSettings(ctx: Ctx): Promise<void> {
  await mutate(ctx, { action: 'peppol_settings.remove', entityType: 'peppol_settings', input: {} }, async (tx) => {
    const [row] = await tx.delete(peppolSettings).where(eq(peppolSettings.administrationId, ctx.administrationId)).returning({ id: peppolSettings.id });
    return { result: null, entityId: row?.id ?? null };
  });
}

/** Remembers when the inbox was looked at and what went wrong, for the settings page. */
export async function noteInboxCheck(ctx: Ctx, problem: string | null): Promise<void> {
  await read(ctx, (tx) => tx.update(peppolSettings).set({ checkedAt: new Date(), problem }).where(eq(peppolSettings.administrationId, ctx.administrationId)));
}
