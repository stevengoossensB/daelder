import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { type z } from 'zod';
import { REVIEW_PROMPT_VERSION, reviewAnswerSchema } from '@/core/belgium/document-review';
import { type BookkeepingCountry } from '@/core/countries';
import { BELGIAN_EXTRACTION_PROMPT_VERSION, type BelgianExtractionAnswer, EXTRACTION_PROMPT_VERSION, type ExtractionAnswer, belgianExtractionAnswerSchema, extractionAnswerSchema } from '@/core/purchase';
import { type AiProvider, DEFAULT_EXTRACTION_MODEL, DEFAULT_OPENAI_MODEL } from './ai-models';

/**
 * Reading a receipt or purchase invoice with the Claude API (PLAN.md 3, phase 4), or for now with
 * OpenAI when only an OpenAI key is set (EXTRACTION_PROVIDER chooses explicitly). The answer is
 * constrained to the strict Zod schema; the service validates it again in src/core before it
 * becomes a proposal. Nothing here books anything.
 */

export interface ExtractorInput {
  bytes: Uint8Array;
  /** application/pdf, image/jpeg, image/png or image/webp (HEIC is converted first). */
  mimeType: string;
}

export interface ExtractorOutput {
  /** The parsed JSON answer, not yet validated. */
  raw: unknown;
  /** The model that answered: a fallback or a dated version can differ from the model that was asked. */
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface Extractor {
  readonly model: string;
  readonly promptVersion: string;
  /** `capped`: one request, one model, and no more output than `mostTokens` said, so the cost has a ceiling (BE83). */
  extract(input: ExtractorInput, options?: { capped?: boolean }): Promise<ExtractorOutput>;
  /** The most that a capped request can use. Asks the provider to count, which costs nothing. Absent when there is no price per token. */
  mostTokens?(input: ExtractorInput): Promise<{ input: number; output: number }>;
}

export class ExtractionError extends Error {}

/** The most output of one reading, thinking included. */
const MAX_OUTPUT_TOKENS = 16_000;
/** The provider calls its own count an estimate; this leaves room for what it is off. */
const withMargin = (counted: number) => Math.ceil(counted * 1.1) + 500;

/** What an owner chose for this administration (services/ai-settings.ts). It replaces the settings of the server as a whole. */
export interface SavedAi {
  provider: AiProvider;
  /** Null: the default of the app. */
  model: string | null;
  /** Null when there is none, or when it cannot be decrypted any more. */
  apiKey: string | null;
  /** Signed in with ChatGPT instead of a key (BE54): gives a token that works now. `refused` is one that OpenAI did not accept. */
  chatGpt?: (refused?: string) => Promise<string>;
}

export { DEFAULT_EXTRACTION_MODEL, DEFAULT_OPENAI_MODEL };

/** Models that accept the server-side refusal fallback with `fallbacks: "default"`. */
const SERVER_FALLBACK_MODELS = new Set(['claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5', 'claude-fable-5-1', 'claude-fable-5-2']);

const systemPrompt = (buyer: string) => `Je leest inkoopstukken uit voor de boekhouding van ${buyer} (de koper).
Je krijgt één bon of factuur, als pdf of foto. Geef alleen wat er op het stuk staat; vul null in als een gegeven ontbreekt of onleesbaar is, en verzin niets.

- Leverancier is de verkoper, nooit de koper. Btw-id en IBAN zonder spaties.
- Bedragen als decimale tekst met een punt en twee decimalen ("1249.95"), zonder valutateken of duizendtallen.
- total_amount is het totaal inclusief btw vóór verrekening van een vooruitbetaling of tegoed; amount_due alleen als het te betalen bedrag daarvan afwijkt.
- vat_lines: een regel per btw-tarief, met grondslag en btw-bedrag zoals op het stuk. Staat er alleen een totaal inclusief btw en een percentage, bereken dan de grondslag als totaal min btw.
- vat_treatment: "charged" bij Nederlandse btw; "reverse_charge" als er btw verlegd, reverse charge of Steuerschuldnerschaft des Leistungsempfängers staat; "intra_community" bij een intracommunautaire levering met 0% en btw-id's van beide partijen; "foreign_vat" als er btw van een ander land is berekend; "none" als er geen btw op het stuk staat.
- customer_details_on_document is true als naam en adres van de koper op het stuk staan.
- Datums als jjjj-mm-dd. Een creditfactuur is document_type "credit_note" met positieve bedragen.`;

const belgianSystemPrompt = (buyer: string) => `Je leest inkoopstukken uit voor de boekhouding van ${buyer} (de koper).
Je krijgt één bon of factuur, als pdf of foto. Geef alleen wat er op het stuk staat; vul null in als een gegeven ontbreekt of onleesbaar is, en verzin niets.

- Leverancier is de verkoper, nooit de koper. Btw-nummer en IBAN zonder spaties.
- Bedragen als decimale tekst met een punt en twee decimalen ("1249.95"), zonder valutateken of duizendtallen.
- total_amount is het totaal inclusief btw vóór verrekening van een vooruitbetaling of tegoed; amount_due alleen als het te betalen bedrag daarvan afwijkt.
- vat_lines: een regel per btw-tarief, met grondslag en btw-bedrag zoals op het stuk. Staat er alleen een totaal inclusief btw en een percentage, bereken dan de grondslag als totaal min btw.
- vat_treatment: "charged" bij Belgische btw; "reverse_charge" als er btw verlegd, medecontractant, autoliquidation, reverse charge of Steuerschuldnerschaft des Leistungsempfängers staat; "intra_community" bij een intracommunautaire levering met 0% en btw-nummers van beide partijen; "foreign_vat" als er btw van een ander land is berekend; "none" als er geen btw op het stuk staat.
- customer_details_on_document is true als naam en adres van de koper op het stuk staan.
- Datums als jjjj-mm-dd. Een creditnota is document_type "credit_note" met positieve bedragen.`;

/** Instructions and schema per country of the administration. */
const VARIANTS = {
  NL: { promptVersion: EXTRACTION_PROMPT_VERSION, system: systemPrompt, schema: extractionAnswerSchema },
  BE: { promptVersion: BELGIAN_EXTRACTION_PROMPT_VERSION, system: belgianSystemPrompt, schema: belgianExtractionAnswerSchema },
  /** A second reading of a booked document also says to whom it is addressed (BE43). */
  BE_REVIEW: { promptVersion: REVIEW_PROMPT_VERSION, system: (buyer: string) => `${belgianSystemPrompt(buyer)}\n- buyer is de geadresseerde zoals het stuk die noemt, ook als dat iemand anders is dan de koper hierboven.`, schema: reviewAnswerSchema },
};

type Variant = keyof typeof VARIANTS;

/** With a key of the page AI-instellingen nothing of the server's own account goes along. */
const claudeClient = (apiKey?: string, options: { timeout?: number; maxRetries?: number } = {}) => new Anthropic({ ...options, ...(apiKey === undefined ? {} : { apiKey, authToken: null }) });
const openAiClient = (apiKey?: string, options: { timeout?: number; maxRetries?: number } = {}) => new OpenAI({ ...options, ...(apiKey === undefined ? {} : { apiKey, adminAPIKey: null, organization: null, project: null }) });

function claudeExtractor(model: string, buyer: string, country: Variant, apiKey?: string): Extractor {
  const variant = VARIANTS[country];
  const request = (input: ExtractorInput) => {
    const data = Buffer.from(input.bytes).toString('base64');
    const source: Anthropic.Beta.BetaContentBlockParam =
      input.mimeType === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
        : { type: 'image', source: { type: 'base64', media_type: input.mimeType as 'image/jpeg' | 'image/png' | 'image/webp', data } };
    return {
      model,
      system: variant.system(buyer),
      output_config: { effort: 'high' as const, format: betaZodOutputFormat<z.ZodType>(variant.schema) },
      messages: [{ role: 'user' as const, content: [source, { type: 'text' as const, text: 'Lees dit inkoopstuk uit volgens het schema.' }] }],
    };
  };
  return {
    model,
    promptVersion: variant.promptVersion,
    async mostTokens(input) {
      const { input_tokens } = await claudeClient(apiKey).beta.messages.countTokens(request(input));
      return { input: withMargin(input_tokens), output: MAX_OUTPUT_TOKENS };
    },
    async extract(input, options) {
      const client = claudeClient(apiKey, options?.capped ? { maxRetries: 0 } : {});
      // A fallback is a second model that is paid as well.
      const withFallback = !options?.capped && SERVER_FALLBACK_MODELS.has(model);
      const response = await client.beta.messages.create({
        ...request(input),
        max_tokens: MAX_OUTPUT_TOKENS,
        ...(withFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      });
      if (response.stop_reason === 'refusal') throw new ExtractionError('Het model weigerde dit stuk uit te lezen.');
      if (response.stop_reason === 'max_tokens') throw new ExtractionError('Het antwoord van het model was afgebroken.');
      const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new ExtractionError('Het antwoord van het model is geen JSON.');
      }
      return { raw, model: response.model, inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };
    },
  };
}

/** The document, the schema and the instructions for the OpenAI Responses API with structured outputs. */
function openAiRequest(model: string, buyer: string, variant: (typeof VARIANTS)[Variant], input: ExtractorInput) {
  const data = Buffer.from(input.bytes).toString('base64');
  const file: OpenAI.Responses.ResponseInputContent =
    input.mimeType === 'application/pdf'
      ? { type: 'input_file', filename: 'stuk.pdf', file_data: `data:application/pdf;base64,${data}` }
      : { type: 'input_image', image_url: `data:${input.mimeType};base64,${data}`, detail: 'high' };
  return {
    model,
    instructions: variant.system(buyer),
    input: [{ role: 'user' as const, content: [file, { type: 'input_text' as const, text: 'Lees dit inkoopstuk uit volgens het schema.' }] }],
    text: { format: zodTextFormat<z.ZodType>(variant.schema, 'inkoopstuk') },
  };
}

function parseAnswer(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ExtractionError('Het antwoord van het model is geen JSON.');
  }
}

