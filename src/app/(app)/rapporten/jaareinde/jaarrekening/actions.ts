'use server';

import type { FormOutcome } from '@/components/action-form';
import type { AnnualAccountsInput } from '@/core/belgium/annual-accounts';
import { type ActionResult, runAction } from '@/lib/action';
import { type Consolidation, fullNotes } from '@/core/belgium/annual-accounts-full';
import { FULL_LINE_TABLES, FULL_TEXTS } from '@/core/belgium/nbb-full';
import { optional, optionalBps, optionalCents, optionalInteger, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { saveAnnualAccounts } from '@/services/belgium/annual-accounts';
import { ServiceError } from '@/services/context';

const NOTE_TYPES = new Map([...fullNotes('capital'), ...fullNotes('no_capital')].map((d) => [d.code, d.type]));

/** A number with one decimal, in tenths. */
function tenths(form: FormData, name: string, label: string): number | undefined {
  const s = text(form, name);
  if (!s) return undefined;
  const m = /^(\d{1,6})(?:[.,](\d))?$/.exec(s);
  if (!m) throw new ServiceError('validation', `${label}: vul een getal met hoogstens één cijfer na de komma in.`);
  return Number(m[1]) * 10 + Number(m[2] ?? 0);
}

/** The notes of the full model. An empty field takes away what was typed there before. */
function fullDetails(form: FormData) {
  const read = (prefix: string) =>
    Object.fromEntries(
      [...form.keys()].filter((k) => k.startsWith(prefix)).map((name) => {
        const code = name.slice(prefix.length);
        const type = NOTE_TYPES.get(code) ?? 'am1';
        const value = type.startsWith('am') ? optionalCents(form, name, code) : type === 'dec1' ? tenths(form, name, code) : optionalInteger(form, name, code);
        return [code, value ?? null] as const;
      }),
    );
  const lines = Object.fromEntries(
    FULL_LINE_TABLES.filter((t) => form.has(`rows.${t.id}`)).map((t) => {
      const rows = Array.from({ length: Math.min(Number(text(form, `rows.${t.id}`)) || 0, 200) }, (_, i) => {
        const at = `l.${t.id}.${i}.`;
        return { title: text(form, `${at}title`), amountCents: optionalCents(form, `${at}amount`, t.label) ?? 0, priorCents: optionalCents(form, `${at}prior`, t.label) ?? 0, shares: optionalInteger(form, `${at}shares`, t.label) ?? 0 };
      });
      return [t.id, rows.filter((r) => r.title || r.amountCents || r.priorCents || r.shares)] as const;
    }),
  );
  const participations = Array.from({ length: Math.min(Number(text(form, 'participationRows')) || 0, 200) }, (_, i) => {
    const f = (name: string) => text(form, `part${i}.${name}`);
    return {
      name: f('name'), enterpriseNumber: f('enterpriseNumber'), street: f('street'), number: f('number'), postalCode: f('postalCode'), city: f('city'), country: f('country').toUpperCase() || 'BE', kind: f('kind'),
      shares: optionalInteger(form, `part${i}.shares`, 'Aantal aandelen') ?? 0, directBps: optionalBps(form, `part${i}.direct`, 'Rechtstreeks') ?? 0, subsidiariesBps: optionalBps(form, `part${i}.subsidiaries`, 'Via dochters') ?? 0,
      accountsOn: f('accountsOn') || null, currency: f('currency').toUpperCase() || 'EUR', equityCents: optionalCents(form, `part${i}.equity`, 'Eigen vermogen') ?? 0, resultCents: optionalCents(form, `part${i}.result`, 'Nettoresultaat') ?? 0,
    };
  }).filter((p) => p.name);
  return {
    values: read('v.'), priorValues: { ...read('p.'), ...read('h.') }, lines, texts: Object.fromEntries(FULL_TEXTS.filter((t) => form.has(`t.${t.id}`)).map((t) => [t.id, text(form, `t.${t.id}`)])),
    participations, consolidation: text(form, 'consolidation') as Consolidation,
  };
}

export async function saveAnnualAccountsAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const has = (name: string) => form.get(name) !== null;
    const directors = Array.from({ length: Math.min(Number(text(form, 'directorRows')) || 0, 50) }, (_, i) => {
      const f = (name: string) => text(form, `director${i}.${name}`);
      return { firstName: f('firstName'), lastName: f('lastName'), function: f('function'), street: f('street'), number: f('number'), postalCode: f('postalCode'), city: f('city'), country: f('country').toUpperCase() || 'BE', mandateFrom: f('mandateFrom') || null, mandateTo: f('mandateTo') || null };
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
        ...(has('fullForm') ? { full: fullDetails(form) } : {}),
      },
    });
    return { message: saved.missing.length ? 'Bewaard. Hierboven staat wat er nog ontbreekt.' : 'Bewaard. Het bestand kan gemaakt worden.' };
  });
}
