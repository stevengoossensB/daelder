'use server';

import type { FormOutcome } from '@/components/action-form';
import type { AnnualAccountsInput } from '@/core/belgium/annual-accounts';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalCents, optionalInteger, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { saveAnnualAccounts } from '@/services/belgium/annual-accounts';

export async function saveAnnualAccountsAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const has = (name: string) => form.get(name) !== null;
    const directors = Array.from({ length: Math.min(Number(text(form, 'directorRows')) || 0, 50) }, (_, i) => {
      const f = (name: string) => text(form, `director${i}.${name}`);
      return { firstName: f('firstName'), lastName: f('lastName'), function: f('function'), street: f('street'), number: f('number'), postalCode: f('postalCode'), city: f('city'), country: f('country').toUpperCase() || 'BE' };
    }).filter((d) => d.firstName || d.lastName);
    const saved = await saveAnnualAccounts(ctx, {
      year: Number(text(form, 'year')),
      details: {
        modelSize: text(form, 'modelSize') as AnnualAccountsInput['modelSize'],
        legalForm: text(form, 'legalForm') as AnnualAccountsInput['legalForm'],
        address: { street: text(form, 'street'), number: text(form, 'number'), postalCode: text(form, 'postalCode'), city: text(form, 'city') },
        court: text(form, 'court') as '',
        lastDeedOn: optional(form, 'lastDeedOn') ?? null,
        approvedOn: optional(form, 'approvedOn') ?? null,
        firstYear: has('firstYear'),
        priorIdentical: has('priorIdentical'),
        discloseTurnover: has('discloseTurnover'),
        accountantVerified: has('accountantVerified'),
        debtOverFiveYearsCents: optionalCents(form, 'debtOverFiveYears', 'Schulden na vijf jaar') ?? null,
        employees: optionalInteger(form, 'employees', 'Aantal werknemers') ?? null,
        toDirectorsCents: optionalCents(form, 'toDirectors', 'Aan bestuurders') ?? 0,
        toEmployeesCents: optionalCents(form, 'toEmployees', 'Aan werknemers') ?? 0,
        toOthersCents: optionalCents(form, 'toOthers', 'Aan anderen') ?? 0,
        directors,
        valuationRules: text(form, 'valuationRules'),
        otherInformation: text(form, 'otherInformation'),
      },
    });
    return { message: saved.missing.length ? 'Bewaard. Hierboven staat wat er nog ontbreekt.' : 'Bewaard. Het bestand kan gemaakt worden.' };
  });
}
