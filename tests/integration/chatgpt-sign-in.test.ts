import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as callback } from '../../src/app/api/ai/chatgpt/route';
import { resetEnvForTests } from '../../src/env';
import { type SignInError, callbackUrl, hostId } from '../../src/lib/chatgpt';
import { setExtractor } from '../../src/lib/extraction';
import { getAiSettings, removeAiSettings, saveAiSettings, savedAi, testAiSettings } from '../../src/services/ai-settings';
import { finishChatGptSignIn, startChatGptSignIn } from '../../src/services/chatgpt';
import { type Ctx } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { requestExport } from '../../src/services/export';
import { deletePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { startFakeChatGpt, streamed } from '../helpers/fake-chatgpt';
import { answer, pdfBytes } from '../helpers/purchases';
import { readZip } from '../helpers/zip';

// BE54: an owner signs in with ChatGPT instead of making an API key. Against a local stand-in for OpenAI.

const KEY = 'sk-invented-openai-key-0000BBBB';
const SECRET = /access-|refresh-|eyJ/;
let api: Awaited<ReturnType<typeof startFakeChatGpt>>;
let A: Ctx;
let B: Ctx;

beforeEach(async () => {
  api = await startFakeChatGpt();
  api.options.answer = streamed(JSON.stringify(answer()));
  setExtractor(null);
  vi.stubEnv('OPENAI_AUTH_URL', api.url);
  vi.stubEnv('OPENAI_BASE_URL', `${api.url}/v1`);
  vi.stubEnv('APP_URL', 'http://localhost:3100');
  resetEnvForTests();
  A = (await createTenant('ChatGPT A')).ctx;
  B = (await createTenant('ChatGPT B')).ctx;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  await api.close();
});

const answerOf = (address: string) => {
  const q = new URL(address).searchParams;
  return { code: q.get('code'), state: q.get('state'), clientId: q.get('client_id'), scope: q.get('scope'), error: q.get('error') };
};
async function signIn(ctx: Ctx) {
  const { url, ticket } = await startChatGptSignIn(ctx);
  await finishChatGptSignIn(ctx, ticket, answerOf(api.approve(url)));
}
const problem = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e as SignInError).problem);
const upload = (ctx: Ctx) => uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: Buffer.concat([pdfBytes(), Buffer.from(`\n%${randomUUID()}`)]) });
const calls = (path: string) => api.requests.filter((r) => r.path === path);
const refreshes = () => calls('/api/accounts/oauth/token').filter((r) => r.form.grant_type === 'refresh_token');

describe('the address at OpenAI', () => {
  it('asks for a new client the first time, with PKCE and the callback on 127.0.0.1', async () => {
    const { url, ticket } = await startChatGptSignIn(A);
    const q = Object.fromEntries(new URL(url).searchParams);
    expect(q).toMatchObject({ client_id: 'dynamic_agent_client', agent_name_hint: 'Daelder', response_type: 'code', redirect_uri: 'http://127.0.0.1:3100/api/ai/chatgpt', resource: 'https://api.openai.com/v1', code_challenge_method: 'S256', ext_agent_host_id: hostId() });
    expect(q.scope).toContain('chatgpt.tokens.use.direct');
    expect(hostId()).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // What must stay secret is sealed in the cookie.
    expect(ticket).not.toContain(q.state);
  });

  it.each(['https://boeken.example.be', 'http://192.168.1.5:3100', 'https://localhost:3100', 'http://localhost.example.be'])('is not there on %s, where the answer would not arrive', async (address) => {
    vi.stubEnv('APP_URL', address);
    resetEnvForTests();
    expect(callbackUrl()).toBeNull();
    await expect(startChatGptSignIn(A)).rejects.toThrow(/API-sleutel/);
  });

  it('comes back through 127.0.0.1 to the address of the app, with only what is expected', () => {
    const res = callback(new Request('http://127.0.0.1:3100/api/ai/chatgpt?code=c&state=s&next=https://elsewhere.example'));
    expect(res.headers.get('location')).toBe('http://localhost:3100/instellingen/ai/chatgpt?code=c&state=s');
  });
});

