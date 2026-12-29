import '../helpers/storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTRACTION_PROMPT_VERSION } from '../../src/core/purchase';
import { DEFAULT_EXTRACTION_MODEL, DEFAULT_OPENAI_MODEL, ExtractionError, getExtractor, setExtractor } from '../../src/lib/extraction';
import { getPurchaseDocument, uploadPurchaseDocument } from '../../src/services/purchases';
import { asOwner, createTenant } from '../helpers/db';
import { claudeMessage, openAiResponse, startFakeAiApi } from '../helpers/fake-ai-api';
import { answer, pdfBytes } from '../helpers/purchases';

// The extractors for Claude and OpenAI with their real SDKs, against a local stand-in for both APIs.

let api: Awaited<ReturnType<typeof startFakeAiApi>>;
beforeAll(async () => {
  api = await startFakeAiApi();
});
afterAll(() => api.close());

beforeEach(() => {
  setExtractor(null);
  api.requests.length = 0;
  vi.stubEnv('ANTHROPIC_BASE_URL', api.url);
  vi.stubEnv('OPENAI_BASE_URL', `${api.url}/v1`);
});
afterEach(() => vi.unstubAllEnvs());

const BUYER = 'een testbedrijf';
const PDF = { bytes: new TextEncoder().encode('%PDF-1.4 test'), mimeType: 'application/pdf' };
const PNG = { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' };
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const json = JSON.stringify(answer());

/** The AI that is set up; these tests always choose one. */
function ai() {
  const extractor = getExtractor(BUYER);
  if (!extractor) throw new Error('no AI is set up');
  return extractor;
}

const useClaude = () => vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
const useOpenAi = () => vi.stubEnv('OPENAI_API_KEY', 'test-openai-key');

describe('a request with a ceiling on its cost (BE83)', () => {
  it('Claude counts first, then asks once, without a second model', async () => {
    useClaude();
    api.replies({ input_tokens: 2_000 });
    expect(await ai().mostTokens!(PDF)).toEqual({ input: 2_700, output: 16_000 });
    expect(api.requests[0]!.path).toContain('/v1/messages/count_tokens');
    expect(api.requests[0]!.body).not.toHaveProperty('max_tokens');
    api.requests.length = 0;
    api.replies({ type: 'error', error: { type: 'overloaded_error', message: 'x' } }, 529);
    await expect(ai().extract(PDF, { capped: true })).rejects.toThrow();
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.body).toMatchObject({ max_tokens: 16_000 });
    expect(api.requests[0]!.body).not.toHaveProperty('fallbacks');
  });

  it('OpenAI counts first, then asks once with a limit on the answer', async () => {
    useOpenAi();
    api.replies({ object: 'response.input_tokens', input_tokens: 1_000 });
    expect(await ai().mostTokens!(PNG)).toEqual({ input: 1_600, output: 16_000 });
    expect(api.requests[0]!.path).toBe('/v1/responses/input_tokens');
    api.requests.length = 0;
    api.replies({ error: { message: 'x' } }, 500);
    await expect(ai().extract(PNG, { capped: true })).rejects.toThrow();
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.body).toMatchObject({ max_output_tokens: 16_000 });
  });
});

