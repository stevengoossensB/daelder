import '../helpers/storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MicrosoftProblem } from '../../src/core/mail-settings';
import { resetEnvForTests } from '../../src/env';
import { sendInvoiceMail } from '../../src/lib/mail';
import { type MicrosoftError, redirectUri } from '../../src/lib/microsoft-mail';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { type Ctx, ServiceError } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { requestExport } from '../../src/services/export';
import { invoiceMailAvailable, mailInvoice, previewInvoiceMail } from '../../src/services/invoice-mails';
import {
  connectGmail, disconnectMailAccount, finishMicrosoftSignIn, getMailSettings, invoiceSender, listMailFolders, saveMailbox, saveSender, startMicrosoftSignIn, testSender,
} from '../../src/services/mail-accounts';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { FAKE_SECRET, startFakeMicrosoft } from '../helpers/fake-microsoft';
import { imapServer } from '../helpers/imap-server';
import { tenantWithRoles } from '../helpers/members';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';
import { certificate, mailServer, trust } from '../helpers/smtp-server';
import { readZip } from '../helpers/zip';

// BE68: an administration mails invoices from its own account and chooses the mailbox with purchase invoices. Against local
// stand-ins for Microsoft and Google.

const APP = 'https://boeken.example.test';
const PASSWORD = 'abcdefghijklmnop';
const SECRET = /access-|refresh-|abcdefghijklmnop|v1\./;
const own = certificate();
let distrust: () => void;
let ms: Awaited<ReturnType<typeof startFakeMicrosoft>>;
let A: Ctx;
let B: Ctx;

function set(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
  resetEnvForTests();
}

beforeAll(() => void (distrust = trust(own)));
beforeEach(async () => {
  ms = await startFakeMicrosoft();
  set({ MICROSOFT_LOGIN_URL: ms.url, MICROSOFT_GRAPH_URL: ms.url, MICROSOFT_CLIENT_ID: 'app-id', MICROSOFT_CLIENT_SECRET: FAKE_SECRET, MICROSOFT_TENANT_ID: 'tenant-id', APP_URL: APP });
  A = (await createTenant('Mail A')).ctx;
  B = (await createTenant('Mail B')).ctx;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  await ms.close();
});
afterAll(async () => {
  distrust();
  await closePdfBrowser();
});

const answerOf = (address: string) => {
  const q = new URL(address).searchParams;
  return { code: q.get('code'), state: q.get('state'), error: q.get('error') };
};
async function signIn(ctx: Ctx, read = false) {
  const { url, ticket } = await startMicrosoftSignIn(ctx, { read });
  await finishMicrosoftSignIn(ctx, ticket, answerOf(ms.approve(url)));
  return (await getMailSettings(ctx)).accounts.find((a) => a.provider === 'microsoft')!.id;
}
const problem = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e as MicrosoftError).problem as MicrosoftProblem | undefined);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof ServiceError ? e.message : String(e)));
/** The stored tokens count as old. */
const later = async <T>(ms: number, fn: () => Promise<T>) => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + ms);
  try {
    return await fn();
  } finally {
    clock.mockRestore();
  }
};
const refreshes = () => ms.requests.filter((r) => r.form.grant_type === 'refresh_token').length;

