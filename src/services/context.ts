import { randomUUID } from 'node:crypto';
import type { MembershipRole } from './permissions';

/** Who is acting, for which administration and through which channel. */
export interface Ctx {
  userId: string;
  administrationId: string;
  source: 'ui' | 'mcp' | 'system';
  clientId?: string;
  /** OAuth scopes of the MCP token; absent for UI and system. Write tools require 'write'. */
  scopes?: readonly string[];
  requestId: string;
}

export interface ResolvedCtx extends Ctx {
  role: MembershipRole;
  /** Since when nothing can be changed in the administration; null when that is not so. */
  readOnlySince: string | null;
}

export function newRequestId(): string {
  return randomUUID();
}

export class ServiceError extends Error {
  constructor(
    public readonly code: 'not_found' | 'forbidden' | 'validation' | 'conflict' | 'rate_limited',
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new ServiceError('not_found', `${what} niet gevonden.`);

/** Booking before the onboarding: the equity accounts come with the legal form (PLAN.md fase 9). */
export const NOT_SET_UP = 'Deze administratie is nog niet ingericht. Open de app, kies de rechtsvorm en rond de inrichting af; daarna kun je boeken.';

/** An imported period takes no entries at all, and nothing before it does either. Said here and, when the database refuses it, in run.ts. */
export const IMPORTED_HISTORY = 'Geïmporteerde historie is alleen-lezen; corrigeer met een memoriaalboeking in een open periode.';
export const BEFORE_IMPORTED_PERIOD = 'Deze datum ligt voor de geïmporteerde periode. Wat daarvoor is gebeurd, zit al in de beginbalans van de auditfile.';
/** The details of a refusal before the imported period, by which a caller knows it. */
export const beforeImportDetails = (message: string) => [{ code: 'before_imported_period', message }];

/** Some changes ask for the passkey again: a session that was left open or stolen is not enough. */
export const RECENT_SIGN_IN_NEEDED = 'Bevestig eerst dat jij het bent.';
