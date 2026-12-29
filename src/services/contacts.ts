import { and, asc, eq, gt, ilike, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { isValidEnterpriseNumber, isValidVatId, normalizeEnterpriseNumber } from '@/core/belgium/identifiers';
import { INVOICE_LANGUAGES } from '@/core/invoice-language';
import { contacts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf } from './country';
import { type Page } from './pagination';
import { nextRecordNumber, recordNumberInput } from './record-numbers';
import { requireLanguageOn } from './invoice-languages';
import { mutate, parseInput, read } from './run';
import { acceptVatFields, vatDefaults } from './vat-period';

export const contactSchema = z.object({
  id: z.uuid(),
  isCustomer: z.boolean(),
  isSupplier: z.boolean(),
  companyName: z.string(),
  attention: z.string().nullable(),
  addressLine1: z.string().nullable(),
  addressLine2: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  countryCode: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  kvkNumber: z.string().nullable(),
  enterpriseNumber: z.string().nullable(),
  vatId: z.string().nullable(),
  paymentTermDays: z.number().int().nullable(),
  defaultExpenseAccountId: z.uuid().nullable(),
  defaultPurchaseVatCodeId: z.uuid().nullable(),
  defaultSalesVatCodeId: z.uuid().nullable(),
  externalRef: z.string().nullable(),
  /** Unique in the administration. */
  customerNumber: z.string().nullable(),
  /** The language of new invoices to this customer. */
  language: z.enum(INVOICE_LANGUAGES),
  archived: z.boolean(),
});
export type Contact = z.infer<typeof contactSchema>;

const columns = {
  id: contacts.id,
  isCustomer: contacts.isCustomer,
  isSupplier: contacts.isSupplier,
  companyName: contacts.companyName,
  attention: contacts.attention,
  addressLine1: contacts.addressLine1,
  addressLine2: contacts.addressLine2,
  postalCode: contacts.postalCode,
  city: contacts.city,
  countryCode: contacts.countryCode,
  email: contacts.email,
  phone: contacts.phone,
  kvkNumber: contacts.kvkNumber,
  enterpriseNumber: contacts.enterpriseNumber,
  vatId: contacts.vatId,
  paymentTermDays: contacts.paymentTermDays,
  defaultExpenseAccountId: contacts.defaultExpenseAccountId,
  defaultPurchaseVatCodeId: contacts.defaultPurchaseVatCodeId,
  defaultSalesVatCodeId: contacts.defaultSalesVatCodeId,
  externalRef: contacts.externalRef,
  customerNumber: contacts.customerNumber,
  language: contacts.language,
  archivedAt: contacts.archivedAt,
};

type VatDefaults = Awaited<ReturnType<typeof vatDefaults>>;

function toDto(r: { archivedAt: Date | null } & Omit<Contact, 'archived'>, vat: VatDefaults): Contact {
  const { archivedAt, ...rest } = r;
  return { ...rest, ...(vat.stored ? {} : { defaultPurchaseVatCodeId: null, defaultSalesVatCodeId: null }), archived: archivedAt !== null };
}

const text = (max: number) => z.string().trim().max(max).transform((s) => (s === '' ? null : s)).nullable();

/** Shared with the supplier that a purchase document can create. */
export const contactFields = {
  isCustomer: z.boolean(),
  isSupplier: z.boolean(),
  companyName: z.string().trim().min(1).max(200),
  attention: text(200),
  addressLine1: text(200),
  addressLine2: text(200),
  postalCode: text(20),
  city: text(100),
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  email: z.union([z.email(), z.literal('')]).transform((s) => (s === '' ? null : s)).nullable(),
  phone: text(40),
  kvkNumber: z.union([z.string().regex(/^\d{8}$/), z.literal('')]).transform((s) => (s === '' ? null : s)).nullable(),
  /** Belgian enterprise number, with or without BE and dots. */
  enterpriseNumber: z
    .string()
    .trim()
    .transform((s) => (s === '' ? null : (normalizeEnterpriseNumber(s) ?? s)))
    .refine((s) => s === null || isValidEnterpriseNumber(s), 'Ongeldig ondernemingsnummer')
    .nullable(),
  vatId: z
    .string()
    .trim()
    .transform((s) => s.replace(/[\s.]/g, '').toUpperCase())
    .pipe(z.union([z.string().regex(/^[A-Z]{2}[0-9A-Z+*]{2,13}$/, 'Ongeldig btw-id'), z.literal('')]))
    .transform((s) => (s === '' ? null : s))
    .nullable(),
  paymentTermDays: z.number().int().min(0).max(365).nullable(),
  defaultExpenseAccountId: z.uuid().nullable(),
  defaultPurchaseVatCodeId: z.uuid().nullable(),
  defaultSalesVatCodeId: z.uuid().nullable(),
  externalRef: text(100),
  customerNumber: recordNumberInput,
  language: z.enum(INVOICE_LANGUAGES),
};

export const createContactInput = z
  .object({
    ...contactFields,
    isCustomer: contactFields.isCustomer.default(true),
    isSupplier: contactFields.isSupplier.default(false),
    /** The country of the administration when absent. */
    countryCode: contactFields.countryCode.optional(),
    attention: contactFields.attention.optional(),
    addressLine1: contactFields.addressLine1.optional(),
    addressLine2: contactFields.addressLine2.optional(),
    postalCode: contactFields.postalCode.optional(),
    city: contactFields.city.optional(),
    email: contactFields.email.optional(),
    phone: contactFields.phone.optional(),
    kvkNumber: contactFields.kvkNumber.optional(),
    enterpriseNumber: contactFields.enterpriseNumber.optional(),
    vatId: contactFields.vatId.optional(),
    paymentTermDays: contactFields.paymentTermDays.optional(),
    defaultExpenseAccountId: contactFields.defaultExpenseAccountId.optional(),
    defaultPurchaseVatCodeId: contactFields.defaultPurchaseVatCodeId.optional(),
    defaultSalesVatCodeId: contactFields.defaultSalesVatCodeId.optional(),
    externalRef: contactFields.externalRef.optional(),
    /** Without one a customer gets the next number, if the administration has them. */
    customerNumber: contactFields.customerNumber.optional(),
    language: contactFields.language.default('nl'),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

/** A Belgian administration checks the VAT number itself, because the listings depend on it (BE10, BE11). */
export async function checkVatId(tx: Tx, ctx: Ctx, vatId: string | null | undefined): Promise<void> {
  if (vatId && !isValidVatId(vatId) && (await countryOf(tx, ctx.administrationId)) === 'BE') throw new ServiceError('validation', 'Ongeldig btw-nummer.');
}

export async function createContact(ctx: Ctx, input: z.input<typeof createContactInput>): Promise<Contact> {
  const { idempotencyKey, ...data } = parseInput(createContactInput, input);
  return mutate(ctx, { action: 'contact.create', entityType: 'contact', input: data, idempotencyKey }, async (tx) => {
    await checkVatId(tx, ctx, data.vatId);
    const countryCode = data.countryCode ?? (await countryOf(tx, ctx.administrationId));
    await requireLanguageOn(tx, ctx.administrationId, data.language);
    const accepted = await acceptVatFields(tx, ctx.administrationId, data, ['defaultPurchaseVatCodeId', 'defaultSalesVatCodeId']);
    const customerNumber = data.customerNumber ?? (data.isCustomer ? await nextRecordNumber(tx, ctx.administrationId, 'customer') : null);
    const [row] = await tx.insert(contacts).values({ administrationId: ctx.administrationId, ...accepted, countryCode, customerNumber }).returning(columns);
    if (!row) throw new Error('insert returned nothing');
    return { result: toDto(row, await vatDefaults(tx, ctx.administrationId)), entityId: row.id, summary: { companyName: row.companyName } };
  });
}

export const updateContactInput = z
  .object({
    id: z.uuid(),
    ...Object.fromEntries(Object.entries(contactFields).map(([k, v]) => [k, v.optional()])),
    archived: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  } as { id: z.ZodUUID; archived: z.ZodOptional<z.ZodBoolean>; idempotencyKey: z.ZodOptional<z.ZodString> } & { [K in keyof typeof contactFields]: z.ZodOptional<(typeof contactFields)[K]> })
  .strict();

export async function updateContact(ctx: Ctx, input: z.input<typeof updateContactInput>): Promise<Contact> {
  const { idempotencyKey, id, archived, ...data } = parseInput(updateContactInput, input);
  return mutate(ctx, { action: 'contact.update', entityType: 'contact', input: { id, archived, ...data }, idempotencyKey }, async (tx) => {
    await checkVatId(tx, ctx, data.vatId);
    if (data.language) {
      const [current] = await tx.select({ language: contacts.language }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, id)));
      if (current) await requireLanguageOn(tx, ctx.administrationId, data.language, current.language);
    }
    const accepted = await acceptVatFields(tx, ctx.administrationId, data, ['defaultPurchaseVatCodeId', 'defaultSalesVatCodeId']);
    if (data.isCustomer && !data.customerNumber) {
      // Who becomes a customer gets a number, as a new customer does.
      const [current] = await tx.select({ isCustomer: contacts.isCustomer, customerNumber: contacts.customerNumber }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, id))).for('update');
      if (current && !current.isCustomer) accepted.customerNumber = current.customerNumber ?? (await nextRecordNumber(tx, ctx.administrationId, 'customer'));
    }
    const [row] = await tx
      .update(contacts)
      .set({ id, ...accepted, ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }) })
      .where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, id)))
      .returning(columns);
    if (!row) throw notFound('Contact');
    return { result: toDto(row, await vatDefaults(tx, ctx.administrationId)), entityId: row.id, summary: { fields: Object.keys(data), archived } };
  });
}