describe('which provider and model read a document', () => {
  it.each([
    ['no key, but Claude chosen', { EXTRACTION_PROVIDER: 'anthropic' }, DEFAULT_EXTRACTION_MODEL],
    ['only an Anthropic key', { ANTHROPIC_API_KEY: 'a' }, DEFAULT_EXTRACTION_MODEL],
    ['only an OpenAI key', { OPENAI_API_KEY: 'o' }, DEFAULT_OPENAI_MODEL],
    ['both keys', { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o' }, DEFAULT_EXTRACTION_MODEL],
    ['both keys, OpenAI chosen', { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', EXTRACTION_PROVIDER: 'openai' }, DEFAULT_OPENAI_MODEL],
    ['only an OpenAI key, Claude chosen', { OPENAI_API_KEY: 'o', EXTRACTION_PROVIDER: 'anthropic' }, DEFAULT_EXTRACTION_MODEL],
    ['capitals and spaces in the choice', { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', EXTRACTION_PROVIDER: ' OpenAI ' }, DEFAULT_OPENAI_MODEL],
    ['Claude chosen by its own name, which worked before', { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', EXTRACTION_PROVIDER: 'claude' }, DEFAULT_EXTRACTION_MODEL],
    ['quotes around the choice', { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', EXTRACTION_PROVIDER: '"openai"' }, DEFAULT_OPENAI_MODEL],
    ['another Claude model', { ANTHROPIC_API_KEY: 'a', ANTHROPIC_MODEL: 'claude-test' }, 'claude-test'],
    ['another OpenAI model', { OPENAI_API_KEY: 'o', OPENAI_MODEL: 'gpt-test' }, 'gpt-test'],
    ['the mock', { ANTHROPIC_API_KEY: 'a', EXTRACTION_MOCK: '1' }, 'mock'],
  ])('%s', (_, env, model) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect(getExtractor(BUYER)).toMatchObject({ model, promptVersion: EXTRACTION_PROMPT_VERSION });
  });

  it.each([
    ['no key at all', {}],
    ['reading in the app chosen, next to a key', { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', EXTRACTION_PROVIDER: 'local' }],
  ])('%s: no AI, the app reads by itself', (_, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect(getExtractor(BUYER)).toBeNull();
  });

  it('an unknown provider reads nothing: the document goes to neither API', async () => {
    useClaude();
    useOpenAi();
    vi.stubEnv('EXTRACTION_PROVIDER', 'opnai');
    const extractor = ai();
    await expect(extractor.extract(PDF)).rejects.toThrow(/EXTRACTION_PROVIDER.*opnai/);
    expect(api.requests).toEqual([]);
  });
});

describe('Claude', () => {
  beforeEach(useClaude);

  it('sends a pdf with the schema, the instructions for the buyer and the refusal fallback', async () => {
    api.replies(claudeMessage(json));
    const out = await ai().extract(PDF);
    expect(out).toEqual({ raw: answer(), model: 'claude-sonnet-5-5', inputTokens: 11, outputTokens: 22 });
    expect(api.requests).toHaveLength(1);
    const [{ path, headers, body }] = api.requests as [(typeof api.requests)[0]];
    expect(path).toMatch(/^\/v1\/messages/);
    expect(headers.authorization).toBe('Bearer test-anthropic-key');
    expect(headers['anthropic-beta']).toContain('server-side-fallback');
    expect(body).toMatchObject({ model: DEFAULT_EXTRACTION_MODEL, fallbacks: 'default', output_config: { format: { type: 'json_schema' } } });
    expect(body.system).toContain(BUYER);
    expect(Object.keys(body.output_config.format.schema.properties).sort()).toEqual(Object.keys(answer()).sort());
    expect(body.messages[0].content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64(PDF.bytes) } });
  });

  it('sends a photo as an image', async () => {
    api.replies(claudeMessage(json));
    await ai().extract(PNG);
    expect(api.requests[0]!.body.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64(PNG.bytes) } });
  });

  it('asks for no fallback on a model that is not known to have one', async () => {
    vi.stubEnv('ANTHROPIC_MODEL', 'claude-test');
    api.replies(claudeMessage(json));
    await ai().extract(PDF);
    expect(api.requests[0]!.body).not.toHaveProperty('fallbacks');
    expect(api.requests[0]!.headers['anthropic-beta'] ?? '').not.toContain('fallback');
  });

  it.each([
    ['a refusal', claudeMessage('', { stop_reason: 'refusal', content: [] }), /weigerde/],
    ['an answer cut off at max_tokens', claudeMessage(json.slice(0, 40), { stop_reason: 'max_tokens' }), /afgebroken/],
    ['text that is not JSON', claudeMessage('Dit is een bon.'), /geen JSON/],
  ])('%s is an ExtractionError', async (_, message, expected) => {
    api.replies(message);
    const failure = ai().extract(PDF);
    await expect(failure).rejects.toBeInstanceOf(ExtractionError);
    await expect(failure).rejects.toThrow(expected);
  });

  it.each([
    [401, 'authentication_error', 1],
    [429, 'rate_limit_error', 3],
    [529, 'overloaded_error', 3],
  ])('HTTP %i fails with %s after %i request(s)', async (status, type, attempts) => {
    api.replies({ type: 'error', error: { type, message: 'test' } }, status);
    await expect(ai().extract(PDF)).rejects.toMatchObject({ status });
    expect(api.requests).toHaveLength(attempts);
  });
});

describe('OpenAI', () => {
  beforeEach(useOpenAi);

  it('sends a pdf with the strict schema and the instructions for the buyer', async () => {
    api.replies(openAiResponse(json));
    const out = await ai().extract(PDF);
    expect(out).toEqual({ raw: answer(), model: 'gpt-6.1-terra-2026-10-01', inputTokens: 33, outputTokens: 44 });
    expect(api.requests).toHaveLength(1);
    const [{ path, headers, body }] = api.requests as [(typeof api.requests)[0]];
    expect(path).toBe('/v1/responses');
    expect(headers.authorization).toBe('Bearer test-openai-key');
    expect(body).toMatchObject({ model: DEFAULT_OPENAI_MODEL, text: { format: { type: 'json_schema', strict: true } } });
    expect(body.instructions).toContain(BUYER);
    expect(Object.keys(body.text.format.schema.properties).sort()).toEqual(Object.keys(answer()).sort());
    expect(body.input[0].content[0]).toEqual({ type: 'input_file', filename: 'stuk.pdf', file_data: `data:application/pdf;base64,${base64(PDF.bytes)}` });
  });

  it('sends a photo as an image', async () => {
    api.replies(openAiResponse(json));
    await ai().extract(PNG);
    expect(api.requests[0]!.body.input[0].content[0]).toEqual({ type: 'input_image', image_url: `data:image/png;base64,${base64(PNG.bytes)}`, detail: 'high' });
  });

  it('missing usage gives unknown token counts', async () => {
    api.replies(openAiResponse(json, { usage: null }));
    expect(await ai().extract(PDF)).toMatchObject({ inputTokens: null, outputTokens: null });
  });

  const refusal = [{ type: 'message', id: 'out_test', role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: 'no' }] }];
  it.each([
    ['a refusal', openAiResponse('', { output: refusal }), /weigerde/],
    ['an incomplete answer', openAiResponse(json.slice(0, 40), { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), /afgebroken \(max_output_tokens\)/],
    ['a failed answer, with the reason of OpenAI', openAiResponse('', { status: 'failed', output: [], error: { code: 'image_parse_error', message: 'The image could not be parsed.' } }), /The image could not be parsed\./],
    ['a failed answer without a reason', openAiResponse('', { status: 'failed', output: [], error: null }), /mislukt.*onbekend/],
    ['text that is not JSON', openAiResponse('Dit is een bon.'), /geen JSON/],
  ])('%s is an ExtractionError', async (_, response, expected) => {
    api.replies(response);
    const failure = ai().extract(PDF);
    await expect(failure).rejects.toBeInstanceOf(ExtractionError);
    await expect(failure).rejects.toThrow(expected);
  });

  it.each([
    [401, 1],
    [429, 3],
    [503, 3],
  ])('HTTP %i fails after %i request(s)', async (status, attempts) => {
    api.replies({ error: { message: 'test', type: 'test', code: null, param: null } }, status);
    await expect(ai().extract(PDF)).rejects.toMatchObject({ status });
    expect(api.requests).toHaveLength(attempts);
  });
});

describe('an upload through the real extractors', () => {
  let T: Awaited<ReturnType<typeof createTenant>>;
  beforeAll(async () => {
    T = await createTenant('Uitlezen via de API');
  });
  const upload = () => uploadPurchaseDocument(T.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
  const stored = async (id: string) =>
    (await asOwner<{ model: string; answered_model: string | null }>('select model, answered_model from extractions where id = $1', [id])).rows[0];

  it.each(['openai', 'anthropic', 'opnai'])('without a usable provider (%s) the file is kept and only the reading fails', async (provider) => {
    vi.stubEnv('EXTRACTION_PROVIDER', provider);
    const doc = await upload();
    expect(doc).toMatchObject({ status: 'draft', extractionStatus: 'failed', lines: [] });
    expect(doc.extraction?.error).toBeTruthy();
    expect((await getPurchaseDocument(T.ctx, doc.id)).documentId).toBe(doc.documentId);
  });

  it('keeps the model that answered next to the model that was asked', async () => {
    useClaude();
    api.replies(claudeMessage(json, { model: 'claude-fallback-test' }));
    const doc = await upload();
    expect(doc.extraction).toMatchObject({ status: 'succeeded', model: 'claude-fallback-test' });
    expect(await stored(doc.extraction!.id)).toEqual({ model: DEFAULT_EXTRACTION_MODEL, answered_model: 'claude-fallback-test' });
  });

  it('also when the schema refuses the answer', async () => {
    useOpenAi();
    api.replies(openAiResponse('{"total_amount": 121}'));
    const doc = await upload();
    expect(doc.extraction).toMatchObject({ status: 'failed', model: 'gpt-6.1-terra-2026-10-01' });
    expect(await stored(doc.extraction!.id)).toEqual({ model: DEFAULT_OPENAI_MODEL, answered_model: 'gpt-6.1-terra-2026-10-01' });
  });

  it('without an answer only the model that was asked is known', async () => {
    useOpenAi();
    api.replies({ error: { message: 'test' } }, 401);
    const doc = await upload();
    expect(doc.extraction).toMatchObject({ status: 'failed', model: DEFAULT_OPENAI_MODEL });
    expect(await stored(doc.extraction!.id)).toEqual({ model: DEFAULT_OPENAI_MODEL, answered_model: null });
  });
});
