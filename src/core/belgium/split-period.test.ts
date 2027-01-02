import { describe, expect, it } from 'vitest';
import { type QuarterBooks } from '../quarter-state';
import { belgianOutsideReturn, splitPeriodWarning } from './split-period';

const books = (over: Partial<QuarterBooks> = {}): QuarterBooks => ({ locks: [], imports: [{ from: '2024-01-01', to: '2025-05-15', format: 'expertm_1' }], start: '2024-01-01', vatStart: '2025-05-16', ...over });
const q2 = { start: '2025-04-01', end: '2025-06-30' };

describe('a Belgian VAT period that was imported in part (BE122)', () => {
  it('names the last imported day, in Belgian words', () => {
    const o = belgianOutsideReturn(q2, books());
    expect(o).toMatchObject({ reason: 'imported', through: '2025-05-15' });
    expect(o!.message).toMatch(/tot en met 15-05-2025 .* geïmporteerd/);
    expect(o!.message).toContain('Btw-rekening');
    expect(o!.message).not.toMatch(/suppletie|Btw-afdracht|auditfile|rond /);
  });

  it('goes by month too', () => {
    expect(belgianOutsideReturn({ start: '2025-05-01', end: '2025-05-31' }, books())).toMatchObject({ through: '2025-05-15' });
    expect(belgianOutsideReturn({ start: '2025-04-01', end: '2025-04-30' }, books())).toBeNull();
    expect(belgianOutsideReturn({ start: '2025-06-01', end: '2025-06-30' }, books())).toBeNull();
  });

  it('says it when the bookkeeping starts inside the period', () => {
    const o = belgianOutsideReturn(q2, books({ imports: [], start: '2025-05-16' }));
    expect(o).toMatchObject({ reason: 'before_start', through: '2025-05-15' });
    expect(o!.message).not.toMatch(/suppletie|auditfile/);
  });

  it('warns at the import only when it stops inside a period', () => {
    expect(splitPeriodWarning('2025-06-30', 'quarter')).toBeNull();
    expect(splitPeriodWarning('2025-05-31', 'month')).toBeNull();
    expect(splitPeriodWarning('2025-05-31', 'quarter')).toContain('kwartaal 2 2025');
  });
});