function openAiExtractor(model: string, buyer: string, country: Variant, apiKey?: string): Extractor {
  const variant = VARIANTS[country];
  return {
    model,
    promptVersion: variant.promptVersion,
    async mostTokens(input) {
      const { input_tokens } = await openAiClient(apiKey).responses.inputTokens.count(openAiRequest(model, buyer, variant, input));
      return { input: withMargin(input_tokens), output: MAX_OUTPUT_TOKENS };
    },
    async extract(input, options) {
      // Here and not earlier: without a key the constructor throws, and that must not stop the upload.
      const client = openAiClient(apiKey, options?.capped ? { maxRetries: 0 } : {});
      const response = await client.responses.create({ ...openAiRequest(model, buyer, variant, input), ...(options?.capped ? { max_output_tokens: MAX_OUTPUT_TOKENS } : {}) });
      if (response.status === 'failed') throw new ExtractionError(`Het uitlezen is mislukt bij OpenAI: ${response.error?.message ?? 'reden onbekend'}`);
      if (response.status === 'incomplete') throw new ExtractionError(`Het antwoord van het model was afgebroken (${response.incomplete_details?.reason ?? 'onbekend'}).`);
      const refusal = response.output.flatMap((o) => (o.type === 'message' ? o.content : [])).find((c) => c.type === 'refusal');
      if (refusal) throw new ExtractionError('Het model weigerde dit stuk uit te lezen.');
      return { raw: parseAnswer(response.output_text), model: response.model, inputTokens: response.usage?.input_tokens ?? null, outputTokens: response.usage?.output_tokens ?? null };
    },
  };
}

