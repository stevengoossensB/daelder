import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { isValidEnterpriseNumber, isValidVatId } from '@/core/identifiers';
import { SUPPORTED_LEGAL_FORMS } from '@/core/legal-forms';
import { canSwitchVatPeriod } from '@/core/periods';
import { administrations, vatReturns } from '@/db/schema/public';
import { applyLegalForm } from '@/db/seed';
import { withUser } from '@/db/tenant';
import { type Ctx, notFound, ServiceError } from './context';
import { mutate, parseInput, read } from './run';

export const administrationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  legalForm: z.enum(SUPPORTED_LEGAL_FORMS),
  legalName: z.string().nullable(),
  addressLine1: z.string().nullable(),
  addressLine2: z.string().nullable(),
  postalCode: z.string().nullable(),
  city: z.string().nullable(),
  countryCode: z.string(),
  enterpriseNumber: z.string().nullable(),
  vatId: z.string().nullable(),
  iban: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  invoiceNumberFormat: z.string(),
  defaultPaymentTermDays: z.number().int(),
  invoiceFooter: z.string().nullable(),
  vatPeriod: z.enum(['month', 'quarter']),
  smallBusinessScheme: z.boolean(),
  bookkeepingStartDate: z.string().nullable(),
});
export type Administration = z.infer<typeof administrationSchema>;

const columns = {
  id: administrations.id,
  name: administrations.name,
  legalForm: administrations.legalForm,
  legalName: administrations.legalName,
  addressLine1: administrations.addressLine1,
  addressLine2: administrations.addressLine2,
  postalCode: administrations.postalCode,
  city: administrations.city,
  countryCode: administrations.countryCode,
  enterpriseNumber: administrations.enterpriseNumber,
  vatId: administrations.vatId,
  iban: administrations.iban,
  email: administrations.email,
  phone: administrations.phone,
  invoiceNumberFormat: administrations.invoiceNumberFormat,
  defaultPaymentTermDays: administrations.defaultPaymentTermDays,
  invoiceFooter: administrations.invoiceFooter,
  vatPeriod: administrations.vatPeriod,
  smallBusinessScheme: administrations.smallBusinessScheme,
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
    enterpriseNumber: z.string().refine(isValidEnterpriseNumber, 'Ongeldig ondernemingsnummer').nullable().optional(),
    vatId: z.string().refine(isValidVatId, 'Ongeldig btw-nummer').nullable().optional(),
    iban: z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/).nullable().optional(),
    email: z.email().nullable().optional(),
    phone: optionalText(40),
    invoiceNumberFormat: z.string().includes('{nnnn}').max(40).optional(),
    defaultPaymentTermDays: z.number().int().min(0).max(365).optional(),
    invoiceFooter: optionalText(1000),
    /** How often the business files its VAT return (BE5). */
    vatPeriod: z.enum(['month', 'quarter']).optional(),
    bookkeepingStartDate: z.iso.date().nullable().optional(),
  })
  .strict();

export async function updateAdministration(ctx: Ctx, input: z.input<typeof updateAdministrationInput>): Promise<Administration> {
  const data = parseInput(updateAdministrationInput, input);
  return mutate(ctx, { action: 'administration.update', entityType: 'administration', input: data }, async (tx) => {
    if (data.vatPeriod) {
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

export const completeOnboardingInput = updateAdministrationInput.extend({ legalForm: z.enum(SUPPORTED_LEGAL_FORMS) }).strict();

/** Saves the first setup, once per administration. Later changes go through updateAdministration. */
export async function completeOnboarding(ctx: Ctx, input: z.input<typeof completeOnboardingInput>): Promise<Administration> {
  const data = parseInput(completeOnboardingInput, input);
  return mutate(ctx, { action: 'administration.onboard', entityType: 'administration', input: data }, async (tx) => {
    const [row] = await tx
      .update(administrations)
      .set({ ...data, onboardedAt: new Date() })
      .where(and(eq(administrations.id, ctx.administrationId), isNull(administrations.onboardedAt)))
      .returning(columns);
    if (!row) throw new ServiceError('conflict', 'Deze administratie is al ingericht. Wijzig de gegevens bij Instellingen.');
    await applyLegalForm(tx, ctx.administrationId, data.legalForm);
    return { result: row, entityId: row.id, summary: { fields: Object.keys(data) } };
  });
}

/** The administrations the user is a member of (for choosing one after login). */
export async function listMyAdministrations(userId: string): Promise<{ id: string; name: string }[]> {
  return withUser(userId, (tx) =>
    tx.select({ id: administrations.id, name: administrations.name }).from(administrations).orderBy(administrations.name),
  );
}
