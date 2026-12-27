import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface SeenRequest {
  path: string;
  headers: http.IncomingHttpHeaders;
  // The body as the SDK sent it; tests look into it freely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

/**
 * A local stand-in for the Anthropic and OpenAI APIs. The real SDKs talk to it through their base URL
 * variables, so requests and error handling are tested without a key, costs or a network.
 */
export async function startFakeAiApi() {
  const requests: SeenRequest[] = [];
  let reply: { status: number; body: unknown } = { status: 500, body: {} };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    requests.push({ path: req.url ?? '', headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') });
    // Retries of the SDK follow at once, so a test of a failing API stays fast.
    res.writeHead(reply.status, { 'content-type': 'application/json', 'retry-after-ms': '1' });
    res.end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    /** Every following request gets this answer. */
    replies(body: unknown, status = 200) {
      reply = { status, body };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A Messages API answer of Claude with `text` as its only content. */
export function claudeMessage(text: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    stop_reason: 'end_turn',
    stop_sequence: null,
    content: [{ type: 'text', text }],
    usage: { input_tokens: 11, output_tokens: 22 },
    ...overrides,
  };
}

/** A Responses API answer of OpenAI with `text` as its only content. */
export function openAiResponse(text: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 'resp_test',
    object: 'response',
    status: 'completed',
    model: 'gpt-6.1-terra-2026-10-01',
    output: [{ type: 'message', id: 'out_test', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
    usage: { input_tokens: 33, output_tokens: 44, total_tokens: 77 },
    ...overrides,
  };
}
