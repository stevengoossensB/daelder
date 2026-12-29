import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, importBankFile, listBankTransactions, reverseBankBooking } from '../../src/services/bank';
import { closeVatQuarter } from '../../src/services/closing';
import { createContact } from '../../src/services/contacts';
import { attachPaymentDocument, detachPaymentDocument, listPaymentsWithoutDocument, readPaymentDocument } from '../../src/services/payment-documents';
import { DuplicatePurchaseError, bookPurchaseDocument, deletePurchaseDocumentDraft, listPurchaseDocuments, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { getYearCheck } from '../../src/services/year-check';
import { ingCsv } from '../helpers/bank';
import { completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { pdfBytes } from '../helpers/purchases';
import { completeSeller } from '../helpers/sales';

// BE73: payments booked as costs without a document, and a receipt that is added to one. Only invented data.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const OWN = 'NL13TEST0123456789';
const SHOP = 'NL02XBNK0000000001';
const TXS = [
  { date: '2025-02-10', amountCents: -12100, name: 'Kantoorwinkel', iban: SHOP, description: 'Bestelling 77' },
  { date: '2025-05-20', amountCents: -5000, name: 'Bakker', description: 'Lunch' },
  { date: '2025-05-21', amountCents: -300, name: 'Bank', description: 'Kosten' },
  { date: '2025-05-22', amountCents: 4000, name: 'Terugbetaling' },
];

const list = (t: Tenant, extra: Partial<Parameters<typeof listPaymentsWithoutDocument>[1]> = {}) => listPaymentsWithoutDocument(t.ctx, { year: 2025, ...extra });
const finding = async (t: Tenant) => (await getYearCheck(t.ctx, { year: 2025 })).steps.flatMap((s) => s.findings).find((f) => f.key === 'without_document');
const pdf = (tag: string) => ({ filename: 'bon.pdf', bytes: pdfBytes(tag) });

async function journal(t: Tenant): Promise<unknown> {
  return (await asOwner(`select e.entry_no, l.ledger_account_id, l.amount_cents::text from journal_entries e join journal_lines l on l.entry_id = e.id where e.administration_id = $1 order by e.entry_no, l.id`, [t.administrationId])).rows;
}

/** Four transactions: with VAT, without VAT, bank costs, and money back. */
async function booked(t: Tenant, codes: { office: string; vat: string; food: string; none: string; bank: string }): Promise<Record<number, string>> {
  const { bankAccountId } = await importBankFile(t.ctx, { filename: 'ing.csv', bytes: ingCsv(OWN, TXS) });
  const byAmount = Object.fromEntries((await listBankTransactions(t.ctx, { bankAccountId, status: 'all' })).items.map((x) => [x.amountCents, x.id]));
  const book = async (amount: number, account: string, vat: string) =>
    bookBankTransaction(t.ctx, { id: byAmount[amount]!, booking: { type: 'direct', ledgerAccountId: await accountId(t.administrationId, account), vatCodeId: await vatCodeId(t.administrationId, vat) } });
  await book(-12100, codes.office, codes.vat);
  await book(-5000, codes.food, codes.none);
  await book(-300, codes.bank, codes.none);
  await book(4000, codes.office, codes.none);
  return byAmount;
}

let BE: Tenant;
let NL: Tenant;
let be: Record<number, string>;
let nl: Record<number, string>;
beforeAll(async () => {
  BE = await createBelgianTenant('Zonder bon BE');
  await completeBelgianSeller(BE.ctx, 'Zonder bon BE');
  be = await booked(BE, { office: '612000', vat: 'I21', food: '613000', none: 'IGEEN', bank: '657000' });
  NL = await createTenant('Zonder bon NL');
  await completeSeller(NL.ctx, 'Zonder bon NL');
  const codes = (await asOwner<{ code: string; has: boolean }>(`select code, default_vat_code_id is not null as has from ledger_accounts where administration_id = $1 and type = 'expense' and system_role is null order by code`, [NL.administrationId])).rows;
  const [a, b] = codes.filter((c) => c.has);
  nl = await booked(NL, { office: a!.code, vat: 'I21', food: b!.code, none: 'IGEEN', bank: codes.find((c) => !c.has)!.code });
});

describe.each([['Belgian', () => [BE, be] as const], ['Dutch', () => [NL, nl] as const]])('the list of a %s administration', (_, of) => {
  it('has the count and the total of the yearly check, and says where VAT was deducted', async () => {
    const [t, ids] = of();
    const l = await list(t);
    expect(l).toMatchObject({ count: 2, totalCents: 17100, documentedCount: 0, nextCursor: null });
    expect(l.items.map((x) => [x.id, x.date, x.amountCents, x.deductedVatCents])).toEqual([[ids[-5000], '2025-05-20', 5000, 0], [ids[-12100], '2025-02-10', 12100, 2100]]);
    expect(await finding(t)).toMatchObject({ fingerprint: `${l.count}:${l.totalCents}`, href: '/rapporten/zonder-bon?jaar=2025' });
  });

  it('follows the quarter and the page', async () => {
    const [t, ids] = of();
    expect(await list(t, { quarter: 1 })).toMatchObject({ count: 1, totalCents: 12100, items: [{ id: ids[-12100] }] });
    expect(await list(t, { quarter: 3 })).toMatchObject({ count: 0, totalCents: 0, items: [] });
    const first = await list(t, { limit: 1 });
    expect(first).toMatchObject({ count: 2, items: [{ id: ids[-5000] }], nextCursor: ids[-5000] });
    expect(await list(t, { limit: 1, cursor: first.nextCursor! })).toMatchObject({ count: 2, items: [{ id: ids[-12100] }], nextCursor: null });
  });
});

describe('asking the supplier', () => {
  it('writes to the contact with this IBAN, in its language', async () => {
    expect((await list(BE)).items[1]!.request).toMatchObject({ to: null, subject: 'Factuur gevraagd voor onze betaling van 10-02-2025' });
    await asOwner(`update administrations set invoice_languages = '{fr}' where id = $1`, [BE.administrationId]);
    const c = await createContact(BE.ctx, { companyName: 'Magasin', isSupplier: true, countryCode: 'BE', email: 'factures@example.test', language: 'fr' });
    await asOwner(`insert into contact_ibans (administration_id, contact_id, iban) values ($1, $2, $3)`, [BE.administrationId, c.id, SHOP]);
    const { request } = (await list(BE)).items[1]!;
    expect(request).toMatchObject({ to: 'factures@example.test', subject: expect.stringContaining('Facture demandée') });
    expect(request.body).toContain('Bestelling 77');
    expect(request.body).toContain('Zonder bon BE Eenmanszaak (BE0999999922)');
  });
});

describe('adding a document', () => {
  it('takes the payment out of the list and the yearly check, and books nothing', async () => {
    const before = await journal(BE);
    const a = await attachPaymentDocument(BE.ctx, { id: be[-5000]!, ...pdf('lunch') });
    expect(a).toMatchObject({ filename: 'bon.pdf', alreadyThere: false });
    expect(await attachPaymentDocument(BE.ctx, { id: be[-5000]!, ...pdf('lunch') })).toEqual({ ...a, alreadyThere: true });
    expect(await list(BE)).toMatchObject({ count: 1, totalCents: 12100, documentedCount: 1 });
    expect(await finding(BE)).toMatchObject({ fingerprint: '1:12100' });
    expect((await list(BE, { documented: true })).items).toMatchObject([{ id: be[-5000], documents: [{ id: a.id, documentId: a.documentId, filename: 'bon.pdf' }] }]);
    expect(await journal(BE)).toEqual(before);
    expect((await listPurchaseDocuments(BE.ctx)).items).toEqual([]);
    expect(Buffer.from((await readPaymentDocument(BE.ctx, a.id)).bytes)).toEqual(Buffer.from(pdfBytes('lunch')));

    await detachPaymentDocument(BE.ctx, { id: a.id });
    expect(await list(BE)).toMatchObject({ count: 2, documentedCount: 0 });
    await expect(readPaymentDocument(BE.ctx, a.id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses another kind of file, and a transaction that is not a payment booked as costs', async () => {
    await expect(attachPaymentDocument(BE.ctx, { id: be[-5000]!, filename: 'bon.pdf', bytes: new TextEncoder().encode('<html>geen bon</html>') })).rejects.toThrow('Kies een pdf');
    await expect(attachPaymentDocument(BE.ctx, { id: be[4000]!, ...pdf('terug') })).rejects.toMatchObject({ code: 'conflict' });
    await expect(attachPaymentDocument(BE.ctx, { id: be[-300]!, ...pdf('bank') })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('never counts the costs twice when the same file is also a purchase document', async () => {
    const t = await createBelgianTenant('Zonder bon dubbel');
    const ids = await booked(t, { office: '612000', vat: 'I21', food: '613000', none: 'IGEEN', bank: '657000' });
    // First a draft: that has to go before the file can be added to the payment.
    const draft = await uploadPurchaseDocument(t.ctx, pdf('dubbel'));
    await expect(attachPaymentDocument(t.ctx, { id: ids[-12100]!, ...pdf('dubbel') })).rejects.toThrow('staat als concept bij Inkoop');
    await deletePurchaseDocumentDraft(t.ctx, { id: draft.id });
    await attachPaymentDocument(t.ctx, { id: ids[-12100]!, ...pdf('dubbel') });

    // Then the other way around, with a date, amount and supplier that do not point to the payment.
    const again = await uploadPurchaseDocument(t.ctx, pdf('dubbel'));
    const ready = await updatePurchaseDocumentDraft(t.ctx, {
      id: again.id,
      newSupplier: { companyName: 'Heel iemand anders', countryCode: 'BE' },
      invoiceDate: '2025-09-01',
      lines: [{ description: 'Papier', ledgerAccountId: await accountId(t.administrationId, '612000'), vatCodeId: await vatCodeId(t.administrationId, 'I21'), amountCents: 999 }],
    });
    expect(ready.warnings).toContainEqual(expect.objectContaining({ code: 'payment_booked_directly', bankTransactionId: ids[-12100] }));
    await expect(bookPurchaseDocument(t.ctx, { id: again.id })).rejects.toBeInstanceOf(DuplicatePurchaseError);

    // With the bank booking reversed it is a purchase document like any other, and the file cannot be added to a payment any more.
    await reverseBankBooking(t.ctx, { id: ids[-12100]!, date: '2025-02-10' });
    await bookPurchaseDocument(t.ctx, { id: again.id });
    await expect(attachPaymentDocument(t.ctx, { id: ids[-5000]!, ...pdf('dubbel') })).rejects.toThrow('al geboekt bij Inkoop');
  });

  it('works in a closed quarter without changing it', async () => {
    await closeVatQuarter(NL.ctx, { year: 2025, quarter: 1 });
    const before = await journal(NL);
    await attachPaymentDocument(NL.ctx, { id: nl[-12100]!, ...pdf('gesloten') });
    expect(await list(NL, { quarter: 1 })).toMatchObject({ count: 0, documentedCount: 1 });
    expect(await journal(NL)).toEqual(before);
  });
});

describe('isolation', () => {
  it('does not show, add or remove anything of another administration', async () => {
    const mine = (await list(NL, { documented: true })).items[0]!.documents[0]!;
    await expect(attachPaymentDocument(BE.ctx, { id: nl[-5000]!, ...pdf('vreemd') })).rejects.toMatchObject({ code: 'not_found' });
    await expect(detachPaymentDocument(BE.ctx, { id: mine.id })).rejects.toMatchObject({ code: 'not_found' });
    await expect(readPaymentDocument(BE.ctx, mine.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(listPaymentsWithoutDocument({ ...BE.ctx, administrationId: NL.administrationId }, { year: 2025 })).rejects.toMatchObject({ code: 'forbidden' });
    await inAppTransaction(BE, async (c) => {
      expect((await c.query('select id from payment_documents where administration_id = $1', [NL.administrationId])).rows).toEqual([]);
      await expect(c.query('insert into payment_documents (administration_id, bank_transaction_id, document_id, created_by_user_id) values ($1, $2, $3, $4)', [NL.administrationId, nl[-5000], mine.documentId, BE.userId])).rejects.toThrow(/row-level security/);
    });
  });
});