describe('signing in', () => {
  it('replaces the key, and keeps the tokens encrypted and out of everything', async () => {
    await saveAiSettings(A, { provider: 'openai', model: 'gpt-6.2-sol', apiKey: KEY });
    await signIn(A);
    const settings = await getAiSettings(A);
    expect(settings.saved).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', keyLast4: null, keyReadable: true, chatGpt: { email: 'owner@example.test', active: true, models: [{ slug: 'gpt-6.1-terra', name: 'Terra' }, { slug: 'gpt-6.2-sol', name: 'Sol' }] } });
    expect(JSON.stringify(settings)).not.toMatch(SECRET);
    const [row] = (await asOwner(`select * from ai_settings where administration_id = $1`, [A.administrationId])).rows;
    expect(row).toMatchObject({ api_key_encrypted: null, api_key_last4: null });
    // A token starts with eyJ; those letters can also stand somewhere inside the encrypted text, by chance.
    expect(JSON.stringify(row)).not.toMatch(/access-|refresh-|(?<![\w.-])eyJ|owner@/);
    expect(JSON.stringify((await asOwner(`select * from audit_log where administration_id = $1`, [A.administrationId])).rows)).not.toMatch(/access-|refresh-|eyJ|owner@|v1\./);
    const file = await readDocument(A, (await requestExport(A, { kind: 'tables_csv' })).id);
    expect(Buffer.from(readZip(file.bytes).get('ai_settings.csv')!).toString('utf8')).not.toMatch(/chatgpt_session|v1\./);
  });

  it('chooses a model of the account when it does not have the default one', async () => {
    api.options.models = [{ slug: 'gpt-only', display_name: 'Only', visibility: 'list' }];
    await signIn(A);
    expect((await getAiSettings(A)).saved?.model).toBe('gpt-only');
  });

  it('refused consent changes nothing', async () => {
    await saveAiSettings(A, { provider: 'openai', apiKey: KEY });
    const { url, ticket } = await startChatGptSignIn(A);
    expect(await problem(finishChatGptSignIn(A, ticket, { state: new URL(url).searchParams.get('state'), error: 'access_denied' }))).toBe('declined');
    expect((await savedAi(A))?.apiKey).toBe(KEY);
    expect(calls('/api/accounts/oauth/token')).toEqual([]);
  });

  it('refuses a wrong state, a second use, another administration, another owner and no cookie', async () => {
    const { url, ticket } = await startChatGptSignIn(A);
    const good = answerOf(api.approve(url));
    expect(await problem(finishChatGptSignIn(A, ticket, { ...good, state: 'x'.repeat(good.state!.length) }))).toBe('expired');
    expect(await problem(finishChatGptSignIn(A, ticket, { ...good, state: 'é'.repeat(good.state!.length) }))).toBe('expired');
    expect(await problem(finishChatGptSignIn(A, undefined, good))).toBe('expired');
    expect(await problem(finishChatGptSignIn(B, ticket, good))).toBe('expired');
    await finishChatGptSignIn(A, ticket, good);
    expect(await problem(finishChatGptSignIn(A, ticket, good))).toBe('expired');
    expect((await getAiSettings(B)).saved).toBeNull();
  });

  it.each([
    ['an ID token for another app', { audience: 'somebody-else' }, 'failed'],
    ['another nonce', { nonce: 'wrong' }, 'failed'],
    ['no permission for the plan', { scope: 'openid profile email offline_access' }, 'no_plan'],
  ])('refuses %s', async (_, options, expected) => {
    Object.assign(api.options, options);
    expect(await problem(signIn(A))).toBe(expected);
    expect((await getAiSettings(A)).saved).toBeNull();
  });

  it('says that OpenAI cannot be reached', async () => {
    const { url, ticket } = await startChatGptSignIn(A);
    const back = answerOf(api.approve(url));
    vi.stubEnv('OPENAI_AUTH_URL', 'http://127.0.0.1:9');
    expect(await problem(finishChatGptSignIn(A, ticket, back))).toBe('unreachable');
  });

  it('signing in again uses the same client, and only for the same account', async () => {
    await signIn(A);
    const { url } = await startChatGptSignIn(A);
    const q = new URL(url).searchParams;
    expect(q.get('client_id')).toMatch(/^oaiapp_/);
    expect(q.get('id_token_hint')).toMatch(/^eyJ/);
    expect(q.has('agent_name_hint')).toBe(false);
    await signIn(A);
    api.options.subject = 'user-B';
    expect(await problem(signIn(A))).toBe('other_account');
    expect((await getAiSettings(A)).saved?.chatGpt?.active).toBe(true);
    expect((await upload(A)).extraction).toMatchObject({ status: 'succeeded' });
  });
});

