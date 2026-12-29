import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, importBankFile, listBankTransactions, reverseBankBooking } from '../../src/services/bank';
import { updateContact } from '../../src/services/contacts';
import { attachPaymentDocument } from '../../src/services/payment-documents';
import { explainVatFinding, getVatCheck, withdrawVatExplanation } from '../../src/services/vat-check';
import { getYearCheck } from '../../src/services/year-check';
import { ingCsv } from '../helpers/bank';
import { bookedPurchase, createBelgianTenant } from '../helpers/belgium';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { pdfBytes } from '../helpers/purchases';

// BE77: the check before a VAT return, for a Belgian and a Dutch administration.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const IBAN = 'NL13TEST0123456789';
const SHOP = 'NL02XBNK0000000055';

let BE: Tenant;
let NL: Tenant;
const kinds = async (t: Tenant, input: Parameters<typeof getVatCheck>[1]) => (await getVatCheck(t.ctx, input)).findings.map((f) => f.kind);
const journal = async (t: Tenant) => (await asOwner(`select e.id, l.amount_cents from journal_entries e join journal_lines l on l.entry_id = e.id where e.administration_id = $1 order by e.id, l.line_no`, [t.administrationId])).rows;

async function importTxs(t: Tenant, txs: Parameters<typeof ingCsv>[1]) {
  await importBankFile(t.ctx, { filename: 'ing.csv', bytes: ingCsv(IBAN, txs) });
  return (await listBankTransactions(t.ctx, { status: 'unprocessed', limit: 100 })).items;
}

beforeAll(async () => {
  BE = await createBelgianTenant('Btw-controle BE');
  NL = await createTenant('Btw-controle NL');
});

describe('a Belgian administration', () => {
  it('finds a purchase with a country or account that does not fit, in its month and its quarter', async () => {
    const fine = await bookedPurchase(BE.ctx, { number: 'BC-1', date: '2026-02-10', accountCode: '612000', amountCents: 10_000 });
    expect(await kinds(BE, { year: 2026 })).toEqual([]);
    await bookedPurchase(BE.ctx, { number: 'BC-2', date: '2026-02-11', accountCode: '614000', amountCents: 10_000 });
    await bookedPurchase(BE.ctx, { number: 'BC-3', date: '2026-05-11', accountCode: '612000', amountCents: 10_000, vatCode: 'IEUD' });
    expect(await kinds(BE, { year: 2026, month: 2 })).toEqual(['unusual_deduction']);
    expect(await kinds(BE, { year: 2026, month: 3 })).toEqual([]);
    expect(await kinds(BE, { year: 2026, quarter: 1 })).toEqual(['unusual_deduction']);
    expect(await kinds(BE, { year: 2026, quarter: 2 })).toEqual(['reverse_charge_country']);
    expect(await kinds(BE, { year: 2026 })).toEqual(['reverse_charge_country', 'unusual_deduction']);

    await updateContact(BE.ctx, { id: fine.contactId!, countryCode: 'FR', vatId: null });
    const check = await getVatCheck(BE.ctx, { year: 2026, quarter: 1 });
    expect(check.findings.map((f) => f.kind)).toEqual(['foreign_supplier_vat', 'foreign_supplier_vat', 'unusual_deduction']);
    expect(check.findings[0]).toMatchObject({ href: `/inkoop/${fine.id}`, amountCents: 2100, date: '2026-02-10' });
    // The purchase with the code for another EU country is right now.
    expect(await kinds(BE, { year: 2026, quarter: 2 })).toEqual([]);
  });

  it('keeps an explanation until the facts change, and leaves the books and the yearly check as they are', async () => {
    const before = await journal(BE);
    const f = (await getVatCheck(BE.ctx, { year: 2026, quarter: 1 })).findings[0]!;
    const input = { year: 2026, key: f.key, fingerprint: f.fingerprint, reason: 'Btw-nummer staat op de factuur' };
    await explainVatFinding(BE.ctx, input);
    const check = await getVatCheck(BE.ctx, { year: 2026, month: 2 });
    expect(check).toMatchObject({ open: 2 });
    expect(check.findings[0]!.explanation).toMatchObject({ reason: input.reason, by: 'Btw-controle BE' });
    await expect(explainVatFinding(BE.ctx, { ...input, fingerprint: 'x' })).rejects.toMatchObject({ code: 'conflict' });
    await expect(explainVatFinding(BE.ctx, { ...input, key: 'suspense' })).rejects.toMatchObject({ code: 'validation' });
    expect(JSON.stringify(await getYearCheck(BE.ctx, { year: 2026 }))).not.toContain(input.reason);

    const contactId = (await asOwner<{ id: string }>(`select contact_id as id from purchase_documents where administration_id = $1 limit 1`, [BE.administrationId])).rows[0]!.id;
    await updateContact(BE.ctx, { id: contactId, countryCode: 'DE' });
    expect((await getVatCheck(BE.ctx, { year: 2026, quarter: 1 })).findings[0]).toMatchObject({ explanation: null, outdatedExplanation: { reason: input.reason } });
    await withdrawVatExplanation(BE.ctx, { year: 2026, key: f.key });
    expect((await getVatCheck(BE.ctx, { year: 2026, quarter: 1 })).findings[0]!.outdatedExplanation).toBeNull();
    expect(await journal(BE)).toEqual(before);
  });

  it('refuses a quarter and a month together', async () => {
    await expect(getVatCheck(BE.ctx, { year: 2026, quarter: 1, month: 1 })).rejects.toMatchObject({ code: 'validation' });
  });
});

