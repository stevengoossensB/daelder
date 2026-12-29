import { describe, expect, it } from 'vitest';
import { formatRecordNumber, takeRecordNumbers, validateRecordNumbering } from './record-number';

describe('numbers of customers and products (B197)', () => {
  it('takes the length from the leading zeros of the first number', () => {
    expect(formatRecordNumber({ prefix: 'K', start: '00001' }, 1)).toBe('K00001');
    expect(formatRecordNumber({ prefix: 'P', start: '001' }, 42)).toBe('P042');
    expect(formatRecordNumber({ prefix: '', start: '1' }, 12)).toBe('12');
    expect(formatRecordNumber({ prefix: 'P', start: '001' }, 1000)).toBe('P1000');
  });

  it('skips numbers in use, whatever their case, and says where to go on', () => {
    const taken = new Set(['k00001', 'k00003']);
    expect(takeRecordNumbers({ prefix: 'K', start: '00001' }, 1, taken, 3)).toEqual({ numbers: ['K00002', 'K00004', 'K00005'], next: 6 });
    expect(takeRecordNumbers({ prefix: 'K', start: '00001' }, 6, taken, 0)).toEqual({ numbers: [], next: 6 });
  });

  it('refuses a first number that is not one, and a prefix that is too long', () => {
    expect(validateRecordNumbering({ prefix: '', start: '1' })).toBeNull();
    expect(validateRecordNumbering({ prefix: 'KL-', start: '000500' })).toBeNull();
    for (const start of ['', '0', '000', '-1', '1a', '1.5', '1234567890']) expect(validateRecordNumbering({ prefix: 'K', start }), start).toContain('eerste nummer');
    expect(validateRecordNumbering({ prefix: 'ABCDEFGHIJK', start: '1' })).toContain('voorvoegsel');
  });
});
