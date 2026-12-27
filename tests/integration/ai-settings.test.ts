import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvForTests } from '../../src/env';
import { DEFAULT_EXTRACTION_MODEL, DEFAULT_OPENAI_MODEL } from '../../src/lib/ai-models';
import { setExtractor } from '../../src/lib/extraction';
import { openSecret, sealSecret } from '../../src/lib/secret-box';
import { getAiSettings, removeAiSettings, saveAiSettings, savedAi, testAiSettings } from '../../src/services/ai-settings';
import { listAuditLog } from '../../src/services/audit-log';
import { listDocumentReviews } from '../../src/services/belgium/document-review';
import { type Ctx } from '../../src/services/context';
import { EXPORT_TABLES, requestExport } from '../../src/services/export';
import { readDocument } from '../../src/services/documents';
import { uploadPurchaseDocument } from '../../src/services/purchases';
import { createBelgianTenant } from '../helpers/belgium';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { claudeMessage, openAiResponse, startFakeAiApi } from '../helpers/fake-ai-api';
import { answer, pdfBytes } from '../helpers/purchases';
import { readZip } from '../helpers/zip';

// BE52: the owner chooses the AI, the model and the key per administration. With the real SDKs against a local stand-in.

const KEY_A = 'sk-ant-invented-key-of-A-0000AAAA';
const KEY_B = 'sk-invented-openai-key-of-B-0000BBBB';
const json = JSON.stringify(answer());

let api: Awaited<ReturnType<typeof startFakeAiApi>>;
let A: Ctx;
let B: Ctx;
beforeAll(async () => {
  api = await startFakeAiApi();
});
afterAll(() => api.close());

beforeEach(async () => {
  setExtractor(null);
  api.requests.length = 0;
  vi.stubEnv('ANTHROPIC_BASE_URL', api.url);
  vi.stubEnv('OPENAI_BASE_URL', `${api.url}/v1`);
  A = (await createTenant('AI A')).ctx;
  B = (await createTenant('AI B')).ctx;
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

/** Every upload is another file, also for the check on duplicates. */
const upload = (ctx: Ctx) => uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: Buffer.concat([pdfBytes(), Buffer.from(`\n%${randomUUID()}`)]) });
const authorization = () => api.requests.map((r) => r.headers.authorization ?? r.headers['x-api-key']);

describe('the secret box', () => {
  it('opens only for the same context and gives another value every time', () => {
    const sealed = sealSecret(KEY_A, 'a');
    expect(sealed).not.toContain(KEY_A);
    expect(sealSecret(KEY_A, 'a')).not.toBe(sealed);
    expect(openSecret(sealed, 'a')).toBe(KEY_A);
    expect(openSecret(sealed, 'b')).toBeNull();
    for (const broken of ['', 'v1.', 'v1.AAAA', sealed.replace('v1', 'v2'), `${sealed.slice(0, -4)}AAAA`]) expect(openSecret(broken, 'a'), broken).toBeNull();
  });
});

