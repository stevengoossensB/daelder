import { randomBytes, randomUUID } from 'node:crypto';
import { appendFile, cp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { tokenInLink } from '../../src/lib/one-time-link';
import { SoftBrowser, createSoftPasskey } from '../helpers/authenticator';
import { Installation, NEW, ROOT, exec } from './installation';

// The management link in a real installation (docs/beheerkoppeling.md): not there until somebody turns it on, and
// then in a container of its own that knows nothing of the app, while the app knows nothing of the link.

const role = `select count(*) from pg_roles where rolname = 'frugalbird_management'`;

/** The names of the variables the main process of a service really has. */
async function variables(i: Installation, service: string): Promise<string[]> {
  const out = await i.compose(['exec', '-T', service, 'sh', '-c', `tr '\\0' '\\n' < /proc/1/environ | cut -d= -f1`]);
  return out.split('\n').filter(Boolean);
}

test('off by default; turned on it makes, freezes and deletes an administration', async () => {
  const i = await Installation.create();
  try {
    await cp(path.join(ROOT, 'deploy/docker-compose.yml'), i.file('docker-compose.yml'));
    const { stdout } = await exec('docker', ['run', '--rm', `ghcr.io/jelmerijff/daelder:${NEW}`, 'init', `http://localhost:${i.port}`]);
    await writeFile(i.file('.env'), stdout);
    await i.compose(['up', '-d', '--wait', '--pull', 'never']);
    expect((await i.compose(['ps', '--all', '--services'])).trim().split('\n').sort()).toEqual(['app', 'backup', 'db']);
    expect((await i.sql(role)).trim()).toBe('0');

    const [password, key] = [randomBytes(24).toString('hex'), randomBytes(32).toString('hex')];
    await appendFile(i.file('.env'), `COMPOSE_PROFILES=management\nDATABASE_MANAGEMENT_URL=postgres://frugalbird_management:${password}@db:5432/frugalbird\nMANAGEMENT_KEY=${key}\n`);
    await i.compose(['up', '-d', '--pull', 'never']);
    await expect.poll(() => i.compose(['logs', 'management']), { timeout: 60_000 }).toContain('The management link listens on 0.0.0.0:3001.');
    expect((await i.sql(role)).trim()).toBe('1');
    expect((await exec('docker', ['port', `${i.project}-management-1`])).stdout.trim()).toBe('');

    // Each knows only what it needs.
    const [app, link] = [await variables(i, 'app'), await variables(i, 'management')];
    expect(app).toContain('BETTER_AUTH_SECRET');
    for (const name of ['MANAGEMENT_KEY', 'DATABASE_MANAGEMENT_URL', 'DATABASE_OWNER_URL', 'POSTGRES_PASSWORD']) expect(app).not.toContain(name);
    expect(link).toEqual(expect.arrayContaining(['MANAGEMENT_KEY', 'DATABASE_MANAGEMENT_URL', 'APP_URL']));
    for (const name of ['BETTER_AUTH_SECRET', 'DATABASE_SUPERUSER_URL', 'DATABASE_OWNER_URL', 'DATABASE_APP_URL', 'DATABASE_AUTH_URL', 'DATABASE_BACKUP_URL', 'POSTGRES_PASSWORD', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) expect(link).not.toContain(name);

    // As another program in the same network.
    const ask = async (method: string, url: string, body?: unknown) => {
      const code = `fetch('http://management:3001${url}', { method: '${method}', headers: { authorization: 'Bearer ${key}', 'idempotency-key': '${randomUUID()}' }, body: ${body === undefined ? 'undefined' : `JSON.stringify(${JSON.stringify(body)})`} }).then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.json() })))`;
      return JSON.parse(await i.compose(['exec', '-T', 'app', 'node', '-e', code])) as { status: number; body: Record<string, string> };
    };
    const made = await ask('POST', '/v1/administrations', { name: 'Robin', email: 'robin@example.test' });
    expect(made.status).toBe(200);
    const url = `/v1/administrations/${made.body.administrationId}`;
    const start = new URL(made.body.startLink!);
    const browser = new SoftBrowser(start.origin, `http://127.0.0.1:${i.port}`);
    const passkey = createSoftPasskey();
    expect((await browser.register(passkey, tokenInLink(made.body.startLink!))).status).toBe(200);
    expect((await browser.signIn(passkey)).status).toBe(200);
    expect((await ask('GET', url)).body).toMatchObject({ exists: true, startLinkUsed: true, version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });

    // The files in the shared volume go too.
    const folder = `/data/storage/adm/${made.body.administrationId}`;
    await i.compose(['exec', '-T', 'app', 'sh', '-c', `mkdir -p ${folder}/export && echo x > ${folder}/export/x`]);
    expect((await ask('PUT', `${url}/read-only`, { on: true })).status).toBe(200);
    expect(await ask('DELETE', url)).toMatchObject({ status: 409, body: { error: 'too_early' } });
    await i.sql(`update read_only_administrations set since = now() - interval '31 days'`);
    expect((await ask('DELETE', url)).status).toBe(200);
    expect((await i.sql('select count(*) from administrations')).trim()).toBe('0');
    expect((await i.compose(['exec', '-T', 'app', 'sh', '-c', `ls ${folder} 2>/dev/null | wc -l`])).trim()).toBe('0');
    expect(await i.compose(['logs', 'management'])).not.toContain('robin@example.test');

    // The app does not need the link, and a mistake in its settings neither stops the app nor shows the password.
    await i.compose(['rm', '--stop', '--force', 'management']);
    const settings = await i.read('.env');
    await writeFile(i.file('.env'), settings.replace('COMPOSE_PROFILES=management\n', '').replace(`${password}@`, 'verkeerd/geheim@'));
    await i.compose(['up', '-d', '--wait', '--pull', 'never']);
    expect((await fetch(`http://127.0.0.1:${i.port}/api/health`)).status).toBe(200);
    const said = await i.compose(['logs', 'app']);
    expect(said).toContain('WARNING: the settings of the management link are not in effect');
    expect(said).not.toContain('geheim');

    // Turned off, the user it had can do nothing any more.
    const may = `select has_function_privilege('frugalbird_management', 'app.management_status(uuid)', 'EXECUTE')`;
    expect((await i.sql(may)).trim()).toBe('t');
    await writeFile(i.file('.env'), settings.replace(/^(COMPOSE_PROFILES|DATABASE_MANAGEMENT_URL|MANAGEMENT_KEY)=.*\n/gm, ''));
    await i.compose(['up', '-d', '--wait', '--pull', 'never']);
    expect((await i.sql(may)).trim()).toBe('f');
  } finally {
    await i.remove();
  }
});
