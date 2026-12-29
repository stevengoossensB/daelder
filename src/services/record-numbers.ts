import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DEFAULT_RECORD_NUMBERING, MAX_RECORD_NUMBER, RECORD_KINDS, type RecordKind, type RecordNumbering, recordNumberKey, takeRecordNumbers, validateRecordNumbering } from '@/core/record-number';
import { administrations, contacts, numberSequences, products } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { mutate, parseInput, read } from './run';

/** Numbers of customers and products (B197): one counter per kind that skips the numbers in use. */

export const recordNumberInput = z.string().trim().max(MAX_RECORD_NUMBER).transform((s) => (s === '' ? null : s)).nullable();

const SERIES = 'all';

async function settingsOf(tx: Tx, administrationId: string, kind: RecordKind): Promise<{ prefix: string; start: string | null }> {
  const [adm] = await tx
    .select(
      kind === 'customer'
        ? { prefix: administrations.customerNumberPrefix, start: administrations.customerNumberStart }
        : { prefix: administrations.productNumberPrefix, start: administrations.productNumberStart },
    )
    .from(administrations)
    .where(eq(administrations.id, administrationId));
  if (!adm) throw notFound('Administratie');
  return adm;
}

const sequence = (administrationId: string, kind: RecordKind) => and(eq(numberSequences.administrationId, administrationId), eq(numberSequences.kind, kind), eq(numberSequences.seriesKey, SERIES));

async function takenNumbers(tx: Tx, administrationId: string, kind: RecordKind): Promise<Set<string>> {
  const rows =
    kind === 'customer'
      ? await tx.select({ n: contacts.customerNumber }).from(contacts).where(and(eq(contacts.administrationId, administrationId), isNotNull(contacts.customerNumber)))
      : await tx.select({ n: products.productNumber }).from(products).where(and(eq(products.administrationId, administrationId), isNotNull(products.productNumber)));
  return new Set(rows.map((r) => recordNumberKey(r.n!)));
}

/** The next free numbers, or null when this kind gets none. Holds the counter until the transaction ends. */
async function takeNumbers(tx: Tx, administrationId: string, kind: RecordKind, count: number): Promise<string[] | null> {
  const { prefix, start } = await settingsOf(tx, administrationId, kind);
  if (start === null) return null;
  await tx.insert(numberSequences).values({ administrationId, kind, seriesKey: SERIES, nextValue: Number(start) }).onConflictDoNothing();
  const [seq] = await tx.select({ nextValue: numberSequences.nextValue }).from(numberSequences).where(sequence(administrationId, kind)).for('update');
  if (!seq) throw new Error('number sequence returned nothing');
  const { numbers, next } = takeRecordNumbers({ prefix, start }, seq.nextValue, await takenNumbers(tx, administrationId, kind), count);
  await tx.update(numberSequences).set({ nextValue: next }).where(sequence(administrationId, kind));
  return numbers;
}

/** The number for one new customer or product, or null when they get none. */
export async function nextRecordNumber(tx: Tx, administrationId: string, kind: RecordKind): Promise<string | null> {
  return (await takeNumbers(tx, administrationId, kind, 1))?.[0] ?? null;
}

export interface RecordNumberingState extends RecordNumbering {
  enabled: boolean;
  nextNumber: string | null;
  /** Customers or products that have no number yet. */
  withoutNumber: number;
}

async function stateOf(tx: Tx, administrationId: string, kind: RecordKind): Promise<RecordNumberingState> {
  const { prefix, start } = await settingsOf(tx, administrationId, kind);
  const [missing] =
    kind === 'customer'
      ? await tx.select({ n: sql<number>`count(*)::int` }).from(contacts).where(and(eq(contacts.administrationId, administrationId), eq(contacts.isCustomer, true), isNull(contacts.customerNumber)))
      : await tx.select({ n: sql<number>`count(*)::int` }).from(products).where(and(eq(products.administrationId, administrationId), isNull(products.productNumber)));
  const withoutNumber = missing?.n ?? 0;
  if (start === null) return { enabled: false, prefix, start: DEFAULT_RECORD_NUMBERING[kind].start, nextNumber: null, withoutNumber };
  const [seq] = await tx.select({ nextValue: numberSequences.nextValue }).from(numberSequences).where(sequence(administrationId, kind));
  const { numbers } = takeRecordNumbers({ prefix, start }, seq?.nextValue ?? Number(start), await takenNumbers(tx, administrationId, kind), 1);
  return { enabled: true, prefix, start, nextNumber: numbers[0]!, withoutNumber };
}

