import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CAR_FUELS, assignCarLine, carResult, isCarCostAccount } from '@/core/belgium/cars';
import { carCosts, cars, fixedAssets } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from '../context';
import { mutate, parseInput, read } from '../run';
import { requireBelgianCompany } from './company';
import { loadYearInput, saveYearInput } from './year-inputs';

/**
 * The cars of a company and the part of their costs that is deductible from the profit (docs/beslissingen-belgie.md BE35).
 * Nothing is booked: the costs come from the journal, and the rejected part goes to the corporate tax return.
 */

const ONLY = 'Het wagenregister';
const BENEFITS = 'car_benefits';
const year = z.number().int().min(2020).max(2999);
const idempotencyKey = z.string().min(1).max(200).optional();

const bps = z.number().int().describe('In basispunten: 6350 is 63,5%.');
const cents = z.number().int();
const carSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  van: z.boolean(),
  fuel: z.enum(CAR_FUELS),
  co2: cents.nullable(),
  orderedOn: z.string(),
  inUseFrom: z.string(),
  inUseUntil: z.string().nullable(),
  fixedAssetId: z.uuid().nullable(),
  fixedAsset: z.string().nullable(),
  result: z.object({
    otherBps: bps,
    fuelBps: bps,
    otherCents: cents,
    fuelCents: cents,
    depreciationCents: cents,
    totalCents: cents,
    benefitCents: cents.describe('Voordeel van alle aard uit de loonfiches van dit jaar.'),
    privateFuel: z.boolean(),
    asPayCents: cents,
    rejectedCents: cents.describe('Verworpen door de CO2-regel (code 1205).'),
    benefitRejectedCents: cents.describe('17% of 40% van het voordeel (code 1206).'),
    deductibleCents: cents,
  }),
});
export type CarView = z.infer<typeof carSchema>;
const lineSchema = z.object({ id: z.uuid(), date: z.string(), entryNo: cents, account: z.string(), description: z.string(), amountCents: cents, carId: z.uuid().nullable(), fuel: z.boolean(), chosen: z.boolean() });
export const carYearSchema = z.object({
  year: z.number().int(),
  cars: z.array(carSchema),
  /** The booked car costs of the year; without a car the rejected part is not complete. */
  lines: z.array(lineSchema),
  unassignedCents: cents,
  rejectedCents: cents,
  benefitRejectedCents: cents,
  warnings: z.array(z.string()),
});
export type CarYear = z.infer<typeof carYearSchema>;

type Benefits = Record<string, { cents: number; privateFuel: boolean }>;

