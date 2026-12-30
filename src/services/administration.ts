import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isValidEnterpriseNumber, isValidVatId } from '@/core/belgium/identifiers';
import { canSwitchVatPeriod } from '@/core/belgium/periods';
import { BOOKKEEPING_COUNTRIES } from '@/core/countries';
import { EXTRA_LANGUAGES } from '@/core/invoice-language';
import { legalFormProfile } from '@/core/legal-form-profiles';
import { BELGIAN_SUPPORTED_LEGAL_FORMS, SUPPORTED_LEGAL_FORMS, isSupportedLegalForm } from '@/core/legal-forms';
import { BELGIAN_VAT_PERIODS, VAT_PERIODS } from '@/core/vat-period';
import { administrations, vatReturns } from '@/db/schema/public';
import { BELGIAN_DEFAULTS, seedStandardSchema } from '@/db/seed';
import { type Tx } from '@/db/types';
import { BIC_PATTERN } from '@/lib/company-input';
import { withUser } from '@/db/tenant';
import { type Ctx, notFound, ServiceError } from './context';
import { countryOf, getBookkeepingCountry } from './country';
import { applyLegalForm, hasBookings } from './legal-form';
import { applyPartners, newPartnersInput } from './partners';
import { checkedPaymentLink } from './payment-link';
import { mutate, parseInput, read } from './run';
import { changeVatPeriod } from './vat-period';

const LEGAL_FORM_IDS = [...new Set([...SUPPORTED_LEGAL_FORMS, ...BELGIAN_SUPPORTED_LEGAL_FORMS])] as const;
const VAT_PERIOD_IDS = [...new Set([...VAT_PERIODS, ...BELGIAN_VAT_PERIODS])] as const;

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
  /** The BIC and the name of the bank are printed with the IBAN on invoices to another country (B194). */
  bic: z.string().nullable(),
  bankName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  invoiceNumberFormat: z.string(),
  defaultPaymentTermDays: z.number().int(),
  invoiceFooter: z.string().nullable(),
  invoiceLanguages: z.array(z.enum(EXTRA_LANGUAGES)).describe('Talen voor facturen die naast Nederlands (nl) aanstaan.'),
  /** Without one for a language, its invoices print invoiceFooter. */
  invoiceFooters: z.partialRecord(z.enum(EXTRA_LANGUAGES), z.string()).describe('Eigen voettekst per taal. Zonder eigen voettekst geldt invoiceFooter.'),
  /** A SEPA QR code on final invoices (B193). */
  paymentQr: z.boolean(),
  /** With fields that are filled in per invoice (B223). */
  paymentLink: z.string().nullable().describe('Vaste link om online te betalen, met invulvelden. Komt op elke nieuwe factuur zonder eigen betaallink.'),
  customerNumberOnInvoice: z.boolean(),
  /** `none`: no VAT returns, so no VAT in the books (B82). `month` only in Belgium (BE5). */
  vatPeriod: z.enum(VAT_PERIOD_IDS),
  korEnabled: z.boolean(),
  bookkeepingStartDate: z.string().nullable(),
  readOnlySince: z.string().optional().describe('Alleen als de administratie op alleen-lezen staat: sinds wanneer. Lezen en exporteren kan dan nog, wijzigen niet.'),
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
  bic: administrations.bic,
  bankName: administrations.bankName,
  email: administrations.email,
  phone: administrations.phone,
  invoiceNumberFormat: administrations.invoiceNumberFormat,
  defaultPaymentTermDays: administrations.defaultPaymentTermDays,
  invoiceFooter: administrations.invoiceFooter,
  invoiceLanguages: administrations.invoiceLanguages,
  invoiceFooters: administrations.invoiceFooters,
  paymentQr: administrations.paymentQr,
  paymentLink: administrations.paymentLink,
  customerNumberOnInvoice: administrations.customerNumberOnInvoice,
  vatPeriod: administrations.vatPeriod,
  korEnabled: administrations.korEnabled,
  bookkeepingStartDate: administrations.bookkeepingStartDate,
};