describe('reading a document', () => {
  it('uses the plan, with what OpenAI asks of such a request, and never a key', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'server-key');
    await signIn(A);
    const doc = await upload(A);
    expect(doc.extraction).toMatchObject({ status: 'succeeded', supplier: { name: 'Voorbeeld Hosting B.V.' } });
    const [request] = calls('/v1/responses');
    expect(request!.authorization).toMatch(/^Bearer access-/);
    expect(request!.body).toMatchObject({ model: 'gpt-6.1-terra', store: false, stream: true, text: { format: { type: 'json_schema', strict: true } } });
    for (const field of ['max_output_tokens', 'temperature', 'metadata', 'truncation', 'user']) expect(request!.body).not.toHaveProperty(field);
  });

  it('renews an expired token once for several documents at the same time', async () => {
    api.options.expiresIn = 0;
    await signIn(A);
    api.options.expiresIn = 3600;
    api.options.refreshDelayMs = 100;
    const docs = await Promise.all([upload(A), upload(A)]);
    expect(docs.map((d) => d.extraction?.status)).toEqual(['succeeded', 'succeeded']);
    expect(refreshes()).toHaveLength(1);
  });

  it('renews a token that OpenAI refuses, and tries once more', async () => {
    await signIn(A);
    api.dropAccess();
    expect((await upload(A)).extraction).toMatchObject({ status: 'succeeded' });
    expect(calls('/v1/responses')).toHaveLength(2);
  });

  it('asks the owner to sign in again when access was withdrawn in ChatGPT, and then uses nothing else', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'server-key');
    await signIn(A);
    api.disconnect();
    const bytes = Buffer.concat([pdfBytes(), Buffer.from(`\n%${randomUUID()}`)]);
    const doc = await uploadPurchaseDocument(A, { filename: 'bon.pdf', bytes });
    expect(doc.extraction).toMatchObject({ status: 'failed', error: expect.stringMatching(/verlopen of ingetrokken/) });
    expect((await getAiSettings(A)).saved?.chatGpt?.active).toBe(false);
    const before = api.requests.length;
    await upload(A);
    expect(api.requests).toHaveLength(before);
    await signIn(A);
    // The way to read the same file again.
    await deletePurchaseDocumentDraft(A, { id: doc.id });
    expect((await uploadPurchaseDocument(A, { filename: 'bon.pdf', bytes })).extraction).toMatchObject({ status: 'succeeded' });
  });

  it('keeps the sign-in when renewing fails for a while', async () => {
    api.options.expiresIn = 0;
    await signIn(A);
    api.options.expiresIn = 3600;
    api.options.refreshError = { status: 503, code: 'temporarily_unavailable' };
    expect((await upload(A)).extraction).toMatchObject({ status: 'failed', error: expect.stringMatching(/later opnieuw/) });
    api.options.refreshError = null;
    expect((await upload(A)).extraction).toMatchObject({ status: 'succeeded' });
  });

  it.each([
    [{ status: 429, code: 'subscription_sharing_usage_limit_exceeded' }, /limiet van je ChatGPT-abonnement/],
    [{ status: 403, code: 'subscription_sharing_user_not_eligible' }, /Plus en Pro/],
    [{ status: 400, code: 'subscription_sharing_unsupported_capability' }, /ander model/],
    [{ status: 503, code: 'subscription_sharing_usage_unavailable' }, /foutcode 503/],
    [{ events: [{ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'x' } } }] }, /limiet van je ChatGPT-abonnement/],
    // A complete answer without the last event does not count.
    [{ events: streamed(JSON.stringify(answer())).events.slice(0, 3) }, /afgebroken/],
  ])('says what is wrong with %j, without falling back to a key', async (reply, message) => {
    vi.stubEnv('OPENAI_API_KEY', 'server-key');
    vi.stubEnv('ANTHROPIC_API_KEY', 'server-key');
    await signIn(A);
    api.options.answer = reply;
    const doc = await upload(A);
    expect(doc.extraction).toMatchObject({ status: 'failed', error: expect.stringMatching(message) });
    expect(JSON.stringify(doc)).not.toMatch(SECRET);
    expect(calls('/v1/responses')).toHaveLength(1);
  });
});

