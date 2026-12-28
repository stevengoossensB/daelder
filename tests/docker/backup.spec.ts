import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, cp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { type EncryptedManifest } from '../../src/db/backup';
import { SoftBrowser } from '../helpers/authenticator';
import { type ReleaseFixture } from '../helpers/release-fixture';
import { type Installation, NEW, ROOT, exec, installRelease } from './installation';

// PLAN.md fase 19, as docs/deploy.md describes it: an installation that turns on encryption with an update.

const VERSION = '0.5.0';
const IMAGE = `ghcr.io/jelmerijff/daelder:${NEW}`;

/** `docker compose <args> < input`, so that the secret key never is in a container's files. */
function composeWithInput(i: Installation, args: string[], input: string, version = NEW): Promise<string> {
  const run = promisify(execFile)('docker', ['compose', ...args], { cwd: i.dir, env: { ...process.env, COMPOSE_PROJECT_NAME: i.project, DAELDER_VERSION: version } });
  run.child.stdin!.end(input);
  return run.then((r) => r.stdout);
}

const asRoot = (folder: string, command: string) => exec('docker', ['run', '--rm', '-v', `${folder}:/folder`, 'postgres:18', 'sh', '-c', command]);

async function emptyDatabase(i: Installation, version: string): Promise<void> {
  await i.compose(['stop', 'app', 'backup']);
  await i.compose(['rm', '--stop', '--force', 'db']);
  await exec('docker', ['volume', 'rm', `${i.project}_pgdata`]);
  await i.compose(['up', '-d', '--wait', 'db'], version);
}

test('encrypted from the update on: restored with the key, and back to the previous version', async () => {
  const fixture = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/releases', VERSION, 'fixture.json'), 'utf8')) as ReleaseFixture;
  const i = await installRelease(VERSION, fixture);
  const signsIn = async () => expect((await new SoftBrowser(fixture.appUrl, `http://127.0.0.1:${i.port}`).signIn(fixture.passkey)).status).toBe(200);
  try {
    await cp(path.join(ROOT, 'tests/fixtures/releases', VERSION, 'backup'), i.file('backups/start'), { recursive: true });
    await i.compose(['up', '-d', '--wait', 'db'], VERSION);
    await i.compose(['run', '--rm', 'app', 'restore', '--from', '/backups/start'], VERSION);
    await rm(i.file('backups/start'), { recursive: true });

    // The key is made without any setting, and only its public half goes to the installation.
    const { stdout: key, stderr } = await exec('docker', ['run', '--rm', IMAGE, 'backup-key']);
    const line = /^BACKUP_ENCRYPT_TO=age1\S+$/m.exec(stderr)![0];
    expect(key).toContain('AGE-SECRET-KEY-1');
    await appendFile(i.file('.env'), `\n${line}\nBACKUP_MAX_DAYS=30\n`);
    await i.compose(['up', '-d', '--wait', '--pull', 'never']);
    await expect.poll(async () => (await i.compose(['logs', 'backup'])).includes('encrypted'), { timeout: 30_000 }).toBe(true);
    await i.compose(['exec', '-T', 'backup', 'daelder', 'backup']);

    const names = (await readdir(i.file('backups'))).filter((n) => !n.startsWith('.')).sort();
    const manifests = await Promise.all(names.map(async (n) => ({ name: n, ...(JSON.parse(await i.read(`backups/${n}/manifest.json`)) as EncryptedManifest) })));
    expect(manifests.length).toBeGreaterThanOrEqual(2);
    for (const m of manifests) expect(m.encryption).toBe('age');
    const before = manifests.find((m) => m.beforeMigration)!;
    const last = manifests.at(-1)!;
    // On a real folder of the computer: the documents are there once.
    const document = last.files.find((f) => f.name.startsWith('documents/'))!;
    expect((await stat(i.file(`backups/${last.name}/${document.name}`))).nlink).toBe(manifests.length);

    await emptyDatabase(i, NEW);
    await expect(i.compose(['run', '--rm', '-T', 'app', 'restore', '--from', `/backups/${last.name}`])).rejects.toThrow(/encrypted/);
    await composeWithInput(i, ['run', '--rm', '-T', 'app', 'restore', '--from', `/backups/${last.name}`, '--key', '-'], key);
    await i.compose(['up', '-d', '--wait', '--pull', 'never']);
    await signsIn();

    const readable = i.file('leesbaar');
    await mkdir(readable, { mode: 0o700 });
    // `sudo chown 1000 leesbaar` of the manual: the container runs as that user, whoever runs this test.
    await asRoot(readable, 'chown 1000 /folder');
    const mount = ['-v', `${readable}:/leesbaar`];
    await composeWithInput(i, ['run', '--rm', '-T', ...mount, 'app', 'decrypt-backup', '--from', `/backups/${before.name}`, '--to', '/leesbaar/backup', '--key', '-'], key);
    await emptyDatabase(i, VERSION);
    await i.compose(['run', '--rm', ...mount, 'app', 'restore', '--from', '/leesbaar/backup'], VERSION);
    await i.compose(['up', '-d', '--wait'], VERSION);
    await signsIn();
  } finally {
    if (existsSync(i.file('leesbaar'))) await asRoot(i.file('leesbaar'), `rm -rf /folder/* && chown ${process.getuid!()} /folder`);
    await i.remove();
  }
});
