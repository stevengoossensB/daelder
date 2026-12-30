import { describe, expect, it } from 'vitest';
import { type KnownItem, expectedDates, forecast, lastForecastDay } from './cash-forecast';

const item = (dueOn: string | null, amountCents: number): KnownItem => ({ kind: 'expected', id: null, label: 'x', dueOn, amountCents });

it('ends every week on Sunday, also when today is one', () => {
  expect(lastForecastDay('2026-12-30', 1)).toBe('2027-01-03');
  expect(lastForecastDay('2027-01-03', 1)).toBe('2027-01-03');
  expect(lastForecastDay('2027-01-04', 2)).toBe('2027-01-17');
});

describe('forecast', () => {
  const f = forecast({ today: '2026-12-30', weeks: 3, openingCents: 1_000, items: [item('2026-11-01', 500), item(null, -100), item('2027-01-03', -2_000), item('2027-01-04', 300), item('2027-01-17', 1_000), item('2027-01-18', 9)] });
  it('carries the balance from week to week', () => {
    expect(f.weeks).toEqual([
      { from: '2026-12-30', to: '2027-01-03', inCents: 500, outCents: -2_100, closingCents: -600 },
      { from: '2027-01-04', to: '2027-01-10', inCents: 300, outCents: 0, closingCents: -300 },
      { from: '2027-01-11', to: '2027-01-17', inCents: 1_000, outCents: 0, closingCents: 700 },
    ]);
    expect(f.lowest).toEqual({ to: '2027-01-03', cents: -600 });
  });
  it('counts what is late or has no date from today, and leaves out what comes later', () => {
    expect(f.items.map((i) => i.countsOn)).toEqual(['2026-12-30', '2026-12-30', '2027-01-03', '2027-01-04', '2027-01-17']);
    expect(f.laterCount).toBe(1);
  });
  it('is flat without anything known', () => {
    expect(forecast({ today: '2026-12-30', weeks: 2, openingCents: 5, items: [] })).toMatchObject({ weeks: [{ closingCents: 5 }, { closingCents: 5 }], lowest: { to: '2027-01-03', cents: 5 } });
  });
});

describe('expectedDates', () => {
  it.each([
    ['once', { firstOn: '2027-01-31', intervalMonths: null, endOn: null }, ['2027-01-31']],
    ['once, passed', { firstOn: '2026-12-31', intervalMonths: null, endOn: null }, []],
    ['every month on the last day', { firstOn: '2026-10-31', intervalMonths: 1, endOn: null }, ['2027-01-31', '2027-02-28', '2027-03-31']],
    ['until the end date', { firstOn: '2026-10-31', intervalMonths: 1, endOn: '2027-02-28' }, ['2027-01-31', '2027-02-28']],
    ['every quarter', { firstOn: '2027-03-31', intervalMonths: 3, endOn: null }, ['2027-03-31']],
  ])('%s', (_, s, days) => {
    expect(expectedDates(s, '2027-01-01', '2027-03-31')).toEqual(days);
  });
});