describe('changing and disconnecting', () => {
  it('keeps the sign-in when only the model changes', async () => {
    await signIn(A);
    expect((await saveAiSettings(A, { provider: 'openai', model: 'gpt-6.2-sol' })).saved).toMatchObject({ model: 'gpt-6.2-sol', chatGpt: { active: true } });
    await upload(A);
    expect(calls('/v1/responses')[0]!.body!.model).toBe('gpt-6.2-sol');
  });

  it.each([
    ['disconnecting', (c: Ctx) => removeAiSettings(c)],
    ['a key', (c: Ctx) => saveAiSettings(c, { provider: 'openai', apiKey: KEY })],
    ['reading on this computer', (c: Ctx) => saveAiSettings(c, { provider: 'local' })],
  ])('%s forgets the tokens and ends the session at OpenAI', async (_, change) => {
    await signIn(A);
    const settings = await change(A);
    expect(settings.saved?.chatGpt).toBeUndefined();
    expect(settings.stillAtOpenAi).toBeUndefined();
    expect(api.live.refresh.size).toBe(0);
    expect((await asOwner(`select 1 from ai_settings where administration_id = $1 and chatgpt_session_encrypted is not null`, [A.administrationId])).rowCount).toBe(0);
  });

  it('says so when OpenAI does not confirm the end', async () => {
    await signIn(A);
    api.options.revokeStatus = 500;
    expect(await removeAiSettings(A)).toMatchObject({ saved: null, stillAtOpenAi: true });
  });

  it('tests the sign-in and the model without a document', async () => {
    await signIn(A);
    api.options.models.push({ slug: 'gpt-new', display_name: 'New', visibility: 'list' });
    expect((await testAiSettings(A, { provider: 'openai', model: 'gpt-new' })).saved?.chatGpt?.models).toHaveLength(3);
    await expect(testAiSettings(A, { provider: 'openai', model: 'gpt-none' })).rejects.toThrow(/kent het model/);
    expect(calls('/v1/responses')).toEqual([]);
  });
});

describe('isolation', () => {
  it('A cannot read, use or copy the sign-in of B', async () => {
    await signIn(B);
    expect((await getAiSettings(A)).saved).toBeNull();
    expect(await savedAi(A)).toBeNull();
    await inAppTransaction(A, async (c) => {
      expect((await c.query('update ai_settings set chatgpt_session_encrypted = null')).rowCount).toBe(0);
    });
    // Copied by somebody with access to the database, it does not open.
    await signIn(A);
    await asOwner(`update ai_settings set chatgpt_session_encrypted = (select chatgpt_session_encrypted from ai_settings where administration_id = $1) where administration_id = $2`, [B.administrationId, A.administrationId]);
    expect((await getAiSettings(A)).saved).toMatchObject({ keyReadable: false, chatGpt: { active: false, email: null } });
    expect((await upload(A)).extraction).toMatchObject({ status: 'failed', error: expect.stringMatching(/niet te lezen/) });
    await expect(startChatGptSignIn({ ...A, administrationId: B.administrationId })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('only an owner signs in', async () => {
    const { ctx } = await createTenant('ChatGPT meelezer', 'viewer');
    await expect(startChatGptSignIn(ctx)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(finishChatGptSignIn(ctx, undefined, {})).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('the database refuses a key and a sign-in together', async () => {
    await signIn(A);
    await expect(asOwner(`update ai_settings set api_key_encrypted = 'v1.x', api_key_last4 = 'abcd' where administration_id = $1`, [A.administrationId])).rejects.toThrow(/ai_settings_key_check/);
    await expect(asOwner(`update ai_settings set provider = 'anthropic' where administration_id = $1`, [A.administrationId])).rejects.toThrow(/ai_settings_chatgpt_check/);
  });
});
