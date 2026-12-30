import '../helpers/storage';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestRecoveryAction } from '../../src/app/herstellen/actions';
import { authPool, closePools } from '../../src/db/pools';
import { getAuth } from '../../src/lib/auth';
import { requestStorage } from '../../src/lib/client-ip';
import { resolveInvitation } from '../../src/lib/invitations';
import { findKnownUser, needsChoice, removeWaysIn } from '../../src/lib/known-user';
import { LINK_HEADER } from '../../src/lib/one-time-link';
import { LIMITS, setRateLimitsForTests } from '../../src/lib/rate-limit';
import { recover, recoveryContext, resolveRecoveryToken } from '../../src/lib/recovery';
import { createRegistrationToken } from '../../src/lib/registration-tokens';
import { getMyAccess, getMyWaysIn, removeMyPassword, removePasskey, revokeOtherSessions, setMyPassword } from '../../src/services/access';
import { recoverWithPassword, registerWithPassword, requestRecovery } from '../../src/services/account';
import { type OwnerSession, acceptInvitation, inviteMember, listMembers, removeMember, resendInvitation } from '../../src/services/members';
import { SoftBrowser, createSoftPasskey, registrationResponse } from '../helpers/authenticator';
import { asOwner, createTenant, createUser } from '../helpers/db';
import { startGuardedServer } from '../helpers/guarded-server';
import { codeIn, linkIn, mailToFolder, tokenIn } from '../helpers/mail';
import { createSession, roleOf, tokenOf } from '../helpers/members';

// PLAN.md fase 18: a password with a code by mail, recovery by mail, and invitations the app mails itself.

