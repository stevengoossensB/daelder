import { Pool } from 'pg';
import { env } from '@/env';

// pg returns bigint (int8) as string by default; amounts are cents within the safe integer range.
import pg from 'pg';
pg.types.setTypeParser(20, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`bigint out of safe range: ${v}`);
  return n;
});
// Keep dates as 'YYYY-MM-DD' strings.
pg.types.setTypeParser(1082, (v) => v);

const globalPools = globalThis as unknown as { __dossioAppPool?: Pool; __dossioAuthPool?: Pool };

/** The application pool (role frugalbird_app). Only src/db/tenant.ts may use it. */
export function appPool(): Pool {
  globalPools.__dossioAppPool ??= new Pool({ connectionString: env().DATABASE_APP_URL, max: 10 });
  return globalPools.__dossioAppPool;
}

/** The Better Auth pool (role frugalbird_auth): schema auth only. */
export function authPool(): Pool {
  globalPools.__dossioAuthPool ??= new Pool({ connectionString: env().DATABASE_AUTH_URL, max: 5 });
  return globalPools.__dossioAuthPool;
}

export async function closePools(): Promise<void> {
  await Promise.all([globalPools.__dossioAppPool?.end(), globalPools.__dossioAuthPool?.end()]);
  globalPools.__dossioAppPool = undefined;
  globalPools.__dossioAuthPool = undefined;
}
