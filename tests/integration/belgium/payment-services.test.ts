import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { attachPleoReceipts, createStripeDrafts, getPaymentServices } from '../../../src/services/belgium/payment-services';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../../src/services/bank';
import { deleteManualEntryDraft, getManualEntry, postManualEntry } from '../../../src/services/manual-entries';
import { deletePurchaseDocumentDraft } from '../../../src/services/purchases';
import { createBelgianTenant } from '../../helpers/belgium';
import { kbcCsv } from '../../helpers/belgian-bank';
import { accountId, createTenant, inAppTransaction, vatCodeId } from '../../helpers/db';
import { pdfBytes } from '../../helpers/purchases';

// BE40 and BE41, with invented exports.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const enc = (rows: string[]) => new TextEncoder().encode(rows.join('\n'));
const REPORT = enc([
  'automatic_payout_id,automatic_payout_effective_at,balance_transaction_id,created_utc,currency,gross,fee,net,reporting_category,description',
  'po_A,2026-04-02 00:00:00,txn_1,2026-03-30 10:00:00,eur,121.00,2.00,119.00,charge,',
  'po_A,2026-04-02 00:00:00,txn_2,2026-04-01 10:00:00,eur,-12.10,0.00,-12.10,refund,',
  'po_B,2026-04-03 00:00:00,txn_3,2026-04-02 10:00:00,eur,-5.00,15.00,-20.00,dispute,',
]);
const PLEO = enc([
  'Date,Receipt,Text,Amount,Currency,Orig. amount,Orig. currency,Source description,Current balance',
  '01.03.2026,1000001,Wallet Load,-500.00,EUR,-500.00,EUR,,500.00',
  '02.03.2026,1000002,Papier,25.50,EUR,25.50,EUR,Voorbeeldwinkel,474.50',
  '03.03.2026,1000003,Hosting,10.00,EUR,10.00,EUR,Example Host,464.50',
  '03.03.2026,1000003,Hosting,10.00,EUR,10.00,EUR,Example Host,454.50',
]);
const options = async (t: Tenant) => ({ salesAccountId: await accountId(t.administrationId, '700000'), salesVatCodeId: await vatCodeId(t.administrationId, 'V21'), feesAccountId: await accountId(t.administrationId, '657000'), feesVatCodeId: await vatCodeId(t.administrationId, 'IEUD') });

beforeAll(async () => {
  A = await createBelgianTenant('Betaaldiensten A');
  B = await createBelgianTenant('Betaaldiensten B');
});

describe('Stripe payouts', () => {
  it('books over a clearing account that returns to zero, and adds nothing the second time', async () => {
    const o = await options(A);
    await expect(createStripeDrafts(A.ctx, { ...o, bytes: REPORT, feesVatCodeId: await vatCodeId(A.administrationId, 'I21') })).rejects.toThrow('geen btw aan');
    const first = await createStripeDrafts(A.ctx, { ...o, bytes: REPORT });
    expect(first).toMatchObject({ created: [{ payoutId: 'po_A', netCents: 10_690 }], alreadyThere: 0, skipped: [{ payoutId: 'po_B' }] });
    expect(first.created[0]!.manualEntryIds).toHaveLength(2);
    expect(await createStripeDrafts(A.ctx, { ...o, bytes: REPORT })).toMatchObject({ created: [], alreadyThere: 1 });

    // A draft that was deleted comes back, alone.
    const [march, deleted] = first.created[0]!.manualEntryIds;
    await deleteManualEntryDraft(A.ctx, { id: deleted! });
    const { created } = await createStripeDrafts(A.ctx, { ...o, bytes: REPORT });
    expect(created[0]!.manualEntryIds).toHaveLength(1);
    const [april] = created[0]!.manualEntryIds;
    expect(await getManualEntry(A.ctx, march!)).toMatchObject({ date: '2026-03-30' });
    expect(await getManualEntry(A.ctx, april!)).toMatchObject({ date: '2026-04-02' });
    expect((await getPaymentServices(A.ctx, { year: 2026 })).stripe).toMatchObject({ clearingBalanceCents: 0, payouts: [{ bank: 'missing' }] });
    for (const id of [march!, april!]) await postManualEntry(A.ctx, { id });
    expect((await getPaymentServices(A.ctx, { year: 2026 })).stripe.clearingBalanceCents).toBe(10_690);

    await importBankFile(A.ctx, { filename: 'kbc.csv', bytes: kbcCsv([{ openingCents: 0, transactions: [{ date: '2026-04-04', amountCents: 10_690, name: 'STRIPE' }] }]) });
    const bank = (await getPaymentServices(A.ctx, { year: 2026 })).stripe.payouts[0]!;
    expect(bank).toMatchObject({ bank: 'found', entries: [{ status: 'posted' }, { status: 'posted' }] });
    await bookBankTransaction(A.ctx, { id: bank.bankTransactionId!, booking: { type: 'direct', ledgerAccountId: await accountId(A.administrationId, '580100') } });
    expect((await getPaymentServices(A.ctx, { year: 2026 })).stripe.clearingBalanceCents).toBe(0);
  });
});

