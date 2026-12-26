import { execFileSync } from 'node:child_process';
import { type RoleUrls } from '../../src/db/admin';

/** pg_dump must match the server (18); on a host with older tools, run them from the postgres:18 image. */
export function ensurePgTools(): void {
  if (process.env.PG_TOOLS_DOCKER || process.env.PG_BIN_DIR) return;
  try {
    if (Number(/(\d+)/.exec(execFileSync('pg_dump', ['--version']).toString())?.[1]) >= 18) return;
  } catch {
    // no local pg_dump
  }
  process.env.PG_TOOLS_DOCKER = 'postgres:18';
}

/** The same roles, in another database. */
export function inDatabase(urls: RoleUrls, database: string): RoleUrls {
  const at = (u: string) => {
    const url = new URL(u);
    url.pathname = `/${database}`;
    return url.toString();
  };
  return { ...urls, ownerUrl: at(urls.ownerUrl), appUrl: at(urls.appUrl), authUrl: at(urls.authUrl), backupUrl: at(urls.backupUrl) };
}