vi.mock('@better-auth/cimd/node', () => ({
  fetchClientMetadataResource: async (url: string) =>
    Response.json({ client_id: url, client_name: 'Claude', redirect_uris: ['https://assistent.example/terug'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: 'read write offline_access' }),
}));

const mail = mailToFolder();
const PASSWORD = 'paard-gitaar-wolk';
const OTHER = 'zeventien blauwe emmers';
const CODE = /Je code/;
const RECOVERY = /Weer inloggen/;
const INVITATION = /Uitnodiging/;

let server: Awaited<ReturnType<typeof startGuardedServer>>;
beforeAll(async () => {
  server = await startGuardedServer({ trustedProxies: '127.0.0.1' });
});
afterAll(async () => {
  await server.close();
  await closePools();
});
beforeEach(() => mail.on());
afterEach(() => setRateLimitsForTests(undefined));

/** With an address of its own when it matters who is asking. */
const browser = (ip?: string) => new SoftBrowser(process.env.APP_URL ?? '', server.url, ip ? { 'x-forwarded-for': ip } : {});
const address = () => `${randomUUID().slice(0, 12)}@example.test`;
const signInWith = (web: SoftBrowser, email: string, password = PASSWORD, more = {}) => web.post('/api/auth/sign-in/email', { email, password, ...more });
const sendCode = (web: SoftBrowser) => web.post('/api/auth/two-factor/send-otp', {});
const giveCode = (web: SoftBrowser, code: string, more = {}) => web.post('/api/auth/two-factor/verify-otp', { code, ...more });
const isIn = async (web: SoftBrowser) => (await web.session()) !== null;

/** Somebody with an account that was made on the server, and a password. Not made just now, unless `fresh`. */
async function person(opts: { password?: string | null; verified?: boolean; fresh?: boolean } = {}) {
  const email = address();
  const id = await createUser('Bo Boekhouder');
  await asOwner('update auth.users set email = $2, email_verified = $3 where id = $1', [id, email, opts.verified ?? true]);
  if (!opts.fresh) await asOwner(`update auth.users set created_at = created_at - interval '1 day' where id = $1`, [id]);
  if (opts.password !== null) await registerWithPassword({ token: await createRegistrationToken(authPool(), id), password: opts.password ?? PASSWORD }, null);
  return { id, email };
}
/** Signs in with password and code. */
async function enter(web: SoftBrowser, email: string, opts: { password?: string; trustDevice?: boolean } = {}) {
  const before = (await mail.to(email, CODE)).length;
  const first = await signInWith(web, email, opts.password);
  expect(first.status, await first.clone().text()).toBe(200);
  expect((await sendCode(web)).status).toBe(200);
  const res = await giveCode(web, codeIn(await mail.wait(email, CODE, before + 1)), { trustDevice: opts.trustDevice });
  expect(res.status, await res.clone().text()).toBe(200);
}
const accessSession = async (web: SoftBrowser) => {
  const s = (await web.session())!.session;
  return { id: s.id, userId: s.userId, createdAt: new Date(s.createdAt) };
};
const ownerSession = async (web: SoftBrowser): Promise<OwnerSession> => {
  const { id, createdAt } = await accessSession(web);
  return { token: (await asOwner<{ token: string }>('select token from auth.sessions where id = $1', [id])).rows[0]!.token, createdAt };
};
async function askRecovery(email: string): Promise<string> {
  const before = (await mail.to(email, RECOVERY)).length;
  requestRecovery({ email });
  return tokenIn(await mail.wait(email, RECOVERY, before + 1));
}
async function ownerOf(name: string) {
  const t = await createTenant(name);
  await asOwner('update auth.users set email = $2 where id = $1', [t.userId, address()]);
  const email = (await asOwner<{ email: string }>('select email from auth.users where id = $1', [t.userId])).rows[0]!.email;
  return { ...t, email, session: await createSession(t.userId, { administrationId: t.administrationId }) };
}
async function inviteByMail(o: Awaited<ReturnType<typeof ownerOf>>, email = address()) {
  const made = await inviteMember(o.ctx, o.session, { name: 'Bo Boekhouder', email, role: 'bookkeeper' });
  const sent = await mail.wait(email, INVITATION);
  return { made, email, sent, token: tokenIn(sent) };
}
const passkeysOf = async (id: string) => (await asOwner('select 1 from auth.passkeys where user_id = $1', [id])).rowCount;

describe('signing in with a password', () => {
  it('asks for a code on a new device, and not again on one that is remembered', async () => {
    const p = await person();
    const web = browser();
    const first = await signInWith(web, p.email.toUpperCase());
    expect(await first.json()).toEqual({ twoFactorRedirect: true, twoFactorMethods: ['otp'] });
    // The right password alone opens nothing and leaves no session behind.
    expect(await isIn(web)).toBe(false);
    expect((await asOwner('select 1 from auth.sessions where user_id = $1', [p.id])).rowCount).toBe(0);
    expect(await mail.to(p.email, CODE)).toHaveLength(0);
    await sendCode(web);
    const code = codeIn(await mail.wait(p.email, CODE));
    // Only a hash of the code is kept.
    expect((await asOwner<{ value: string }>('select value from auth.verifications')).rows.some((v) => v.value.includes(code))).toBe(false);
    expect((await giveCode(web, code, { trustDevice: true })).status).toBe(200);
    expect(await isIn(web)).toBe(true);
    await mail.wait(p.email, /Nieuwe inlog/);
    await web.fetch('/api/auth/sign-out', { method: 'POST' });
    expect(await isIn(web)).toBe(false);

    expect(await (await signInWith(web, p.email)).json()).not.toHaveProperty('twoFactorRedirect');
    expect(await isIn(web)).toBe(true);
    expect(await mail.to(p.email, CODE)).toHaveLength(1);
    // Remembered is this device for this person, and nothing else.
    const elsewhere = browser();
    expect(await (await signInWith(elsewhere, p.email)).json()).toHaveProperty('twoFactorRedirect');
    const q = await person();
    await web.fetch('/api/auth/sign-out', { method: 'POST' });
    expect(await (await signInWith(web, q.email)).json()).toHaveProperty('twoFactorRedirect');
  });

  it('does not mail about the first sign-in of an account that was just made, but does about the next device', async () => {
    const p = await person({ fresh: true });
    await enter(browser(), p.email);
    // Mails go one after the other, so the notice about the second device is there last.
    await enter(browser(), p.email);
    await mail.wait(p.email, /Nieuwe inlog/);
    expect(await mail.to(p.email, /Nieuwe inlog/)).toHaveLength(1);
  });

  it('mails about the first sign-in of an account that was waiting for a while', async () => {
    const p = await person();
    await enter(browser(), p.email);
    await mail.wait(p.email, /Nieuwe inlog/);
  });

  it('knows after the code that the address is theirs', async () => {
    const p = await person({ verified: false });
    const web = browser();
    await signInWith(web, p.email);
    const verified = async () => (await asOwner<{ v: boolean }>('select email_verified as v from auth.users where id = $1', [p.id])).rows[0]!.v;
    expect(await verified()).toBe(false);
    await sendCode(web);
    await giveCode(web, codeIn(await mail.wait(p.email, CODE)));
    expect(await verified()).toBe(true);
  });

  it('asks again next time when the device is not to be remembered', async () => {
    const p = await person();
    const web = browser();
    await enter(web, p.email, { trustDevice: false });
    await web.fetch('/api/auth/sign-out', { method: 'POST' });
    expect(await (await signInWith(web, p.email)).json()).toHaveProperty('twoFactorRedirect');
  });

  it('gives the same answer for a wrong password and an unknown address', async () => {
    const p = await person();
    const passkeyOnly = await person({ password: null });
    const answers = await Promise.all([signInWith(browser(), p.email, 'verkeerd-wachtwoord'), signInWith(browser(), address()), signInWith(browser(), passkeyOnly.email)]);
    const seen = await Promise.all(answers.map(async (a) => [a.status, await a.text(), a.headers.getSetCookie()]));
    expect(seen[0]![0]).toBe(401);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });

  it('takes a code five times, once, and only the newest', async () => {
    const p = await person();
    const web = browser();
    await signInWith(web, p.email);
    await sendCode(web);
    const old = codeIn(await mail.wait(p.email, CODE));
    await sendCode(web);
    const code = codeIn(await mail.wait(p.email, CODE, 2));
    if (old !== code) expect((await giveCode(web, old)).status).toBe(401);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let n = old === code ? 0 : 1; n < 5; n++) expect((await giveCode(web, wrong)).status).toBe(401);
    expect((await giveCode(web, code)).status).toBe(400);
    expect(await isIn(web)).toBe(false);

    await sendCode(web);
    const next = codeIn(await mail.wait(p.email, CODE, 3));
    const both = await Promise.all([giveCode(web, next), giveCode(web, next)]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await asOwner('select 1 from auth.sessions where user_id = $1', [p.id])).rowCount).toBe(1);
  });

  it('does not take a code that expired, or one of another sign-in', async () => {
    const p = await person();
    const [web, other] = [browser(), browser()];
    await signInWith(web, p.email);
    await sendCode(web);
    const code = codeIn(await mail.wait(p.email, CODE));
    await signInWith(other, p.email);
    expect((await giveCode(other, code)).status).not.toBe(200);
    expect((await giveCode(browser(), code)).status).toBe(401);
    await asOwner(`update auth.verifications set expires_at = now() at time zone 'UTC' - interval '1 minute' where identifier like '2fa-otp-%'`);
    expect((await giveCode(web, code)).status).not.toBe(200);
    expect(await isIn(web)).toBe(false);
  });

  it('never opens an account when the code was switched off for it', async () => {
    const p = await person();
    await asOwner('update auth.users set two_factor_enabled = false where id = $1', [p.id]);
    const web = browser();
    expect((await signInWith(web, p.email)).status).toBe(401);
    expect(await isIn(web)).toBe(false);
  });

  it('takes nothing but an address and a password, and no code from somebody who is in', async () => {
    const p = await person();
    for (const more of [{ callbackURL: 'https://elders.example' }, { rememberMe: false }]) expect((await signInWith(browser(), p.email, PASSWORD, more)).status).toBe(400);
    const web = browser();
    await enter(web, p.email);
    for (const attempt of [() => sendCode(web), () => giveCode(web, '123456')]) expect((await attempt()).status).toBe(409);
  });

  it('is closed without mail, and so is everything else of this phase; a passkey keeps working', async () => {
    const p = await person();
    const web = browser();
    const passkey = createSoftPasskey();
    expect((await web.register(passkey, await createRegistrationToken(authPool(), p.id))).status).toBe(200);
    const token = await askRecovery(p.email);
    mail.off();
    for (const path of ['/sign-in/email', '/two-factor/send-otp', '/two-factor/verify-otp', '/sign-up/email', '/request-password-reset']) expect((await web.post(`/api/auth${path}`, { email: p.email, password: PASSWORD, code: '1' })).status, path).toBe(404);
    expect(() => requestRecovery({ email: p.email })).toThrow(/geen e-mail/);
    await expect(recoverWithPassword({ token, password: OTHER, lostDevice: false })).rejects.toThrow(/geen e-mail/);
    await expect(registerWithPassword({ token, password: OTHER }, null)).rejects.toThrow(/geen e-mail/);
    expect(await resolveRecoveryToken(token)).toBeNull();
    expect((await web.signIn(passkey)).status).toBe(200);
    const session = await accessSession(web);
    await expect(setMyPassword(session, { password: OTHER })).rejects.toThrow(/e-mail/);
    const access = await getMyAccess(session);
    expect(access.password).toBeNull();
    expect(await getMyWaysIn(session)).toEqual({ passkey: true, password: false });
    mail.on();
    expect(await getMyWaysIn(session)).toEqual({ passkey: true, password: true });
    mail.off();
    // The password does not count as a way in now.
    await expect(removePasskey(session, { id: access.passkeys[0]!.id })).rejects.toThrow(/enige passkey/);
  });

  it('leaves the other addresses of Better Auth closed', async () => {
    const web = browser();
    for (const path of ['/sign-up/email', '/request-password-reset', '/reset-password', '/change-password', '/set-password', '/change-email', '/update-user', '/delete-user', '/two-factor/enable', '/two-factor/disable', '/two-factor/verify-totp', '/two-factor/verify-backup-code', '/two-factor/generate-backup-codes', '/verify-password']) expect((await web.post(`/api/auth${path}`, {})).status, path).toBe(404);
  });
});

