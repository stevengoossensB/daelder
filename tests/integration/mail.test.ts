import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { type AddressInfo, type Socket, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, resetEnvForTests } from '../../src/env';
import { invitationMail } from '../../src/lib/account-mails';
import { type Mail, mailEnabled, mailHtml, mailText, plainName, sendMail } from '../../src/lib/mail';

const MAIL: Mail = { to: 'bo@example.test', subject: 'Je code', paragraphs: ['Je code is 123456.'] };

/** A mail server as small as it can be. Keeps what it was told; `tls` is whether it offers STARTTLS. */
async function mailServer(tls: { key: string; cert: string } | null) {
  const heard: { secure: boolean; line: string }[] = [];
  const talk = (socket: Socket, secure: boolean) => {
    let data = false;
    let rest = '';
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      rest += chunk.toString();
      for (let at = rest.indexOf('\r\n'); at >= 0; at = rest.indexOf('\r\n')) {
        const line = rest.slice(0, at);
        rest = rest.slice(at + 2);
        heard.push({ secure, line });
        if (data) {
          if (line === '.') {
            data = false;
            socket.write('250 ok\r\n');
          }
        } else if (line.startsWith('EHLO')) socket.write(`250-hi\r\n${tls && !secure ? '250-STARTTLS\r\n' : ''}250 AUTH PLAIN\r\n`);
        else if (line === 'STARTTLS' && tls) {
          socket.write('220 go\r\n');
          socket.removeAllListeners('data');
          talk(new TLSSocket(socket, { isServer: true, ...tls }), true);
          return;
        } else if (line.startsWith('AUTH')) socket.write('235 ok\r\n');
        else if (line === 'DATA') {
          data = true;
          socket.write('354 go\r\n');
        } else socket.write(line === 'QUIT' ? '221 bye\r\n' : line === 'STARTTLS' ? '502 no\r\n' : '250 ok\r\n');
      }
    });
  };
  const server = createServer((socket) => {
    socket.write('220 test\r\n');
    talk(socket, false);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { heard, port: (server.address() as AddressInfo).port, close: () => new Promise((r) => server.close(r)) };
}
function setUp(values: Record<string, string>) {
  Object.assign(process.env, { SMTP_URL: '', MAIL_FROM: '', MAIL_DIR: '' }, values);
  resetEnvForTests();
}
afterEach(() => setUp({}));

describe('sending', () => {
  it('never happens without TLS, and gives away neither the code nor the password', async () => {
    const server = await mailServer(null);
    setUp({ SMTP_URL: `smtp://gebruiker:heelgeheim@127.0.0.1:${server.port}`, MAIL_FROM: 'Daelder <d@example.test>' });
    const error = await sendMail(MAIL).then(() => null, (e: Error) => e);
    expect(error?.message).toMatch(/^Mail was not sent/);
    const told = server.heard.map((h) => h.line).join('\n');
    expect(told).toMatch(/EHLO/);
    for (const secret of ['123456', MAIL.to, 'AUTH', 'DATA']) expect(told, secret).not.toContain(secret);
    await server.close();
  });

  it('refuses a server whose certificate is not to be trusted', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'daelder-tls-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', `${dir}/key`, '-out', `${dir}/cert`], { stdio: 'ignore' });
    const server = await mailServer({ key: readFileSync(`${dir}/key`, 'utf8'), cert: readFileSync(`${dir}/cert`, 'utf8') });
    setUp({ SMTP_URL: `smtp://gebruiker:heelgeheim@localhost:${server.port}`, MAIL_FROM: 'Daelder <d@example.test>' });
    await expect(sendMail(MAIL)).rejects.toThrow(/^Mail was not sent/);
    expect(server.heard.some((h) => h.line.startsWith('AUTH'))).toBe(false);
    await server.close();
  });
});

describe('settings', () => {
  it('are both there or neither, and an error does not show them', () => {
    const refused = (values: Record<string, string>) => {
      setUp(values);
      try {
        env();
      } catch (e) {
        expect((e as Error).message).not.toContain('heelgeheim');
        return (e as Error).message;
      }
      return null;
    };
    const SMTP_URL = 'smtp://x:heelgeheim@example.test';
    expect(refused({})).toBeNull();
    expect(mailEnabled()).toBe(false);
    expect(refused({ SMTP_URL, MAIL_FROM: 'd@example.test' })).toBeNull();
    expect(mailEnabled()).toBe(true);
    expect(refused({ SMTP_URL })).toMatch(/MAIL_FROM/);
    expect(refused({ MAIL_FROM: 'd@example.test' })).toMatch(/MAIL_FROM/);
    expect(refused({ SMTP_URL: 'https://x:heelgeheim@example.test', MAIL_FROM: 'd@example.test' })).toMatch(/SMTP_URL/);
    vi.stubEnv('NODE_ENV', 'production');
    expect(refused({ MAIL_DIR: '/tmp/x' })).toMatch(/MAIL_DIR/);
    vi.unstubAllEnvs();
    expect(refused({ SMTP_URL, MAIL_FROM: 'd@example.test\r\nBcc: x@example.test' })).toMatch(/MAIL_FROM/);
  });
});

describe('a name in a mail to somebody else', () => {
  it('cannot hold a link, a second line or markup', () => {
    for (const [typed, shown] of [
      ['Bakkerij De Vries B.V.', 'Bakkerij De Vries B V.'],
      ['Win nu op www.kwaad.example/x', 'Win nu op www kwaad example x'],
      ['https://kwaad.example', 'https kwaad example'],
      ['a\r\nBcc: b@c.example', 'a Bcc b c example'],
      ['<a href="x">klik</a>', 'a href x klik a'],
      ['kwaad。example', 'kwaad example'],
      ['kwaad\u200b.\u200bexample', 'kwaad . example'],
      ['   ', 'onbekend'],
    ]) expect(plainName(typed!)).toBe(shown);
    expect([...plainName('é'.repeat(500))]).toHaveLength(80);
  });

  it('is shown as text, and the only link is to our own page', () => {
    const mail = invitationMail('bo@example.test', { invitedBy: '<b>Eva</b> & www.kwaad.example', administrationName: '"><img src=x>', role: 'viewer', token: 'abc', expiresOn: '3 januari 2027' });
    const html = mailHtml(mail);
    expect(html.match(/href="[^"]*"/g)).toEqual([`href="${process.env.APP_URL}/uitnodiging?token&#61;abc"`.replace('&#61;', '=')]);
    expect(html).not.toMatch(/<img|<b>|kwaad\.example/);
    expect(mailText(mail)).not.toMatch(/kwaad\.example/);
    expect(mail.subject).not.toContain('kwaad');
  });
});
