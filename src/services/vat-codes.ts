import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { validateBelgianVatCodeDef } from '@/core/belgium/vat-validation';
import { type BookkeepingCountry } from '@/core/countries';
import { VAT_TAGS, type VatCodeDef } from '@/core/vat';
import { isStandardCodeWithoutVat } from '@/core/vat-period';
import { type VatCodeError, validateVatCodeDef, vatCodeErrorText } from '@/core/vat-validation';
import { vatCodes } from '@/db/schema/public';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf } from './country';
import { type ListInput, type Page, listInput } from './pagination';
import { mutate, parseInput, read } from './run';
import { requireVatReturns } from './vat-period';

/** A rubric of the Dutch return, or a tag of the Belgian one (BE1). */
const rubric = z.enum(VAT_TAGS);

const validate = (country: BookkeepingCountry, def: Omit<VatCodeDef, 'code' | 'name' | 'periodBasis'>): string[] => {
  if (country === 'BE') return validateBelgianVatCodeDef(def);
  return [...validateVatCodeDef(def), ...((def.deductibleBps ?? 10000) === 10000 ? [] : ['deductible_out_of_range'])];
};

function refuse(country: BookkeepingCountry, errors: readonly string[], mappingText: string): void {
  // The legal reasons are about the Dutch rubrics; a Belgian mapping has none of those errors.
  if (errors.length > 0) throw new ServiceError('validation', country === 'BE' ? mappingText : vatCodeErrorText(errors as VatCodeError[], mappingText), errors);
}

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

/** What a person types, with what to say when it is wrong. */
const TYPED = {
  code: 'Een code heeft 1 tot 12 tekens: hoofdletters, cijfers, - en _.',
  name: 'Vul een naam in, van hoogstens 200 tekens.',
  rateBps: 'Het tarief ligt tussen 0% en 100%.',
  invoiceNote: 'De tekst op de factuur heeft hoogstens 200 tekens.',
};
const nameInput = z.string().trim().min(1, TYPED.name).max(200, TYPED.name);
const rateInput = z.number().int().min(0, TYPED.rateBps).max(10000, TYPED.rateBps);
/** The Belgian text for reverse charge between contractors is a few sentences long; `noteFits` keeps the Dutch limit. */
const noteInput = z.string().max(1000, 'De tekst op de factuur heeft hoogstens 1000 tekens.').nullable();
function noteFits(country: BookkeepingCountry, note: string | null | undefined): void {
  if (country === 'NL' && note && note.length > 200) throw new ServiceError('validation', TYPED.invoiceNote);
}

/** parseInput, where the message itself says which typed field is wrong. */
function parseTyped<T>(schema: Parameters<typeof parseInput<T>>[0], input: unknown): T {
  try {
    return parseInput(schema, input);
  } catch (e) {
    const issues = e instanceof ServiceError && Array.isArray(e.details) ? (e.details as { message: string }[]) : [];
    const said = Object.values(TYPED).filter((text) => issues.some((i) => i.message === text));
    throw said.length > 0 && said.length === issues.length ? new ServiceError('validation', said.join(' ')) : e;
  }
}

export const createVatCodeInput = z
  .object({
    code: z.string().regex(/^[A-Z0-9_-]{1,12}$/, TYPED.code),
    name: nameInput,
    direction: z.enum(['sales', 'purchase']),
    rateBps: rateInput,
    mechanism: z.enum(['charged', 'reverse_charge', 'none']),
    baseRubric: rubric.nullable().default(null),
    vatRubric: rubric.nullable().default(null),
    deductionRubric: rubric.nullable().default(null),
    deductibleBps: z.number().int().min(0).max(10000).default(10000),
    periodBasis: z.enum(['invoice_date', 'delivery_date']).default('invoice_date'),
    requiresCustomerVatId: z.boolean().default(false),
    invoiceNote: noteInput.default(null),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

export async function createVatCode(ctx: Ctx, input: z.input<typeof createVatCodeInput>): Promise<VatCode> {
  const { idempotencyKey, ...data } = parseTyped(createVatCodeInput, input);
  return mutate(ctx, { action: 'vat_code.create', entityType: 'vat_code', input: data, idempotencyKey }, async (tx) => {
    await requireVatReturns(tx, ctx.administrationId);
    const country = await countryOf(tx, ctx.administrationId);
    noteFits(country, data.invoiceNote);
    refuse(country, validate(country, data), 'De rubrieken passen niet bij richting en mechanisme van de btw-code.');
    const [row] = await tx.insert(vatCodes).values({ administrationId: ctx.administrationId, ...data }).returning(columns);
    if (!row) throw new Error('insert returned nothing');
    return { result: toDto(row), entityId: row.id, summary: { code: row.code } };
  });
}

export const updateVatCodeInput = z
  .object({
    id: z.uuid(),
    name: nameInput.optional(),
    invoiceNote: noteInput.optional(),
    rateBps: rateInput.optional(),
    archived: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

/** Rate and mapping can only change while the code is unused (database trigger). What reverse charge needs on the invoice stays (B235). */
export async function updateVatCode(ctx: Ctx, input: z.input<typeof updateVatCodeInput>): Promise<VatCode> {
  const { idempotencyKey, id, archived, ...data } = parseTyped(updateVatCodeInput, input);
  return mutate(ctx, { action: 'vat_code.update', entityType: 'vat_code', input: { id, archived, ...data }, idempotencyKey }, async (tx) => {
    await requireVatReturns(tx, ctx.administrationId);
    if (archived) {
      const [current] = await tx.select({ code: vatCodes.code }).from(vatCodes).where(and(eq(vatCodes.administrationId, ctx.administrationId), eq(vatCodes.id, id)));
      if (current && isStandardCodeWithoutVat(current.code)) throw new ServiceError('validation', `Btw-code ${current.code} is niet te archiveren: de app zet hem zelf op regels zonder btw.`);
    }
    if (data.rateBps !== undefined || data.invoiceNote !== undefined) {
      const [current] = await tx.select().from(vatCodes).where(and(eq(vatCodes.administrationId, ctx.administrationId), eq(vatCodes.id, id)));
      if (!current) throw notFound('Btw-code');
      const { rateBps = current.rateBps, invoiceNote = current.invoiceNote } = data;
      const country = await countryOf(tx, ctx.administrationId);
      noteFits(country, data.invoiceNote);
      // An update cannot change whether the VAT id is asked for, so that must not keep an old code from getting its text.
      const errors = validate(country, { ...(current as unknown as VatCodeDef), rateBps, invoiceNote }).filter((e) => e !== 'sales_3b_needs_customer_vat_id');
      refuse(country, errors, 'Dit tarief past niet bij het mechanisme van de btw-code.');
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