describe('limits', () => {
  const visitor = <T>(ip: string, fn: () => T) => requestStorage().run({ ip }, fn);
  const guess = (web: SoftBrowser, email: string) => signInWith(web, email, 'verkeerd-wachtwoord');

  it('stop one visitor who guesses, and leave the owner, the remembered device and the passkey alone', async () => {
    const [p, q] = [await person(), await person()];
    const mine = browser('10.0.0.1');
    await enter(mine, p.email, { trustDevice: true });
    await mine.fetch('/api/auth/sign-out', { method: 'POST' });
    const theirs = browser('10.2.0.1');
    await enter(theirs, q.email, { trustDevice: true });
    await theirs.fetch('/api/auth/sign-out', { method: 'POST' });
    const passkey = createSoftPasskey();
    await browser().register(passkey, await createRegistrationToken(authPool(), q.id));
    setRateLimitsForTests(true);
    const stranger = () => browser('10.9.9.9');
    for (let n = 0; n < LIMITS.passwordAccountAddress.max; n++) expect((await guess(stranger(), n % 2 ? p.email : ` ${p.email.toUpperCase()} `.trim())).status).toBe(401);
    // Also with the right one.
    expect((await signInWith(stranger(), p.email)).status).toBe(429);
    expect((await signInWith(stranger(), q.email)).status).toBe(200);
    expect((await signInWith(browser('10.0.0.2'), p.email)).status).toBe(200);
    // Many strangers together.
    let refused = 0;
    for (let n = 0; n < 11; n++) for (let i = 0; i < LIMITS.passwordAccountAddress.max; i++) if ((await guess(browser(`10.1.0.${n + 1}`), p.email)).status === 429) refused++;
    expect(refused).toBeGreaterThan(0);
    expect((await signInWith(browser('10.0.0.2'), p.email)).status).toBe(429);
    // The remembered device of somebody else is a stranger here.
    expect((await signInWith(theirs, p.email)).status).toBe(429);
    const back = await signInWith(mine, p.email);
    expect(back.status).toBe(200);
    expect(await back.json()).not.toHaveProperty('twoFactorRedirect');
    expect((await browser('10.9.9.9').signIn(passkey)).status).toBe(200);
  });

  it('hold for guessing on a remembered device too', async () => {
    const p = await person();
    const web = browser();
    await enter(web, p.email, { trustDevice: true });
    await web.fetch('/api/auth/sign-out', { method: 'POST' });
    setRateLimitsForTests(true);
    for (let n = 0; n < LIMITS.passwordDevice.max; n++) expect((await guess(web, p.email)).status).toBe(401);
    expect((await signInWith(web, p.email)).status).toBe(429);
  });

  it('count the same for an address without an account', async () => {
    setRateLimitsForTests(true);
    const nobody = address();
    for (let n = 0; n < LIMITS.passwordAccountAddress.max; n++) expect((await signInWith(browser(), nobody)).status).toBe(401);
    expect((await signInWith(browser(), nobody)).status).toBe(429);
  });

  it('stop asking for codes, also with a new sign-in each time, and keep the last code working', async () => {
    const p = await person();
    setRateLimitsForTests(true);
    const web = browser();
    for (let n = 0; n < LIMITS.codeAccountAddress.max; n++) {
      await signInWith(web, p.email);
      expect((await sendCode(web)).status).toBe(200);
    }
    expect((await sendCode(web)).status).toBe(429);
    expect((await giveCode(web, codeIn(await mail.wait(p.email, CODE, LIMITS.codeAccountAddress.max)))).status).toBe(200);
  });

  it('stop codes for a day whoever asks, until the owner recovers', async () => {
    const p = await person();
    setRateLimitsForTests(true);
    const ask = async (n: number) => {
      const web = browser(`10.3.0.${n}`);
      await signInWith(web, p.email);
      return (await sendCode(web)).status;
    };
    for (let n = 0; n < LIMITS.codeAccountDay.max; n++) expect(await ask(n + 1)).toBe(200);
    expect(await ask(100)).toBe(429);
    await recoverWithPassword({ token: await askRecovery(p.email), password: OTHER, lostDevice: false });
    await enter(browser('10.3.0.101'), p.email, { password: OTHER });
  });

  it('count passwords and codes together for one visitor', async () => {
    setRateLimitsForTests(true);
    const web = browser('10.4.0.1');
    for (let n = 0; n < LIMITS.password.max; n++) expect((await giveCode(web, '123456')).status).toBe(401);
    expect((await giveCode(web, '123456')).status).toBe(429);
    expect((await signInWith(web, address())).status).toBe(429);
    expect((await giveCode(browser('10.4.0.2'), '123456')).status).toBe(401);
  });

  it('are ours only: those of Better Auth would keep out everybody behind one address', async () => {
    const people = await Promise.all(Array.from({ length: 6 }, () => person()));
    const { rateLimit } = await getAuth().$context;
    rateLimit.enabled = true;
    try {
      for (const p of people) {
        const web = browser('10.5.0.1');
        expect((await signInWith(web, p.email)).status).toBe(200);
        expect((await sendCode(web)).status).toBe(200);
      }
    } finally {
      rateLimit.enabled = false;
    }
  });

  it('stop mailing recovery links for one visitor, without saying so, and not for the owner', async () => {
    const p = await person();
    setRateLimitsForTests(true);
    for (let n = 0; n < LIMITS.recoveryAccountAddress.max + 3; n++) visitor('10.9.9.9', () => requestRecovery({ email: p.email }));
    await mail.wait(p.email, RECOVERY, LIMITS.recoveryAccountAddress.max);
    await new Promise((r) => setTimeout(r, 300));
    expect(await mail.to(p.email, RECOVERY)).toHaveLength(LIMITS.recoveryAccountAddress.max);
    visitor('10.0.0.1', () => requestRecovery({ email: p.email }));
    await mail.wait(p.email, RECOVERY, LIMITS.recoveryAccountAddress.max + 1);
  });

  it('hold for the form that asks for a link', async () => {
    setRateLimitsForTests(true);
    const ask = () => visitor('10.6.0.1', () => requestRecoveryAction(address()));
    for (let n = 0; n < LIMITS.recovery.max; n++) expect(await ask()).toEqual({ ok: true, data: undefined });
    expect(await ask()).toMatchObject({ ok: false, error: expect.stringMatching(/Te veel pogingen/) });
  });
});

