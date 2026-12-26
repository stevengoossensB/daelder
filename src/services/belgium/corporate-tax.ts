import { and, asc, eq, gte, isNull, lte, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { COMPANY_FORMS, bookFigures } from '@/core/belgium/annual-accounts';
import {
  ADJUSTMENT_CODE_LIST, type CorporateTax, DEFAULT_TAX_INPUT, INVESTMENT_CATEGORIES, type Reserves, TAX_RATES, TAX_SECTIONS, TAX_YEARS, type TaxFacts, type TaxInput, corporateTax, reserveCode,
} from '@/core/belgium/corporate-tax';
import { type AccountBalance } from '@/core/belgium/nbb-rubrics';
import { cars, fixedAssets } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from '../context';
import { mutate, parseInput, read } from '../run';
import { isYearClosed, loadBooks } from './annual-accounts';
import { loadCarYear } from './cars';
import { requireBelgianCompany } from './company';
import { loadYearInput, saveYearInput } from './year-inputs';

/**
 * The corporate tax of a year with the figures per code of the return (docs/beslissingen-belgie.md BE36). Nothing is
 * booked and nothing is submitted; the user types the figures into BizTax.
 */

const ONLY = 'De vennootschapsbelasting';
const KIND = 'corporate_tax';

const amount = z.number().int().min(0).max(1e13);
const reason = z.string().trim().max(1000);
export const taxInputSchema = z
  .object({
    smallCompany: z.boolean().nullable().describe('Kleine vennootschap volgens art. 1:24 WVV.'),
    smallReason: reason,
    reducedRate: z.boolean().nullable().describe('Recht op 20% op de eerste 100.000 euro (art. 215 WIB 92).'),
    reducedReason: reason,
    surchargeExempt: z.boolean().nullable().describe('Een van de eerste drie boekjaren van een kleine vennootschap: geen vermeerdering.'),
    lossLimitExempt: z.boolean().describe('Een van de eerste vier belastbare tijdperken van een kleine vennootschap: geen grens op oude verliezen.'),
    advanceCents: z.tuple([amount, amount, amount, amount]).nullable().describe('Voorafbetalingen per kwartaal, in centen.'),
    withholdingCents: amount.describe('Verrekenbare roerende voorheffing, in centen.'),
    restaurantCents: amount.nullable().describe('Welk deel van rekening 615200 restaurant is, in centen.'),
    openingLossCents: amount.nullable().describe('Fiscale verliezen van vorige jaren (code 1730 van de vorige aangifte), in centen. Null neemt de berekening van vorig jaar over.'),
    openingInvestmentCents: amount.nullable().describe('Overgedragen investeringsaftrek, in centen. Null neemt de berekening van vorig jaar over.'),
    openingInvestmentLapsingCents: amount.describe('Deel daarvan dat dit jaar voor het laatst bruikbaar is, in centen.'),
    investments: z.record(z.uuid(), z.object({ category: z.enum(INVESTMENT_CATEGORIES), reason }).strict()).describe('Per activum (assetId) de gekozen aftrek en de reden.'),
    adjustments: z.array(z.object({ code: z.enum(ADJUSTMENT_CODE_LIST as ['1201', ...typeof ADJUSTMENT_CODE_LIST]), cents: z.number().int().min(-1e13).max(1e13), reason }).strict()).max(100),
  })
  .strict();

const cents = z.number().int();
export const taxViewSchema = z.object({
  year: z.number().int(),
  assessmentYear: z.number().int(),
  closed: z.boolean(),
  saved: z.boolean(),
  input: taxInputSchema,
  lines: z.array(z.object({ section: z.enum(TAX_SECTIONS), code: z.string(), label: z.string(), cents, startCents: cents.optional() })),
  answers: z.array(z.object({ code: z.string(), label: z.string(), yes: z.boolean().nullable() })),
  taxableCents: cents,
  taxCents: cents,
  surchargeCents: cents,
  advanceCents: cents,
  withholdingCents: cents,
  dueCents: cents,
  /** What is booked on 67 and 77 now. */
  bookedTaxCents: cents,
  receptionCents: cents,
  /** Investments of the year; category is null until the user chose. */
  investments: z.array(z.object({ assetId: z.uuid(), name: z.string(), costCents: cents, category: z.enum(INVESTMENT_CATEGORIES).nullable(), reason: z.string() })),
  /** What the calculation of the year before left; null when there is none. */
  carried: z.object({ lossCents: cents.nullable(), investmentCents: cents.nullable() }),
  minDirectorPayCents: cents,
  provisional: z.array(z.string()),
  warnings: z.array(z.string()),
  sources: z.array(z.object({ label: z.string(), url: z.string() })),
});
export type TaxView = z.infer<typeof taxViewSchema>;

function reservesOf(accounts: readonly AccountBalance[]): Reserves {
  const r: Reserves = { '1005': 0, '1006': 0, '1007': 0, '1008': 0 };
  for (const a of accounts) {
    const code = reserveCode(a.code);
    if (code) r[code] -= a.balanceCents;
  }
  return r;
}

interface Calculated {
  facts: TaxFacts;
  input: TaxInput;
  saved: boolean;
  tax: CorporateTax;
  carWarnings: string[];
}

async function calculate(tx: Tx, ctx: Ctx, year: number): Promise<Calculated> {
  const own = await loadYearInput<TaxInput>(tx, ctx, KIND, year);
  const input: TaxInput = { ...DEFAULT_TAX_INPUT, ...own };
  const books = await loadBooks(tx, ctx, year);
  // Which kind of capital the company has makes no difference for the result or its division.
  const { figures } = bookFigures(books, COMPANY_FORMS.bv.capital, { toDirectorsCents: 0, toEmployeesCents: 0, toOthersCents: 0 });
  const balance = (...prefixes: string[]) => books.result.filter((a) => prefixes.some((p) => a.code.startsWith(p))).reduce((n, a) => n + a.balanceCents, 0);
  const carYear = await loadCarYear(tx, ctx, year);
  const registered = tx.select({ id: cars.fixedAssetId }).from(cars).where(and(eq(cars.administrationId, ctx.administrationId), sql`${cars.fixedAssetId} is not null`));
  const investments = await tx
    .select({ id: fixedAssets.id, name: fixedAssets.name, costCents: fixedAssets.costCents })
    .from(fixedAssets)
    .where(and(eq(fixedAssets.administrationId, ctx.administrationId), gte(fixedAssets.inUseOn, `${year}-01-01`), lte(fixedAssets.inUseOn, `${year}-12-31`), isNull(fixedAssets.openingYear), notInArray(fixedAssets.id, registered)))
    .orderBy(asc(fixedAssets.inUseOn), asc(fixedAssets.id));
  // The chain ends at the first year with known rates, or at the first year nobody filled in.
  const before = TAX_YEARS.some((y) => y === year - 1) && (await loadYearInput(tx, ctx, KIND, year - 1)) ? await calculate(tx, ctx, year - 1) : null;
  const facts: TaxFacts = {
    year,
    reservesStart: reservesOf(books.equityAtStart),
    reservesEnd: reservesOf(books.balance),
    resultCents: figures.income['9905'] ?? 0,
    distributedCents: figures.appropriation['694/7'] ?? 0,
    bookedTaxCents: balance('67', '77'),
    giftCostCents: balance('6151'),
    receptionCents: balance('6152'),
    carRejectedCents: carYear.rejectedCents,
    benefitRejectedCents: carYear.benefitRejectedCents,
    investments,
    openingLossCents: before?.tax.closing.lossCents ?? null,
    openingInvestmentCents: before?.tax.closing.investmentCents ?? null,
  };
  return { facts, input, saved: own !== null, tax: corporateTax(facts, input), carWarnings: carYear.warnings };
}

async function load(tx: Tx, ctx: Ctx, year: number): Promise<TaxView> {
  const c = await calculate(tx, ctx, year);
  const closed = await isYearClosed(tx, ctx, year);
  const { closing: _closing, ...tax } = c.tax;
  const rates = TAX_RATES[year]!;
  return {
    ...tax,
    closed,
    saved: c.saved,
    input: { ...c.input, advanceCents: c.input.advanceCents && [...c.input.advanceCents], adjustments: [...c.input.adjustments] },
    bookedTaxCents: c.facts.bookedTaxCents,
    receptionCents: c.facts.receptionCents,
    investments: c.facts.investments.map((a) => ({ assetId: a.id, name: a.name, costCents: a.costCents, category: c.input.investments[a.id]?.category ?? null, reason: c.input.investments[a.id]?.reason ?? '' })),
    carried: { lossCents: c.facts.openingLossCents, investmentCents: c.facts.openingInvestmentCents },
    minDirectorPayCents: rates.minDirectorPayCents,
    provisional: [...(closed ? [] : [`Boekjaar ${year} is nog niet afgesloten, dus de boekingen kunnen nog veranderen.`]), ...tax.provisional, ...c.carWarnings.map((w) => `Wagenregister: ${w}`)],
    sources: [...rates.sources],
  };
}

const year = z.number().int().min(2000).max(2999);

function requireKnownYear(y: number): void {
  if (!TAX_YEARS.some((t) => t === y)) throw new ServiceError('validation', `De tarieven van de vennootschapsbelasting zijn alleen bekend voor de boekjaren ${TAX_YEARS.join(' en ')}.`);
}
const yearInput = z.object({ year }).strict();

export async function getCorporateTax(ctx: Ctx, input: z.input<typeof yearInput>): Promise<TaxView> {
  const q = parseInput(yearInput, input);
  requireKnownYear(q.year);
  return read(ctx, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    return load(tx, ctx, q.year);
  });
}