describe('signing in with Microsoft', () => {
  it('asks only for sending, unless the mailbox is read too, with PKCE and the address of the app', async () => {
    const { url, ticket } = await startMicrosoftSignIn(A, { read: false });
    const u = new URL(url);
    expect(u.pathname).toBe('/tenant-id/oauth2/v2.0/authorize');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ client_id: 'app-id', response_type: 'code', redirect_uri: `${APP}/instellingen/e-mail/microsoft`, code_challenge_method: 'S256' });
    expect(u.searchParams.get('scope')).toMatch(/Mail\.Send .*Mail\.Send\.Shared$/);
    expect(u.searchParams.get('scope')).not.toContain('ReadWrite');
    expect(ticket).not.toContain(u.searchParams.get('state'));
    expect(new URL((await startMicrosoftSignIn(A, { read: true })).url).searchParams.get('scope')).toContain('Mail.ReadWrite.Shared');
  });

  it.each([['https://boeken.example.test/', true], ['http://localhost:3100', true], ['http://127.0.0.1:3100', false], ['http://192.168.1.5:3100', false]])('on %s: %s', (address, works) => {
    set({ APP_URL: address });
    expect(redirectUri() !== null).toBe(works);
  });

  it('is refused without an app registration', async () => {
    set({ MICROSOFT_CLIENT_ID: '', MICROSOFT_CLIENT_SECRET: '' });
    expect(await refusal(startMicrosoftSignIn(A, { read: false }))).toContain('app-registratie');
    set({ MICROSOFT_CLIENT_ID: 'app-id' });
    await expect(startMicrosoftSignIn(A, { read: false })).rejects.toThrow(/MICROSOFT_CLIENT_SECRET/);
  });

  it('keeps the tokens encrypted and out of everything', async () => {
    const id = await signIn(A, true);
    const settings = await getMailSettings(A);
    expect(settings.accounts).toEqual([{ id, provider: 'microsoft', email: 'eva@example.test', mayRead: true, ready: true }]);
    expect(JSON.stringify(settings)).not.toMatch(SECRET);
    const [row] = (await asOwner(`select * from mail_accounts where administration_id = $1`, [A.administrationId])).rows;
    expect(row!.secret_encrypted).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toMatch(/access-|refresh-/);
    expect(JSON.stringify((await asOwner(`select * from audit_log where administration_id = $1`, [A.administrationId])).rows)).not.toMatch(/access-|refresh-|v1\.|eva@/);
    const file = await readDocument(A, (await requestExport(A, { kind: 'tables_csv' })).id);
    const csv = Buffer.from(readZip(file.bytes).get('mail_accounts.csv')!).toString('utf8');
    expect(csv).toContain('eva@example.test');
    expect(csv).not.toMatch(/secret_encrypted|v1\./);
  });

  it('refuses a wrong state, a second use, another administration and no cookie', async () => {
    const { url, ticket } = await startMicrosoftSignIn(A, { read: false });
    const good = answerOf(ms.approve(url));
    expect(await problem(finishMicrosoftSignIn(A, ticket, { ...good, state: 'x' }))).toBe('expired');
    expect(await problem(finishMicrosoftSignIn(A, undefined, good))).toBe('expired');
    expect(await problem(finishMicrosoftSignIn(B, ticket, good))).toBe('expired');
    expect(await problem(later(11 * 60_000, () => finishMicrosoftSignIn(A, ticket, good)))).toBe('expired');
    expect(await problem(finishMicrosoftSignIn(A, ticket, { ...good, code: null, error: 'access_denied' }))).toBe('declined');
    await finishMicrosoftSignIn(A, ticket, good);
    expect(await problem(finishMicrosoftSignIn(A, ticket, good))).toBe('failed');
    expect((await getMailSettings(B)).accounts).toEqual([]);
  });

  it.each<[string, () => void, MicrosoftProblem]>([
    ['a permission is missing', () => (ms.options.scope = 'https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send'), 'incomplete'],
    ['the account has no address', () => (ms.options.email = null), 'mailbox'],
    ['the client secret is wrong', () => (ms.options.tokenError = { status: 401, error: 'invalid_client' }), 'app'],
    ['Microsoft is down', () => (ms.options.tokenError = { status: 503, error: 'temporarily_unavailable' }), 'unreachable'],
  ])('connects nothing when %s', async (_, change, expected) => {
    change();
    expect(await problem(signIn(A))).toBe(expected);
    expect((await getMailSettings(A)).accounts).toEqual([]);
  });

  it('takes the short names of the permissions too', async () => {
    ms.options.scope = 'Mail.Send Mail.Send.Shared User.Read';
    await signIn(A);
    expect((await getMailSettings(A)).accounts).toHaveLength(1);
  });
});

