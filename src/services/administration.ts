import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { isValidEnterpriseNumber, isValidVatId } from '@/core/belgium/identifiers';
import { canSwitchVatPeriod } from '@/core/belgium/periods';
import { BOOKKEEPING_COUNTRIES } from '@/core/countries';
import { BELGIAN_SUPPORTED_LEGAL_FORMS, SUPPORTED_LEGAL_FORMS, isSupportedLegalForm } from '@/core/legal-forms';
import { administrations, vatReturns } from '@/db/schema/public';
import { BELGIAN_DEFAULTS, seedStandardSchema } from '@/db/seed';
import { type Tx } from '@/db/types';
import { withUser } from '@/db/tenant';
import { type Ctx, notFound, ServiceError } from './context';
import { countryOf, getBookkeepingCountry } from './country';
import { mutate, parseInput, read } from './run';

const LEGAL_FORM_IDS = [...new Set([...SUPPORTED_LEGAL_FORMS, ...BELGIAN_SUPPORTED_LEGAL_FORMS])] as const;

export const administrationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  bookkeepingCountry: z.enum(BOOKKEEPING_COUNTRIES).describe('Land waarvan de boekhoud- en btw-regels gelden: NL of BE.'),
  legalForm: z.enum(LEGAL_FORM_IDS),
  legalName: z.string().nullable(),
  addressLine1: z.string().nullable(),
  addressLine2: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  countryCode: z.string(),
  kvkNumber: z.string().nullable(),
  enterpriseNumber: z.string().nullable().describe('Ondernemingsnummer (België).'),
  vatId: z.string().nullable(),
  iban: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  invoiceNumberFormat: z.string(),
  defaultPaymentTermDays: z.number().int(),
  invoiceFooter: z.string().nullable(),
  vatPeriod: z.enum(['month', 'quarter']),
  korEnabled: z.boolean(),
  bookkeepingStartDate: z.string().nullable(),
});
export type Administration = z.infer<typeof administrationSchema>;

const columns = {
  id: administrations.id,
  name: administrations.name,
  bookkeepingCountry: administrations.bookkeepingCountry,
  legalForm: administrations.legalForm,
  legalName: administrations.legalName,
  addressLine1: administrations.addressLine1,
  addressLine2: administrations.addressLine2,
  postalCode: administrations.postalCode,
  city: administrations.city,
  countryCode: administrations.countryCode,
  kvkNumber: administrations.kvkNumber,
  enterpriseNumber: administrations.enterpriseNumber,
  vatId: administrations.vatId,
  iban: administrations.iban,
  email: administrations.email,
  phone: administrations.phone,
  invoiceNumberFormat: administrations.invoiceNumberFormat,
  defaultPaymentTermDays: administrations.defaultPaymentTermDays,
  invoiceFooter: administrations.invoiceFooter,
  vatPeriod: administrations.vatPeriod,
  korEnabled: administrations.korEnabled,
  bookkeepingStartDate: administrations.bookkeepingStartDate,
};

export async function getAdministration(ctx: Ctx): Promise<Administration> {
  return read(ctx, async (tx) => {
    const [row] = await tx.select(columns).from(administrations).where(eq(administrations.id, ctx.administrationId));
    if (!row) throw notFound('Administratie');
    return row;
  });
}

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const updateAdministrationInput = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    legalName: optionalText(200),
    addressLine1: optionalText(200),
    addressLine2: optionalText(200),
    postalCode: optionalText(20),
    city: optionalText(100),
    countryCode: z.string().regex(/^[A-Z]{2}$/).optional(),
    kvkNumber: z.string().regex(/^\d{8}$/).nullable().optional(),
    enterpriseNumber: z.string().refine(isValidEnterpriseNumber, 'Ongeldig ondernemingsnummer').nullable().optional(),
    vatId: z.string().regex(/^[A-Z]{2}[0-9A-Z+*.]{2,13}$/).nullable().optional(),
    iban: z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/).nullable().optional(),
    email: z.email().nullable().optional(),
    phone: optionalText(40),
    invoiceNumberFormat: z.string().includes('{nnnn}').max(40).optional(),
    defaultPaymentTermDays: z.number().int().min(0).max(365).optional(),
    invoiceFooter: optionalText(1000),
    /** How often the business files its VAT return: per month only in Belgium (BE5). */
    vatPeriod: z.enum(['month', 'quarter']).optional(),
    bookkeepingStartDate: z.iso.date().nullable().optional(),
  })
  .strict();

type AdministrationChange = z.output<typeof updateAdministrationInput>;

