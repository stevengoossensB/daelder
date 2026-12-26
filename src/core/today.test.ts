import { describe, expect, it } from 'vitest';
import { today } from './today';

describe('today', () => {
  it('is the date in the Netherlands, also just after midnight', () => {
    expect(today(new Date('2026-01-14T22:59:59Z'))).toBe('2026-01-14');
    expect(today(new Date('2026-01-14T23:00:00Z'))).toBe('2026-01-15');
    expect(today(new Date('2026-07-14T21:59:59Z'))).toBe('2026-07-14');
    expect(today(new Date('2026-07-14T22:00:00Z'))).toBe('2026-07-15');
    expect(today(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01-01');
  });
});