describe('saving', () => {
  it('starts with the settings of the server', async () => {
    expect(await getAiSettings(A)).toEqual({ saved: null, server: { provider: 'local', model: null, hasKey: false } });
    vi.stubEnv('OPENAI_API_KEY', 'server-key');
    expect((await getAiSettings(A)).server).toEqual({ provider: 'openai', model: DEFAULT_OPENAI_MODEL, hasKey: true });
    vi.stubEnv('EXTRACTION_PROVIDER', 'anthropic');
    expect((await getAiSettings(A)).server).toEqual({ provider: 'anthropic', model: DEFAULT_EXTRACTION_MODEL, hasKey: false });
    vi.stubEnv('EXTRACTION_PROVIDER', 'opnai');
    expect((await getAiSettings(A)).server).toEqual({ provider: 'unknown', model: null, hasKey: false });
  });

  it('shows only the last four characters, and stores the key encrypted', async () => {
    const saved = await saveAiSettings(A, { provider: 'anthropic', model: ' claude-test ', apiKey: ` ${KEY_A}\n` });
    expect(saved.saved).toEqual({ provider: 'anthropic', model: 'claude-test', keyLast4: 'AAAA', keyReadable: true });
    expect(JSON.stringify(await getAiSettings(A))).not.toContain(KEY_A);
    const [row] = (await asOwner(`select * from ai_settings where administration_id = $1`, [A.administrationId])).rows;
    expect(JSON.stringify(row)).not.toContain(KEY_A);
    expect(await savedAi(A)).toEqual({ provider: 'anthropic', model: 'claude-test', apiKey: KEY_A });
  });

  it('keeps the key when only the model changes, and asks for one with another provider', async () => {
    await saveAiSettings(A, { provider: 'anthropic', apiKey: KEY_A });
    await saveAiSettings(A, { provider: 'anthropic', model: 'claude-test', apiKey: '' });
    expect(await savedAi(A)).toEqual({ provider: 'anthropic', model: 'claude-test', apiKey: KEY_A });
    vi.stubEnv('OPENAI_API_KEY', 'server-key');
    await expect(saveAiSettings(A, { provider: 'openai' })).rejects.toThrow(/Vul de API-sleutel/);
    expect((await savedAi(A))?.provider).toBe('anthropic');
  });

  it('forgets the key with reading on this computer, and everything when it is removed', async () => {
    await saveAiSettings(A, { provider: 'anthropic', model: 'claude-test', apiKey: KEY_A });
    await saveAiSettings(A, { provider: 'local' });
    expect(await savedAi(A)).toEqual({ provider: 'local', model: null, apiKey: null });
    await expect(saveAiSettings(A, { provider: 'anthropic' })).rejects.toThrow(/Vul de API-sleutel/);
    expect((await removeAiSettings(A)).saved).toBeNull();
    expect((await asOwner(`select 1 from ai_settings where administration_id = $1`, [A.administrationId])).rowCount).toBe(0);
  });

  it.each([
    ['a short key', { provider: 'anthropic', apiKey: 'kort' }],
    ['a key with a line break inside', { provider: 'anthropic', apiKey: `${KEY_A}\n${KEY_A}` }],
    ['a model with spaces', { provider: 'anthropic', model: 'claude 5', apiKey: KEY_A }],
    ['an unknown provider', { provider: 'ollama' as 'local' }],
  ] as const)('refuses %s, without repeating the key', async (_, input) => {
    const e = await saveAiSettings(A, input).then(() => null, (x: unknown) => x as Error & { details?: unknown });
    expect(e).toMatchObject({ code: 'validation' });
    expect(`${e!.message} ${JSON.stringify(e!.details ?? '')}`).not.toContain(KEY_A);
  });

  it('leaves the key out of the audit log and the export', async () => {
    await saveAiSettings(A, { provider: 'anthropic', apiKey: KEY_A });
    const log = (await asOwner(`select * from audit_log where administration_id = $1`, [A.administrationId])).rows;
    expect(JSON.stringify(log)).not.toMatch(/sk-ant|v1\./);
    expect((await listAuditLog(A)).items[0]).toMatchObject({ action: 'ai_settings.save', description: 'AI-instellingen gewijzigd' });
    expect(EXPORT_TABLES).toContain('ai_settings');
    const file = await readDocument(A, (await requestExport(A, { kind: 'tables_csv' })).id);
    const csv = Buffer.from(readZip(file.bytes).get('ai_settings.csv')!).toString('utf8');
    expect(csv).toContain('anthropic');
    expect(csv).not.toMatch(/api_key|AAAA|v1\./);
  });
});

