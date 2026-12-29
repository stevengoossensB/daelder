import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { type AddressInfo, type Socket, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TLSSocket, getCACertificates, setDefaultCACertificates } from 'node:tls';

/** Answers instead of "ok": to a command, to the whole message (`message`). `drop` closes the connection, `silent` says nothing. */
export type Answers = { /** What it says it can do. */ can?: string; mail?: string; rcpt?: string; auth?: string; data?: string; message?: string };

/** A mail server as small as it can be. Keeps what it was told; `tls` is whether it offers STARTTLS. */
export async function mailServer(tls: { key: string; cert: string } | null, answers: Answers = {}) {
  const heard: { secure: boolean; line: string }[] = [];
  const talk = (socket: Socket, secure: boolean) => {
    const say = (answer: string) => (answer === 'drop' ? socket.destroy() : answer === 'silent' ? undefined : socket.write(`${answer}\r\n`));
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
            say(answers.message ?? '250 ok');
          }
        } else if (line.startsWith('EHLO')) socket.write(`250-hi\r\n${tls && !secure ? '250-STARTTLS\r\n' : ''}250 ${answers.can ?? 'AUTH PLAIN'}\r\n`);
        else if (line === 'STARTTLS' && tls) {
          socket.write('220 go\r\n');
          socket.removeAllListeners('data');
          talk(new TLSSocket(socket, { isServer: true, ...tls }), true);
          return;
        } else if (line.startsWith('AUTH')) say(answers.auth ?? '235 ok');
        else if (line.startsWith('MAIL') && answers.mail) say(answers.mail);
        else if (line.startsWith('RCPT') && answers.rcpt) say(answers.rcpt);
        else if (line === 'DATA' && answers.data) say(answers.data);
        else if (line === 'DATA') {
          data = true;
          socket.write('354 go\r\n');
        } else socket.write(line === 'QUIT' ? '221 bye\r\n' : line === 'STARTTLS' ? '502 no\r\n' : '250 ok\r\n');
      }
    });
  };
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.write('220 test\r\n');
    talk(socket, false);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  /** Breaks every connection, as when the network goes away. */
  const hangUp = () => sockets.forEach((s) => s.destroy());
  return { heard, hangUp, port: (server.address() as AddressInfo).port, close: () => new Promise((r) => server.close(r)) };
}
/** For localhost, signed by itself. */
export function certificate() {
  const dir = mkdtempSync(path.join(tmpdir(), 'daelder-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', `${dir}/key`, '-out', `${dir}/cert`], { stdio: 'ignore' });
  return { key: readFileSync(`${dir}/key`, 'utf8'), cert: readFileSync(`${dir}/cert`, 'utf8') };
}

/** Trusts this certificate in this process until the returned function is called. */
export function trust({ cert }: { cert: string }): () => void {
  const before = getCACertificates('default');
  setDefaultCACertificates([...before, cert]);
  return () => setDefaultCACertificates(before);
}
