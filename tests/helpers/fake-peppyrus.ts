import { randomUUID } from 'node:crypto';
import { type IncomingMessage, createServer } from 'node:http';
import { type AddressInfo } from 'node:net';

/** A stand-in for Peppyrus, made from its openapi.json (29-12-2026). All companies are invented. */

export const PEPPYRUS_KEY = 'sleutel-voor-de-test-1234';
export const OWN_ADDRESS = '0208:0999999922';
const DOCUMENT = (root: string) => `busdox-docid-qns::urn:oasis:names:specification:ubl:schema:xsd:${root}-2::${root}##urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0::2.1`;
const PROCESS = 'cenbii-procid-ubl::urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';

export interface FakeMessage {
  id: string;
  sender: string;
  recipient: string;
  direction: 'IN' | 'OUT';
  folder: 'Inbox' | 'Outbox' | 'Sent' | 'Failed';
  processType: string;
  documentType: string;
  fileContent: string;
  created: string;
  confirmed: boolean;
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startFakePeppyrus(port = 0) {
  const state = {
    messages: [] as FakeMessage[],
    /** Who is on Peppol, and which kinds of document they receive. */
    participants: new Map([['0208:0876543270', ['Invoice', 'CreditNote']], [OWN_ADDRESS, ['Invoice', 'CreditNote']]]),
    organization: { name: 'Frugal Test', VAT: 'BE0999999922' },
    own: { participantId: OWN_ADDRESS as string | null, canReceive: true, iSender: true },
    /** Where a message that is sent ends up. */
    folder: 'Outbox' as FakeMessage['folder'],
    /** What goes wrong with the next POST: refused, stored but the answer is lost, or lost before it is stored. */
    sendProblem: null as null | { status: number; body: unknown } | 'answer lost' | 'request lost',
    /** Ids that fail with a 500 when their contents are asked. */
    broken: new Set<string>(),
    confirmProblem: false,
    report: { validationRules: [{ id: 'R1', type: 'FATAL', location: '/', message: 'Ontvanger weigert het bestand.' }], transmissionRules: '' },
    requests: [] as string[],
  };
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url!, 'http://x');
      const path = url.pathname.replace(/^\/v1/, '');
      state.requests.push(`${req.method} ${path}`);
      const answer = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.headers['x-api-key'] !== PEPPYRUS_KEY) return answer(401, 'Unauthorized');
      if (path === '/organization/info') return answer(200, state.organization);
      if (path === '/organization/peppol') return answer(200, { participants: state.own });
      if (path === '/peppol/lookup') {
        const kinds = state.participants.get(url.searchParams.get('participantId')!);
        return kinds ? answer(200, { scheme: 'iso6523-actorid-upis', participantId: url.searchParams.get('participantId'), services: kinds.map((k) => ({ documentType: DOCUMENT(k), process: PROCESS, transportProfile: 'peppol-transport-as4-v2_0', endpoint: 'https://ap.example' })) }) : answer(404, 'Not found');
      }
      if (path === '/message' && req.method === 'POST') {
        const sent = JSON.parse(await bodyOf(req)) as Pick<FakeMessage, 'sender' | 'recipient' | 'processType' | 'documentType' | 'fileContent'>;
        const problem = state.sendProblem;
        state.sendProblem = null;
        if (problem === 'request lost') return req.socket.destroy();
        if (problem && problem !== 'answer lost') return answer(problem.status, problem.body);
        const m: FakeMessage = { id: randomUUID(), ...sent, direction: 'OUT', folder: state.folder, created: new Date().toISOString(), confirmed: false };
        state.messages.push(m);
        return problem === 'answer lost' ? req.socket.destroy() : answer(200, m);
      }
      if (path === '/message/list') {
        const q = url.searchParams;
        const all = state.messages.filter(
          (m) => m.folder.toUpperCase() === q.get('folder') && (!q.get('receiver') || m.recipient === q.get('receiver')) && (!q.get('confirmed') || String(m.confirmed) === q.get('confirmed')),
        );
        const [page, size] = [Number(q.get('page') ?? 1), Number(q.get('perPage') ?? 25)];
        return answer(200, { items: all.slice((page - 1) * size, page * size).map(({ fileContent: _, ...m }) => (void _, m)), meta: { pages: Math.ceil(all.length / size), currentPage: page, itemCount: all.length } });
      }
      const [, id, part] = /^\/message\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? [];
      const m = state.messages.find((x) => x.id === id);
      if (!m) return answer(404, 'Not found');
      if (part === 'report') return answer(200, state.report);
      if (part === 'confirm') {
        if (state.confirmProblem) return answer(500, 'Oops');
        if (m.confirmed) return answer(404, 'Already confirmed');
        m.confirmed = true;
        return answer(200, true);
      }
      return state.broken.has(m.id) ? answer(500, 'Oops') : answer(200, m);
    })();
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    state,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    /** Something a supplier sends. */
    deliver(bytes: Uint8Array | string, sender = '0208:0876543270'): FakeMessage {
      const m: FakeMessage = { id: randomUUID(), sender, recipient: OWN_ADDRESS, direction: 'IN', folder: 'Inbox', processType: PROCESS, documentType: DOCUMENT('Invoice'), fileContent: Buffer.from(bytes).toString('base64'), created: new Date().toISOString(), confirmed: false };
      state.messages.push(m);
      return m;
    },
    close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}