export async function getRecordNumbering(ctx: Ctx): Promise<Record<RecordKind, RecordNumberingState>> {
  return read(ctx, async (tx) => ({ customer: await stateOf(tx, ctx.administrationId, 'customer'), product: await stateOf(tx, ctx.administrationId, 'product') }));
}

export const setRecordNumberingInput = z.object({ kind: z.enum(RECORD_KINDS), enabled: z.boolean(), prefix: z.string().trim().max(40), start: z.string().trim().max(40) }).strict();

/** Only new numbers follow a change. Another first number moves the counter there; another prefix or length does not. */
export async function setRecordNumbering(ctx: Ctx, input: z.input<typeof setRecordNumberingInput>): Promise<RecordNumberingState> {
  const data = parseInput(setRecordNumberingInput, input);
  const { kind, enabled, prefix, start } = data;
  const error = enabled ? validateRecordNumbering({ prefix, start }) : null;
  if (error) throw new ServiceError('validation', error);
  return mutate(ctx, { action: 'administration.record_numbering', entityType: 'administration', input: data }, async (tx) => {
    const before = await settingsOf(tx, ctx.administrationId, kind);
    const next = enabled ? { prefix, start } : { prefix: before.prefix, start: null };
    await tx
      .update(administrations)
      .set(kind === 'customer' ? { customerNumberPrefix: next.prefix, customerNumberStart: next.start } : { productNumberPrefix: next.prefix, productNumberStart: next.start })
      .where(eq(administrations.id, ctx.administrationId));
    if (next.start !== null && (before.start === null || Number(before.start) !== Number(next.start))) {
      const nextValue = Number(next.start);
      await tx
        .insert(numberSequences)
        .values({ administrationId: ctx.administrationId, kind, seriesKey: SERIES, nextValue })
        .onConflictDoUpdate({ target: [numberSequences.administrationId, numberSequences.kind, numberSequences.seriesKey], set: { nextValue } });
    }
    return { result: await stateOf(tx, ctx.administrationId, kind), entityId: ctx.administrationId, summary: { kind, enabled, ...next } };
  });
}

export const numberExistingInput = z.object({ kind: z.enum(RECORD_KINDS) }).strict();

/** Gives a number to every customer or product without one, archived ones too, in the order in which they were added. */
export async function numberExisting(ctx: Ctx, input: z.input<typeof numberExistingInput>): Promise<RecordNumberingState> {
  const { kind } = parseInput(numberExistingInput, input);
  return mutate(ctx, { action: 'administration.number_existing', entityType: 'administration', input: { kind } }, async (tx) => {
    const rows =
      kind === 'customer'
        ? await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.isCustomer, true), isNull(contacts.customerNumber))).orderBy(contacts.id).for('update')
        : await tx.select({ id: products.id }).from(products).where(and(eq(products.administrationId, ctx.administrationId), isNull(products.productNumber))).orderBy(products.id).for('update');
    const numbers = await takeNumbers(tx, ctx.administrationId, kind, rows.length);
    if (!numbers) throw new ServiceError('validation', 'Zet eerst de nummering aan.');
    const values = sql`unnest(${sql.param(rows.map((r) => r.id))}::uuid[], ${sql.param(numbers)}::text[]) as v(id, number)`;
    if (kind === 'customer') await tx.execute(sql`update contacts set customer_number = v.number from ${values} where contacts.administration_id = ${ctx.administrationId} and contacts.id = v.id`);
    else await tx.execute(sql`update products set product_number = v.number from ${values} where products.administration_id = ${ctx.administrationId} and products.id = v.id`);
    return { result: await stateOf(tx, ctx.administrationId, kind), entityId: ctx.administrationId, summary: { kind, count: rows.length } };
  });
}