export async function getAdministration(ctx: Ctx): Promise<Administration> {
  return read(ctx, async (tx, { readOnlySince }) => {
    const [row] = await tx.select(columns).from(administrations).where(eq(administrations.id, ctx.administrationId));
    if (!row) throw notFound('Administratie');
    return readOnlySince ? { ...row, readOnlySince } : row;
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
    bic: z.string().regex(BIC_PATTERN).nullable().optional(),
    bankName: optionalText(100),
    email: z.email().nullable().optional(),
    phone: optionalText(40),
    invoiceNumberFormat: z.string().includes('{nnnn}').max(40).optional(),
    defaultPaymentTermDays: z.number().int().min(0).max(365).optional(),
    invoiceFooter: optionalText(1000),
    /** All that are on. */
    invoiceLanguages: z.array(z.enum(EXTRA_LANGUAGES)).transform((on) => EXTRA_LANGUAGES.filter((l) => on.includes(l))).optional(),
    /** Only the languages given are changed; empty or null removes one. */
    invoiceFooters: z.partialRecord(z.enum(EXTRA_LANGUAGES), z.string().trim().max(1000).nullable()).optional(),
    paymentQr: z.boolean().optional(),
    /** Null or empty removes it (B223). */
    paymentLink: optionalText(2000),
    customerNumberOnInvoice: z.boolean().optional(),
    bookkeepingStartDate: z.iso.date().nullable().optional(),
    /** Whether VAT returns are filed; fixed after the first booking (B82). In Belgium how often: per quarter or per month (BE5). */
    vatPeriod: z.enum(VAT_PERIOD_IDS).optional(),
  })
  .strict();

type AdministrationChange = z.output<typeof updateAdministrationInput>;

/** What depends on the country: monthly returns or none, and the check digits of a Belgian VAT number. */
async function checkCountryRules(tx: Tx, ctx: Ctx, data: AdministrationChange, country: Administration['bookkeepingCountry']): Promise<void> {
  if (country === 'BE' && data.vatId && !isValidVatId(data.vatId)) throw new ServiceError('validation', 'Ongeldig btw-nummer.');
  if (!data.vatPeriod) return;
  if (country !== 'BE') {
    if (data.vatPeriod === 'month') throw new ServiceError('validation', 'Aangifte per maand is er alleen voor een Belgische administratie.');
    return;
  }
  if (data.vatPeriod === 'none') throw new ServiceError('validation', 'Een Belgische administratie zonder btw-aangifte wordt nog niet ondersteund.');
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
  const { invoiceFooters, ...plain } = data;
  if (plain.paymentLink !== undefined) plain.paymentLink = checkedPaymentLink(plain.paymentLink);
  const footers = invoiceFooters && JSON.stringify(Object.fromEntries(Object.entries(invoiceFooters).map(([language, text]) => [language, text || null])));
  return mutate(ctx, { action: 'administration.update', entityType: 'administration', input: data }, async (tx) => {
    await checkCountryRules(tx, ctx, data, await countryOf(tx, ctx.administrationId));
    if (data.vatPeriod) {
      // No booking until commit: whether something is booked decides whether the choice may change.
      await tx.execute(sql`select app.lock_periods_for_closing()`);
      await changeVatPeriod(tx, ctx.administrationId, data.vatPeriod);
    }
    const [row] = await tx.update(administrations).set({ ...plain, ...(footers ? { invoiceFooters: sql`jsonb_strip_nulls(${administrations.invoiceFooters} || ${footers}::jsonb)` } : {}) }).where(eq(administrations.id, ctx.administrationId)).returning(columns);
    if (!row) throw notFound('Administratie');
    return { result: row, entityId: row.id, summary: { fields: Object.keys(data) } };
  });
}

/** Whether to show the first setup: only to an owner, since a viewer cannot save it, and not while the administration is read-only. */
export async function needsOnboarding(ctx: Ctx): Promise<boolean> {
  return read(ctx, async (tx, rctx) => {
    if (rctx.role !== 'owner' || rctx.readOnlySince) return false;
    const [row] = await tx.select({ onboardedAt: administrations.onboardedAt }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    return row?.onboardedAt === null;
  });
}

const COUNTRY_DEFAULTS = {
  NL: { bookkeepingCountry: 'NL', countryCode: 'NL', defaultPaymentTermDays: 14, vatPeriod: 'quarter' },
  BE: { ...BELGIAN_DEFAULTS, vatPeriod: 'quarter' },
} as const;

export const completeOnboardingInput = updateAdministrationInput
  .omit({ invoiceLanguages: true, invoiceFooters: true, paymentLink: true })
  .extend({
    country: z.enum(BOOKKEEPING_COUNTRIES).optional(),
    legalForm: z.enum(LEGAL_FORM_IDS),
    /** Required for a vof or maatschap, refused for another legal form. */
    partners: newPartnersInput.optional(),
  })
  .strict();

/**
 * Saves the first setup, once per administration: the legal form with its equity accounts, and the company
 * details. The legal form is fixed after this; the other details change through updateAdministration.
 * Another country than the administration was created with replaces the standard accounts and VAT codes.
 */
export async function completeOnboarding(ctx: Ctx, input: z.input<typeof completeOnboardingInput>): Promise<Administration> {
  const { country: chosen, partners, ...data } = parseInput(completeOnboardingInput, input);
  const country = chosen ?? (await getBookkeepingCountry(ctx));
  if (!isSupportedLegalForm(data.legalForm, country)) throw new ServiceError('validation', 'Deze rechtsvorm wordt nog niet ondersteund.', [{ path: ['legalForm'], message: 'Deze rechtsvorm wordt nog niet ondersteund.' }]);
  return mutate(ctx, { action: 'administration.onboard', entityType: 'administration', input: { country, ...data, partners } }, async (tx) => {
    // No booking until commit: whether something is booked decides what may still change.
    await tx.execute(sql`select app.lock_periods_for_closing()`);
    const [current] = await tx.select({ country: administrations.bookkeepingCountry, legalForm: administrations.legalForm, onboardedAt: administrations.onboardedAt }).from(administrations).where(eq(administrations.id, ctx.administrationId)).for('update');
    if (!current) throw notFound('Administratie');
    if (current.onboardedAt) throw new ServiceError('conflict', 'Deze administratie is al ingericht. Wijzig de gegevens bij Instellingen.');
    const otherCountry = country !== current.country;
    if ((otherCountry || data.legalForm !== current.legalForm) && (await hasBookings(tx, ctx.administrationId))) {
      throw new ServiceError(
        'validation',
        otherCountry
          ? 'In deze administratie is al geboekt, dus het land ligt vast. Voor een ander land maak je een nieuwe administratie.'
          : 'In deze administratie is al geboekt, dus de rechtsvorm ligt vast. Voor een andere rechtsvorm maak je een nieuwe administratie.',
      );
    }
    await checkCountryRules(tx, ctx, data, country);
    if (data.vatPeriod && !otherCountry) await changeVatPeriod(tx, ctx.administrationId, data.vatPeriod);
    // Another country, and another legal form in Belgium, get a new chart: the database removes the standard
    // accounts and VAT codes of the earlier choice (migrations-belgium/0000_belgium.sql).
    const newChart = otherCountry || (country === 'BE' && data.legalForm !== current.legalForm);
    const profile = legalFormProfile(data.legalForm, country);
    const accounts = newChart ? null : await applyLegalForm(tx, ctx.administrationId, profile, legalFormProfile(current.legalForm, country));
    const [row] = await tx
      .update(administrations)
      .set({ ...(otherCountry ? COUNTRY_DEFAULTS[country] : {}), ...data, onboardedAt: new Date() })
      .where(eq(administrations.id, ctx.administrationId))
      .returning(columns);
    if (!row) throw notFound('Administratie');
    if (newChart) await seedStandardSchema(tx, ctx.administrationId, data.legalForm);
    // After the chart: a new chart would take the accounts of the partners away.
    const ofPartners = await applyPartners(tx, ctx.administrationId, profile.hasPartners, partners);
    return { result: row, entityId: row.id, summary: { fields: Object.keys(data), ...(accounts ? { accountsAdded: [...accounts.added.map((a) => a.code), ...ofPartners], accountsArchived: accounts.archived } : { country, ...(ofPartners.length > 0 ? { accountsAdded: ofPartners } : {}) }) } };
  });
}

/** The administrations the user is a member of (for choosing one after login). */
export async function listMyAdministrations(userId: string): Promise<{ id: string; name: string }[]> {
  return withUser(userId, (tx) =>
    tx.select({ id: administrations.id, name: administrations.name }).from(administrations).orderBy(administrations.name),
  );
}
