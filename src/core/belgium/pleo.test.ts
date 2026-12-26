import { describe, expect, it } from 'vitest';
import { parseBankStatements } from '../bank-file';
import { isPleoCsv, pairReceipts, receiptNumberOf } from './pleo';

// Invented export; the columns are those of the generic export (BE41).
const HEADER = 'Date,Receipt,Text,Amount,Currency,Orig. amount,Orig. currency,Source description,Current balance';
const csv = (...rows: string[]) => new TextEncoder().encode([HEADER, ...rows].join('\n'));

describe('Pleo export (BE41)', () => {
  it('reads expenses as payments, with the sign that the balance proves', () => {
    const rows = ['01.03.2026,1000001,Wallet Load,-500.00,EUR,-500.00,EUR,,500.00', '02.03.2026,1000002,"Papier, A4",25.50,EUR,25.50,EUR,Voorbeeldwinkel,474.50', '03.03.2026,1000003,Hosting,10.00,EUR,11.00,USD,Example Host,464.50'];
    const [s] = parseBankStatements(csv(...rows));
    expect(s).toMatchObject({ format: 'pleo', accountIban: 'PLEOPORTEFEUILLE', openingBalanceCents: 0, closingBalanceCents: 46_450, periodStart: '2026-03-01', periodEnd: '2026-03-03' });
    expect(s!.transactions.map((t) => [t.bookingDate, t.amountCents, t.counterpartyName, t.raw.Receipt])).toEqual([['2026-03-01', 50_000, null, '1000001'], ['2026-03-02', -2_550, 'Voorbeeldwinkel', '1000002'], ['2026-03-03', -1_000, 'Example Host', '1000003']]);
    expect(s!.transactions[2]!.description).toContain('11.00 USD');
    expect(parseBankStatements(csv(...[...rows].reverse()))[0]!.transactions).toEqual(s!.transactions);
    // An export with payments as negative amounts reads the same.
    const other = rows.map((r) => r.replace(/,(-?)(\d+\.\d\d),EUR,/, (_, m, a) => `,${m ? '' : '-'}${a},EUR,`));
    expect(parseBankStatements(csv(...other))[0]!.transactions.map((t) => t.amountCents)).toEqual([50_000, -2_550, -1_000]);
  });

  it('refuses another currency and says when the balance proves nothing', () => {
    expect(() => parseBankStatements(csv('01.03.2026,1,x,1.00,SEK,1.00,SEK,x,1.00'))).toThrow(/EUR/);
    const [s] = parseBankStatements(csv('01.03.2026,1000001,x,1.00,EUR,,,x,9.00', '02.03.2026,1000002,x,1.00,EUR,,,x,77.00'));
    expect(s).toMatchObject({ openingBalanceCents: null, notices: [{ code: 'pleo_balance' }] });
    expect(isPleoCsv('Datum;Bedrag')).toBe(false);
  });

  it('pairs a receipt only when one payment and one file have the number', () => {
    expect(receiptNumberOf('.1000002 - Papier.pdf')).toBe('1000002');
    expect(receiptNumberOf('bon 1000002.pdf')).toBeNull();
    const payments = [{ id: 'a', receipt: '1000002' }, { id: 'b', receipt: '1000003' }, { id: 'c', receipt: '1000003' }, { id: 'd', receipt: '1000004' }];
    const file = (name: string, hash: string) => ({ name, hash });
    const r = pairReceipts(payments, [file('1000002.pdf', '1'), file('1000002 kopie.pdf', '1'), file('1000003.pdf', '2'), file('1000004.pdf', '3'), file('1000004 b.pdf', '4'), file('1000009.pdf', '5'), file('scan.pdf', '6')]);
    expect(r.pairs).toEqual([{ paymentId: 'a', receiptNumber: '1000002', file: 0 }]);
    expect(r.skipped.map((s) => s.name)).toEqual(['1000003.pdf', '1000004.pdf', '1000004 b.pdf', '1000009.pdf', 'scan.pdf']);
  });
});
