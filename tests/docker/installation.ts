import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { promisify } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { type SoftBrowser } from '../helpers/authenticator';

const exec = promisify(execFile);
export const ROOT = path.resolve(import.meta.dirname, '../..');
/** The tag of the image of this code, see playwright.docker.config.ts. */
export const NEW = process.env.DOCKER_TEST_TAG ?? 'docker-test';
const NEW_IMAGE = `ghcr.io/jelmerijff/daelder:${NEW}`;

export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A Compose project in a folder of its own, thrown away at the end. */
export class Installation {
  private constructor(
    readonly dir: string,
    readonly project: string,
    readonly port: number,
  ) {}

  static async create(): Promise<Installation> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'daelder-docker-'));
    await mkdir(path.join(dir, 'backups'));
    // The containers run as user 1000, whoever runs this test.
    await chmod(path.join(dir, 'backups'), 0o777);
    return new Installation(dir, `daelder-test-${randomUUID().slice(0, 8)}`, await freePort());
  }

  /** `version` is what DAELDER_VERSION would be; the files stay as they are. */
  async compose(args: string[], version: string = NEW): Promise<string> {
    const env = { ...process.env, COMPOSE_PROJECT_NAME: this.project, DAELDER_VERSION: version, FRUGALBIRD_VERSION: version };
    const { stdout } = await exec('docker', ['compose', ...args], { cwd: this.dir, env, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  }

  file(name: string): string {
    return path.join(this.dir, name);
  }

  read(name: string): Promise<string> {
    return readFile(this.file(name), 'utf8');
  }

  sql(query: string): Promise<string> {
    return this.compose(['exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'frugalbird', '-v', 'ON_ERROR_STOP=1', '-Atc', query]);
  }

  /** The page as the signed-in user sees it, in their only administration (chosen after signing in). */
  async page(browser: SoftBrowser, url: string): Promise<{ status: number; headers: Headers; html: string }> {
    await this.sql('update auth.sessions set active_administration_id = (select id from public.administrations limit 1)');
    const res = await browser.fetch(url);
    return { status: res.status, headers: res.headers, html: await res.text() };
  }

  async remove(): Promise<void> {
    await this.compose(['--profile', '*', 'down', '--volumes', '--remove-orphans', '--timeout', '1']);
    // The containers wrote the backups as user 1000.
    await chmod(this.file('backups'), 0o777);
    await exec('docker', ['run', '--rm', '-v', `${this.file('backups')}:/backups`, 'postgres:18', 'sh', '-c', 'rm -rf /backups/*']);
    await rm(this.dir, { recursive: true, force: true });
  }
}

/** An installation as someone made it with a released version: that Compose file and that .env. */
export async function installRelease(version: string, opts: { appUrl: string; authSecret?: string }): Promise<Installation> {
  const i = await Installation.create();
  const image = version === '0.1.0' ? 'ghcr.io/jelmerijff/frugalbird' : 'ghcr.io/jelmerijff/daelder';
  // The update of an old name comes from the same image under that name (see release.yml).
  await exec('docker', ['tag', NEW_IMAGE, `${image}:${NEW}`]);
  await writeFile(i.file('docker-compose.yml'), await readFile(path.join(ROOT, 'tests/fixtures/releases', version, 'docker-compose.yml')));
  const { stdout } = await exec('docker', ['run', '--rm', `${image}:${version}`, 'init', opts.appUrl]);
  await writeFile(
    i.file('.env'),
    stdout.replace(/^(DAELDER|FRUGALBIRD)_PORT=.*$/m, `$1_PORT=${i.port}`).replace(/^BETTER_AUTH_SECRET=.*$/m, (line) => (opts.authSecret ? `BETTER_AUTH_SECRET=${opts.authSecret}` : line)),
  );
  return i;
}

/** Trusts the certificate authority of a Caddy container, so that certificates are really checked. */
export async function trustCaddy(container: string): Promise<void> {
  const read = () => exec('docker', ['exec', container, 'cat', '/data/caddy/pki/authorities/local/root.crt']).then((r) => r.stdout, () => '');
  let root = '';
  for (let n = 0; n < 60 && !root; n++) {
    root = await read();
    if (!root) await new Promise((r) => setTimeout(r, 250));
  }
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), root]);
}

export async function mcpClient(origin: string, accessToken: string): Promise<Client> {
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  return client;
}

export { exec };

/** Waits until the network addresses of this computer stay the same: on Linux, new containers get theirs seconds after they start. */
export async function networkSettled(quietMs = 5000, timeoutMs = 40_000): Promise<void> {
  const addresses = () => JSON.stringify(Object.entries(os.networkInterfaces()).flatMap(([name, a]) => (a ?? []).map((x) => `${name} ${x.address}`)).sort());
  const end = Date.now() + timeoutMs;
  let last = addresses();
  let since = Date.now();
  while (Date.now() - since < quietMs && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const now = addresses();
    if (now !== last) [last, since] = [now, Date.now()];
  }
}
