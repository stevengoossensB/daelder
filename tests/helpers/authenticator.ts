import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

/** A passkey in software, for tests without a browser: ES256, attestation "none", user verified. */
export interface SoftPasskey {
  id: string;
  /** PKCS#8 DER in base64url. Only ever for invented accounts. */
  privateKey: string;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest();

export function createSoftPasskey(): SoftPasskey {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { id: b64(randomBytes(32)), privateKey: b64(privateKey.export({ type: 'pkcs8', format: 'der' })) };
}

const keyOf = (passkey: SoftPasskey): KeyObject => createPrivateKey({ key: Buffer.from(passkey.privateKey, 'base64url'), format: 'der', type: 'pkcs8' });

/** The public key as a COSE map in CBOR: {1: 2, 3: -7, -1: 1, -2: x, -3: y}. */
export function cosePublicKey(passkey: SoftPasskey): Buffer {
  const jwk = createPublicKey(keyOf(passkey)).export({ format: 'jwk' });
  const coordinate = (v: string | undefined) => Buffer.concat([Buffer.from([0x58, 32]), Buffer.from(v ?? '', 'base64url')]);
  return Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]), coordinate(jwk.x), Buffer.from([0x22]), coordinate(jwk.y)]);
}

function clientData(type: string, challenge: string, origin: string): Buffer {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}

function authenticatorData(rpId: string, flags: number, counter: number, rest: Uint8Array = Buffer.alloc(0)): Buffer {
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter);
  return Buffer.concat([sha256(rpId), Buffer.from([flags]), count, rest]);
}

/** The browser's answer to registration options. */
export function registrationResponse(passkey: SoftPasskey, options: { challenge: string; rp: { id?: string } }, origin: string) {
  const id = Buffer.from(passkey.id, 'base64url');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(id.length);
  const data = authenticatorData(options.rp.id ?? '', 0x45, 0, Buffer.concat([Buffer.alloc(16), length, id, cosePublicKey(passkey)]));
  // {"fmt": "none", "attStmt": {}, "authData": bytes}
  const size = Buffer.alloc(2);
  size.writeUInt16BE(data.length);
  const attestation = Buffer.concat([Buffer.from([0xa3, 0x63]), Buffer.from('fmt'), Buffer.from([0x64]), Buffer.from('none'), Buffer.from([0x67]), Buffer.from('attStmt'), Buffer.from([0xa0, 0x68]), Buffer.from('authData'), Buffer.from([0x59]), size, data]);
  return {
    id: passkey.id,
    rawId: passkey.id,
    type: 'public-key',
    clientExtensionResults: {},
    response: { clientDataJSON: b64(clientData('webauthn.create', options.challenge, origin)), attestationObject: b64(attestation), transports: ['internal'] },
  };
}

/** The browser's answer to sign-in options. */
export function authenticationResponse(passkey: SoftPasskey, options: { challenge: string; rpId?: string }, origin: string) {
  const data = authenticatorData(options.rpId ?? '', 0x05, 0);
  const client = clientData('webauthn.get', options.challenge, origin);
  const signature = sign('sha256', Buffer.concat([data, sha256(client)]), keyOf(passkey));
  return {
    id: passkey.id,
    rawId: passkey.id,
    type: 'public-key',
    clientExtensionResults: {},
    response: { clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(signature) },
  };
}

/** Keeps cookies between requests, like a browser on one site. `target` is where the server listens, `origin` its public address. */
export class SoftBrowser {
  cookies = new Map<string, string>();
  constructor(
    readonly origin: string,
    readonly target = origin,
    readonly headers: Record<string, string> = {},
    private readonly send: typeof fetch = fetch,
  ) {}

  async fetch(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
    const res = await this.send(new URL(path, this.target), {
      ...init,
      redirect: 'manual',
      headers: { origin: this.origin, ...this.headers, ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...init.headers },
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair = ''] = c.split(';');
      const at = pair.indexOf('=');
      if (/max-age=0/i.test(c)) this.cookies.delete(pair.slice(0, at));
      else this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return res;
  }

  post(path: string, body: unknown): Promise<Response> {
    return this.fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }

  /** Registers the passkey: with a registration link (`token`), or as the signed-in user. */
  async register(passkey: SoftPasskey, token?: string): Promise<Response> {
    const options = await this.fetch(`/api/auth/passkey/generate-register-options${token ? `?context=${token}` : ''}`);
    if (!options.ok) return options;
    const response = registrationResponse(passkey, (await options.json()) as { challenge: string; rp: { id?: string } }, this.origin);
    return this.post('/api/auth/passkey/verify-registration', { response, name: 'Test' });
  }

  async signIn(passkey: SoftPasskey): Promise<Response> {
    const options = await this.fetch('/api/auth/passkey/generate-authenticate-options');
    if (!options.ok) return options;
    const response = authenticationResponse(passkey, (await options.json()) as { challenge: string; rpId?: string }, this.origin);
    return this.post('/api/auth/passkey/verify-authentication', { response });
  }

  async session(): Promise<{ session: { id: string; userId: string; createdAt: string; expiresAt: string }; user: { id: string } } | null> {
    return (await (await this.fetch('/api/auth/get-session')).json()) as never;
  }
}