/** What to tell somebody when a request with a ChatGPT plan is refused. Never the message of OpenAI itself. */
function planProblem(code: string | null | undefined, status?: number): string {
  if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429) return 'De limiet van je ChatGPT-abonnement voor Daelder is bereikt. Kijk in ChatGPT bij Instellingen, Gebruik. Vul dit stuk zelf aan, of verwijder het concept en upload het later opnieuw.';
  if (code === 'subscription_sharing_user_not_eligible') return 'Dit ChatGPT-account mag zijn abonnement niet in andere apps gebruiken. Dat kan met Plus en Pro. Gebruik anders een API-sleutel.';
  if (code === 'subscription_sharing_unsupported_capability') return 'Dit model kan dit stuk niet lezen via een ChatGPT-aanmelding. Kies een ander model bij Instellingen, AI-instellingen, of gebruik een API-sleutel.';
  if (status === 401 || status === 403) return 'OpenAI weigert de aanmelding met ChatGPT. Een eigenaar kan die nakijken bij Instellingen, AI-instellingen.';
  if (status === undefined && !code) return 'OpenAI is niet bereikbaar, of het antwoord werd afgebroken. Probeer het later opnieuw.';
  return `Het uitlezen met ChatGPT is mislukt${status ? ` (foutcode ${status})` : ''}. Probeer het later opnieuw.`;
}

