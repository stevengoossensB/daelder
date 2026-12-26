import { describe, expect, it } from 'vitest';
import { type AssignableCar, type CarFacts, assignCarLine, carRates, carResult } from './cars';

const car = (o: Partial<CarFacts> = {}): CarFacts => ({ van: false, fuel: 'petrol', co2: 119, orderedOn: '2020-05-01', ...o });
const rates = (o: Partial<CarFacts>, years: number[]) => years.map((y) => carRates(car(o), y).otherBps);

describe('the deductible part', () => {
  it('follows the formula, rounded to a tenth of a percent (circular 2022/C/10)', () => {
    expect(carRates(car(), 2025)).toEqual({ otherBps: 6350, fuelBps: 6350 });
    expect(rates({ fuel: 'diesel', co2: 100 }, [2024, 2026, 2030])).toEqual([7000, 7000, 7000]);
    expect(rates({ fuel: 'cng', co2: 100 }, [2025])).toEqual([7500]);
    expect(rates({ co2: 30 }, [2025])).toEqual([10000]);
    expect(rates({ co2: 190 }, [2025])).toEqual([5000]);
    expect(rates({ co2: 200 }, [2025])).toEqual([4000]);
    expect(rates({ co2: null }, [2025])).toEqual([4000]);
  });

  it('phases out for a fossil car ordered from July 2023 and ends for one ordered from 2026', () => {
    const years = [2024, 2025, 2026, 2027, 2028];
    expect(rates({ orderedOn: '2023-06-30' }, years)).toEqual([6350, 6350, 6350, 6350, 6350]);
    expect(rates({ orderedOn: '2023-07-01' }, years)).toEqual([6350, 6350, 5000, 2500, 0]);
    expect(rates({ orderedOn: '2025-12-31', co2: 180 }, years)).toEqual([5000, 3450, 3450, 2500, 0]);
    expect(rates({ orderedOn: '2026-01-01', fuel: 'plugin_hybrid', co2: 20 }, [2026, 2027])).toEqual([0, 0]);
  });

  it('limits the fuel of a plug-in hybrid to half from 2023', () => {
    expect(carRates(car({ fuel: 'plugin_hybrid', co2: 30, orderedOn: '2022-12-31' }), 2025)).toEqual({ otherBps: 10000, fuelBps: 10000 });
    expect(carRates(car({ fuel: 'plugin_hybrid', co2: 30, orderedOn: '2023-02-01' }), 2025)).toEqual({ otherBps: 10000, fuelBps: 5000 });
    expect(carRates(car({ fuel: 'plugin_hybrid', co2: 30, orderedOn: '2024-02-01' }), 2027)).toEqual({ otherBps: 2500, fuelBps: 2500 });
  });

  it('keeps an electric car at the rate of its order year', () => {
    expect([2024, 2026, 2027, 2028, 2029, 2030, 2031, 2035].map((y) => carRates(car({ fuel: 'electric', co2: 0, orderedOn: `${y}-06-01` }), 2036).otherBps)).toEqual([10000, 10000, 9500, 9000, 8250, 7500, 6750, 6750]);
    expect(carRates(car({ van: true, fuel: 'diesel' }), 2030).otherBps).toBe(10000);
  });
});

describe('the result of a car', () => {
  const costs = { fuelCents: 2_000_00, otherCents: 3_000_00, depreciationCents: 5_000_00, benefitCents: 0, privateFuel: false };
  it('splits the costs into a deductible and a rejected part', () => {
    expect(carResult(car(), 2025, costs)).toMatchObject({ totalCents: 10_000_00, rejectedCents: 3_650_00, benefitRejectedCents: 0, deductibleCents: 6_350_00 });
  });
  it('takes the benefit in kind out of the limited costs, and rejects a part of it', () => {
    // 10.000 - 2.000 = 8.000 x 36,5% = 2.920; 40% of 2.000 = 800
    expect(carResult(car(), 2025, { ...costs, benefitCents: 2_000_00, privateFuel: true })).toMatchObject({ asPayCents: 2_000_00, rejectedCents: 2_920_00, benefitRejectedCents: 800_00, deductibleCents: 6_280_00 });
    // An electric car has nothing rejected but the 17%.
    expect(carResult(car({ fuel: 'electric' }), 2025, { ...costs, benefitCents: 2_000_00 })).toMatchObject({ rejectedCents: 0, benefitRejectedCents: 340_00 });
  });
  it('splits the benefit 30/70 when fuel has its own rate', () => {
    // Fuel: (2.000 - 600) x 50% = 700; the rest is fully deductible.
    expect(carResult(car({ fuel: 'plugin_hybrid', co2: 30, orderedOn: '2023-02-01' }), 2025, { ...costs, benefitCents: 2_000_00 })).toMatchObject({ rejectedCents: 700_00, benefitRejectedCents: 340_00 });
  });
});

it('gives a cost to the only car in use that day, unless the user chose', () => {
  const a: AssignableCar = { ...car(), id: 'a', inUseFrom: '2024-01-01', inUseUntil: '2025-06-30' };
  const b: AssignableCar = { ...car(), id: 'b', inUseFrom: '2025-06-01', inUseUntil: null };
  const phev: AssignableCar = { ...b, id: 'p', fuel: 'plugin_hybrid' };
  const line = (date: string, carId: string | null = null, fuel: boolean | null = null) => ({ id: 'l', date, amountCents: 1, carId, fuel });
  expect(assignCarLine(line('2025-01-01'), [a, b])).toEqual({ carId: 'a', fuel: false });
  expect(assignCarLine(line('2025-06-15'), [a, b])).toBeNull();
  expect(assignCarLine(line('2025-06-15', 'b', true), [a, b])).toEqual({ carId: 'b', fuel: true });
  expect(assignCarLine(line('2025-07-01'), [phev])).toBeNull();
  expect(assignCarLine(line('2023-07-01'), [a])).toBeNull();
});