describe('a Dutch administration', () => {
  it('finds a double payment, and VAT without a receipt until the receipt is there', async () => {
    const txs = await importTxs(NL, [
      { date: '2026-03-28', amountCents: -12_100, name: 'Kantoorwinkel', iban: SHOP },
      { date: '2026-04-02', amountCents: -12_100, name: 'Kantoorwinkel', iban: SHOP },
      { date: '2026-04-03', amountCents: -5_000, name: 'Eigen spaarrekening', iban: 'NL02XBNK0000000066' },
      { date: '2026-04-04', amountCents: -5_000, name: 'Eigen spaarrekening', iban: 'NL02XBNK0000000066' },
    ]);
    const on = (date: string) => txs.find((t) => t.bookingDate === date)!.id;
    for (const d of ['2026-04-03', '2026-04-04']) await bookBankTransaction(NL.ctx, { id: on(d), booking: { type: 'transfer' } });
    expect(await kinds(NL, { year: 2026, quarter: 1 })).toEqual([]);
    expect((await getVatCheck(NL.ctx, { year: 2026, quarter: 2 })).findings).toMatchObject([{ kind: 'double_payment', date: '2026-04-02', href: '/bank' }]);

    const direct = async (code: string) => ({ type: 'direct' as const, ledgerAccountId: await accountId(NL.administrationId, '4200'), vatCodeId: await vatCodeId(NL.administrationId, code) });
    await bookBankTransaction(NL.ctx, { id: on('2026-03-28'), booking: await direct('I21') });
    expect(await kinds(NL, { year: 2026, quarter: 1 })).toEqual(['deduction_without_document']);
    await attachPaymentDocument(NL.ctx, { id: on('2026-03-28'), filename: 'bon.pdf', bytes: pdfBytes() });
    expect(await kinds(NL, { year: 2026, quarter: 1 })).toEqual([]);

    await bookBankTransaction(NL.ctx, { id: on('2026-04-02'), booking: await direct('I21') });
    expect(await kinds(NL, { year: 2026, quarter: 2 })).toEqual(['double_payment', 'deduction_without_document']);
    await reverseBankBooking(NL.ctx, { id: on('2026-04-02') });
    await bookBankTransaction(NL.ctx, { id: on('2026-04-02'), booking: await direct('IGEEN') });
    expect(await kinds(NL, { year: 2026, quarter: 2 })).toEqual(['double_payment']);
  });

  it('without VAT returns there is nothing to check', async () => {
    const t = await createTenant('Btw-controle geen', 'owner', { vatPeriod: 'none' });
    expect(await getVatCheck(t.ctx, { year: 2026 })).toEqual({ from: '2026-01-01', to: '2026-12-31', hasVatReturns: false, open: 0, findings: [] });
  });
});

describe('isolation', () => {
  it('one administration does not see or explain the findings of another', async () => {
    const f = (await getVatCheck(NL.ctx, { year: 2026, quarter: 2 })).findings[0]!;
    await expect(explainVatFinding(BE.ctx, { year: 2026, key: f.key, fingerprint: f.fingerprint, reason: 'Van een ander' })).rejects.toMatchObject({ code: 'conflict' });
    await explainVatFinding(NL.ctx, { year: 2026, key: f.key, fingerprint: f.fingerprint, reason: 'Twee bestellingen' });
    await withdrawVatExplanation(BE.ctx, { year: 2026, key: f.key });
    expect((await getVatCheck(NL.ctx, { year: 2026, quarter: 2 })).open).toBe(0);
    await expect(getVatCheck({ ...BE.ctx, administrationId: NL.administrationId }, { year: 2026 })).rejects.toMatchObject({ code: 'forbidden' });
  });
});
