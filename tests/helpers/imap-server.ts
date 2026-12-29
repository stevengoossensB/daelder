import type { AddressInfo } from 'node:net';
import { type TLSSocket, createServer } from 'node:tls';

/** An IMAP server that only knows one login and a few folders. */
export async function imapServer(tls: { key: string; cert: string }, login: { user: string; pass: string }) {
  const heard: string[] = [];
  const sockets: TLSSocket[] = [];
  const server = createServer(tls, (socket) => {
    sockets.push(socket);
    socket.on('error', () => undefined);
    const say = (line: string) => socket.write(`${line}\r\n`);
    const plain = Buffer.from(`\0${login.user}\0${login.pass}`).toString('base64');
    let waiting: string | null = null;
    let rest = '';
    const signedIn = (tag: string, ok: boolean) => say(ok ? `${tag} OK in` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
    say('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] hi');
    socket.on('data', (chunk) => {
      rest += chunk.toString();
      for (let at = rest.indexOf('\r\n'); at >= 0; at = rest.indexOf('\r\n')) {
        const line = rest.slice(0, at);
        rest = rest.slice(at + 2);
        heard.push(line);
        if (waiting) {
          signedIn(waiting, line === plain);
          waiting = null;
          continue;
        }
        const [tag = '', command = '', ...args] = line.split(' ');
        const name = command.toUpperCase();
        if (name === 'CAPABILITY') say('* CAPABILITY IMAP4rev1 AUTH=PLAIN');
        if (name === 'AUTHENTICATE') {
          if (args[1]) signedIn(tag, args[1] === plain);
          else {
            waiting = tag;
            say('+ ');
          }
          continue;
        }
        if (name === 'LOGIN') {
          signedIn(tag, line.includes(login.pass));
          continue;
        }
        if (name === 'LIST' && args.at(-1) === '""') say('* LIST (\\Noselect) "/" ""');
        else if (name === 'LIST') for (const f of ['() "/" "INBOX"', '(\\Noselect) "/" "[Gmail]"', '(\\All) "/" "[Gmail]/Alle berichten"', '() "/" "Facturen"', '() "/" "Facturen/Verwerkt"']) say(`* LIST ${f}`);
        if (name === 'LOGOUT') say('* BYE');
        say(`${tag} OK done`);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { heard, port: (server.address() as AddressInfo).port, close: () => new Promise<void>((r) => { sockets.forEach((s) => s.destroy()); server.close(() => r()); }) };
}