describe('reading a document', () => {
  it('uses the saved provider, model and key instead of those of the server', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'server-key');
    vi.stubEnv('ANTHROPIC_MODEL', 'claude-server');
    await saveAiSettings(A, { provider: 'openai', model: 'gpt-test', apiKey: KEY_B });
    api.replies(openAiResponse(json));
    expect((await upload(A)).extraction).toMatchObject({ status: 'succeeded' });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]).toMatchObject({ path: '/v1/responses', body: { model: 'gpt-test' } });
    expect(authorization()).toEqual([`Bearer ${KEY_B}`]);
  });

  it('sends the saved Claude key next to a token of the server, with the default model', async () => {
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'server-token');
    vi.stubEnv('ANTHROPIC_MODEL', 'claude-server');
    await saveAiSettings(A, { provider: 'anthropic', apiKey: KEY_A });
    api.replies(claudeMessage(json));
    await upload(A);
    expect(api.requests[0]!.body.model).toBe(DEFAULT_EXTRACTION_MODEL);
    expect(JSON.stringify(api.requests[0]!.headers)).toContain(KEY_A);
    expect(JSON.stringify(api.requests[0]!.headers)).not.toContain('server-token');
  });

  it('sends nothing with reading on this computer, also when the server has a key', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'server-key');
    await saveAiSettings(A, { provider: 'local' });
    await upload(A);
    expect(api.requests).toEqual([]);
  });

  it('keeps the settings of the server for an administration without a choice', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'server-key');
    await saveAiSettings(A, { provider: 'openai', apiKey: KEY_B });
    api.replies(claudeMessage(json));
    await upload(B);
    expect(api.requests).toHaveLength(1);
    expect(authorization()).toEqual(['Bearer server-key']);
  });

  it('says that the key is refused, without the message of the provider', async () => {
    await saveAiSettings(A, { provider: 'openai', apiKey: KEY_B });
    api.replies({ error: { message: `Incorrect API key provided: ${KEY_B}`, type: 'invalid_request_error' } }, 401);
    const doc = await upload(A);
    expect(doc.extraction).toMatchObject({ status: 'failed', error: expect.stringMatching(/weigert de API-sleutel/) });
    api.replies({ error: { message: `Something about ${KEY_B}`, type: 'invalid_request_error' } }, 400);
    expect(JSON.stringify(await upload(A))).not.toContain(KEY_B);
  });

  it('fails with a clear message when the secret of the server changed, and never takes the key of the server', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'server-key');
    await saveAiSettings(A, { provider: 'anthropic', apiKey: KEY_A });
    vi.stubEnv('BETTER_AUTH_SECRET', 'another-secret-another-secret-another-123');
    resetEnvForTests();
    expect((await getAiSettings(A)).saved).toMatchObject({ keyReadable: false, keyLast4: 'AAAA' });
    expect((await upload(A)).extraction).toMatchObject({ status: 'failed', error: expect.stringMatching(/niet meer te lezen/) });
    expect(api.requests).toEqual([]);
    await expect(saveAiSettings(A, { provider: 'anthropic' })).rejects.toThrow(/Vul de API-sleutel/);
    expect((await saveAiSettings(A, { provider: 'anthropic', apiKey: KEY_A })).saved).toMatchObject({ keyReadable: true });
  });

  it('counts for the second reading of a Belgian administration too', async () => {
    const { ctx } = await createBelgianTenant('AI België');
    expect(await listDocumentReviews(ctx, { year: 2026 })).toMatchObject({ available: false });
    await saveAiSettings(ctx, { provider: 'openai', model: 'gpt-test', apiKey: KEY_B });
    expect(await listDocumentReviews(ctx, { year: 2026 })).toMatchObject({ available: true, model: 'gpt-test' });
    vi.stubEnv('ANTHROPIC_API_KEY', 'server-key');
    await saveAiSettings(ctx, { provider: 'local' });
    expect(await listDocumentReviews(ctx, { year: 2026 })).toMatchObject({ available: false });
  });
});

