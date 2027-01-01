import { describe, expect, it } from 'vitest';
import { clearingNotice } from './clearing-balance';

describe('clearingNotice (B247)', () => {
  const on = (role: string | null, balanceCents: number) => clearingNotice({ role, name: 'Tussenrekening', balanceCents, date: '2025-03-31' });

  it('says nothing about a zero balance, or another account', () => {
    expect(on('transfers', 0)).toBeNull();
    expect(on('suspense', 0)).toBeNull();
    expect(on('debtors', 100)).toBeNull();
    expect(on(null, 100)).toBeNull();
  });

  it('transfers: can be right around the last day, and what to check when it is not', () => {
    const notice = on('transfers', 25_000)!;
    expect(notice).toContain('Op 31 maart 2025 staat er nog EUR 250,00 op Tussenrekening.');
    expect(notice).toContain('Dat kan kloppen');
    expect(notice).toContain('beide kanten');
    // Credit: the money came in, and the other half is not booked.
    expect(on('transfers', -25_000)).toContain('EUR -250,00');
  });

  it('suspense: find out where the amounts belong', () => {
    const notice = on('suspense', -1)!;
    expect(notice).toContain('Op 31 maart 2025 staat er nog EUR -0,01 op Tussenrekening.');
    expect(notice).toContain('Zoek uit waar');
    expect(notice).not.toContain('beide kanten');
  });
});