describe('mailing an invoice through Office 365', () => {
  async function invoice(ctx: Ctx, name = 'Mail A') {
    await completeSeller(ctx, name);
    return (await finalInvoice(ctx, (await dutchCustomer(ctx, { email: 'klant@example.test' })).id)).id;
  }
  async function send(ctx: Ctx, invoiceId: string) {
    const { to, subject, body, sequenceNo } = await previewInvoiceMail(ctx, invoiceId);
    return mailInvoice(ctx, { invoiceId, to, subject, body, sequenceNo });
  }

  it('uses the sender that was chosen, and leaves the other administration as it was', async () => {
    const id = await invoice(A);
    expect(await invoiceMailAvailable(A)).toBe(false);
    const accountId = await signIn(A);
    expect(await invoiceMailAvailable(A)).toBe(false);
    await saveSender(A, { accountId, fromAddress: 'facturen@example.test', fromName: 'Team Facturen', replyTo: 'vragen@example.test' });
    expect(await previewInvoiceMail(A, id)).toMatchObject({ from: 'facturen@example.test', fromName: 'Team Facturen', replyTo: 'vragen@example.test' });
    expect(await send(A, id)).toEqual({ status: 'sent', problem: null });
    const [mail] = ms.mails();
    expect(mail).toMatchObject({
      from: { emailAddress: { address: 'facturen@example.test', name: 'Team Facturen' } },
      toRecipients: [{ emailAddress: { address: 'klant@example.test' } }],
      replyTo: [{ emailAddress: { address: 'vragen@example.test' } }],
      body: { contentType: 'text' },
    });
    const [pdf] = mail!.attachments as { name: string; contentBytes: string }[];
    expect(pdf!.name).toMatch(/\.pdf$/);
    expect(Buffer.from(pdf!.contentBytes, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(await invoiceMailAvailable(B)).toBe(false);
    expect((await getMailSettings(B)).sender).toBeNull();
  });

  it('fills in the account, the company name and the company address by itself', async () => {
    const id = await invoice(A);
    const settings = await saveSender(A, { accountId: await signIn(A) });
    expect(settings.sender).toMatchObject({ fromAddress: 'eva@example.test', fromName: null, replyTo: null });
    expect(await previewInvoiceMail(A, id)).toMatchObject({ from: 'eva@example.test', fromName: 'Mail A Eenmanszaak', replyTo: 'factuur@example.test' });
  });

  it.each([
    [{ status: 403, code: 'ErrorSendAsDenied' }, { status: 'failed', problem: expect.stringContaining('afzenderadres') }],
    [{ status: 400, code: 'ErrorInvalidRecipients' }, { status: 'failed', problem: expect.stringContaining('klant') }],
    [{ status: 413, code: 'RequestTooLarge' }, { status: 'failed', problem: expect.stringContaining('geweigerd') }],
    [{ status: 504, code: 'Timeout' }, { status: 'unknown', problem: expect.any(String) }],
    ['drop' as const, { status: 'unknown', problem: expect.any(String) }],
  ])('tells what happened after %j, and offers the mail once', async (answer, expected) => {
    const id = await invoice(A);
    await saveSender(A, { accountId: await signIn(A) });
    ms.options.send = answer;
    expect(await send(A, id)).toEqual(expected);
    expect(ms.mails()).toHaveLength(1);
  });

  it('certainly did not go out when Microsoft cannot be reached', async () => {
    const mail = { to: 'a@example.test', fromName: 'A', replyTo: 'a@example.test', subject: 'x', text: 'x' };
    const gone = await startFakeMicrosoft();
    await gone.close();
    set({ MICROSOFT_GRAPH_URL: gone.url });
    expect(await sendInvoiceMail({ url: async () => 'access', from: 'a@example.test', perDay: 1 }, mail)).toEqual({ status: 'failed', failure: 'connection' });
  });

  it('renews the tokens once for calls at the same time, and goes on with the old refresh token when no new one comes', async () => {
    await saveSender(A, { accountId: await signIn(A) });
    await later(2 * 3600_000, async () => {
      const [x, y] = await Promise.all([invoiceSender(A), invoiceSender(A)]);
      await Promise.all([x!.check(), y!.check()]);
      expect(refreshes()).toBe(1);
    });
    ms.options.rotate = false;
    await later(5 * 3600_000, async () => (await invoiceSender(A))!.check());
    await later(9 * 3600_000, async () => (await invoiceSender(A))!.check());
    expect(refreshes()).toBe(3);
  });

  it('asks for a new token when Microsoft refuses one before its time', async () => {
    const id = await invoice(A);
    await saveSender(A, { accountId: await signIn(A) });
    ms.live.access.clear();
    expect((await send(A, id)).status).toBe('sent');
    expect(refreshes()).toBe(1);
  });

  it('says that somebody has to sign in again, stores no mail and never falls back to the server', async () => {
    const id = await invoice(A);
    const accountId = await signIn(A);
    await saveSender(A, { accountId });
    set({ SMTP_URL: 'smtp://x:y@127.0.0.1:9', MAIL_FROM: 'server@example.test' });
    ms.live.refresh.clear();
    ms.live.access.clear();
    expect(await refusal(later(2 * 3600_000, () => send(A, id)))).toContain('meldt zich opnieuw aan');
    expect((await getMailSettings(A)).accounts[0]).toMatchObject({ ready: false });
    expect(await refusal(send(A, id))).toContain('meldt zich opnieuw aan');
    expect((await asOwner(`select 1 from invoice_emails where sales_invoice_id = $1`, [id])).rowCount).toBe(0);
    // Signing in again keeps what the account was used for.
    expect(await signIn(A)).toBe(accountId);
    expect((await send(A, id)).status).toBe('sent');
  });

  it('is told that the client secret expired, and the account stays connected', async () => {
    await saveSender(A, { accountId: await signIn(A) });
    ms.options.tokenError = { status: 401, error: 'invalid_client' };
    expect(await refusal(later(2 * 3600_000, async () => (await invoiceSender(A))!.check()))).toContain('clientgeheim');
    expect((await getMailSettings(A)).accounts[0]).toMatchObject({ ready: true });
  });

  it('stays off when the installation mails no invoices', async () => {
    await saveSender(A, { accountId: await signIn(A) });
    expect(await invoiceMailAvailable(A)).toBe(true);
    set({ INVOICE_MAILS_PER_DAY: '0' });
    expect(await invoiceMailAvailable(A)).toBe(false);
  });

  it('goes back to the server after disconnecting', async () => {
    const accountId = await signIn(A, true);
    await saveSender(A, { accountId });
    set({ SMTP_URL: 'smtp://x:y@example.test', MAIL_FROM: 'Server <server@example.test>' });
    expect((await invoiceSender(A))!.from).toBe('eva@example.test');
    expect(await disconnectMailAccount(A, { id: accountId })).toMatchObject({ accounts: [], sender: null, serverFrom: 'server@example.test' });
    expect((await asOwner(`select 1 from mail_accounts where administration_id = $1`, [A.administrationId])).rowCount).toBe(0);
    expect((await invoiceSender(A))!.from).toBe('server@example.test');
  });
});

describe('a test mail', () => {
  it('goes to the owner who asks for it, also before saving', async () => {
    const accountId = await signIn(A);
    const to = await testSender(A, { accountId, fromAddress: 'facturen@example.test' });
    expect(to).toBe((await getMailSettings(A)).ownEmail);
    const [mail] = ms.mails();
    expect(mail).toMatchObject({ toRecipients: [{ emailAddress: { address: to } }], from: { emailAddress: { address: 'facturen@example.test' } }, attachments: [] });
    expect((await getMailSettings(A)).sender).toBeNull();
  });
  it('explains a refused sender', async () => {
    const accountId = await signIn(A);
    ms.options.send = { status: 403, code: 'ErrorSendAsDenied' };
    expect(await refusal(testSender(A, { accountId, fromAddress: 'ander@example.test' }))).toBe('eva@example.test mag niet versturen vanaf ander@example.test. Een beheerder van Office 365 geeft daarvoor het recht Verzenden als.');
  });
  it('is not sent with a sender that is no address', async () => {
    const accountId = await signIn(A);
    expect(await refusal(testSender(A, { accountId, fromAddress: 'a@example.test, b@example.test' }))).toContain('Afzenderadres');
    expect(ms.mails()).toEqual([]);
  });
});

describe('the mailbox with purchase invoices', () => {
  it('shows the folders with their path, over more pages, and changes nothing at Microsoft', async () => {
    const accountId = await signIn(A, true);
    expect(await listMailFolders(A, { accountId })).toEqual([{ id: 'inbox', name: 'Postvak IN' }, { id: 'verwerkt', name: 'Verwerkt' }, { id: 'inbox/facturen=', name: 'Postvak IN / Facturen' }]);
    expect((await listMailFolders(A, { accountId, mailbox: 'Facturen@example.test' }))[0]!.name).toBe('Gedeeld');
    expect(await refusal(listMailFolders(A, { accountId, mailbox: 'directie@example.test' }))).toContain('geen toegang tot de mailbox directie@example.test');
  });

  it('keeps two different folders that exist', async () => {
    const accountId = await signIn(A, true);
    const saved = await saveMailbox(A, { accountId, mailbox: 'facturen@example.test', folderId: 'inbox', processedFolderId: 'verwerkt' });
    expect(saved.mailbox).toEqual({ accountId, mailbox: 'facturen@example.test', folder: { id: 'inbox', name: 'Gedeeld' }, processed: { id: 'verwerkt', name: 'Verwerkt' }, collect: false, checkedAt: null, problem: null });
    expect(await refusal(saveMailbox(A, { accountId, folderId: 'inbox', processedFolderId: 'inbox' }))).toContain('andere map');
    expect(await refusal(saveMailbox(A, { accountId, folderId: 'inbox', processedFolderId: 'weg' }))).toContain('Kies de map');
    expect((await getMailSettings(A)).mailbox).toEqual(saved.mailbox);
    // The sender is another choice.
    expect(saved.sender).toBeNull();
    expect((await saveMailbox(A, { accountId: null })).mailbox).toBeNull();
  });

  it('is not opened for an account that may only send', async () => {
    const accountId = await signIn(A);
    expect(await refusal(listMailFolders(A, { accountId }))).toContain('mag de mailbox');
  });
});

describe('Gmail', () => {
  const email = 'eva@gmail.example.test';

  it('connects with an app password, sends through its server and shows its folders', async () => {
    const [smtp, imap] = [await mailServer(own), await imapServer(own, { user: email, pass: PASSWORD })];
    try {
      set({ GMAIL_SMTP_URL: `smtp://localhost:${smtp.port}`, GMAIL_IMAP_URL: `imaps://localhost:${imap.port}` });
      const settings = await connectGmail(A, { email: ` ${email} `, password: 'abcd efgh ijkl mnop' });
      expect(JSON.stringify(settings)).not.toMatch(SECRET);
      const accountId = settings.accounts[0]!.id;
      expect(settings.accounts).toEqual([{ id: accountId, provider: 'gmail', email, mayRead: true, ready: true }]);
      await testSender(A, { accountId, fromAddress: 'facturen@example.test' });
      const lines = smtp.heard.map((h) => h.line);
      expect(lines).toContain(`AUTH PLAIN ${Buffer.from(`\0${email}\0${PASSWORD}`).toString('base64')}`);
      expect(lines.some((l) => l.startsWith('MAIL FROM:<facturen@example.test>'))).toBe(true);
      // Nothing of the login before the connection was encrypted.
      expect(smtp.heard.filter((h) => !h.secure).some((h) => h.line.startsWith('AUTH'))).toBe(false);
      expect(await listMailFolders(A, { accountId })).toEqual(expect.arrayContaining([{ id: 'INBOX', name: 'INBOX' }, { id: 'Facturen/Verwerkt', name: 'Facturen / Verwerkt' }]));
      expect((await listMailFolders(A, { accountId })).map((f) => f.id)).not.toContain('[Gmail]');
      expect(await refusal(listMailFolders(A, { accountId, mailbox: 'ander@example.test' }))).toContain('alleen bij Office 365');
    } finally {
      await Promise.all([smtp.close(), imap.close()]);
    }
  });

  it('keeps nothing when Google refuses the login, or when it is the normal password', async () => {
    const smtp = await mailServer(own, { auth: '535 nee' });
    try {
      set({ GMAIL_SMTP_URL: `smtp://localhost:${smtp.port}` });
      expect(await refusal(connectGmail(A, { email, password: 'mijn wachtwoord 1' }))).toContain('16 letters');
      expect(smtp.heard).toEqual([]);
      expect(await refusal(connectGmail(A, { email, password: PASSWORD }))).toContain('accepteert deze aanmelding niet');
      expect((await getMailSettings(A)).accounts).toEqual([]);
    } finally {
      await smtp.close();
    }
  });
});

describe('who may do this', () => {
  it('one administration never sees, uses or changes the account of another', async () => {
    const id = await signIn(A, true);
    await saveSender(A, { accountId: id });
    for (const attempt of [() => saveSender(B, { accountId: id }), () => testSender(B, { accountId: id }), () => listMailFolders(B, { accountId: id }), () => disconnectMailAccount(B, { id })]) expect(await refusal(attempt())).toMatch(/niet gevonden/i);
    const failed = await inAppTransaction(B, async (q) => {
      for (const table of ['mail_accounts', 'mail_settings']) {
        expect((await q.query(`select 1 from ${table}`)).rowCount, table).toBe(0);
        expect((await q.query(`update ${table} set updated_at = now()`)).rowCount, table).toBe(0);
        expect((await q.query(`delete from ${table}`)).rowCount, table).toBe(0);
      }
    });
    expect(failed).toBeUndefined();
    expect((await getMailSettings(A)).sender).toMatchObject({ accountId: id });
  });

  it('only an owner, while others mail with the account', async () => {
    const { people } = await tenantWithRoles('Mail rollen');
    const accountId = await signIn(people.owner.ctx, true);
    await saveSender(people.owner.ctx, { accountId });
    for (const ctx of [people.bookkeeper.ctx, people.preparer.ctx, people.viewer.ctx]) {
      for (const attempt of [() => getMailSettings(ctx), () => startMicrosoftSignIn(ctx, { read: false }), () => testSender(ctx, { accountId }), () => listMailFolders(ctx, { accountId }), () => saveMailbox(ctx, { accountId: null }), () => disconnectMailAccount(ctx, { id: accountId })]) await expect(attempt()).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect((await invoiceSender(people.bookkeeper.ctx))!.from).toBe('eva@example.test');
  });

  it('cannot open a secret that was moved to another administration', async () => {
    await signIn(A);
    await signIn(B);
    await asOwner(`update mail_accounts set secret_encrypted = (select secret_encrypted from mail_accounts where administration_id = $1) where administration_id = $2`, [A.administrationId, B.administrationId]);
    expect((await getMailSettings(B)).accounts[0]!.ready).toBe(false);
  });
});
