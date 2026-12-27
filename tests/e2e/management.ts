import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { config } from 'dotenv';
import { bootstrapDatabase, grantManagement } from '../../src/db/admin';

config({ quiet: true });

/** The management link next to the e2e server, as `pnpm management` starts it, under a database user of its own. */
export async function startManagementLink(appUrl: string): Promise<{ ask: (method: string, path: string, body?: unknown, key?: string) => Promise<{ status: number; body: Record<string, unknown> }>; stop: () => void }> {
  const env = (name: string) => process.env[name] ?? '';
  const url = new URL(env('DATABASE_OWNER_URL'));
  [url.username, url.password] = ['frugalbird_management_e2e', 'management-e2e-password'];
  await bootstrapDatabase({
    superuserUrl: env('DATABASE_SUPERUSER_URL'), ownerUrl: env('DATABASE_OWNER_URL'), appUrl: env('DATABASE_APP_URL'), authUrl: env('DATABASE_AUTH_URL'), backupUrl: env('DATABASE_BACKUP_URL'), managementUrl: url.toString(),
  });
  await grantManagement(env('DATABASE_OWNER_URL'), url.toString());
  const secret = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/management.ts'], {
    env: { ...process.env, APP_URL: appUrl, DATABASE_MANAGEMENT_URL: url.toString(), MANAGEMENT_KEY: secret, MANAGEMENT_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const port = await new Promise<string>((resolve, reject) => {
    let out = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (d: Buffer) => {
        out += d.toString();
        const found = /listens on 127\.0\.0\.1:(\d+)/.exec(out)?.[1];
        if (found) resolve(found);
      });
    }
    child.on('exit', () => reject(new Error(`The management link stopped: ${out}`)));
  });
  return {
    ask: async (method, path, body, key = randomUUID()) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { authorization: `Bearer ${secret}`, 'idempotency-key': key },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
    stop: () => void child.kill(),
  };
}