export async function loadCarYear(tx: Tx, ctx: Ctx, y: number): Promise<CarYear> {
  const rows = await tx
    .select({ car: cars, asset: fixedAssets.name })
    .from(cars)
    .leftJoin(fixedAssets, and(eq(fixedAssets.administrationId, cars.administrationId), eq(fixedAssets.id, cars.fixedAssetId)))
    .where(eq(cars.administrationId, ctx.administrationId))
    .orderBy(asc(cars.inUseFrom), asc(cars.id));
  const [from, to] = [`${y}-01-01`, `${y}-12-31`];
  const found = await tx.execute<{ id: string; entry_no: number; date: string; code: string; account: string; description: string; amount: string; car: string | null; fuel: boolean | null }>(sql`
    select l.id, e.entry_no, e.date::text as date, a.code, a.code || ' ' || a.name as account, coalesce(l.description, e.description) as description, l.amount_cents::text as amount, c.car_id as car, c.fuel
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      left join car_costs c on c.administration_id = l.administration_id and c.journal_line_id = l.id
     where l.administration_id = ${ctx.administrationId} and e.date between ${from}::date and ${to}::date and e.source_type <> 'year_close' and a.code like '614%'
       and not exists (select 1 from journal_entries r where r.administration_id = e.administration_id and r.date between ${from}::date and ${to}::date and (r.reverses_entry_id = e.id or r.id = e.reverses_entry_id))
     order by e.date, e.entry_no, l.line_no`);
  const depreciation = await tx.execute<{ asset: string; cents: string }>(sql`
    select b.fixed_asset_id as asset, sum(b.amount_cents)::text as cents
      from fixed_asset_bookings b join manual_entries m on m.administration_id = b.administration_id and m.id = b.manual_entry_id
     where b.administration_id = ${ctx.administrationId} and b.year = ${y} and b.kind = 'depreciation' and m.status = 'posted'
       and not exists (select 1 from journal_entries o join journal_entries r on r.administration_id = o.administration_id and r.reverses_entry_id = o.id where o.administration_id = b.administration_id and o.manual_entry_id = m.id)
     group by 1`);
  const sold = await tx.execute<{ asset: string }>(sql`
    select b.fixed_asset_id as asset from fixed_asset_bookings b join manual_entries m on m.administration_id = b.administration_id and m.id = b.manual_entry_id
     where b.administration_id = ${ctx.administrationId} and b.year = ${y} and b.kind <> 'depreciation' and m.status = 'posted'`);
  const benefits = (await loadYearInput<Benefits>(tx, ctx, BENEFITS, y)) ?? {};
  const known = rows.map((r) => r.car);
  const lines = found.rows
    .filter((l) => isCarCostAccount(l.code))
    .map((l) => {
      const line = { id: l.id, date: l.date, amountCents: Number(l.amount), carId: l.car, fuel: l.fuel };
      const to = assignCarLine(line, known);
      return { id: l.id, date: l.date, entryNo: Number(l.entry_no), account: l.account, description: l.description, amountCents: line.amountCents, carId: to?.carId ?? null, fuel: to?.fuel ?? false, chosen: l.car !== null };
    });
  const sum = (test: (l: (typeof lines)[number]) => boolean) => lines.filter(test).reduce((n, l) => n + l.amountCents, 0);
  const views = rows
    .map(({ car, asset }) => {
      const benefit = benefits[car.id] ?? { cents: 0, privateFuel: false };
      const written = depreciation.rows.find((d) => d.asset === car.fixedAssetId);
      const result = carResult(car, y, {
        fuelCents: sum((l) => l.carId === car.id && l.fuel),
        otherCents: sum((l) => l.carId === car.id && !l.fuel),
        depreciationCents: Number(written?.cents ?? 0),
        benefitCents: benefit.cents,
        privateFuel: benefit.privateFuel,
      });
      return { id: car.id, name: car.name, van: car.van, fuel: car.fuel, co2: car.co2, orderedOn: car.orderedOn, inUseFrom: car.inUseFrom, inUseUntil: car.inUseUntil, fixedAssetId: car.fixedAssetId, fixedAsset: asset, result };
    })
    // A car that was not there in this year only shows when it still has costs.
    .filter((c) => (c.inUseFrom <= to && (c.inUseUntil === null || c.inUseUntil >= from)) || c.result.totalCents !== 0 || c.result.benefitCents !== 0);
  const warnings: string[] = [];
  const open = lines.filter((l) => l.carId === null);
  if (open.length > 0) warnings.push(`${open.length} ${open.length === 1 ? 'kost hoort' : 'kosten horen'} nog bij geen auto. Het verworpen deel is daardoor niet volledig.`);
  for (const c of views) {
    if (c.co2 === null && !c.van && c.fuel !== 'electric') warnings.push(`Van ${c.name} is de CO2-uitstoot niet ingevuld. Daardoor telt het laagste percentage.`);
    if (c.fixedAssetId && sold.rows.some((s) => s.asset === c.fixedAssetId)) warnings.push(`${c.name} is dit jaar verkocht of buiten gebruik gesteld. De meerwaarde of minderwaarde telt maar mee in de verhouding van de aanvaarde tot de geboekte afschrijvingen. Reken dat na met je boekhouder; de app doet het niet.`);
  }
  return {
    year: y,
    cars: views,
    lines,
    unassignedCents: open.reduce((n, l) => n + l.amountCents, 0),
    rejectedCents: views.reduce((n, c) => n + c.result.rejectedCents, 0),
    benefitRejectedCents: views.reduce((n, c) => n + c.result.benefitRejectedCents, 0),
    warnings,
  };
}

const yearOnly = z.object({ year }).strict();

export async function getCarYear(ctx: Ctx, input: z.input<typeof yearOnly>): Promise<CarYear> {
  const q = parseInput(yearOnly, input);
  return read(ctx, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    return loadCarYear(tx, ctx, q.year);
  });
}

/** Assets on the account for rolling stock that are no car in the register yet. */
export async function listCarAssets(ctx: Ctx): Promise<{ id: string; name: string }[]> {
  return read(ctx, async (tx) => {
    const r = await tx.execute<{ id: string; name: string }>(sql`
      select f.id, f.name from fixed_assets f join ledger_accounts a on a.administration_id = f.administration_id and a.id = f.asset_account_id
       where f.administration_id = ${ctx.administrationId} and a.code like '24%' order by f.in_use_on, f.id`);
    return r.rows;
  });
}

