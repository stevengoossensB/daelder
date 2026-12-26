import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { validateBelgianVatCodeDef } from '@/core/belgium/vat-validation';
import { type BookkeepingCountry } from '@/core/countries';
import { VAT_TAGS, type VatCodeDef } from '@/core/vat';
import { validateVatCodeDef } from '@/core/vat-validation';
import { vatCodes } from '@/db/schema/public';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf } from './country';
import { type ListInput, type Page, listInput } from './pagination';
import { mutate, parseInput, read } from './run';
import { requireVatReturns } from './vat-period';

/** A rubric of the Dutch return, or a tag of the Belgian one (BE1). */
const rubric = z.enum(VAT_TAGS);

const validate = (country: BookkeepingCountry, def: Omit<VatCodeDef, 'code' | 'name' | 'periodBasis' | 'requiresCustomerVatId' | 'invoiceNote'>): string[] => {
  if (country === 'BE') return validateBelgianVatCodeDef(def);
  return [...validateVatCodeDef(def), ...((def.deductibleBps ?? 10000) === 10000 ? [] : ['deductible_out_of_range'])];
};

export const vatCodeSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  direction: z.enum(['sales', 'purchase']),
  rateBps: z.number().int(),
  mechanism: z.enum(['charged', 'reverse_charge', 'none']),
  baseRubric: rubric.nullable(),
  vatRubric: rubric.nullable(),
  deductionRubric: rubric.nullable(),
  deductibleBps: z.number().int().describe('Aftrekbaar deel van de btw in basispunten; 10000 is alles, 5000 is 50% (België).'),
  periodBasis: z.enum(['invoice_date', 'delivery_date']),
  requiresCustomerVatId: z.boolean(),
  invoiceNote: z.string().nullable(),
  archived: z.boolean(),
});
export type VatCode = z.infer<typeof vatCodeSchema>;

const columns = {
  id: vatCodes.id,
  code: vatCodes.code,
  name: vatCodes.name,
  direction: vatCodes.direction,
  rateBps: vatCodes.rateBps,
  mechanism: vatCodes.mechanism,
  baseRubric: vatCodes.baseRubric,
  vatRubric: vatCodes.vatRubric,
  deductionRubric: vatCodes.deductionRubric,
  deductibleBps: vatCodes.deductibleBps,
  periodBasis: vatCodes.periodBasis,
  requiresCustomerVatId: vatCodes.requiresCustomerVatId,
  invoiceNote: vatCodes.invoiceNote,
  archivedAt: vatCodes.archivedAt,
};

type Row = { [K in keyof typeof columns]: (typeof columns)[K]['_']['data'] | ((typeof columns)[K]['_']['notNull'] extends true ? never : null) };

function toDto(r: Row): VatCode {
  const { archivedAt, ...rest } = r;
  return vatCodeSchema.parse({ ...rest, archived: archivedAt !== null });
}

/** VAT codes ordered by code; `cursor` is the last code of the previous page. */
export async function listVatCodes(ctx: Ctx, input: ListInput = {}): Promise<Page<VatCode>> {
  const q = parseInput(listInput, input);
  return read(ctx, async (tx) => {
    await requireVatReturns(tx, ctx.administrationId);
    const rows = await tx
      .select(columns)
      .from(vatCodes)
      .where(and(eq(vatCodes.administrationId, ctx.administrationId), q.includeArchived ? undefined : isNull(vatCodes.archivedAt), q.cursor ? gt(vatCodes.code, q.cursor) : undefined))
      .orderBy(asc(vatCodes.code))
      .limit(q.limit + 1);
    const items = rows.slice(0, q.limit).map(toDto);
    return { items, nextCursor: rows.length > q.limit ? (items.at(-1)?.code ?? null) : null };
  });
}

export const createVatCodeInput = z
  .object({
    code: z.string().regex(/^[A-Z0-9_-]{1,12}$/),
    name: z.string().trim().min(1).max(200),
    direction: z.enum(['sales', 'purchase']),
    rateBps: z.number().int().min(0).max(10000),
    mechanism: z.enum(['charged', 'reverse_charge', 'none']),
    baseRubric: rubric.nullable().default(null),
    vatRubric: rubric.nullable().default(null),
    deductionRubric: rubric.nullable().default(null),
    deductibleBps: z.number().int().min(0).max(10000).default(10000),
    periodBasis: z.enum(['invoice_date', 'delivery_date']).default('invoice_date'),
    requiresCustomerVatId: z.boolean().default(false),
    invoiceNote: z.string().max(1000).nullable().default(null),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

export async function createVatCode(ctx: Ctx, input: z.input<typeof createVatCodeInput>): Promise<VatCode> {
  const { idempotencyKey, ...data } = parseInput(createVatCodeInput, input);
  return mutate(ctx, { action: 'vat_code.create', entityType: 'vat_code', input: data, idempotencyKey }, async (tx) => {
    await requireVatReturns(tx, ctx.administrationId);
    const errors = validate(await countryOf(tx, ctx.administrationId), data);
    if (errors.length > 0) throw new ServiceError('validation', 'De rubrieken passen niet bij richting en mechanisme van de btw-code.', errors);
    const [row] = await tx.insert(vatCodes).values({ administrationId: ctx.administrationId, ...data }).returning(columns);
    if (!row) throw new Error('insert returned nothing');
    return { result: toDto(row), entityId: row.id, summary: { code: row.code } };
  });
}

export const updateVatCodeInput = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(200).optional(),
    invoiceNote: z.string().max(1000).nullable().optional(),
    rateBps: z.number().int().min(0).max(10000).optional(),
    archived: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

/** Rate and mapping can only change while the code is unused (database trigger). */
export async function updateVatCode(ctx: Ctx, input: z.input<typeof updateVatCodeInput>): Promise<VatCode> {
  const { idempotencyKey, id, archived, ...data } = parseInput(updateVatCodeInput, input);
  return mutate(ctx, { action: 'vat_code.update', entityType: 'vat_code', input: { id, archived, ...data }, idempotencyKey }, async (tx) => {
    await requireVatReturns(tx, ctx.administrationId);
    if (data.rateBps !== undefined) {
      const [current] = await tx.select().from(vatCodes).where(and(eq(vatCodes.administrationId, ctx.administrationId), eq(vatCodes.id, id)));
      if (!current) throw notFound('Btw-code');
      const errors = validate(await countryOf(tx, ctx.administrationId), { ...(current as unknown as VatCodeDef), rateBps: data.rateBps });
      if (errors.length > 0) throw new ServiceError('validation', 'Dit tarief past niet bij het mechanisme van de btw-code.', errors);
    }
    const [row] = await tx
      .update(vatCodes)
      .set({ ...data, ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }) })
      .where(and(eq(vatCodes.administrationId, ctx.administrationId), eq(vatCodes.id, id)))
      .returning(columns);
    if (!row) throw notFound('Btw-code');
    return { result: toDto(row), entityId: row.id, summary: { fields: Object.keys(data), archived } };
  });
}
