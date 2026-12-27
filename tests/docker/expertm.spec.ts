import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { parseExpertm, planExpertm } from '../../src/core/belgium/expertm';
import { ROOT } from './installation';

// BE57: the converter as deploy/docker-compose.yml starts it, with backups of invented databases. Its image is Microsoft's,
// so the first time this downloads about 1.6 GB.

const exec = promisify(execFile);
const IMAGE = 'mcr.microsoft.com/mssql/server:2022-latest';

test('converts a backup, says what is wrong with others, and needs the licence to be accepted', async () => {
  test.setTimeout(600_000);
  const id = randomUUID().slice(0, 8);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'daelder-expertm-'));
  const maker = `daelder-expertm-maker-${id}`;
  const docker = async (...args: string[]) => (await exec('docker', args, { maxBuffer: 64 * 1024 * 1024 })).stdout;
  const compose = async (accept: string, ...args: string[]) =>
    (await exec('docker', ['compose', '-p', `daelder-expertm-${id}`, '-f', path.join(dir, 'docker-compose.yml'), '--profile', 'expertm', ...args], { env: { ...process.env, EXPERTM_ACCEPT_EULA: accept, DAELDER_PORT: '3999', POSTGRES_PASSWORD: 'x' }, maxBuffer: 64 * 1024 * 1024 }).catch((e: { stdout: string; stderr: string }) => ({ stdout: e.stdout + e.stderr }))).stdout;
  const inside = (command: string) => compose('Y', 'exec', '-T', '-u', '0', 'expertm', 'bash', '-c', command);
  // The files of the app: what is asked, and what comes back.
  const ask = async (file: string): Promise<{ kind: string; text: string }> => {
    const job = `${randomUUID()}.${randomUUID()}`;
    await compose('Y', 'cp', file, `expertm:/exchange/${job}.part`);
    await inside(`chmod 644 /exchange/${job}.part && mv /exchange/${job}.part /exchange/${job}.bak`);
    let kind = '';
    await expect.poll(async () => (kind = (await inside(`cd /exchange && ls ${job}.ndjson ${job}.error 2>/dev/null`)).trim().split('.').at(-1) ?? ''), { timeout: 120_000 }).not.toBe('');
    await expect.poll(async () => (await inside(`ls /exchange/${job}.bak 2>/dev/null`)).trim()).toBe('');
    return { kind, text: await inside(`cat /exchange/${job}.${kind}`) };
  };
  try {
    await copyFile(path.join(ROOT, 'deploy/docker-compose.yml'), path.join(dir, 'docker-compose.yml'));
    await writeFile(path.join(dir, '.env'), '');
    await docker('run', '-d', '--name', maker, '--network', 'none', '-e', 'ACCEPT_EULA=Y', '-e', 'MSSQL_PID=Express', '-e', 'MSSQL_SA_PASSWORD=Invented-1234', '-v', `${path.join(ROOT, 'tests/fixtures/expertm')}:/fixture:ro`, IMAGE);
    const sqlcmd = ['exec', maker, '/opt/mssql-tools18/bin/sqlcmd', '-C', '-b', '-S', '127.0.0.1', '-U', 'sa', '-P', 'Invented-1234'];
    await expect.poll(() => docker(...sqlcmd, '-Q', 'select 1').then(() => true, () => false), { timeout: 120_000 }).toBe(true);
    await docker(...sqlcmd, '-i', '/fixture/dossier.sql');
    for (const name of ['dossier', 'other']) await docker('cp', `${maker}:/tmp/${name}.bak`, path.join(dir, `${name}.bak`));
    await docker('rm', '-f', maker);
    await writeFile(path.join(dir, 'broken.bak'), (await readFile(path.join(dir, 'dossier.bak'))).subarray(0, 300_000));

    // The app fills the volume when it starts (scripts/docker-start.ts).
    await docker('volume', 'create', `daelder-expertm-${id}_expertm`, '--label', `com.docker.compose.project=daelder-expertm-${id}`, '--label', 'com.docker.compose.volume=expertm');
    await docker('run', '--rm', '-u', '0', '--entrypoint', 'bash', '-v', `daelder-expertm-${id}_expertm:/exchange`, '-v', `${path.join(ROOT, 'docker/expertm')}:/converter:ro`, IMAGE, '-c', 'cp -r /converter /exchange/converter && chmod 777 /exchange');

    await compose('N', 'up', '-d', '--no-deps', 'expertm');
    await expect.poll(() => compose('N', 'logs', 'expertm'), { timeout: 30_000 }).toContain('EXPERTM_ACCEPT_EULA=Y');
    await compose('Y', 'up', '-d', '--no-deps', 'expertm');
    await expect.poll(() => compose('Y', 'logs', 'expertm'), { timeout: 120_000 }).toContain('The Expert/M converter is ready.');

    const good = await ask(path.join(dir, 'dossier.bak'));
    expect(good.kind).toBe('ndjson');
    const dossier = parseExpertm(good.text);
    expect(dossier).toMatchObject({ program: '26.0.0', companyName: 'Voorbeeld BV', vat: 'BE0123456749' });
    expect([...dossier.accounts.keys()]).not.toContain('999999');
    const plan = planExpertm(dossier, 1, 1);
    expect(plan.problems).toEqual([]);
    expect(plan.openItems.map((i) => [i.number, i.totalCents, i.vatCents, i.openCents])).toEqual([['2024-01', 12100, 2100, 6100], ['KH-1', 6050, 1050, 6050]]);
    expect(Object.fromEntries(plan.accounts.map((a) => [a.code, a.closingCents]))).toEqual({ '010000': 1000, '100000': -101000, '400000': 6100, '411000': 1050, '440000': -6050, '451000': -2100, '550000': 106000, '612000': 5000, '700000': -10000 });
    expect(plan.relations.find((r) => r.id === 'C1')).toMatchObject({ name: 'Crèmerie Voorbeeld', street: 'Kerkstraat 1 bus 2' });
    expect(plan.entries.flatMap((e) => e.lines).map((l) => l.text).filter(Boolean).sort()).toEqual(['(USD -65,25)', 'IJs "vanille"', 'Papier']);

    // Twice the same, so nothing of the first is left; a database of something else; a file that is cut off.
    expect((await ask(path.join(dir, 'dossier.bak'))).text).toBe(good.text);
    expect(await ask(path.join(dir, 'other.bak'))).toEqual({ kind: 'error', text: 'structure\n' });
    expect(await ask(path.join(dir, 'broken.bak'))).toEqual({ kind: 'error', text: 'backup\n' });
    expect((await inside('ls /var/opt/mssql/expertm')).trim()).toBe('server.log');
  } finally {
    await docker('rm', '-f', maker).catch(() => undefined);
    await compose('Y', 'down', '-v');
    await rm(dir, { recursive: true, force: true });
  }
});
