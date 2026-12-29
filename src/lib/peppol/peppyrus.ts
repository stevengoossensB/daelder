import { z } from 'zod';
import { type DeliveryState, type PeppolConnection, type PeppolProvider, PeppolProviderError } from './provider';

/** Peppyrus, https://api.peppyrus.be/v1/openapi.json, read on 29-12-2026. The key goes in a header and nowhere else. */

/** PEPPYRUS_URL is for the tests only: a stand-in on this computer. */
const baseUrl = (environment: PeppolConnection['environment']) => process.env.PEPPYRUS_URL || (environment === 'production' ? 'https://api.peppyrus.be/v1' : 'https://api.test.peppyrus.be/v1');

const TIMEOUT_MS = 60_000;
/** An invoice with large attachments, as base64 in JSON. */
const MAX_ANSWER_BYTES = 150 * 1024 * 1024;
/** Few, because the list can hold the files too. */
const INBOX_PAGE = 10;
const SENT_PAGE = 50;
const MAX_SENT_PAGES = 10;

const messageSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9-]{1,100}$/),
  sender: z.string().max(200),
  recipient: z.string().max(200).optional(),
  folder: z.string(),
  documentType: z.string().max(1000),
  fileContent: z.string().nullish(),
});
const listSchema = z.object({ items: z.array(messageSchema), meta: z.object({ pages: z.number() }) });
const organizationSchema = z.object({ name: z.string().nullish(), VAT: z.string().nullish() });
const ownParticipant = z.object({ participantId: z.string().nullish(), canReceive: z.boolean().nullish(), iSender: z.boolean().nullish(), isSender: z.boolean().nullish() });
// One object according to the documentation, under a name that says several.
const peppolSchema = z.object({ participants: z.union([ownParticipant, z.array(ownParticipant)]).nullish() });
const participantSchema = z.object({ services: z.array(z.object({ documentType: z.string(), process: z.string() })).nullish() });
const reportSchema = z.object({ validationRules: z.array(z.object({ type: z.string(), message: z.string().nullish() })).nullish(), transmissionRules: z.string().nullish() });

const STATUS: Record<string, DeliveryState['status']> = { outbox: 'accepted', sent: 'sent', failed: 'failed' };

/** Codes of a connection that was never made, so the request cannot have arrived. */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH']);