/** With a ChatGPT plan instead of a key: OpenAI then wants a stream and keeps nothing (BE54). */
function chatGptExtractor(model: string, buyer: string, country: Variant, token: (refused?: string) => Promise<string>): Extractor {
  const variant = VARIANTS[country];

  async function answer(accessToken: string, input: ExtractorInput): Promise<ExtractorOutput> {
    // One try: a limit or a refusal does not pass by itself within a second.
    const stream = await openAiClient(accessToken, { maxRetries: 0 }).responses.create({ ...openAiRequest(model, buyer, variant, input), store: false, stream: true });
    let text = '';
    let refused = false;
    for await (const event of stream) {
      if (event.type === 'response.output_text.delta') text += event.delta;
      else if (event.type === 'response.refusal.delta' || event.type === 'response.refusal.done') refused = true;
      else if (event.type === 'response.failed') throw new ExtractionError(planProblem(event.response.error?.code ?? 'unknown'));
      else if (event.type === 'error') throw new ExtractionError(planProblem(event.code ?? 'unknown'));
      else if (event.type === 'response.incomplete') throw new ExtractionError(`Het antwoord van het model was afgebroken (${event.response.incomplete_details?.reason ?? 'onbekend'}).`);
      else if (event.type === 'response.completed') {
        if (refused) throw new ExtractionError('Het model weigerde dit stuk uit te lezen.');
        const { usage } = event.response;
        return { raw: parseAnswer(text), model: event.response.model, inputTokens: usage?.input_tokens ?? null, outputTokens: usage?.output_tokens ?? null };
      }
    }
    // Without the last event the answer is not complete, whatever it looks like.
    throw new ExtractionError(planProblem(null));
  }

  return {
    model,
    promptVersion: variant.promptVersion,
    async extract(input) {
      const first = await token();
      try {
        try {
          return await answer(first, input);
        } catch (e) {
          if (!(e instanceof OpenAI.AuthenticationError)) throw e;
          // Expired early or withdrawn in ChatGPT: a new token works, or says that the owner has to sign in again.
          return await answer(await token(first), input);
        }
      } catch (e) {
        if (e instanceof ExtractionError) throw e;
        if (e instanceof OpenAI.APIError) throw new ExtractionError(planProblem(e.code, e.status));
        throw new ExtractionError(planProblem(null));
      }
    },
  };
}

/** An EXTRACTION_PROVIDER that is not known: every document stays unread instead of going to the wrong company. */
function unknownProvider(provider: string, country: Variant): Extractor {
  return {
    model: 'onbekend',
    promptVersion: VARIANTS[country].promptVersion,
    async extract() {
      throw new ExtractionError(`EXTRACTION_PROVIDER moet anthropic, openai of local zijn, niet "${provider}".`);
    },
  };
}

/** A fixed answer for tests and e2e (EXTRACTION_MOCK=1). Invented data. */
export const MOCK_ANSWER: ExtractionAnswer = {
  document_type: 'invoice',
  supplier: { name: 'Voorbeeld Hosting B.V.', vat_id: 'NL000099998B57', kvk_number: '12345678', country_code: 'NL', iban: 'NL91ABNA0417164300' },
  invoice_number: 'VH-2026-0042',
  invoice_date: '2026-03-02',
  delivery_date: null,
  due_date: '2026-03-16',
  currency: 'EUR',
  total_amount: '121.00',
  amount_due: null,
  vat_lines: [{ rate_percent: '21', base_amount: '100.00', vat_amount: '21.00' }],
  vat_treatment: 'charged',
  supply_type: 'services',
  customer_details_on_document: true,
  description: 'Hosting maart 2026',
};

