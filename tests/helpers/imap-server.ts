import type { AddressInfo } from 'node:net';
import { type TLSSocket, createServer } from 'node:tls';

/** An IMAP server that only knows one login, a few folders and the mails that a test puts in them. */
export async function imapServer(tls: { key: string; cert: string }, login: { user: string; pass: string }) {
  const heard: string[] = [];
  const mails: { uid: number; folder: string; raw: string }[] = [];
  const sockets: TLSSocket[] = [];
  const server = createServer(tls, (socket) => {
    sockets.push(socket);
    socket.on('error', () => undefined);
    const say = (line: string) => socket.write(`${line}\r\n`);
    const plain = Buffer.from(`\0${login.user}\0${login.pass}`).toString('base64');
    let waiting: string | null = null;
    let rest = '';
    let selected = '';
    const inFolder = () => mails.filter((m) => m.folder === selected);
    const signedIn = (tag: string, ok: boolean) => say(ok ? `${tag} OK in` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
    say('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN MOVE] hi');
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
        if (name === 'CAPABILITY') say('* CAPABILITY IMAP4rev1 AUTH=PLAIN MOVE');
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
        const text = line.replace(/"/g, '');
        if (name === 'SELECT' || name === 'EXAMINE') {
          selected = text.split(' ').slice(2).join(' ');
          if (!['INBOX', 'Facturen', 'Facturen/Verwerkt'].includes(selected)) {
            say(`${tag} NO [NONEXISTENT] Unknown Mailbox`);
            continue;
          }
          for (const l of ['FLAGS (\\Seen)', `${inFolder().length} EXISTS`, '0 RECENT', 'OK [UIDVALIDITY 7] ok', 'OK [UIDNEXT 100] ok']) say(`* ${l}`);
          say(`${tag} OK [READ-WRITE] done`);
          continue;
        }
        if (name === 'UID' && args[0]?.toUpperCase() === 'SEARCH') say(`* SEARCH ${inFolder().map((m) => m.uid).join(' ')}`.trimEnd());
        if (name === 'UID' && args[0]?.toUpperCase() === 'FETCH') {
          const all = inFolder();
          const at = all.findIndex((m) => String(m.uid) === args[1]);
          const m = all[at];
          const literal = m && Buffer.from(m.raw, 'latin1');
          if (m && /BODY/i.test(line)) {
            socket.write(`* ${at + 1} FETCH (UID ${m.uid} BODY[] {${literal!.length}}\r\n`);
            socket.write(literal!);
            say(')');
          } else if (m) say(`* ${at + 1} FETCH (UID ${m.uid} RFC822.SIZE ${literal!.length})`);
        }
        if (name === 'UID' && args[0]?.toUpperCase() === 'MOVE') {
          const m = inFolder().find((x) => String(x.uid) === args[1]);
          if (m) {
            m.folder = text.split(' ').slice(4).join(' ');
            say(`* OK [COPYUID 7 ${m.uid} ${m.uid}] moved`);
          }
        }
        if (name === 'LOGOUT') say('* BYE');
        say(`${tag} OK done`);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { heard, mails, port: (server.address() as AddressInfo).port, close: () => new Promise<void>((r) => { sockets.forEach((s) => s.destroy()); server.close(() => r()); }) };
}
