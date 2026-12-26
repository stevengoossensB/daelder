import { APIError } from 'better-auth/api';
import { authPool } from '@/db/pools';

/**
 * Membership lookups for the auth layer. The auth role cannot read public tables; it calls
 * SECURITY DEFINER functions that only answer for the given user.
 */
export async function listUserAdministrations(userId: string): Promise<string[]> {
  const r = await authPool().query<{ id: string }>('select administration_id as id from app.user_administrations($1)', [userId]);
  return r.rows.map((x) => x.id);
}

export async function userHasMembership(userId: string, administrationId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(administrationId)) return false;
  const r = await authPool().query<{ ok: boolean }>('select app.user_has_membership($1, $2::uuid) as ok', [userId, administrationId]);
  return r.rows[0]?.ok === true;
}

/**
 * Claims for an MCP access token: the administration chosen at consent (reference id). Refuses
 * issuance, also on refresh, once the membership is gone.
 */
export async function administrationClaims(
  claim: string,
  info: { user?: { id: string } | null; referenceId?: string },
): Promise<Record<string, string>> {
  if (!info.user) return {};
  if (!info.referenceId || !(await userHasMembership(info.user.id, info.referenceId))) {
    // An OAuth error (400 invalid_grant), not a server error: the grant is no longer valid.
    throw new APIError('BAD_REQUEST', { error: 'invalid_grant', error_description: 'Geen lidmaatschap van deze administratie.', message: 'Geen lidmaatschap van deze administratie.' });
  }
  return { [claim]: info.referenceId };
}

/**
 * Whether the user still lets this client work in this administration. A registered client without a consent
 * was disconnected under "Mijn toegang"; its access token may be valid for minutes, but it no longer counts.
 */
export async function hasMcpConsent(clientId: string, userId: string, administrationId: string): Promise<boolean> {
  const r = await authPool().query<{ ok: boolean }>(
    `select not exists (select 1 from auth.oauth_clients where client_id = $1)
         or exists (select 1 from auth.oauth_consents where client_id = $1 and user_id = $2 and reference_id = $3) as ok`,
    [clientId, userId, administrationId],
  );
  return r.rows[0]?.ok === true;
}
