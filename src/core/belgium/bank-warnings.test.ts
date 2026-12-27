import { describe, expect, it } from 'vitest';
import { bankBookingWarnings } from '../bank-booking';

const warn = (differenceCents: number, purchase: boolean, received = false) =>
  bankBookingWarnings({ type: 'match', vatCode: null, codes: new Map(), writtenOff: { differenceCents, purchase, received }, country: 'BE' });

describe('payment difference in a Belgian administration (BE48)', () => {
  it.each([
    ['sales invoice paid less', -100, false, ['sales_underpaid']],
    ['purchase paid less', 100, true, ['purchase_underpaid']],
    ['two cents', -2, false, []],
    ['purchase paid more', -100, true, []],
  ] as const)('%s', (_, cents, purchase, codes) => expect(warn(cents, purchase).map((w) => w.code)).toEqual(codes));

  it('names no Dutch term or rule', () => {
    for (const w of [...warn(-100, false, true), ...warn(100, true), ...warn(100, false, true)]) expect(w.message).not.toMatch(/een jaar|creditfactuur|aanvullende factuur/);
    expect(warn(100, false, true)).toEqual([]);
  });
});
