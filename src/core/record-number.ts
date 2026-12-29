/**
 * Numbers of customers and products (B197). Apart from the invoice numbers: they need not be consecutive, so an own
 * number may be typed and the counter skips what is in use.
 */
export const RECORD_KINDS = ['customer', 'product'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

export interface RecordNumbering {
  prefix: string;
  /** The first number as typed: `00001` also sets the length. */
  start: string;
}

export const DEFAULT_RECORD_NUMBERING: Record<RecordKind, RecordNumbering> = { customer: { prefix: 'K', start: '00001' }, product: { prefix: 'P', start: '001' } };

export const MAX_RECORD_NUMBER = 30;

/** Two numbers that differ only in case are the same number. The unique indexes use lower() too. */
export const recordNumberKey = (number: string): string => number.toLowerCase();

export function validateRecordNumbering(n: RecordNumbering): string | null {
  if (n.prefix.length > 10) return 'Het voorvoegsel is maximaal 10 tekens.';
  if (!/^\d{1,9}$/.test(n.start) || Number(n.start) < 1) return 'Het eerste nummer is een geheel getal vanaf 1 van maximaal 9 cijfers, bijvoorbeeld 00001.';
  return null;
}

export const formatRecordNumber = (n: RecordNumbering, value: number): string => `${n.prefix}${String(value).padStart(n.start.length, '0')}`;

/** The next `count` free numbers from `from` on, and the value to go on with. `taken` holds the keys of the numbers in use. */
export function takeRecordNumbers(n: RecordNumbering, from: number, taken: ReadonlySet<string>, count: number): { numbers: string[]; next: number } {
  const numbers: string[] = [];
  let next = from;
  while (numbers.length < count) {
    const number = formatRecordNumber(n, next++);
    if (!taken.has(recordNumberKey(number))) numbers.push(number);
  }
  return { numbers, next };
}
