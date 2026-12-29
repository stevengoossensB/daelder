import { describe, expect, it } from 'vitest';
import { duePeriods, nextPeriod, resumeOn } from './recurring';

describe('nextPeriod', () => {
  it.each([
    ['2026-01-31', 1, 31, '2026-02-28'],
    ['2026-02-28', 1, 31, '2026-03-31'],
    ['2028-01-31', 1, 31, '2028-02-29'],
    ['2026-01-30', 1, 30, '2026-02-28'],
    ['2026-02-28', 1, 30, '2026-03-30'],
    ['2026-02-28', 1, 28, '2026-03-28'],
    ['2026-12-15', 1, 15, '2027-01-15'],
    ['2026-11-30', 3, 30, '2027-02-28'],
    ['2028-02-29', 12, 29, '2029-02-28'],
    ['2031-02-28', 12, 29, '2032-02-29'],
    ['2026-05-31', 18, 31, '2027-11-30'],
  ])('%s plus %i months on day %i is %s', (date, months, day, expected) => {
    expect(nextPeriod(date, months, day)).toBe(expected);
  });
});

describe('duePeriods', () => {
  const s = { nextDate: '2026-01-31', intervalMonths: 1, day: 31, endDate: null };
  it.each([
    ['nothing before the date', s, '2026-01-30', [], '2026-01-31'],
    ['one on the date itself', s, '2026-01-31', ['2026-01-31'], '2026-02-28'],
    ['every month that was missed', s, '2026-04-29', ['2026-01-31', '2026-02-28', '2026-03-31'], '2026-04-30'],
    ['until the end date, that day included', { ...s, endDate: '2026-02-28' }, '2026-12-01', ['2026-01-31', '2026-02-28'], '2026-03-31'],
    ['nothing past the end date', { ...s, endDate: '2026-01-30' }, '2026-12-01', [], '2026-01-31'],
  ])('%s', (_, schedule, on, due, next) => {
    expect(duePeriods(schedule, on)).toEqual({ due, next });
  });
  it('stops at the maximum and goes on from there', () => {
    const first = duePeriods(s, '2027-12-31', 2);
    expect(first).toEqual({ due: ['2026-01-31', '2026-02-28'], next: '2026-03-31' });
  });
});

describe('resumeOn', () => {
  it('skips the periods of the break and keeps the day of the month', () => {
    expect(resumeOn({ nextDate: '2026-01-31', intervalMonths: 1, day: 31 }, '2026-04-10')).toBe('2026-04-30');
    expect(resumeOn({ nextDate: '2026-01-31', intervalMonths: 1, day: 31 }, '2026-04-30')).toBe('2026-04-30');
    expect(resumeOn({ nextDate: '2026-09-01', intervalMonths: 3, day: 1 }, '2026-04-10')).toBe('2026-09-01');
  });
});