export const BELGIAN_MOCK_ANSWER: BelgianExtractionAnswer = {
  ...MOCK_ANSWER,
  supplier: { name: 'Voorbeeld Hosting BV', vat_id: 'BE0123456749', enterprise_number: '0123456749', country_code: 'BE', iban: 'BE68539007547034' },
};

export function mockExtractor(answer: unknown = MOCK_ANSWER): Extractor {
  return {
    model: 'mock',
    promptVersion: EXTRACTION_PROMPT_VERSION,
    async extract() {
      return { raw: structuredClone(answer), model: 'mock', inputTokens: 0, outputTokens: 0 };
    },
  };
}

let override: Extractor | null = null;
let overrideAfterLocal = false;

/** Tests replace the extractor; null restores the default. With `afterLocal` the document is first read without AI, as in the app. */
export function setExtractor(e: Extractor | null, options: { afterLocal?: boolean } = {}): void {
  override = e;
  overrideAfterLocal = options.afterLocal ?? false;
}

/** A Belgian document is read on this computer first (BE47); a fixed answer for tests replaces that too. */
export function localReadingFirst(): boolean {
  return override ? overrideAfterLocal : process.env.EXTRACTION_MOCK !== '1';
}

/**
 * The AI that reads documents; null when none is chosen, and then the app reads what it can by itself (services/
 * purchase-reader.ts). `buyer` describes whose books these are, from the profile of the legal form; `country`
 * decides the schema.
 */
export function getExtractor(buyer: string, country: BookkeepingCountry = 'NL', saved: SavedAi | null = null): Extractor | null {
  if (override) return override;
  if (process.env.EXTRACTION_MOCK === '1') return mockExtractor(country === 'BE' ? BELGIAN_MOCK_ANSWER : MOCK_ANSWER);
  return providerExtractor(buyer, country, saved);
}

/** For a second reading of a booked document of a Belgian administration, with the same provider and model. */
export function getReviewExtractor(buyer: string, saved: SavedAi | null = null): Extractor {
  if (override) return override;
  if (process.env.EXTRACTION_MOCK === '1') return mockExtractor({ ...BELGIAN_MOCK_ANSWER, buyer: { name: null, vat_id: null } });
  // Without AI this is only the model that the screen names; `extractionConfigured` stops the review itself.
  return providerExtractor(buyer, 'BE_REVIEW', saved) ?? claudeExtractor(process.env.ANTHROPIC_MODEL || DEFAULT_EXTRACTION_MODEL, buyer, 'BE_REVIEW');
}

