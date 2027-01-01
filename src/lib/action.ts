import { ServiceError } from '@/services/context';
import { type QuarterRef, unconfirmedCorrection } from '@/services/vat-corrections';

export interface ErrorDetail {
  code?: string;
  message: string;
}

/** `vatCorrection`: refused because it corrects the closed return over this quarter, and the user did not confirm that (B250). */
export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string; code?: ServiceError['code']; details?: ErrorDetail[]; vatCorrection?: QuarterRef };

function toDetails(details: unknown): ErrorDetail[] | undefined {
  if (!Array.isArray(details)) return undefined;
  const out: ErrorDetail[] = [];
  for (const d of details) {
    if (d && typeof d === 'object' && typeof (d as { message?: unknown }).message === 'string') {
      const o = d as { code?: unknown; message: string };
      // Zod issues carry a path; show it so the user can find the field.
      if ('path' in o && Array.isArray((o as { path: unknown }).path)) {
        out.push({ message: `${(o as unknown as { path: unknown[] }).path.join('.')}: ${o.message}` });
        continue;
      }
      out.push({ code: typeof o.code === 'string' ? o.code : undefined, message: o.message });
    }
  }
  return out.length > 0 ? out : undefined;
}

/** Runs a service call and turns a ServiceError into a result the form can show. Redirect errors pass through. */
export async function runAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof ServiceError) return { ok: false, error: e.message, code: e.code, details: toDetails(e.details), vatCorrection: unconfirmedCorrection(e) ?? undefined };
    if (e instanceof Error && e.message.startsWith('Geen geldig')) return { ok: false, error: e.message };
    throw e;
  }
}
