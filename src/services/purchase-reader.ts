import { and, eq, isNull } from 'drizzle-orm';
import { type Reading } from '@/core/purchase';
import { readPurchaseText, textLines } from '@/core/purchase-text';
import { type Buyer, UblError, readUbl } from '@/core/ubl';
import { administrations, contacts } from '@/db/schema/public';
import { BusyError, inTurn } from '@/db/turns';
import { pdfTextItems } from '@/lib/pdf-text';
import { type Ctx, ServiceError } from './context';
import { read } from './run';

/**
 * Reading a document in the app itself, without AI: an e-invoice from its fields, a pdf from its text (fase 17).
 * Nothing leaves the server and it costs nothing. A photo or a scan has no text, so there it reads nothing.
 */

/** What `extractions.model` and `prompt_version` say for a document the app read itself. */
export const LOCAL_READERS = { 'application/xml': 'daelder-ubl', 'application/pdf': 'daelder-pdf' } as const;
export const READER_VERSION = 'lezer-2026-12-27';

export type LocalType = keyof typeof LOCAL_READERS;
export const isLocalType = (type: string): type is LocalType => type in LOCAL_READERS;

/** Every pdf being read has its own thread; more at a time only makes all of them slower. One per administration, so that nobody waits long for somebody else. */
const MAX_AT_A_TIME = 3;
const MAX_WAITING = 20;

export interface LocalReading {
  /** null when there is nothing in it that the app can read. */
  answer: Reading | null;
  /** The pdf inside an e-invoice, to show next to the fields. */
  pdf: Uint8Array | null;
  /** Too many are being read: this one can be read later. */
  busy?: boolean;
}

export async function readLocally(ctx: Ctx, bytes: Uint8Array, type: LocalType): Promise<LocalReading> {
  const { buyer, names } = await read(ctx, async (tx) => {
    const [a] = await tx
      .select({ name: administrations.name, legalName: administrations.legalName, vatId: administrations.vatId, kvkNumber: administrations.kvkNumber, iban: administrations.iban, postalCode: administrations.postalCode })
      .from(administrations)
      .where(eq(administrations.id, ctx.administrationId));
    const known = await tx.select({ name: contacts.companyName }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), isNull(contacts.archivedAt)));
    const buyer: Buyer = { names: [a?.name, a?.legalName].filter((n): n is string => !!n), vatId: a?.vatId ?? null, kvkNumber: a?.kvkNumber ?? null, iban: a?.iban ?? null, postalCode: a?.postalCode ?? null };
    return { buyer, names: known.map((c) => c.name) };
  });
  if (type === 'application/xml') {
    try {
      return readUbl(bytes, buyer);
    } catch (e) {
      if (e instanceof UblError) throw new ServiceError('validation', `${e.message}. Upload een e-factuur in UBL, een pdf of een foto.`);
      throw e;
    }
  }
  try {
    const items = await inTurn(`read-pdf:${ctx.administrationId}`, 1, () => inTurn('read-pdf', MAX_AT_A_TIME, () => pdfTextItems(bytes)), MAX_WAITING);
    return { answer: readPurchaseText(textLines(items), buyer, names), pdf: null };
  } catch (e) {
    if (e instanceof BusyError) return { answer: null, pdf: null, busy: true };
    throw e;
  }
}