async function readAnswer(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_ANSWER_BYTES) throw new PeppolProviderError('Het antwoord van Peppyrus is te groot.', false);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The sentence Peppyrus gives with a refusal: a JSON string, or an object with a message. */
function refusalText(answer: string): string {
  let text = answer;
  try {
    const parsed = JSON.parse(answer) as unknown;
    const message = typeof parsed === 'string' ? parsed : (parsed as { message?: unknown } | null)?.message;
    if (typeof message !== 'string') return '';
    text = message;
  } catch {
    return '';
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

export function peppyrus({ environment, apiKey }: PeppolConnection): PeppolProvider {
  /** Null is a 404. */
  async function ask<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown): Promise<T | null> {
    let status: number;
    let answer: string;
    try {
      const response = await fetch(baseUrl(environment) + path, {
        method,
        headers: { 'x-api-key': apiKey, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        // The key goes to this address only.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      answer = await readAnswer(response);
    } catch (e) {
      if (e instanceof PeppolProviderError) throw e;
      const code = (e as { cause?: { code?: string } }).cause?.code ?? '';
      throw new PeppolProviderError('Peppyrus is niet bereikbaar. Controleer de internetverbinding of probeer het later opnieuw.', NOT_CONNECTED.has(code));
    }
    if (status === 404) return null;
    if (status === 401 || status === 403) throw new PeppolProviderError('Peppyrus weigert de API-sleutel. Controleer de sleutel en of hij bij de gekozen omgeving hoort.', true);
    if (status === 402) throw new PeppolProviderError('Peppyrus vraagt een betalend abonnement voor dit bericht. Kijk in je account bij Peppyrus.', true);
    if (status === 429) throw new PeppolProviderError('Peppyrus krijgt te veel verzoeken. Probeer het later opnieuw.', true);
    if (status >= 400 && status < 500 && status !== 408) {
      const text = refusalText(answer);
      throw new PeppolProviderError(`Peppyrus weigert dit${text ? `: ${text}` : '.'}`, true);
    }
    if (status < 200 || status >= 300) throw new PeppolProviderError('Er ging iets mis bij Peppyrus. Probeer het later opnieuw.', false);
    let parsed;
    try {
      parsed = schema.safeParse(JSON.parse(answer));
    } catch {
      parsed = null;
    }
    if (!parsed?.success) throw new PeppolProviderError('Peppyrus gaf een antwoord dat Daelder niet begrijpt.', false);
    return parsed.data;
  }

  const gone = () => new PeppolProviderError('Peppyrus kent dit bericht niet.', true);
  const message = async (id: string) => {
    const m = await ask(messageSchema, 'GET', `/message/${encodeURIComponent(id)}`);
    if (!m) throw gone();
    return m;
  };

  async function reasonOf(id: string): Promise<string | null> {
    try {
      const report = await ask(reportSchema, 'GET', `/message/${encodeURIComponent(id)}/report`);
      const fatal = (report?.validationRules ?? []).filter((r) => r.type === 'FATAL').map((r) => r.message);
      return [...fatal, report?.transmissionRules].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 500) || null;
    } catch {
      // That it failed is what counts.
      return null;
    }
  }

  async function stateOf(m: z.infer<typeof messageSchema>): Promise<DeliveryState> {
    const status = STATUS[m.folder.toLowerCase()];
    if (!status) throw new PeppolProviderError('Peppyrus gaf een status die Daelder niet kent.', false);
    return { messageId: m.id, status, reason: status === 'failed' ? await reasonOf(m.id) : null };
  }

  const list = async (query: Record<string, string>) => {
    const page = await ask(listSchema, 'GET', `/message/list?${new URLSearchParams(query)}`);
    return page ?? { items: [], meta: { pages: 0 } };
  };

  return {
    async account() {
      const [organization, peppol] = [await ask(organizationSchema, 'GET', '/organization/info'), await ask(peppolSchema, 'GET', '/organization/peppol')];
      const own = [peppol?.participants ?? []].flat()[0];
      return { companyName: organization?.name ?? null, vatNumber: organization?.VAT ?? null, participantId: own?.participantId || null, canSend: (own?.iSender ?? own?.isSender) !== false, canReceive: own?.canReceive !== false };
    },

    async lookup(participantId) {
      const found = await ask(participantSchema, 'GET', `/peppol/lookup?${new URLSearchParams({ participantId })}`);
      return found && (found.services ?? []);
    },

    async send({ content, ...identifiers }) {
      const m = await ask(messageSchema, 'POST', '/message', { ...identifiers, fileContent: Buffer.from(content).toString('base64') });
      if (!m) throw new PeppolProviderError('Peppyrus is niet bereikbaar op het verwachte adres.', true);
      try {
        return await stateOf(m);
      } catch {
        // It is there; a later look tells what became of it.
        return { messageId: m.id, status: 'accepted', reason: null };
      }
    },

    async delivery(messageId) {
      return stateOf(await message(messageId));
    },

    async sentTo(recipient) {
      const messageIds: string[] = [];
      let complete = true;
      for (const folder of ['OUTBOX', 'SENT', 'FAILED']) {
        for (let page = 1; ; page++) {
          const { items, meta } = await list({ folder, receiver: recipient, page: String(page), perPage: String(SENT_PAGE) });
          messageIds.push(...items.map((m) => m.id));
          if (page >= meta.pages || items.length === 0) break;
          if (page === MAX_SENT_PAGES) {
            complete = false;
            break;
          }
        }
      }
      return { messageIds: [...new Set(messageIds)], complete };
    },

    async unconfirmed() {
      const { items } = await list({ folder: 'INBOX', confirmed: 'false', page: '1', perPage: String(INBOX_PAGE) });
      return items.map(({ id, sender, documentType }) => ({ id, sender, documentType }));
    },

    async content(messageId) {
      const base64 = (await message(messageId)).fileContent?.replace(/\s/g, '') ?? '';
      if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new PeppolProviderError('Peppyrus gaf een bericht zonder leesbaar bestand.', false);
      return new Uint8Array(Buffer.from(base64, 'base64'));
    },

    async confirm(messageId) {
      // 404 is "already confirmed".
      await ask(z.unknown(), 'PATCH', `/message/${encodeURIComponent(messageId)}/confirm`);
    },
  };
}