describe('Pleo', () => {
  it('imports the export once and puts each certain receipt beside its payment', async () => {
    await expect(attachPleoReceipts(B.ctx, { files: [{ filename: '1000002.pdf', bytes: pdfBytes('b') }] })).rejects.toThrow('nog geen betalingen');
    expect(await importBankFile(A.ctx, { filename: 'pleo.csv', bytes: PLEO })).toMatchObject({ format: 'pleo', insertedCount: 4, bankAccountCreated: true, warnings: [] });
    expect(await importBankFile(A.ctx, { filename: 'pleo.csv', bytes: PLEO })).toMatchObject({ insertedCount: 0, duplicateCount: 4 });
    const files = [{ filename: '1000002 - Papier.pdf', bytes: pdfBytes('papier') }, { filename: '1000003.pdf', bytes: pdfBytes('hosting') }];
    const r = await attachPleoReceipts(A.ctx, { files });
    expect(r).toMatchObject({ attached: [{ name: '1000002 - Papier.pdf' }], alreadyThere: 0, skipped: [{ name: '1000003.pdf' }] });
    expect(await attachPleoReceipts(A.ctx, { files })).toMatchObject({ attached: [], alreadyThere: 1 });
    const paper = async () => (await getPaymentServices(A.ctx, { year: 2026 })).pleo.find((p) => p.receiptNumber === '1000002')!;
    expect(await paper()).toMatchObject({ amountCents: -2_550, purchaseDocumentId: r.attached[0]!.purchaseDocumentId, purchaseStatus: 'draft' });
    await deletePurchaseDocumentDraft(A.ctx, { id: r.attached[0]!.purchaseDocumentId });
    expect(await paper()).toMatchObject({ purchaseDocumentId: null });
    expect((await attachPleoReceipts(A.ctx, { files })).attached).toHaveLength(1);
  });

  it('stays within one administration', async () => {
    expect(await getPaymentServices(B.ctx, { year: 2026 })).toMatchObject({ stripe: { payouts: [], clearingBalanceCents: 0 }, pleo: [] });
    const payment = (await listBankTransactions(A.ctx, {})).items[0]!.id;
    for (const [table, values] of [
      ['stripe_payout_entries', `(administration_id, payout_id, payout_date, payout_net_cents, month, sales_cents, refunds_cents, fees_cents, manual_entry_id, created_by_user_id) values ($1, 'x', '2026-01-01', 1, '2026-01', 1, 0, 0, $2, $3)`],
      ['pleo_receipts', `(administration_id, bank_transaction_id, purchase_document_id, receipt_number, created_by_user_id) values ($1, $2, $2, '1', $3)`],
    ] as const) {
      await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
        expect((await c.query(`select * from ${table}`)).rows).toEqual([]);
        await expect(c.query(`insert into ${table} ${values}`, [A.administrationId, payment, A.userId])).rejects.toThrow(/row-level security/);
      });
    }
  });
});