describe('connecting an app', () => {
  it('goes on only after the code, never after the password alone', async () => {
    const o = await ownerOf('Koppelen');
    await registerWithPassword({ token: await createRegistrationToken(authPool(), o.userId), password: PASSWORD }, null);
    const web = browser();
    const query = new URLSearchParams({ response_type: 'code', client_id: 'https://assistent.example/client.json', redirect_uri: 'https://assistent.example/terug', scope: 'read write offline_access', state: 's', code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256', resource: `${process.env.APP_URL}/mcp` });
    const start = await web.fetch(`/api/auth/oauth2/authorize?${query}`);
    const login = new URL(start.headers.get('location') ?? ((await start.json()) as { url: string }).url, web.origin);
    expect(login.pathname).toBe('/login');
    const oauth_query = login.search.slice(1);

    const first = await signInWith(web, o.email, PASSWORD, { oauth_query });
    const body = await first.text();
    expect(JSON.parse(body)).toEqual({ twoFactorRedirect: true, twoFactorMethods: ['otp'] });
    expect(first.headers.get('location')).toBeNull();
    expect((await asOwner('select 1 from auth.sessions s where user_id = $1 and s.id <> $2', [o.userId, o.session.id])).rowCount).toBe(0);
    await sendCode(web);
    const done = await giveCode(web, codeIn(await mail.wait(o.email, CODE)), { oauth_query });
    const next = (await done.json()) as { redirect: boolean; url: string };
    expect(next.redirect).toBe(true);
    expect(new URL(next.url, web.origin).pathname).toBe('/toestemming');
  });
});

describe('a registration link', () => {
  const link = (id: string) => createRegistrationToken(authPool(), id);

  it('makes the first password without a mail, and says so when it replaces one', async () => {
    const p = await person();
    expect(await mail.to(p.email)).toEqual([]);
    const web = browser();
    await enter(web, p.email, { trustDevice: true });
    const token = await link(p.id);
    await registerWithPassword({ token, password: OTHER }, null);
    await mail.wait(p.email, /is gewijzigd/);
    // Whoever was in is out, and the device asks for a code again.
    expect(await isIn(web)).toBe(false);
    expect(await (await signInWith(web, p.email, OTHER)).json()).toHaveProperty('twoFactorRedirect');
    await expect(registerWithPassword({ token, password: PASSWORD }, null)).rejects.toThrow(/al gebruikt/);
    const q = await person({ password: null });
    await browser().register(createSoftPasskey(), await link(q.id));
    await registerWithPassword({ token: await link(q.id), password: PASSWORD }, null);
    await mail.wait(q.email, /hebt nu een wachtwoord/);
  });

  it('is refused while signed in as somebody else', async () => {
    const [p, q] = [await person(), await person()];
    const token = await link(p.id);
    await expect(registerWithPassword({ token, password: OTHER }, q.id)).rejects.toThrow(/iemand anders/);
    expect((await signInWith(browser(), p.email)).status).toBe(200);
    await registerWithPassword({ token, password: OTHER }, p.id);
  });

  it('takes the code from a header, so that it is in no address', async () => {
    const p = await person();
    const web = browser();
    const ask = (code: string) => web.fetch('/api/auth/passkey/generate-register-options', { headers: { [LINK_HEADER]: code } });
    expect((await ask('x'.repeat(43))).status).toBe(400);
    const options = await ask(await link(p.id));
    expect(options.status).toBe(200);
    const response = registrationResponse(createSoftPasskey(), (await options.json()) as never, web.origin);
    expect((await web.post('/api/auth/passkey/verify-registration', { response, name: 'x' })).status).toBe(200);
    expect(await passkeysOf(p.id)).toBe(1);
  });

  it('never signs in by itself', async () => {
    const p = await person();
    const web = browser();
    const options = await web.fetch(`/api/auth/passkey/generate-register-options?context=${await link(p.id)}`);
    const response = registrationResponse(createSoftPasskey(), (await options.json()) as never, web.origin);
    expect((await web.post('/api/auth/passkey/verify-registration', { response, name: 'x', createSession: true })).status).toBe(400);
    expect(await isIn(web)).toBe(false);
    expect(await passkeysOf(p.id)).toBe(0);
  });
});

describe('a password of your own', () => {
  it('comes next to the passkey after a recent sign-in, and may go again', async () => {
    const p = await person({ password: null });
    const web = browser();
    const passkey = createSoftPasskey();
    await web.register(passkey, await createRegistrationToken(authPool(), p.id));
    await web.signIn(passkey);
    const session = await accessSession(web);
    expect((await getMyAccess(session)).password).toEqual({ set: false, since: null });
    const stolen = { ...session, createdAt: new Date(Date.now() - 11 * 60_000) };
    await expect(setMyPassword(stolen, { password: PASSWORD })).rejects.toMatchObject({ code: 'forbidden', details: [{ code: 'recent_sign_in' }] });
    await expect(setMyPassword(session, { password: 'kort' })).rejects.toMatchObject({ code: 'validation', message: expect.stringMatching(/12 tekens/) });
    await expect(setMyPassword(session, { password: 'wachtwoord2026' })).rejects.toThrow(/makkelijk te raden/);
    await expect(setMyPassword(session, { password: 'BoBoekhouder12' })).rejects.toThrow(/niet je naam/);
    await expect(setMyPassword(session, { password: 'x'.repeat(5000) })).rejects.toMatchObject({ code: 'validation' });
    expect(await setMyPassword(session, { password: PASSWORD })).toEqual({ changed: false });
    await mail.wait(p.email, /hebt nu een wachtwoord/);
    expect((await getMyAccess(session)).password).toMatchObject({ set: true });
    const kept = await asOwner<{ all: string }>('select a::text as all from auth.accounts a where user_id = $1', [p.id]);
    expect(kept.rows).toHaveLength(1);
    expect(kept.rows[0]!.all).not.toContain(PASSWORD);
    await enter(browser(), p.email);

    // The only passkey may go now, and then the password may not.
    await removePasskey(session, { id: (await getMyAccess(session)).passkeys[0]!.id });
    await mail.wait(p.email, /Passkey voor Daelder verwijderd/);
    await expect(removeMyPassword(session)).rejects.toThrow(/Voeg eerst een passkey toe/);
    expect((await web.register(createSoftPasskey())).status).toBe(200);
    await mail.wait(p.email, /Nieuwe passkey/);
    await expect(removeMyPassword(stolen)).rejects.toMatchObject({ code: 'forbidden' });
    await removeMyPassword(session);
    await mail.wait(p.email, /wachtwoord voor Daelder is verwijderd/);
    expect((await signInWith(browser(), p.email)).status).toBe(401);
  });

  it('that changes ends the other sessions and remembered devices', async () => {
    const p = await person();
    const [mine, other] = [browser(), browser()];
    await enter(mine, p.email);
    await enter(other, p.email, { trustDevice: true });
    expect(await setMyPassword(await accessSession(mine), { password: OTHER })).toEqual({ changed: true });
    await mail.wait(p.email, /is gewijzigd/);
    expect([await isIn(mine), await isIn(other)]).toEqual([true, false]);
    expect((await signInWith(other, p.email)).status).toBe(401);
    expect(await (await signInWith(other, p.email, OTHER)).json()).toHaveProperty('twoFactorRedirect');
  });

  it('is not set from a session that ended in the meantime', async () => {
    const p = await person();
    const web = browser();
    await enter(web, p.email);
    const session = await accessSession(web);
    await asOwner('delete from auth.sessions where user_id = $1', [p.id]);
    await expect(setMyPassword(session, { password: OTHER })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await signInWith(browser(), p.email)).status).toBe(200);
  });

  it('leaves one way in when both are removed at the same moment', async () => {
    for (let n = 0; n < 5; n++) {
      const p = await person();
      const web = browser();
      await enter(web, p.email);
      await web.register(createSoftPasskey());
      const session = await accessSession(web);
      const { passkeys } = await getMyAccess(session);
      const results = await Promise.allSettled([removePasskey(session, { id: passkeys[0]!.id }), removeMyPassword(session)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    }
  });

  it('that is removed leaves no remembered device', async () => {
    const p = await person();
    const web = browser();
    await enter(web, p.email, { trustDevice: true });
    await web.register(createSoftPasskey());
    const session = await accessSession(web);
    await removeMyPassword(session);
    await setMyPassword(session, { password: OTHER });
    const again = browser();
    for (const [k, v] of web.cookies) if (k.includes('trust_device')) again.cookies.set(k, v);
    expect(again.cookies.size).toBe(1);
    expect(await (await signInWith(again, p.email, OTHER)).json()).toHaveProperty('twoFactorRedirect');
  });

  it('is asked for with a code again after signing out everywhere else', async () => {
    const p = await person();
    const web = browser();
    await enter(web, p.email, { trustDevice: true });
    await revokeOtherSessions(await accessSession(web));
    expect(await isIn(web)).toBe(true);
    await web.fetch('/api/auth/sign-out', { method: 'POST' });
    expect(await (await signInWith(web, p.email)).json()).toHaveProperty('twoFactorRedirect');
  });
});

describe('recovery', () => {
  it('makes a new password with a link that works once, and signs out everything else', async () => {
    const p = await person();
    const web = browser();
    await enter(web, p.email, { trustDevice: true });
    const waiting = browser();
    await signInWith(waiting, p.email);
    await sendCode(waiting);
    const code = codeIn(await mail.wait(p.email, CODE, 2));
    const passkey = createSoftPasskey();
    await web.register(passkey);

    const token = await askRecovery(p.email.toUpperCase().replace('EXAMPLE.TEST', 'example.test').toLowerCase());
    expect((await asOwner<{ all: string }>('select v::text as all from auth.verifications v')).rows.some((v) => v.all.includes(token))).toBe(false);
    await expect(recoverWithPassword({ token, password: 'wachtwoord2026', lostDevice: false })).rejects.toThrow(/makkelijk/);
    // A refused password does not use up the link.
    expect(await recoverWithPassword({ token, password: OTHER, lostDevice: false })).toEqual({ email: p.email });
    await mail.wait(p.email, /weer inloggen/);
    expect(await isIn(web)).toBe(false);
    expect((await giveCode(waiting, code)).status).toBe(401);
    expect((await signInWith(web, p.email)).status).toBe(401);
    expect(await (await signInWith(web, p.email, OTHER)).json()).toHaveProperty('twoFactorRedirect');
    await expect(recoverWithPassword({ token, password: PASSWORD, lostDevice: false })).rejects.toThrow(/al gebruikt/);
    // Nothing was lost, so the passkey stays.
    expect((await browser().signIn(passkey)).status).toBe(200);
  });

  it('gives access once when the link is used twice at the same moment', async () => {
    const p = await person();
    const token = await askRecovery(p.email);
    const results = await Promise.allSettled([recoverWithPassword({ token, password: OTHER, lostDevice: false }), recoverWithPassword({ token, password: 'groene fiets met bel', lostDevice: false })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await asOwner('select 1 from auth.accounts where user_id = $1', [p.id])).rowCount).toBe(1);
  });

  it('refuses an older link, an expired one and garbage', async () => {
    const p = await person();
    const old = await askRecovery(p.email);
    const token = await askRecovery(p.email);
    expect(await resolveRecoveryToken(old)).toBeNull();
    expect(await resolveRecoveryToken(token)).toMatchObject({ email: p.email });
    await asOwner(`update auth.verifications set expires_at = now() at time zone 'UTC' - interval '1 second' where value = $1`, [p.id]);
    for (const t of [old, token, 'a'.repeat(43), '', "' or 1=1 --"]) {
      await expect(recoverWithPassword({ token: t, password: OTHER, lostDevice: true })).rejects.toMatchObject({ code: 'validation' });
      expect((await browser().register(createSoftPasskey(), recoveryContext(t, true))).status).toBe(400);
    }
    const left = await asOwner<{ minutes: number }>(`select 1 as minutes from auth.accounts where user_id = $1`, [p.id]);
    expect(left.rowCount).toBe(1);
    // Half an hour, whatever the time zone of the database.
    await askRecovery(p.email);
    const row = await asOwner<{ minutes: number }>(`select extract(epoch from expires_at - now() at time zone 'UTC')::float / 60 as minutes from auth.verifications where value = $1`, [p.id]);
    expect(row.rows[0]!.minutes).toBeGreaterThan(29);
    expect(row.rows[0]!.minutes).toBeLessThanOrEqual(30);
  });

  it('says and mails nothing for an address without an account', async () => {
    const nobody = address();
    expect(requestRecovery({ email: nobody })).toBeUndefined();
    await new Promise((r) => setTimeout(r, 300));
    expect(await mail.to(nobody)).toEqual([]);
  });

  it('makes a new passkey, and after a lost device the old ways in are gone', async () => {
    const p = await person();
    const old = createSoftPasskey();
    await browser().register(old, await createRegistrationToken(authPool(), p.id));
    await asOwner(`insert into auth.oauth_clients (id, client_id, name, redirect_uris, created_at, updated_at) values ($1, $1, 'App', '{}', now(), now())`, [`app-${p.id}`]);
    await asOwner(`insert into auth.oauth_consents (id, client_id, user_id, scopes, created_at, updated_at) values ($1, $1, $2, '{read}', now(), now())`, [`app-${p.id}`, p.id]);
    const web = browser();
    const fresh = createSoftPasskey();
    const token = await askRecovery(p.email);
    const res = await web.register(fresh, recoveryContext(token, true));
    expect(res.status, await res.clone().text()).toBe(200);
    await mail.wait(p.email, /weer inloggen/);
    expect((await browser().signIn(old)).status).toBe(401);
    expect((await signInWith(browser(), p.email)).status).toBe(401);
    expect((await asOwner('select 1 from auth.oauth_consents where user_id = $1', [p.id])).rowCount).toBe(0);
    expect((await web.signIn(fresh)).status).toBe(200);
    expect((await browser().register(createSoftPasskey(), recoveryContext(token, true))).status).toBe(400);
  });

  it('is refused while signed in as somebody else', async () => {
    const [p, q] = [await person(), await person()];
    const web = browser();
    await enter(web, q.email);
    expect((await web.register(createSoftPasskey(), await askRecovery(p.email))).status).toBe(409);
  });

  it('takes the account from a stranger who had the link of an invitation, when the address was never checked', async () => {
    const o = await ownerOf('Vreemde');
    mail.off();
    const made = await inviteMember(o.ctx, o.session, { name: 'Echte Persoon', email: address(), role: 'bookkeeper' });
    const { email } = (await listMembers(o.ctx)).invitations[0]!;
    const stranger = { web: browser(), passkey: createSoftPasskey() };
    expect((await stranger.web.register(stranger.passkey, tokenOf(made.url))).status).toBe(200);
    await stranger.web.signIn(stranger.passkey);
    const id = (await accessSession(stranger.web)).userId;
    mail.on();
    // Also when the real person says that nothing was lost: they never had this account.
    await recoverWithPassword({ token: await askRecovery(email), password: OTHER, lostDevice: false });
    expect(await isIn(stranger.web)).toBe(false);
    expect((await stranger.web.signIn(stranger.passkey)).status).not.toBe(200);
    expect(await passkeysOf(id)).toBe(0);
    await enter(browser(), email, { password: OTHER });
    expect(await roleOf(o.administrationId, id)).toBe('bookkeeper');
    // From now on the address is known, so the next recovery keeps the passkey.
    expect((await asOwner<{ v: boolean }>('select email_verified as v from auth.users where id = $1', [id])).rows[0]!.v).toBe(true);
  });

  it('does not bring back access that was taken away', async () => {
    const o = await ownerOf('Ingetrokken');
    const i = await inviteByMail(o);
    await registerWithPassword({ token: i.token, password: PASSWORD }, null);
    const id = (await listMembers(o.ctx)).members.find((m) => m.email === i.email)!.userId;
    await removeMember(o.ctx, o.session, { userId: id });
    await recoverWithPassword({ token: await askRecovery(i.email), password: OTHER, lostDevice: true });
    expect(await roleOf(o.administrationId, id)).toBeUndefined();
  });

  it('takes away what a thief was still making: a session, a passkey, a connected app and its token', async () => {
    for (const how of ['recovery', 'create-user']) {
      const p = await person();
      const app = `thief-${p.id}`;
      await asOwner(`insert into auth.oauth_clients (id, client_id, name, redirect_uris, created_at, updated_at) values ($1, $1, 'App', '{}', now(), now())`, [app]);
      const late = async (round: number) => {
        await createSession(p.id);
        await asOwner(`insert into auth.passkeys (id, name, public_key, user_id, credential_id, counter, device_type, backed_up) values ($1, 'x', 'x', $2, $1, 0, 'x', false)`, [`${app}-${round}`, p.id]);
        await asOwner(`insert into auth.oauth_consents (id, client_id, user_id, scopes, created_at, updated_at) values ($1, $2, $3, '{read}', now(), now())`, [`${app}-${round}`, app, p.id]);
        await asOwner(`insert into auth.oauth_refresh_tokens (id, token, client_id, user_id, scopes, created_at, expires_at) values ($1, $1, $2, $3, '{read}', now(), now() + interval '1 day')`, [`${app}-${round}`, app, p.id]);
      };
      const busy = how === 'recovery' ? askRecovery(p.email).then((token) => recover(token, { lostDevice: true }, 400)) : asOwnerClient((db) => removeWaysIn(db, p.id, 400));
      // The account is empty once the first round is over.
      while ((await asOwner('select 1 from auth.accounts where user_id = $1', [p.id])).rowCount) await new Promise((r) => setTimeout(r, 20));
      await late(1);
      // And once more, just after the first look.
      while ((await asOwner('select 1 from auth.oauth_refresh_tokens where user_id = $1', [p.id])).rowCount) await new Promise((r) => setTimeout(r, 20));
      await late(2);
      await busy;
      for (const table of ['sessions', 'passkeys', 'oauth_consents', 'oauth_refresh_tokens']) expect((await asOwner(`select 1 from auth.${table} where user_id = $1`, [p.id])).rowCount, `${how}: ${table}`).toBe(0);
    }
  });

  it('ends a sign-in that was finishing at the same moment', async () => {
    const p = await person();
    const token = await askRecovery(p.email);
    const busy = recover(token, { lostDevice: true }, 400);
    await new Promise((r) => setTimeout(r, 200));
    const late = await createSession(p.id);
    await busy;
    expect((await asOwner('select 1 from auth.sessions where id = $1', [late.id])).rowCount).toBe(0);
  });
});

describe('an invitation by mail', () => {
  it('goes to that address only, proves it, and is in no answer to the owner', async () => {
    const o = await ownerOf('Tulp www.kwaad.example');
    const i = await inviteByMail(o);
    expect(i.made.url).toBeNull();
    const seen = JSON.stringify([i.made, await listMembers(o.ctx), (await asOwner('select i::text, l::text from invitations i, audit_log l where i.administration_id = $1 and l.administration_id = $1', [o.administrationId])).rows]);
    expect(seen).not.toContain(i.token);
    expect(linkIn(i.sent).pathname).toBe('/uitnodiging');
    expect((await mail.all()).filter((m) => m.text.includes(i.token)).map((m) => m.to)).toEqual([i.email]);
    // A name cannot put a link in a mail from us.
    expect(i.sent.text).not.toContain('www.kwaad');
    expect(i.sent.html).not.toContain('www.kwaad');
    await expect(registerWithPassword({ token: i.token, password: 'wachtwoord2026' }, null)).rejects.toThrow(/makkelijk/);
    await expect(registerWithPassword({ token: i.token, password: PASSWORD }, o.userId)).rejects.toThrow(/iemand anders/);
    expect(await registerWithPassword({ token: i.token, password: PASSWORD }, null)).toEqual({ email: i.email });
    const user = await asOwner<{ id: string; email_verified: boolean; two_factor_enabled: boolean }>('select id, email_verified, two_factor_enabled from auth.users where email = $1', [i.email]);
    expect(user.rows[0]).toMatchObject({ email_verified: true, two_factor_enabled: true });
    expect(await roleOf(o.administrationId, user.rows[0]!.id)).toBe('bookkeeper');
    expect((await mail.wait(o.email, /geaccepteerd/)).text).toContain(i.email);
    await enter(browser(), i.email);
    await expect(registerWithPassword({ token: i.token, password: OTHER }, null)).rejects.toThrow(/ongeldig/);
  });

  it('works with a passkey too, and works once', async () => {
    const o = await ownerOf('Passkey per mail');
    const i = await inviteByMail(o);
    const results = await Promise.allSettled([browser().register(createSoftPasskey(), i.token).then((r) => (r.ok ? r : Promise.reject(new Error('refused')))), registerWithPassword({ token: i.token, password: PASSWORD }, null)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await listMembers(o.ctx)).members).toHaveLength(2);
    await mail.wait(o.email, /geaccepteerd/);
  });

  it('sees an account that only has a password, also when nobody checked its address', async () => {
    const o = await ownerOf('Alleen een wachtwoord');
    const p = await person({ verified: false });
    const i = await inviteByMail(o, p.email);
    expect((await resolveInvitation(i.token))!.hasAccount).toBe(true);
    await expect(registerWithPassword({ token: i.token, password: OTHER }, null)).rejects.toThrow(/al een account/);
    expect((await browser().register(createSoftPasskey(), i.token)).status).toBe(400);
    expect((await signInWith(browser(), p.email)).status).toBe(200);
  });

  it('lets somebody with a password account sign in and accept, and never changes that account', async () => {
    const o = await ownerOf('Heeft al een account');
    const p = await person();
    const i = await inviteByMail(o, p.email);
    expect((await resolveInvitation(i.token))!.hasAccount).toBe(true);
    await expect(registerWithPassword({ token: i.token, password: OTHER }, null)).rejects.toThrow(/al een account/);
    expect((await browser().register(createSoftPasskey(), i.token)).status).toBe(400);
    const web = browser();
    await enter(web, p.email);
    await acceptInvitation(await ownerSession(web), { token: i.token });
    expect(await roleOf(o.administrationId, p.id)).toBe('bookkeeper');
    await mail.wait(o.email, /geaccepteerd/);
  });

  it('is mailed three times a day for one administration, sending again included', async () => {
    const o = await ownerOf('Drie per dag');
    const first = await inviteByMail(o);
    const again = await resendInvitation(o.ctx, o.session, { id: first.made.id });
    expect(again.url).toBeNull();
    const second = tokenIn(await mail.wait(first.email, INVITATION, 2));
    expect(await resolveInvitation(first.token)).toBeNull();
    expect(await resolveInvitation(second)).toMatchObject({ email: first.email });
    await inviteByMail(o);
    const refused = address();
    await expect(inviteMember(o.ctx, o.session, { name: 'Vier', email: refused, role: 'viewer' })).rejects.toThrow(/per dag 3/);
    await expect(resendInvitation(o.ctx, o.session, { id: again.id })).rejects.toThrow(/per dag 3/);
    expect(await mail.to(refused)).toEqual([]);
    // What was refused left the link that is there alone.
    expect(await resolveInvitation(second)).not.toBeNull();
    await inviteByMail(await ownerOf('Een andere administratie'));
    await asOwner(`update invitations set created_at = created_at - interval '25 hours' where administration_id = $1`, [o.administrationId]);
    await inviteByMail(o);
  });

  it('counts three also when they are asked for at the same moment', async () => {
    const o = await ownerOf('Tegelijk uitnodigen');
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => inviteMember(o.ctx, o.session, { name: 'x', email: address(), role: 'viewer' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
  });

  it('is not sent again for another administration, with an old sign-in, or once accepted', async () => {
    const [o, x] = [await ownerOf('Opnieuw'), await ownerOf('Van een ander')];
    const i = await inviteByMail(o);
    await expect(resendInvitation(x.ctx, x.session, { id: i.made.id })).rejects.toMatchObject({ code: 'not_found' });
    await expect(resendInvitation(o.ctx, await createSession(o.userId, { minutesAgo: 11 }), { id: i.made.id })).rejects.toMatchObject({ code: 'forbidden' });
    await registerWithPassword({ token: i.token, password: PASSWORD }, null);
    await expect(resendInvitation(o.ctx, o.session, { id: i.made.id })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('leaves nothing behind when the mail cannot be sent', async () => {
    const o = await ownerOf('Mail kapot');
    const dir = process.env.MAIL_DIR;
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // A port nobody listens on.
    Object.assign(process.env, { MAIL_DIR: '', SMTP_URL: 'smtp://geheim:geheimer@127.0.0.1:9', MAIL_FROM: 'Daelder <daelder@example.test>' });
    (await import('../../src/env')).resetEnvForTests();
    try {
      const to = address();
      await expect(inviteMember(o.ctx, o.session, { name: 'x', email: to, role: 'viewer' })).rejects.toThrow(/niet verstuurd/);
      const log = said.mock.calls.flat().join(' ');
      expect(log).toMatch(/not sent/);
      for (const secret of ['geheim', to]) expect(log).not.toContain(secret);
    } finally {
      said.mockRestore();
      Object.assign(process.env, { MAIL_DIR: dir, SMTP_URL: '', MAIL_FROM: '' });
      mail.on();
    }
    expect((await listMembers(o.ctx)).invitations).toEqual([]);
  });
});

describe('create-user', () => {
  it('sees a password as a way in, and takes it away with the rest', async () => {
    const p = await person({ verified: false });
    const known = await asOwnerClient((db) => findKnownUser(db, p.email));
    expect(known).toMatchObject({ password: true, passkeys: 0 });
    expect(needsChoice(known!)).toBe(true);
    await asOwnerClient((db) => removeWaysIn(db, p.id, 10));
    expect((await signInWith(browser(), p.email)).status).toBe(401);
    expect(await asOwnerClient((db) => findKnownUser(db, p.email))).toMatchObject({ password: false, verified: true });
  });
});

async function asOwnerClient<T>(fn: (db: import('pg').Client) => Promise<T>): Promise<T> {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
