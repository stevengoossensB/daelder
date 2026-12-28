import pg from 'pg';
import { z } from 'zod';
import { SHARED_CHART } from '@/core/ledger-chart';
import { STANDARD_VAT_CODES, UNNAMED_ADMINISTRATION } from '@/core/seed-data';
import type { ErasableStorage } from '@/lib/storage';
import { hashInvitationToken, newInvitationToken } from '@/lib/invitations';
import { eraseFiles } from './delete-administration';

/**
 * The four commands of the management link (SPEC.md point 15). They run in a process of their own
 * (scripts/management.ts), under a role that can only call the functions of 0025_management.sql: those decide
 * what is allowed. Never imported by the app runtime, and not offered in the UI or via MCP.
 */

/** Codes the caller can count on. `possibleAt` comes with too_early only. */
export type ManagementErrorCode = 'invalid_input' | 'not_found' | 'deleted' | 'key_reused' | 'read_only' | 'not_read_only' | 'too_early' | 'storage_mismatch' | 'files_left';

export class ManagementError extends Error {
  constructor(
    readonly code: ManagementErrorCode,
    readonly possibleAt?: string,
  ) {
    super(code);
  }
}

const REFUSED_BY_DATABASE: readonly string[] = ['not_found', 'deleted', 'key_reused', 'read_only', 'not_read_only', 'too_early', 'storage_mismatch'];

const key = z.string().regex(/^[A-Za-z0-9_-]{16,100}$/);
const administrationId = z.uuid().toLowerCase();
// As inviteMemberInput: a name is shown in a terminal too, where control characters could hide something.
const personOrCompany = z.string().trim().min(1).max(200).refine((n) => !/\p{Cc}/u.test(n));
const createInput = z
  .object({
    name: personOrCompany,
    /** Prefilled in the first setup, where the owner can still change it. */
    administrationName: personOrCompany.optional(),
    email: z.string().trim().toLowerCase().pipe(z.email().max(320)),
  })
  .strict();
const readOnlyInput = z.object({ on: z.boolean() }).strict();

export interface CreatedAdministration {
  administrationId: string;
  /** Null once somebody used a link: the administration has its owner. */
  startLink: string | null;
  startLinkExpiresAt: string | null;
}

export interface AdministrationStatus {
  exists: boolean;
  startLinkUsed: boolean;
  readOnlySince: string | null;
  deletedAt: string | null;
  /** Null after a deletion while files may still be left: the same delete command removes them. */
  filesDeletedAt: string | null;
  version: string;
}

export interface Management {
  create(key: unknown, input: unknown): Promise<CreatedAdministration>;
  setReadOnly(key: unknown, administrationId: unknown, input: unknown): Promise<{ readOnlySince: string | null }>;
  delete(key: unknown, administrationId: unknown): Promise<{ deletedAt: string }>;
  status(administrationId: unknown): Promise<AdministrationStatus>;
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new ManagementError('invalid_input');
  return r.data;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;

export function createManagement(opts: { db: Pick<pg.Pool, 'query'>; storage: ErasableStorage; appUrl: string; version: string; pauseMs?: number }): Management {
  async function one<T extends pg.QueryResultRow>(text: string, values: unknown[]): Promise<T> {
    try {
      return (await opts.db.query<T>(text, values)).rows[0]!;
    } catch (e) {
      const { code, message, detail } = e as { code?: string; message?: string; detail?: string };
      if (code === 'DM001' && message && REFUSED_BY_DATABASE.includes(message)) throw new ManagementError(message as ManagementErrorCode, detail);
      throw e;
    }
  }

  return {
    async create(k, input) {
      const [id, data] = [parse(key, k), parse(createInput, input)];
      const token = newInvitationToken();
      const r = await one<{ administration_id: string; link_expires_at: Date | null }>('select administration_id, link_expires_at from app.management_create($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)', [
        id, data.name, data.email, hashInvitationToken(token), data.administrationName ?? UNNAMED_ADMINISTRATION, JSON.stringify(STANDARD_VAT_CODES), JSON.stringify(SHARED_CHART),
      ]);
      const link = new URL('/uitnodiging', opts.appUrl);
      link.searchParams.set('token', token);
      return { administrationId: r.administration_id, startLink: r.link_expires_at ? link.toString() : null, startLinkExpiresAt: iso(r.link_expires_at) };
    },

    async setReadOnly(k, id, input) {
      const r = await one<{ since: Date | null }>('select app.management_set_read_only($1, $2, $3) as since', [parse(key, k), parse(administrationId, id), parse(readOnlyInput, input).on]);
      return { readOnlySince: iso(r.since) };
    },

    async delete(k, id) {
      const [command, administration] = [parse(key, k), parse(administrationId, id)];
      const files = await opts.storage.listAdministration(administration);
      const r = await one<{ deleted_at: Date }>('select deleted_at from app.management_delete($1, $2, $3)', [command, administration, files.length]);
      try {
        await eraseFiles(opts.storage, administration, async () => void (await one('select app.management_files_deleted($1)', [administration])), opts.pauseMs);
      } catch (cause) {
        // The rows are gone. The same command again removes what is left.
        throw Object.assign(new ManagementError('files_left'), { cause });
      }
      return { deletedAt: r.deleted_at.toISOString() };
    },

    async status(id) {
      const r = await one<{ present: boolean; start_link_used: boolean; read_only_since: Date | null; deleted_at: Date | null; files_deleted_at: Date | null }>('select * from app.management_status($1)', [parse(administrationId, id)]);
      return { exists: r.present, startLinkUsed: r.start_link_used, readOnlySince: iso(r.read_only_since), deletedAt: iso(r.deleted_at), filesDeletedAt: iso(r.files_deleted_at), version: opts.version };
    },
  };
}
