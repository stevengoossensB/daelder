/** Money is always an integer number of euro cents. */
export type Cents = number;

export class MoneyError extends Error {}

export function assertCents(value: number, label = 'amount'): asserts value is Cents {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be a safe integer number of cents, got ${String(value)}`);
  }
}

/**
 * Parses a euro amount written by a person or a bank into cents, without floating point.
 * Accepts "1.234,56", "1234,56", "1234.56", "-12", "EUR 1.234,56", "€ 12,5". Rejects the ambiguous
 * "1.234" (thousands or decimals?). Bank files and API output get their own strict parsers.
 */
export function parseEuro(input: string): Cents {
  let s = input.trim().replace(/^(EUR|€)\s*/i, '').replace(/\s+/g, '');
  let negative = false;
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (s === '') throw new MoneyError(`Not an amount: "${input}"`);

  let intPart: string;
  let fracPart = '';
  if (s.includes(',')) {
    const parts = s.split(',');
    if (parts.length !== 2) throw new MoneyError(`Not an amount: "${input}"`);
    intPart = (parts[0] ?? '').replace(/\./g, '');
    fracPart = parts[1] ?? '';
    if ((parts[0] ?? '') !== '' && !/^\d{1,3}(\.\d{3})*$|^\d+$/.test(parts[0] ?? '')) throw new MoneyError(`Not an amount: "${input}"`);
  } else {
    const dots = s.split('.');
    if (dots.length === 2 && /^\d{1,2}$/.test(dots[1] ?? '')) {
      intPart = dots[0] ?? '';
      fracPart = dots[1] ?? '';
    } else {
      if (dots.length === 2) throw new MoneyError(`Ambiguous amount, use a comma for decimals: "${input}"`);
      if (dots.length > 1 && !/^\d{1,3}(\.\d{3})+$/.test(s)) throw new MoneyError(`Not an amount: "${input}"`);
      intPart = s.replace(/\./g, '');
    }
  }
  if (intPart === '') intPart = '0';
  if (!/^\d+$/.test(intPart) || !/^\d{0,2}$/.test(fracPart)) {
    throw new MoneyError(`Not an amount with at most two decimals: "${input}"`);
  }
  const cents = BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, '0'));
  const result = Number(negative ? -cents : cents);
  assertCents(result);
  return result === 0 ? 0 : result;
}

/** Formats cents as "EUR 1.234,56" (negative: "EUR -1.234,56"). */
export function formatEuro(cents: Cents): string {
  assertCents(cents);
  const negative = cents < 0;
  const abs = negative ? -BigInt(cents) : BigInt(cents);
  const euros = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const rest = (abs % 100n).toString().padStart(2, '0');
  return `EUR ${negative ? '-' : ''}${euros},${rest}`;
}

/** 1234.56, for a computer to read. */
export function centsAsDecimal(cents: Cents): string {
  assertCents(cents);
  const digits = String(Math.abs(cents)).padStart(3, '0');
  return `${cents < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * Splits `total` over `weights` proportionally, so that the parts add up to exactly `total`.
 * Remainder cents go to the largest fractional parts (ties: earliest index).
 */
export function allocate(total: Cents, weights: readonly number[]): Cents[] {
  assertCents(total, 'total');
  if (weights.length === 0) throw new MoneyError('allocate needs at least one weight');
  weights.forEach((w) => {
    if (!Number.isSafeInteger(w) || w < 0) throw new MoneyError('weights must be non-negative integers');
  });
  const sumWeights = weights.reduce((a, w) => a + BigInt(w), 0n);
  if (sumWeights === 0n) throw new MoneyError('weights must not all be zero');
  const sign = total < 0 ? -1n : 1n;
  const abs = BigInt(Math.abs(total));
  const parts = weights.map((w) => (abs * BigInt(w)) / sumWeights);
  const remainders = weights.map((w, i) => ({ i, r: (abs * BigInt(w)) % sumWeights }));
  let left = abs - parts.reduce((a, p) => a + p, 0n);
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of remainders) {
    if (left === 0n) break;
    parts[i] = (parts[i] ?? 0n) + 1n;
    left -= 1n;
  }
  return parts.map((p) => {
    const n = Number(p * sign);
    return n === 0 ? 0 : n;
  });
}

/** Integer division rounded half away from zero (rekenkundig afronden). */
export function divRoundHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new MoneyError('division by zero');
  if (denominator < 0n) return divRoundHalfAwayFromZero(-numerator, -denominator);
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const q = (abs * 2n + denominator) / (denominator * 2n);
  return negative ? -q : q;
}

export function sumCents(values: readonly Cents[]): Cents {
  const total = values.reduce((a, v) => {
    assertCents(v);
    return a + BigInt(v);
  }, 0n);
  const n = Number(total);
  assertCents(n, 'sum');
  return n;
}