export const saveCorporateTaxInput = z.object({ year, details: taxInputSchema.partial(), idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** Saves the choices the books cannot make; a field that is left out keeps its value. */
export async function saveCorporateTax(ctx: Ctx, input: z.input<typeof saveCorporateTaxInput>): Promise<TaxView> {
  const { idempotencyKey, ...data } = parseInput(saveCorporateTaxInput, input);
  requireKnownYear(data.year);
  return mutate(ctx, { action: 'corporate_tax.save', entityType: 'year_inputs', input: data, idempotencyKey }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    const next: TaxInput = { ...DEFAULT_TAX_INPUT, ...(await loadYearInput<TaxInput>(tx, ctx, KIND, data.year)), ...data.details };
    if (next.smallCompany !== null && next.smallReason.length < 3) throw new ServiceError('validation', 'Zeg waarom dit wel of geen kleine vennootschap is.');
    if (next.reducedRate !== null && next.reducedReason.length < 3) throw new ServiceError('validation', 'Zeg waarom het verlaagde tarief wel of niet geldt.');
    if (next.reducedRate && next.smallCompany === false) throw new ServiceError('validation', 'Het verlaagde tarief geldt alleen voor een kleine vennootschap.');
    if (next.openingInvestmentLapsingCents > 0 && next.openingInvestmentCents !== null && next.openingInvestmentLapsingCents > next.openingInvestmentCents) throw new ServiceError('validation', 'Het deel dat vervalt kan niet hoger zijn dan de hele overgedragen aftrek.');
    if (Object.values(next.investments).some((i) => i.reason.length < 3)) throw new ServiceError('validation', 'Zeg bij elke investering waarom je die aftrek kiest.');
    if (next.adjustments.some((a) => a.reason.length < 3)) throw new ServiceError('validation', 'Zeg bij elke correctie waar ze voor is.');
    const ids = Object.keys(data.details.investments ?? {});
    if (ids.length > 0) {
      const known = new Set((await tx.select({ id: fixedAssets.id }).from(fixedAssets).where(eq(fixedAssets.administrationId, ctx.administrationId))).map((a) => a.id));
      if (ids.some((id) => !known.has(id))) throw new ServiceError('not_found', 'Een van de activa bestaat niet.');
    }
    const id = await saveYearInput(tx, ctx, KIND, data.year, next);
    return { result: await load(tx, ctx, data.year), entityId: id, summary: { year: data.year, fields: Object.keys(data.details) } };
  });
}