/** What depends on the country: monthly returns, and the check digits of a Belgian VAT number. */
async function checkCountryRules(tx: Tx, ctx: Ctx, data: AdministrationChange, country: Administration['bookkeepingCountry']): Promise<void> {
  if (country === 'BE' && data.vatId && !isValidVatId(data.vatId)) throw new ServiceError('validation', 'Ongeldig btw-nummer.');
  if (!data.vatPeriod) return;
  if (country !== 'BE') {
    if (data.vatPeriod === 'month') throw new ServiceError('validation', 'Aangifte per maand is er alleen voor een Belgische administratie.');
    return;
  }
  const [last] = await tx
    .select({ end: vatReturns.periodEnd })
    .from(vatReturns)
    .where(and(eq(vatReturns.administrationId, ctx.administrationId), isNull(vatReturns.reopenedAt)))
    .orderBy(desc(vatReturns.periodEnd))
    .limit(1);
  if (!canSwitchVatPeriod(data.vatPeriod, last?.end ?? null)) {
    throw new ServiceError('validation', 'Overstappen naar een kwartaalaangifte kan pas als de laatste maand van het lopende kwartaal is afgesloten.');
  }
}

export async function updateAdministration(ctx: Ctx, input: z.input<typeof updateAdministrationInput>): Promise<Administration> {
  const data = parseInput(updateAdministrationInput, input);
  return mutate(ctx, { action: 'administration.update', entityType: 'administration', input: data }, async (tx) => {
    await checkCountryRules(tx, ctx, data, await countryOf(tx, ctx.administrationId));
    const [row] = await tx.update(administrations).set(data).where(eq(administrations.id, ctx.administrationId)).returning(columns);
    if (!row) throw notFound('Administratie');
    return { result: row, entityId: row.id, summary: { fields: Object.keys(data) } };
  });
}

/** Whether to show the first setup: only to an owner, since a viewer cannot save it. */
export async function needsOnboarding(ctx: Ctx): Promise<boolean> {
  return read(ctx, async (tx, rctx) => {
    if (rctx.role !== 'owner') return false;
    const [row] = await tx.select({ onboardedAt: administrations.onboardedAt }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    return row?.onboardedAt === null;
  });
}

const COUNTRY_DEFAULTS = {
  NL: { bookkeepingCountry: 'NL', countryCode: 'NL', defaultPaymentTermDays: 14 },
  BE: BELGIAN_DEFAULTS,
} as const;

export const completeOnboardingInput = updateAdministrationInput.extend({ country: z.enum(BOOKKEEPING_COUNTRIES).optional(), legalForm: z.enum(LEGAL_FORM_IDS) }).strict();

/**
 * Saves the first setup, once per administration. Another country or legal form than the administration was
 * created with replaces the standard accounts and VAT codes; the database refuses that once there are bookings.
 * Later changes go through updateAdministration.
 */
export async function completeOnboarding(ctx: Ctx, input: z.input<typeof completeOnboardingInput>): Promise<Administration> {
  const { country: chosen, ...data } = parseInput(completeOnboardingInput, input);
  const country = chosen ?? (await getBookkeepingCountry(ctx));
  if (!isSupportedLegalForm(data.legalForm, country)) throw new ServiceError('validation', 'Deze rechtsvorm wordt nog niet ondersteund.', [{ path: ['legalForm'], message: 'Deze rechtsvorm wordt nog niet ondersteund.' }]);
  return mutate(ctx, { action: 'administration.onboard', entityType: 'administration', input: { country, ...data } }, async (tx) => {
    await checkCountryRules(tx, ctx, data, country);
    const [before] = await tx.select(columns).from(administrations).where(eq(administrations.id, ctx.administrationId));
    const otherCountry = before?.bookkeepingCountry !== country;
    const [row] = await tx
      .update(administrations)
      .set({ ...(otherCountry ? COUNTRY_DEFAULTS[country] : {}), ...data, onboardedAt: new Date() })
      .where(and(eq(administrations.id, ctx.administrationId), isNull(administrations.onboardedAt)))
      .returning(columns);
    if (!row) throw new ServiceError('conflict', 'Deze administratie is al ingericht. Wijzig de gegevens bij Instellingen.');
    // The database removed the standard accounts and VAT codes of the earlier choice (0014_belgium.sql).
    if (otherCountry || before?.legalForm !== data.legalForm) await seedStandardSchema(tx, ctx.administrationId);
    return { result: row, entityId: row.id, summary: { fields: Object.keys(data) } };
  });
}

/** The administrations the user is a member of (for choosing one after login). */
export async function listMyAdministrations(userId: string): Promise<{ id: string; name: string }[]> {
  return withUser(userId, (tx) =>
    tx.select({ id: administrations.id, name: administrations.name }).from(administrations).orderBy(administrations.name),
  );
}
