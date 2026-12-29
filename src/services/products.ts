import { and, asc, eq, gt, ilike, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { ledgerAccounts, products, vatCodes } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { type Page } from './pagination';
import { nextRecordNumber, recordNumberInput } from './record-numbers';
import { mutate, parseInput, read } from './run';
import { acceptVatFields, checkCodeIdsFit, vatDefaults } from './vat-period';

export const productSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Unique in the administration. */
  productNumber: z.string().nullable(),
  description: z.string().nullable(),
  unit: z.string().nullable(),
  unitPriceCents: z.number().int(),
  vatCodeId: z.uuid(),
  revenueAccountId: z.uuid(),
  archived: z.boolean(),
});
export type Product = z.infer<typeof productSchema>;

const columns = {
  id: products.id,
  name: products.name,
  productNumber: products.productNumber,
  description: products.description,
  unit: products.unit,
  unitPriceCents: products.unitPriceCents,
  vatCodeId: products.vatCodeId,
  revenueAccountId: products.revenueAccountId,
  archivedAt: products.archivedAt,
};

function toDto(r: { archivedAt: Date | null } & Omit<Product, 'archived'>, vat: Awaited<ReturnType<typeof vatDefaults>>): Product {
  const { archivedAt, ...rest } = r;
  return { ...rest, vatCodeId: vat.salesId ?? rest.vatCodeId, archived: archivedAt !== null };
}

const optionalText = (max: number) => z.string().trim().max(max).transform((s) => (s === '' ? null : s)).nullable().optional();

export const createProductInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    /** Without one a product gets the next number, if the administration has them. */
    productNumber: recordNumberInput.optional(),
    description: optionalText(2000),
    unit: optionalText(20),
    unitPriceCents: z.number().int().refine(Number.isSafeInteger),
    /** Required, except in an administration without VAT returns. */
    vatCodeId: z.uuid().optional(),
    revenueAccountId: z.uuid(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

/** A product sells: a sales VAT code and a revenue account. */
async function checkSalesRefs(tx: Tx, administrationId: string, refs: { vatCodeId?: string; revenueAccountId?: string }) {
  if (refs.vatCodeId) {
    const [c] = await tx.select({ direction: vatCodes.direction }).from(vatCodes).where(and(eq(vatCodes.administrationId, administrationId), eq(vatCodes.id, refs.vatCodeId)));
    if (!c) throw new ServiceError('validation', 'Een verwijzing bestaat niet in deze administratie.');
    if (c.direction !== 'sales') throw new ServiceError('validation', 'Kies een btw-code voor verkoop.');
  }
  if (refs.revenueAccountId) {
    const [a] = await tx.select({ type: ledgerAccounts.type }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, administrationId), eq(ledgerAccounts.id, refs.revenueAccountId)));
    if (!a) throw new ServiceError('validation', 'Een verwijzing bestaat niet in deze administratie.');
    if (a.type !== 'revenue') throw new ServiceError('validation', 'Kies een omzetrekening.');
  }
}

export async function createProduct(ctx: Ctx, input: z.input<typeof createProductInput>): Promise<Product> {
  const { idempotencyKey, ...data } = parseInput(createProductInput, input);
  return mutate(ctx, { action: 'product.create', entityType: 'product', input: data, idempotencyKey }, async (tx) => {
    await checkSalesRefs(tx, ctx.administrationId, data);
    await checkCodeIdsFit(tx, ctx.administrationId, [data.vatCodeId]);
    const defaults = await vatDefaults(tx, ctx.administrationId);
    const vatCodeId = data.vatCodeId ?? defaults.salesId;
    if (!vatCodeId) throw new ServiceError('validation', 'Kies een btw-code voor verkoop.');
    const productNumber = data.productNumber ?? (await nextRecordNumber(tx, ctx.administrationId, 'product'));
    const [row] = await tx.insert(products).values({ administrationId: ctx.administrationId, ...data, productNumber, vatCodeId }).returning(columns);
    if (!row) throw new Error('insert returned nothing');
    return { result: toDto(row, defaults), entityId: row.id, summary: { name: row.name } };
  });
}

export const updateProductInput = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(200).optional(),
    productNumber: recordNumberInput.optional(),
    description: optionalText(2000),
    unit: optionalText(20),
    unitPriceCents: z.number().int().refine(Number.isSafeInteger).optional(),
    vatCodeId: z.uuid().optional(),
    revenueAccountId: z.uuid().optional(),
    archived: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

/** Changing a product does not change invoices: lines copy its data. */
export async function updateProduct(ctx: Ctx, input: z.input<typeof updateProductInput>): Promise<Product> {
  const { idempotencyKey, id, archived, ...data } = parseInput(updateProductInput, input);
  return mutate(ctx, { action: 'product.update', entityType: 'product', input: { id, archived, ...data }, idempotencyKey }, async (tx) => {
    await checkSalesRefs(tx, ctx.administrationId, data);
    const accepted = await acceptVatFields(tx, ctx.administrationId, data, ['vatCodeId']);
    const [row] = await tx
      .update(products)
      .set({ id, ...accepted, ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }) })
      .where(and(eq(products.administrationId, ctx.administrationId), eq(products.id, id)))
      .returning(columns);
    if (!row) throw notFound('Product');
    return { result: toDto(row, await vatDefaults(tx, ctx.administrationId)), entityId: row.id, summary: { fields: Object.keys(data), archived } };
  });
}

export async function getProduct(ctx: Ctx, id: string): Promise<Product> {
  const pid = parseInput(z.uuid(), id);
  return read(ctx, async (tx) => {
    const [row] = await tx.select(columns).from(products).where(and(eq(products.administrationId, ctx.administrationId), eq(products.id, pid)));
    if (!row) throw notFound('Product');
    return toDto(row, await vatDefaults(tx, ctx.administrationId));
  });
}

export const listProductsInput = z
  .object({
    limit: z.number().int().min(1).max(100).default(100),
    cursor: z.uuid().optional(),
    includeArchived: z.boolean().default(false),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export async function listProducts(ctx: Ctx, input: z.input<typeof listProductsInput> = {}): Promise<Page<Product>> {
  const q = parseInput(listProductsInput, input);
  return read(ctx, async (tx) => {
    const pattern = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
    const rows = await tx
      .select(columns)
      .from(products)
      .where(
        and(
          eq(products.administrationId, ctx.administrationId),
          q.includeArchived ? undefined : isNull(products.archivedAt),
          q.cursor ? gt(products.id, q.cursor) : undefined,
          pattern ? or(ilike(products.name, pattern), ilike(products.productNumber, pattern)) : undefined,
        ),
      )
      .orderBy(asc(products.id))
      .limit(q.limit + 1);
    const defaults = await vatDefaults(tx, ctx.administrationId);
    const items = rows.slice(0, q.limit).map((r) => toDto(r, defaults));
    return { items, nextCursor: rows.length > q.limit ? (items.at(-1)?.id ?? null) : null };
  });
}
