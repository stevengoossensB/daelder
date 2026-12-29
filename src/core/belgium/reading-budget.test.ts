import { describe, expect, it } from 'vitest';
import { ReadingBudget, costMicroUsd, hasPrice, toUsdCents } from './reading-budget';

describe('the budget of a batch (BE83)', () => {
  it('counts in whole millionths of a dollar', () => {
    expect(costMicroUsd('claude-opus-5-6', { input: 1_000, output: 100 })).toBe(6_000);
    expect([0, 1, 10_000, 10_001].map(toUsdCents)).toEqual([0, 1, 1, 2]);
    expect(hasPrice('gpt-onbekend')).toBe(false);
    expect(() => costMicroUsd('gpt-onbekend', { input: 1, output: 1 })).toThrow();
  });

  it('holds back what a running request can cost, and gives back what it did not use', () => {
    const b = new ReadingBudget({ maxUsdCents: 100 });
    expect(b.reserve(600_000)).toBeNull();
    // Still running: a second one of the same size does not fit.
    expect(b.reserve(600_000)).toEqual({ reason: 'money', needsUsdCents: 60 });
    b.settle(600_000, 50_000);
    expect(b.reserve(600_000)).toBeNull();
    b.settle(600_000, null);
    expect(b.spentMicroUsd).toBe(650_000);
    expect(b.reserve(350_000)).toBeNull();
    expect(b.reserve(1)).toMatchObject({ reason: 'money' });
  });

  it('never goes over the limit, whatever the order', () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 500; round++) {
      const max = 1 + next(300);
      const b = new ReadingBudget({ maxUsdCents: max });
      const running: number[] = [];
      for (let i = 0; i < 40; i++) {
        const most = 1 + next(900_000);
        if (next(3) > 0) {
          if (b.reserve(most) === null) running.push(most);
        } else if (running.length > 0) {
          const done = running.splice(next(running.length), 1)[0]!;
          b.settle(done, next(4) === 0 ? null : next(done + 1));
        }
        expect(b.spentMicroUsd).toBeLessThanOrEqual(max * 10_000);
      }
    }
  });

  it('counts documents when there is no price', () => {
    const b = new ReadingBudget({ maxDocuments: 2 });
    expect([b.reserve(0), b.reserve(0), b.reserve(0)]).toEqual([null, null, { reason: 'documents' }]);
  });
});