export const saveCarInput = z
  .object({
    /** Without it a new car is added. */
    id: z.uuid().optional(),
    name: z.string().trim().min(2).max(200),
    van: z.boolean().default(false),
    fuel: z.enum(CAR_FUELS),
    co2: z.number().int().min(0).max(1000).nullable().default(null),
    orderedOn: z.iso.date(),
    inUseFrom: z.iso.date(),
    inUseUntil: z.iso.date().nullable().default(null),
    fixedAssetId: z.uuid().nullable().default(null),
    idempotencyKey,
  })
  .strict()
  .refine((c) => c.inUseUntil === null || c.inUseUntil >= c.inUseFrom, { message: 'De auto kan niet uit gebruik gaan voor hij in gebruik is.', path: ['inUseUntil'] });

export async function saveCar(ctx: Ctx, input: z.input<typeof saveCarInput>): Promise<{ id: string }> {
  const { idempotencyKey: key, id, ...data } = parseInput(saveCarInput, input);
  return mutate(ctx, { action: 'car.save', entityType: 'car', input: { id, ...data }, idempotencyKey: key }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    if (data.fixedAssetId) {
      const [other] = await tx.select({ id: cars.id }).from(cars).where(and(eq(cars.administrationId, ctx.administrationId), eq(cars.fixedAssetId, data.fixedAssetId)));
      if (other && other.id !== id) throw new ServiceError('conflict', 'Dit activum hoort al bij een andere auto.');
    }
    const [row] = id
      ? await tx.update(cars).set(data).where(and(eq(cars.administrationId, ctx.administrationId), eq(cars.id, id))).returning({ id: cars.id })
      : await tx.insert(cars).values({ ...data, administrationId: ctx.administrationId, createdByUserId: ctx.userId }).returning({ id: cars.id });
    if (!row) throw notFound('Auto');
    return { result: row, entityId: row.id, summary: { fuel: data.fuel, co2: data.co2, orderedOn: data.orderedOn } };
  });
}

export const assignCarCostInput = z
  .object({
    journalLineIds: z.array(z.uuid()).min(1).max(200),
    /** Null takes the choice back. */
    carId: z.uuid().nullable(),
    fuel: z.boolean().default(false),
    idempotencyKey,
  })
  .strict();

/** Says which car booked costs belong to. No journal entry changes. */
export async function assignCarCosts(ctx: Ctx, input: z.input<typeof assignCarCostInput>): Promise<{ count: number }> {
  const { idempotencyKey: key, ...data } = parseInput(assignCarCostInput, input);
  const ids = [...new Set(data.journalLineIds)];
  return mutate(ctx, { action: 'car.assign_costs', entityType: 'car', input: data, idempotencyKey: key }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    const lines = await tx.execute<{ id: string; code: string }>(sql`
      select l.id, a.code from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
       where l.administration_id = ${ctx.administrationId} and l.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    if (lines.rows.length !== ids.length) throw notFound('Boekingsregel');
    if (lines.rows.some((l) => !isCarCostAccount(l.code))) throw new ServiceError('validation', 'Alleen kosten op de rekeningen voor auto’s (614100 en 614200) horen bij een auto.');
    for (const id of ids) {
      await tx.delete(carCosts).where(and(eq(carCosts.administrationId, ctx.administrationId), eq(carCosts.journalLineId, id)));
      if (data.carId) await tx.insert(carCosts).values({ administrationId: ctx.administrationId, journalLineId: id, carId: data.carId, fuel: data.fuel, createdByUserId: ctx.userId });
    }
    return { result: { count: ids.length }, entityId: data.carId, summary: { count: ids.length, fuel: data.fuel } };
  });
}

export const setCarBenefitInput = z.object({ year, carId: z.uuid(), benefitCents: z.number().int().min(0).max(1e11), privateFuel: z.boolean(), idempotencyKey }).strict();

/** The benefit in kind of one car for one year, as it stands on the pay slips. */
export async function setCarBenefit(ctx: Ctx, input: z.input<typeof setCarBenefitInput>): Promise<{ carId: string }> {
  const { idempotencyKey: key, ...data } = parseInput(setCarBenefitInput, input);
  return mutate(ctx, { action: 'car.set_benefit', entityType: 'car', input: data, idempotencyKey: key }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    // The lock keeps two changes for the same year apart: the amounts of all cars are one record.
    const [car] = await tx.select({ id: cars.id }).from(cars).where(eq(cars.administrationId, ctx.administrationId)).for('update').then((all) => all.filter((c) => c.id === data.carId));
    if (!car) throw notFound('Auto');
    const now = (await loadYearInput<Benefits>(tx, ctx, BENEFITS, data.year)) ?? {};
    await saveYearInput(tx, ctx, BENEFITS, data.year, { ...now, [car.id]: { cents: data.benefitCents, privateFuel: data.privateFuel } });
    return { result: { carId: car.id }, entityId: car.id, summary: { year: data.year, privateFuel: data.privateFuel } };
  });
}