export async function getContact(ctx: Ctx, id: string): Promise<Contact> {
  const cid = parseInput(z.uuid(), id);
  return read(ctx, async (tx) => {
    const [row] = await tx.select(columns).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, cid)));
    if (!row) throw notFound('Contact');
    return toDto(row, await vatDefaults(tx, ctx.administrationId));
  });
}

export const listContactsInput = z
  .object({
    limit: z.number().int().min(1).max(100).default(100),
    cursor: z.uuid().optional(),
    includeArchived: z.boolean().default(false),
    search: z.string().trim().max(100).optional(),
    role: z.enum(['customer', 'supplier']).optional(),
  })
  .strict();

/** Contacts ordered by id (creation order); `search` matches name, number, city, email or VAT id. */
export async function listContacts(ctx: Ctx, input: z.input<typeof listContactsInput> = {}): Promise<Page<Contact>> {
  const q = parseInput(listContactsInput, input);
  return read(ctx, async (tx) => {
    const pattern = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
    const rows = await tx
      .select(columns)
      .from(contacts)
      .where(
        and(
          eq(contacts.administrationId, ctx.administrationId),
          q.includeArchived ? undefined : isNull(contacts.archivedAt),
          q.cursor ? gt(contacts.id, q.cursor) : undefined,
          q.role === 'customer' ? eq(contacts.isCustomer, true) : q.role === 'supplier' ? eq(contacts.isSupplier, true) : undefined,
          pattern ? or(ilike(contacts.companyName, pattern), ilike(contacts.customerNumber, pattern), ilike(contacts.city, pattern), ilike(contacts.email, pattern), ilike(contacts.vatId, pattern)) : undefined,
        ),
      )
      .orderBy(asc(contacts.id))
      .limit(q.limit + 1);
    const defaults = await vatDefaults(tx, ctx.administrationId);
    const items = rows.slice(0, q.limit).map((r) => toDto(r, defaults));
    return { items, nextCursor: rows.length > q.limit ? (items.at(-1)?.id ?? null) : null };
  });
}
