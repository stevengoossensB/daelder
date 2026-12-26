import { MoneyError, parseEuro } from '@/core/money';
import { ServiceError } from '@/services/context';

/** Reads the fields of a form for a server action. Amounts become integer cents here; no floating point. */

export function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v.trim() : '';
}

export const optional = (form: FormData, name: string): string | undefined => text(form, name) || undefined;

export function required(form: FormData, name: string, message: string): string {
  const v = text(form, name);
  if (!v) throw new ServiceError('validation', message);
  return v;
}

/** An amount in euro, or undefined when the field is empty. */
export function optionalCents(form: FormData, name: string, label: string): number | undefined {
  const v = text(form, name);
  if (!v) return undefined;
  try {
    return parseEuro(v);
  } catch (e) {
    if (e instanceof MoneyError) throw new ServiceError('validation', `${label}: vul een bedrag in, bijvoorbeeld 1.234,56.`);
    throw e;
  }
}

export function requiredCents(form: FormData, name: string, label: string): number {
  const n = optionalCents(form, name, label);
  if (n === undefined) throw new ServiceError('validation', `${label}: vul een bedrag in, bijvoorbeeld 1.234,56.`);
  return n;
}

export function optionalInteger(form: FormData, name: string, label: string): number | undefined {
  const v = text(form, name);
  if (!v) return undefined;
  if (!/^-?\d{1,9}$/.test(v)) throw new ServiceError('validation', `${label}: vul een heel getal in.`);
  return Number(v);
}

/** A percentage with at most two decimals, in basis points. */
export function optionalBps(form: FormData, name: string, label: string): number | undefined {
  const v = text(form, name).replace('%', '').trim();
  if (!v) return undefined;
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(v);
  if (!m) throw new ServiceError('validation', `${label}: vul een percentage in, bijvoorbeeld 20 of 33,33.`);
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export async function optionalFile(form: FormData, name: string): Promise<{ filename: string; bytes: Uint8Array } | undefined> {
  const f = form.get(name);
  return f instanceof File && f.size > 0 ? { filename: f.name, bytes: new Uint8Array(await f.arrayBuffer()) } : undefined;
}
