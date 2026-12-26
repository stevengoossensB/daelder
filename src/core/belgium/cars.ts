import { type Cents, divRoundHalfAwayFromZero } from '../money';

/**
 * How much of what a car costs a Belgian company may deduct from its profit (docs/beslissingen-belgie.md BE35): art. 66
 * and 198bis of the income tax code (WIB 92). The rate follows the day the car was ordered, its fuel and its CO2.
 * Rates are in basis points. VAT is a separate matter (BE27).
 */

export const CAR_FUELS = ['electric', 'diesel', 'petrol', 'cng', 'hybrid', 'plugin_hybrid'] as const;
export type CarFuel = (typeof CAR_FUELS)[number];
export const CAR_FUEL_LABELS: Record<CarFuel, string> = {
  electric: 'Elektrisch (of waterstof)',
  diesel: 'Diesel',
  petrol: 'Benzine of lpg',
  cng: 'Aardgas, minder dan 12 fiscale pk',
  hybrid: 'Hybride zonder stekker',
  plugin_hybrid: 'Plug-in hybride',
};

export interface CarFacts {
  /** A van or light truck in the sense of the tax code: not limited at all. */
  van: boolean;
  fuel: CarFuel;
  /** Null: not known, which counts as the highest emission. */
  co2: number | null;
  /** The order form, or the lease contract, was signed. */
  orderedOn: string;
}

/** The formula, before the minimum and the caps, in basis points rounded to a tenth of a percent. */
function gramFormula(car: CarFacts): number {
  // 0,5% x coefficient x CO2, in thousandths of a percent.
  const perGram = car.fuel === 'diesel' ? 500 : car.fuel === 'cng' ? 450 : 475;
  const thousandths = 120_000 - perGram * (car.co2 ?? 200);
  return Math.max(0, Math.min(10_000, Number(divRoundHalfAwayFromZero(BigInt(thousandths), 100n)) * 10));
}

const ELECTRIC: Record<number, number> = { 2027: 9500, 2028: 9000, 2029: 8250, 2030: 7500 };
/** The highest rate for a fossil car ordered between 1 July 2023 and 31 December 2025, per financial year. */
const PHASE_OUT: Record<number, number> = { 2025: 7500, 2026: 5000, 2027: 2500 };

/** The deductible part of the costs of a year; `fuel` differs from the rest only for a plug-in hybrid. */
export function carRates(car: CarFacts, year: number): { otherBps: number; fuelBps: number } {
  if (car.van) return { otherBps: 10_000, fuelBps: 10_000 };
  const ordered = Number(car.orderedOn.slice(0, 4));
  if (car.fuel === 'electric') {
    const bps = ordered < 2027 ? 10_000 : (ELECTRIC[ordered] ?? 6750);
    return { otherBps: bps, fuelBps: bps };
  }
  let bps: number;
  if (ordered >= 2026) bps = 0;
  else if (car.orderedOn >= '2023-07-01' && year >= 2025) bps = Math.min(car.co2 === null || car.co2 >= 200 ? 4000 : gramFormula(car), PHASE_OUT[year] ?? 0);
  else if (car.co2 === null || car.co2 >= 200) bps = 4000;
  else bps = Math.max(5000, gramFormula(car));
  return { otherBps: bps, fuelBps: car.fuel === 'plugin_hybrid' && car.orderedOn >= '2023-01-01' ? Math.min(bps, 5000) : bps };
}

export interface CarCosts {
  fuelCents: Cents;
  /** Insurance, maintenance, road tax, lease and so on. */
  otherCents: Cents;
  depreciationCents: Cents;
  /** The benefit in kind on the pay slips of who drives it privately. */
  benefitCents: Cents;
  /** The company also pays the fuel of private trips. */
  privateFuel: boolean;
}

export interface CarResult extends CarCosts {
  otherBps: number;
  fuelBps: number;
  totalCents: Cents;
  /** The part of the costs that stands against the benefit in kind: deducted as pay, so not limited. */
  asPayCents: Cents;
  /** Rejected by the CO2 rule: code 1205 of the return. */
  rejectedCents: Cents;
  /** 17% or 40% of the benefit in kind: code 1206. */
  benefitRejectedCents: Cents;
  deductibleCents: Cents;
}

const part = (cents: Cents, bps: number): Cents => Number(divRoundHalfAwayFromZero(BigInt(cents) * BigInt(bps), 10_000n));

export function carResult(car: CarFacts, year: number, costs: CarCosts): CarResult {
  const { otherBps, fuelBps } = carRates(car, year);
  const other = costs.otherCents + costs.depreciationCents;
  const total = other + costs.fuelCents;
  // With one rate the split makes no difference; with two, 30% of the benefit is fuel and 70% the rest.
  const benefit = Math.min(costs.benefitCents, Math.max(0, total));
  const fuelBenefit = otherBps === fuelBps ? 0 : Math.min(part(benefit, 3000), Math.max(0, costs.fuelCents));
  const otherBenefit = Math.min(benefit - fuelBenefit, Math.max(0, otherBps === fuelBps ? total : other));
  const rejected = otherBps === fuelBps ? part(total - otherBenefit, 10_000 - otherBps) : part(other - otherBenefit, 10_000 - otherBps) + part(costs.fuelCents - fuelBenefit, 10_000 - fuelBps);
  const benefitRejected = car.van ? 0 : part(costs.benefitCents, costs.privateFuel ? 4000 : 1700);
  return {
    ...costs,
    otherBps,
    fuelBps,
    totalCents: total,
    asPayCents: fuelBenefit + otherBenefit,
    rejectedCents: rejected,
    benefitRejectedCents: benefitRejected,
    deductibleCents: total - rejected - benefitRejected,
  };
}

/** Accounts for what it costs to use a car; depreciation comes from the register of fixed assets. */
export const CAR_COST_ACCOUNTS = ['6141', '6142'] as const;
export const isCarCostAccount = (code: string): boolean => CAR_COST_ACCOUNTS.some((p) => code.startsWith(p));

export interface CarLine {
  id: string;
  date: string;
  amountCents: Cents;
  /** Chosen by the user. */
  carId: string | null;
  fuel: boolean | null;
}

export interface AssignableCar extends CarFacts {
  id: string;
  inUseFrom: string;
  inUseUntil: string | null;
}

/**
 * The car a cost belongs to. The user's choice comes first; otherwise a cost goes to the only car in use on that day. For a
 * plug-in hybrid fuel has a rate of its own, so there the user always says which costs are fuel.
 */
export function assignCarLine(line: CarLine, cars: readonly AssignableCar[]): { carId: string; fuel: boolean } | null {
  if (line.carId) return { carId: line.carId, fuel: line.fuel ?? false };
  const inUse = cars.filter((c) => c.inUseFrom <= line.date && (c.inUseUntil === null || line.date <= c.inUseUntil));
  if (inUse.length !== 1 || (inUse[0]!.fuel === 'plugin_hybrid' && !inUse[0]!.van)) return null;
  return { carId: inUse[0]!.id, fuel: false };
}