/** Whether AI can read documents: one is chosen, with its key. */
export function extractionConfigured(saved: SavedAi | null = null): boolean {
  if (override || process.env.EXTRACTION_MOCK === '1') return true;
  // A saved key that cannot be read counts too: reading a document then says so.
  if (saved) return saved.provider !== 'local';
  const provider = extractionProvider();
  if (provider === null) return false;
  // An unknown provider counts as configured: reading a document then says what is wrong with the setting.
  if (provider !== 'openai' && provider !== 'anthropic' && provider !== 'claude') return true;
  return !!(provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

/** Claude is the default (SPEC.md); OpenAI when chosen, or when only an OpenAI key is set. Null: no AI. */
function extractionProvider(): string | null {
  // Quotes stay in the value when they are in a Compose list.
  const chosen = process.env.EXTRACTION_PROVIDER?.replace(/["']/g, '').trim().toLowerCase();
  if (chosen === 'local') return null;
  // A choice without its key is a mistake in the settings, and every upload says so. No choice and no key is not.
  const anthropic = process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN;
  if (!chosen && !anthropic && !process.env.OPENAI_API_KEY) return null;
  return chosen || (anthropic ? 'anthropic' : 'openai');
}

/** What the server itself is set to, for the page AI-instellingen. */
export interface ServerAi {
  /** The provider as set when the app does not know it. */
  provider: AiProvider | 'unknown';
  model: string | null;
  hasKey: boolean;
}

export function serverAi(): ServerAi {
  const provider = extractionProvider();
  if (provider === null) return { provider: 'local', model: null, hasKey: false };
  if (provider === 'openai') return { provider, model: process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL, hasKey: !!process.env.OPENAI_API_KEY };
  if (provider !== 'anthropic' && provider !== 'claude') return { provider: 'unknown', model: null, hasKey: false };
  return { provider: 'anthropic', model: process.env.ANTHROPIC_MODEL || DEFAULT_EXTRACTION_MODEL, hasKey: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) };
}

/** Reading with the choice and the key of the owner. */
function savedExtractor(buyer: string, country: Variant, saved: SavedAi): Extractor | null {
  if (saved.provider === 'local') return null;
  if (saved.chatGpt) return chatGptExtractor(saved.model ?? DEFAULT_OPENAI_MODEL, buyer, country, saved.chatGpt);
  const { apiKey } = saved;
  const extractor =
    saved.provider === 'openai'
      ? openAiExtractor(saved.model ?? DEFAULT_OPENAI_MODEL, buyer, country, apiKey ?? '')
      : claudeExtractor(saved.model ?? DEFAULT_EXTRACTION_MODEL, buyer, country, apiKey ?? '');
  const withKey = async <T>(ask: () => Promise<T>): Promise<T> => {
    if (!apiKey) throw new ExtractionError('De bewaarde API-sleutel is niet meer te lezen. Een eigenaar vult hem opnieuw in bij Instellingen, AI-instellingen.');
    try {
      return await ask();
    } catch (e) {
      // This error is stored with the document and shown to everybody with access.
      if (e instanceof Anthropic.AuthenticationError || e instanceof OpenAI.AuthenticationError) throw new ExtractionError('De AI-aanbieder weigert de API-sleutel. Een eigenaar kan hem nakijken bij Instellingen, AI-instellingen.');
      if (e instanceof Error && e.message.includes(apiKey)) throw new ExtractionError(e.message.replaceAll(apiKey, '[sleutel]'));
      throw e;
    }
  };
  return { ...extractor, extract: (input, options) => withKey(() => extractor.extract(input, options)), mostTokens: (input) => withKey(() => extractor.mostTokens!(input)) };
}

/** Asks for the model with this key; sends no document and costs nothing. Null when it works, otherwise what is wrong. */
export async function checkAiConnection(ai: { provider: 'anthropic' | 'openai'; model: string | null; apiKey: string }): Promise<string | null> {
  const options = { timeout: 15_000, maxRetries: 0 };
  const name = ai.provider === 'openai' ? 'OpenAI' : 'Anthropic';
  const model = ai.model ?? (ai.provider === 'openai' ? DEFAULT_OPENAI_MODEL : DEFAULT_EXTRACTION_MODEL);
  try {
    if (ai.provider === 'openai') await openAiClient(ai.apiKey, options).models.retrieve(model);
    else await claudeClient(ai.apiKey, options).models.retrieve(model);
    return null;
  } catch (e) {
    // Never the message of the provider itself: it can repeat a part of the key.
    if (e instanceof Anthropic.APIConnectionError || e instanceof OpenAI.APIConnectionError) return `${name} is niet bereikbaar. Controleer de internetverbinding van de server.`;
    const status = e instanceof Anthropic.APIError || e instanceof OpenAI.APIError ? e.status : undefined;
    if (status === 401) return `${name} weigert deze API-sleutel. Controleer of je de hele sleutel hebt gekopieerd.`;
    if (status === 403) return `Deze API-sleutel heeft bij ${name} geen toestemming om het model op te vragen. Controleer de rechten van de sleutel.`;
    if (status === 404) return `${name} kent het model ${model} niet, of deze sleutel mag het niet gebruiken.`;
    if (status === 429) return `${name} meldt dat de limiet van deze sleutel bereikt is.`;
    return `De controle bij ${name} is mislukt${status ? ` (foutcode ${status})` : ''}. Probeer het later opnieuw.`;
  }
}

function providerExtractor(buyer: string, country: Variant, saved: SavedAi | null): Extractor | null {
  if (saved) return savedExtractor(buyer, country, saved);
  const provider = extractionProvider();
  if (provider === null) return null;
  if (provider === 'openai') return openAiExtractor(process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL, buyer, country);
  // "claude" worked in the versions up to 0.4.0 and is clear, so it keeps working (B93).
  if (provider !== 'anthropic' && provider !== 'claude') return unknownProvider(provider, country);
  return claudeExtractor(process.env.ANTHROPIC_MODEL || DEFAULT_EXTRACTION_MODEL, buyer, country);
}
