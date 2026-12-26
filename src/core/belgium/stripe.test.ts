import { describe, expect, it } from 'vitest';
import { PaymentReportError, parseStripePayouts, stripeEntryLines } from './stripe';
import { BELGIAN_VAT_CODES } from './seed-data';

const HEADER = 'automatic_payout_id,automatic_payout_effective_at,balance_transaction_id,created_utc,currency,gross,fee,net,reporting_category,description';
const report = (...rows: string[]) => [HEADER, ...rows].join('\n');
const code = (c: string) => BELGIAN_VAT_CODES.find((v) => v.code === c)!;

describe('Stripe payout report (BE40)', () => {
  it('splits a payout into sales, refunds and fees, per month of the sale', () => {
    const r = parseStripePayouts(
      report(
        'po_1,2026-04-02 00:00:00,txn_1,2026-03-30 10:00:00,eur,121.00,2.00,119.00,charge,"Bestelling 1, web"',
        'po_1,2026-04-02 00:00:00,txn_2,2026-04-01 10:00:00,eur,60.50,1.00,59.50,charge,',
        'po_1,2026-04-02 00:00:00,txn_3,2026-04-01 11:00:00,eur,-12.10,0.00,-12.10,refund,',
        'po_1,2026-04-02 00:00:00,txn_4,2026-04-01 12:00:00,eur,-0.50,0.00,-0.50,fee,Radar',
        ',,txn_5,2026-04-03 12:00:00,eur,5.00,0.10,4.90,charge,',
      ),
    );
    expect(r.payouts).toEqual([
      { id: 'po_1', date: '2026-04-02', netCents: 16_590, parts: [
        { month: '2026-03', date: '2026-03-30', salesCents: 12_100, refundsCents: 0, feesCents: 200 },
        { month: '2026-04', date: '2026-04-02', salesCents: 6_050, refundsCents: 1_210, feesCents: 150 },
      ] },
    ]);
    expect(r.unsettledRows).toBe(1);
  });

  it('skips a payout that is not certain as a whole, and says why', () => {
    const r = parseStripePayouts(
      report(
        'po_1,2026-04-02,t1,2026-04-01,eur,10.00,0.00,10.00,charge,',
        'po_1,2026-04-02,t2,2026-04-01,eur,-10.00,15.00,-25.00,dispute,',
        'po_2,2026-04-03,t3,2026-04-02,usd,10.00,0.00,10.00,charge,',
        'po_3,2026-04-04,t4,2026-04-03,eur,10.00,1.00,8.00,charge,',
        'po_4,2026-04-05,t5,2026-04-03,eur,10.00,1.00,9.00,charge,',
        'po_4,2026-04-05,t5,2026-04-03,eur,10.00,1.00,9.00,charge,',
      ),
    );
    expect(r.payouts).toEqual([]);
    expect(r.skipped.map((s) => s.payoutId)).toEqual(['po_1', 'po_2', 'po_3', 'po_4']);
    expect(r.skipped.map((s) => s.reason).join(' ')).toMatch(/dispute.*USD.*bruto min kosten.*twee keer/);
    expect(() => parseStripePayouts('a,b\n1,2')).toThrow(PaymentReportError);
    expect(() => parseStripePayouts(report('po_1,geen datum,t1,2026-04-01,eur,10.00,0.00,10.00,charge,'))).toThrow(/regel 2/);
  });

  it('makes a balanced entry in which the clearing account keeps the net amount', () => {
    const part = { month: '2026-04', date: '2026-04-02', salesCents: 12_100, refundsCents: 1_210, feesCents: 200 };
    const accounts = { clearing: 'C', sales: 'S', fees: 'F', vatPayable: 'P', vatReceivable: 'R' };
    const lines = stripeEntryLines(part, { accounts, salesCode: code('V21'), feesCode: code('IEUD') });
    expect(lines.map((l) => [l.accountId, l.amountCents, l.vatCode])).toEqual([
      ['C', 12_100, null], ['S', -10_000, 'V21'], ['P', -2_100, 'V21'],
      ['C', -1_210, null], ['S', 1_000, 'V21'], ['P', 210, 'V21'],
      ['C', -200, null], ['F', 200, 'IEUD'], ['P', -42, 'IEUD'], ['R', 42, 'IEUD'],
    ]);
    expect(lines.reduce((a, l) => a + l.amountCents, 0)).toBe(0);
    const plain = stripeEntryLines({ ...part, salesCents: 0, refundsCents: 0 }, { accounts, salesCode: code('V21'), feesCode: code('IGEEN') });
    expect(plain.map((l) => [l.accountId, l.amountCents])).toEqual([['C', -200], ['F', 200]]);
  });
});
