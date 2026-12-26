'use server';

import type { FormOutcome } from '@/components/action-form';
import type { CarFuel } from '@/core/belgium/cars';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalCents, optionalInteger, required, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { assignCarCosts, saveCar, setCarBenefit } from '@/services/belgium/cars';
import { ServiceError } from '@/services/context';

type Result = Promise<ActionResult<FormOutcome>>;

export async function saveCarAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const orderedOn = required(form, 'orderedOn', 'Vul de datum van de bestelling of het leasecontract in.');
    await saveCar(ctx, {
      id: optional(form, 'id'),
      name: required(form, 'name', 'Vul een naam in.'),
      van: form.get('van') !== null,
      fuel: required(form, 'fuel', 'Kies de brandstof.') as CarFuel,
      co2: optionalInteger(form, 'co2', 'CO2-uitstoot') ?? null,
      orderedOn,
      inUseFrom: optional(form, 'inUseFrom') ?? orderedOn,
      inUseUntil: optional(form, 'inUseUntil') ?? null,
      fixedAssetId: optional(form, 'fixedAsset') ?? null,
    });
    return { message: 'Bewaard.' };
  });
}

export async function setBenefitAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await setCarBenefit(ctx, { year: Number(text(form, 'year')), carId: text(form, 'carId'), benefitCents: optionalCents(form, 'benefit', 'Voordeel van alle aard') ?? 0, privateFuel: form.get('privateFuel') !== null });
    return { message: 'Bewaard.' };
  });
}

export async function assignCostsAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const lines = form.getAll('line').filter((v): v is string => typeof v === 'string');
    if (lines.length === 0) throw new ServiceError('validation', 'Duid minstens één kost aan.');
    const { count } = await assignCarCosts(ctx, { journalLineIds: lines, carId: optional(form, 'carId') ?? null, fuel: form.get('fuel') !== null });
    return { message: `${count} ${count === 1 ? 'kost' : 'kosten'} toegewezen.` };
  });
}