describe('testing the connection', () => {
  it('asks only for the model, before anything is saved', async () => {
    api.replies({ id: 'claude-test', type: 'model' });
    await testAiSettings(A, { provider: 'anthropic', model: 'claude-test', apiKey: KEY_A });
    api.replies({ id: DEFAULT_OPENAI_MODEL, object: 'model' });
    await testAiSettings(A, { provider: 'openai', apiKey: KEY_B });
    expect(api.requests.map((r) => [r.path.split('?')[0], r.body])).toEqual([['/v1/models/claude-test', null], [`/v1/models/${DEFAULT_OPENAI_MODEL}`, null]]);
    expect((await getAiSettings(A)).saved).toBeNull();
  });

  it('uses the saved key when none is typed, and never the one of the server', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'server-key');
    await expect(testAiSettings(A, { provider: 'anthropic' })).rejects.toThrow(/Vul de API-sleutel/);
    await saveAiSettings(A, { provider: 'anthropic', apiKey: KEY_A });
    api.replies({ id: 'claude-test', type: 'model' });
    await testAiSettings(A, { provider: 'anthropic' });
    expect(JSON.stringify(api.requests[0]!.headers)).toContain(KEY_A);
  });

  it.each([
    [401, /weigert deze API-sleutel/],
    [403, /geen toestemming/],
    [404, /kent het model/],
    [429, /limiet/],
    [500, /foutcode 500/],
  ])('HTTP %i gives a clear message without the key', async (status, message) => {
    for (const [provider, apiKey] of [['anthropic', KEY_A], ['openai', KEY_B]] as const) {
      api.replies({ type: 'error', error: { type: 'x', message: `about ${apiKey}` } }, status);
      const e = await testAiSettings(A, { provider, apiKey }).then(() => null, (x: unknown) => x as Error);
      expect(e?.message).toMatch(message);
      expect(e?.message).not.toContain(apiKey);
    }
    // No retries: somebody is waiting for the answer.
    expect(api.requests).toHaveLength(2);
  });

  it('says so when the provider cannot be reached', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:9');
    await expect(testAiSettings(A, { provider: 'anthropic', apiKey: KEY_A })).rejects.toThrow(/niet bereikbaar/);
  });
});

describe('isolation', () => {
  it('A cannot read, change or use the settings of B', async () => {
    await saveAiSettings(B, { provider: 'openai', apiKey: KEY_B });
    expect((await getAiSettings(A)).saved).toBeNull();
    expect(await savedAi(A)).toBeNull();
    await removeAiSettings(A);
    const failure = await inAppTransaction(A, async (c) => {
      expect((await c.query('select * from ai_settings')).rows).toEqual([]);
      expect((await c.query(`update ai_settings set provider = 'local', api_key_encrypted = null, api_key_last4 = null`)).rowCount).toBe(0);
      expect((await c.query('delete from ai_settings')).rowCount).toBe(0);
    });
    expect(failure).toBeUndefined();
    expect((await inAppTransaction(A, async (c) => void (await c.query(`insert into ai_settings (administration_id, provider, updated_by_user_id) values ($1, 'local', 'x')`, [B.administrationId]))))?.message).toMatch(/row-level security/);
    expect((await savedAi(B))?.apiKey).toBe(KEY_B);
  });

  it('an encrypted key copied from B does not open in A', async () => {
    await saveAiSettings(B, { provider: 'openai', apiKey: KEY_B });
    await saveAiSettings(A, { provider: 'openai', apiKey: KEY_A });
    await asOwner(`update ai_settings set api_key_encrypted = (select api_key_encrypted from ai_settings where administration_id = $1) where administration_id = $2`, [B.administrationId, A.administrationId]);
    expect((await savedAi(A))?.apiKey).toBeNull();
  });

  it('somebody without membership gets nothing', async () => {
    await expect(savedAi({ ...A, administrationId: B.administrationId })).rejects.toMatchObject({ code: 'forbidden' });
  });
});
