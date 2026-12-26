import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { taxAdvices } from '@/db/schema/public';
import { type Ctx } from '../context';
import { mutate, parseInput, read } from '../run';
import { getYearCheck } from '../year-check';
import { annualAccountsViewSchema, getAnnualAccounts, loadBooks } from './annual-accounts';
import { getCarYear } from './cars';
import { requireBelgianCompany } from './company';
import { getCorporateTax, taxViewSchema } from './corporate-tax';
import { listFeeSlips } from './fee-slips';

/**
 * Tax advice next to the figures of a year (docs/beslissingen-belgie.md BE44). The app gives the figures, each from the
 * calculation that already shows it elsewhere, and keeps the text that the user or an assistant wrote. It has no opinion
 * and no tax rule of its own; a new figure belongs in its own calculation first.
 */

const ONLY = 'Fiscaal advies';
const cents = z.number().int();

export const recommendationSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    text: z.string().trim().min(3).max(5000).describe('Wat er kan gebeuren en waarom, als gewone tekst zonder opmaak.'),
    legalBasis: z.string().trim().min(3).max(500).describe('Wetsartikel of officiële bron, bijvoorbeeld art. 218 WIB 92. Zoek het op; verzin niets.'),
    amountCents: cents.min(0).max(1e13).describe('Het bedrag waar het om gaat, in centen. Leg in text uit wat het bedrag is.'),
    deadline: z.iso.date().describe('Uiterste datum om te beslissen of te handelen.'),
  })
  .strict();
const recommendations = z.array(recommendationSchema).min(1).max(20);

/** What the tax came to when the advice was written; other figures now mean the advice may be out of date. */
const figuresSchema = z.object({ taxableCents: cents, taxCents: cents, surchargeCents: cents, dueCents: cents });
type Figures = z.infer<typeof figuresSchema>;

export const taxAdviceSchema = z.object({
  year: z.number().int(),
  closed: z.boolean(),
  provisional: z.array(z.string()).describe('Waarom de cijfers voorlopig zijn; leeg als ze vaststaan.'),
  corporateTax: taxViewSchema.omit({ provisional: true, closed: true, year: true }),
  annualAccounts: annualAccountsViewSchema.pick({ rubrics: true, notes: true, warnings: true, sizeLimitsExceeded: true }),
  directorPay: z.object({ bookedCents: cents.describe('Rekening 618000, alle bestuurders samen.'), minimumCents: cents.describe('Minimum voor het verlaagde tarief, voor één bestuurder.') }),
  cars: z.array(z.object({ name: z.string(), totalCents: cents, deductibleCents: cents, rejectedCents: cents, benefitCents: cents })),
  feeSlips: z.object({ totalCents: cents, ready: z.boolean() }),
  yearCheck: z.array(z.object({ step: z.string(), message: z.string() })).describe('Wat er volgens de jaarcontrole nog openstaat.'),
  advices: z.array(
    z.object({
      id: z.uuid(),
      createdAt: z.string(),
      by: z.string().nullable(),
      summary: z.string(),
      assumptions: z.string(),
      recommendations: z.array(recommendationSchema),
      figures: figuresSchema,
      provisional: z.boolean(),
      figuresChanged: z.boolean().describe('De berekening komt nu anders uit dan toen dit advies geschreven is.'),
    }),
  ).describe('Nieuwste eerst; oudere versies blijven bewaard.'),
});
export type TaxAdvice = z.infer<typeof taxAdviceSchema>;

const year = z.number().int().min(2000).max(2999);
const yearInput = z.object({ year }).strict();

const pick = (t: Figures): Figures => ({ taxableCents: t.taxableCents, taxCents: t.taxCents, surchargeCents: t.surchargeCents, dueCents: t.dueCents });
const same = (a: Figures, b: Figures) => (Object.keys(a) as (keyof Figures)[]).every((k) => a[k] === b[k]);

export async function getTaxAdvice(ctx: Ctx, input: z.input<typeof yearInput>): Promise<TaxAdvice> {
  const q = parseInput(yearInput, input);
  // The first one refuses a year without rates, and an administration that is no Belgian company.
  const { provisional, closed, year: _year, ...corporateTax } = await getCorporateTax(ctx, q);
  const accounts = await getAnnualAccounts(ctx, q);
  const carYear = await getCarYear(ctx, q);
  const fees = await listFeeSlips(ctx, q);
  const check = await getYearCheck(ctx, q);
  const now = pick(corporateTax);
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx, q.year);
    const rows = await tx.execute<{ id: string; at: string; by: string | null; summary: string; assumptions: string; recommendations: z.infer<typeof recommendations>; figures: Figures; provisional: boolean }>(sql`
      select a.id, to_json(a.created_at) #>> '{}' as at, u.name as by, a.summary, a.assumptions, a.recommendations, a.figures, a.provisional
        from tax_advices a left join auth.users u on u.id = a.created_by_user_id
       where a.administration_id = ${ctx.administrationId} and a.fiscal_year = ${q.year} order by a.id desc`);
    return {
      year: q.year,
      closed,
      provisional,
      corporateTax,
      annualAccounts: { rubrics: accounts.rubrics, notes: accounts.notes, warnings: accounts.warnings, sizeLimitsExceeded: accounts.sizeLimitsExceeded },
      directorPay: { bookedCents: books.result.find((a) => a.code === '618000')?.balanceCents ?? 0, minimumCents: corporateTax.minDirectorPayCents },
      cars: carYear.cars.map((c) => ({ name: c.name, totalCents: c.result.totalCents, deductibleCents: c.result.deductibleCents, rejectedCents: c.result.rejectedCents, benefitCents: c.result.benefitCents })),
      feeSlips: { totalCents: fees.totalCents, ready: fees.ready },
      yearCheck: check.steps.flatMap((s) => s.findings.filter((f) => !f.explanation).map((f) => ({ step: s.title, message: f.message }))),
      advices: rows.rows.map(({ at, ...a }) => ({ ...a, createdAt: new Date(at).toISOString(), figuresChanged: !same(a.figures, now) })),
    };
  });
}

export const saveTaxAdviceInput = z
  .object({ year, summary: z.string().trim().min(3).max(5000), assumptions: z.string().trim().max(5000).default(''), recommendations, idempotencyKey: z.string().min(1).max(200).optional() })
  .strict();

/** Adds a version; what was there stays. */
export async function saveTaxAdvice(ctx: Ctx, input: z.input<typeof saveTaxAdviceInput>): Promise<TaxAdvice> {
  const { idempotencyKey, ...data } = parseInput(saveTaxAdviceInput, input);
  const tax = await getCorporateTax(ctx, { year: data.year });
  await mutate(ctx, { action: 'tax_advice.save', entityType: 'tax_advice', input: data, idempotencyKey }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    const [row] = await tx
      .insert(taxAdvices)
      .values({ administrationId: ctx.administrationId, fiscalYear: data.year, summary: data.summary, assumptions: data.assumptions, recommendations: data.recommendations, figures: pick(tax), provisional: tax.provisional.length > 0, createdByUserId: ctx.userId })
      .returning({ id: taxAdvices.id });
    return { result: row!.id, entityId: row!.id, summary: { year: data.year, recommendations: data.recommendations.length } };
  });
  return getTaxAdvice(ctx, { year: data.year });
}
