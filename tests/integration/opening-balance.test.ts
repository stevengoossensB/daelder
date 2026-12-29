import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { getAdministration } from '../../src/services/administration';
import { bookBankTransaction, createBankAccount, importBankFile, listBankTransactions } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter, getVatQuarter } from '../../src/services/closing';
import { createContact, getContact, listContacts } from '../../src/services/contacts';
import { ServiceError } from '../../src/services/context';
import { reverseJournalEntry } from '../../src/services/journal';
import { listLedgerImports, uploadLedgerFile } from '../../src/services/ledger-import';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { type OpeningBalanceInput, confirmOpeningBalance, getOpeningBalanceSetup, previewOpeningBalance } from '../../src/services/opening-balance';
import { getPurchaseDocument, listPurchaseDocuments, reversePurchaseDocument } from '../../src/services/purchases';
import { getBalanceSheet, getProfitAndLoss, getTrialBalance, getVatReport, listOpenItems } from '../../src/services/reports';
import { createCreditNoteDraft, finalizeSalesInvoice, getSalesInvoice, listSalesInvoices, updateSalesInvoiceDraft } from '../../src/services/sales-invoices';
import verwacht from '../fixtures/verwacht/beginbalans.json';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { XAF_40 } from '../helpers/ledger-import';
import { balancesOf, typedInvoice } from '../helpers/opening-balance';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// Issue #36: start with a typed opening balance and typed open invoices. The outcomes are worked out by hand in
// tests/fixtures/verwacht/beginbalans.json.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const IBAN = 'NL13TEST0123456789';

const refused = async (p: Promise<unknown>): Promise<ServiceError> => {
  const e: unknown = await p.catch((x: unknown) => x);
  expect(e).toBeInstanceOf(ServiceError);
  return e as ServiceError;
};
const messages = (e: ServiceError) => (e.details as { message: string }[] | undefined)?.map((d) => d.message).join(' ') ?? e.message;
const byCode = (trial: { items: readonly { code: string; closingBalanceCents: number }[] }) => Object.fromEntries(trial.items.filter((r) => r.closingBalanceCents !== 0).map((r) => [r.code, r.closingBalanceCents]));
/** The rubrics of a return that are not empty. */
const filled = (report: { rubrics: Record<string, { baseCents: number; vatCents: number }> }) => Object.fromEntries(Object.entries(report.rubrics).filter(([, r]) => r.baseCents !== 0 || r.vatCents !== 0));

describe('start with an opening balance and open invoices', () => {
  let T: Tenant;
  let input: OpeningBalanceInput;
  let result: Awaited<ReturnType<typeof confirmOpeningBalance>>;
  let known: string;
  let invoiceId: (number: string) => string;

  beforeAll(async () => {
    T = await createTenant('Beginbalans');
    await completeSeller(T.ctx, 'Beginbalans');
    // Only a supplier until now, and written in another way.
    known = (await createContact(T.ctx, { companyName: 'klant zonnebloem bv', isCustomer: false, isSupplier: true, addressLine1: 'Zonnelaan 3', postalCode: '3512 BB', city: 'Utrecht', paymentTermDays: 14 })).id;
    input = {
      startYear: 2025,
      balances: await balancesOf(T.ctx, verwacht.openingLines),
      sales: [
        typedInvoice('F2024-0040', 121000, { vatCents: 21000 }),
        typedInvoice('F2024-0041', 82300, { vatCents: 12300, invoiceDate: '2024-12-10', dueDate: null, openCents: 70200 }),
        typedInvoice('F2024-0042', 50000, { contactName: 'Blue Lake Inc.', invoiceDate: '2024-12-20', dueDate: '2025-01-19' }),
      ],
      purchases: [
        typedInvoice('L-77', 36300, { contactName: 'Drukkerij Letter', vatCents: 6300, invoiceDate: '2024-12-18', dueDate: '2025-01-17' }),
        typedInvoice('HUUR-12', 48400, { contactName: 'Pand en Co', vatCents: 8400, invoiceDate: '2024-12-01', dueDate: null }),
      ],
    };
  });

  it('the preview shows the difference without an invoice and books nothing', async () => {
    const p = await previewOpeningBalance(T.ctx, input);
    expect(p.problems).toEqual([]);
    expect(p.check).toMatchObject({ differenceCents: 0, debtors: { balanceCents: 266200, documentsCents: 241200, restCents: verwacht.restDebtors }, creditors: { restCents: 0 } });
    expect(p.sales.map((s) => [s.key, s.number, s.contactName, s.existingContactName, s.openCents, s.dueDate])).toEqual([
      ['sales:0', 'F2024-0040', 'Klant Zonnebloem B.V.', 'klant zonnebloem bv', 121000, '2025-01-01'],
      // Without a due date: the term of the contact.
      ['sales:1', 'F2024-0041', 'Klant Zonnebloem B.V.', 'klant zonnebloem bv', 70200, '2024-12-24'],
      ['sales:2', 'F2024-0042', 'Blue Lake Inc.', null, 50000, '2025-01-19'],
    ]);
    expect(p.purchases.map((s) => [s.number, s.dueDate])).toEqual([['L-77', '2025-01-17'], ['HUUR-12', null]]);
    // 210 + 123 x 702 / 823 (104,92): only the VAT in what is still open.
    expect(p.warnings.join(' ')).toMatch(/ongeveer EUR 314,92 btw.*kasstelsel/);
    expect(p.warnings.join(' ')).toMatch(/EUR 250,00 op Debiteuren/);
    expect((await listSalesInvoices(T.ctx)).items).toEqual([]);
  });

  it('refuses until the difference is confirmed, and then books everything at once', async () => {
    for (const acceptedRest of [undefined, { debtorsCents: 24999 }, { debtorsCents: 25000, creditorsCents: 1 }]) {
      expect(messages(await refused(confirmOpeningBalance(T.ctx, { ...input, acceptedRest })))).toMatch(/zonder factuur. Bevestig dat eerst/);
    }
    expect(await asOwner('select 1 from ledger_imports where administration_id = $1', [T.administrationId])).toMatchObject({ rowCount: 0 });
    expect((await listContacts(T.ctx)).items).toHaveLength(1);

    const key = 'start-1';
    result = await confirmOpeningBalance(T.ctx, { ...input, acceptedRest: { debtorsCents: 25000 }, idempotencyKey: key });
    expect(result).toMatchObject({ startDate: '2025-01-01', salesInvoices: 3, purchaseDocuments: 2, contactsCreated: 3, contactsMatched: 1 });
    expect(await confirmOpeningBalance(T.ctx, { ...input, acceptedRest: { debtorsCents: 25000 }, idempotencyKey: key })).toEqual(result);
    expect((await getAdministration(T.ctx)).bookkeepingStartDate).toBe('2025-01-01');
    expect((await listLedgerImports(T.ctx)).items).toMatchObject([{ format: 'opening_balance', documentId: null, fiscalYear: 2024, periodStart: '2024-01-01', periodEnd: '2024-12-31', entryCount: 0 }]);

    const entries = await asOwner<{ date: string; vat_date: string; source_type: string; n: number }>(
      `select e.date::text, e.vat_date::text, e.source_type, (select count(*)::int from journal_lines l where l.entry_id = e.id and (l.vat_code_id is not null or l.vat_rubric is not null)) as n from journal_entries e where administration_id = $1`,
      [T.administrationId],
    );
    expect(entries.rows).toEqual([{ date: '2025-01-01', vat_date: '2025-01-01', source_type: 'opening_balance', n: 0 }]);
    const invoices = await listSalesInvoices(T.ctx);
    invoiceId = (number) => invoices.items.find((i) => i.number === number)!.id;
  });

  it('uses the contact that is there, which is now a customer too, and makes the others', async () => {
    expect(await getContact(T.ctx, known)).toMatchObject({ companyName: 'klant zonnebloem bv', city: 'Utrecht', isCustomer: true, isSupplier: true });
    const others = (await listContacts(T.ctx)).items.filter((c) => c.id !== known).map((c) => [c.companyName, c.isCustomer, c.isSupplier]);
    expect(others.sort()).toEqual([['Blue Lake Inc.', true, false], ['Drukkerij Letter', false, true], ['Pand en Co', false, true]]);
  });

  it('opens with the balances that were typed, and with nothing in the result or a VAT return', async () => {
    expect(byCode(await getTrialBalance(T.ctx, { from: '2025-01-01', to: '2025-01-01' }))).toEqual(verwacht.openingLines);
    const sheet = await getBalanceSheet(T.ctx, { date: '2025-01-01' });
    expect(sheet.assetsCents).toBe(sheet.liabilitiesAndEquityCents);
    expect((await getProfitAndLoss(T.ctx, { from: '2025-01-01', to: '2025-12-31' })).resultCents).toBe(0);
    expect(filled(await getVatReport(T.ctx, { from: '2025-01-01', to: '2025-03-31' }))).toEqual({});
  });

  it('keeps an invoice like an open item from an auditfile: no lines, no VAT per code, no way back', async () => {
    const inv = await getSalesInvoice(T.ctx, invoiceId('F2024-0041'));
    expect(inv).toMatchObject({ number: 'F2024-0041', invoiceDate: '2024-12-10', dueDate: '2024-12-24', subtotalCents: 70000, vatCents: 12300, totalCents: 82300, openCents: 70200, isImported: true, lines: [] });
    const snapshot = await asOwner<{ vat_snapshot: unknown; buyer_snapshot: unknown }>('select vat_snapshot, buyer_snapshot from sales_invoices where id = $1', [inv.id]);
    expect(snapshot.rows[0]).toMatchObject({ vat_snapshot: { perCode: [], credited: null }, buyer_snapshot: { companyName: 'klant zonnebloem bv', city: 'Utrecht' } });
    const doc = (await listPurchaseDocuments(T.ctx)).items.find((d) => d.invoiceNumber === 'L-77')!;
    expect(await getPurchaseDocument(T.ctx, doc.id)).toMatchObject({ documentId: null, contactName: 'Drukkerij Letter', totalCents: 36300, vatCents: 6300, openCents: 36300, isImported: true });
    expect((await refused(reversePurchaseDocument(T.ctx, { id: doc.id, date: '2025-02-01' }))).message).toMatch(/uit je vorige pakket en kan niet worden tegengeboekt/);
  });

  it('is fixed: no second start, no auditfile, nothing before the start, no reversal', async () => {
    expect(messages(await refused(confirmOpeningBalance(T.ctx, { startYear: 2026, balances: input.balances })))).toMatch(/al begonnen met een beginbalans op 1 januari 2025/);
    expect((await getOpeningBalanceSetup(T.ctx)).blocker).toMatch(/al begonnen/);
    const xaf = await uploadLedgerFile(T.ctx, { filename: 'a.xaf', bytes: XAF_40 });
    expect(xaf.blockers.join(' ')).toMatch(/al begonnen met een beginbalans op 1 januari 2025/);
    for (const date of ['2024-12-31', '2023-06-01']) {
      const draft = await createManualEntryDraft(T.ctx, { date, description: 'Te vroeg', lines: [{ ledgerAccountId: await accountId(T.administrationId, '1690'), amountCents: 100 }, { ledgerAccountId: await accountId(T.administrationId, '0500'), amountCents: -100 }] });
      expect((await refused(postManualEntry(T.ctx, { id: draft.id }))).message).toMatch(/ligt voor de beginbalans/);
      await asOwner('delete from manual_entries where id = $1', [draft.id]);
    }
    expect((await refused(reverseJournalEntry(T.ctx, { entryId: result.journalEntryId, date: '2025-02-01' }))).message).toMatch(/alleen-lezen/);
  });

  it('goes on: old invoices paid by bank, the old VAT debt paid, a new invoice', async () => {
    // The bank account comes later, on the ledger account with the opening balance.
    await createBankAccount(T.ctx, { iban: IBAN, name: 'Zakelijk', ledgerAccountId: await accountId(T.administrationId, '1000'), importStartDate: '2025-01-01' });
    const csv = ingCsv(IBAN, [
      { date: '2024-12-30', amountCents: -5000, name: 'Oud' },
      { date: '2025-01-10', amountCents: 121000, name: 'Klant Zonnebloem', description: 'F2024-0040' },
      { date: '2025-01-15', amountCents: -36300, name: 'Drukkerij Letter', description: 'L-77' },
      { date: '2025-01-31', amountCents: -123400, name: 'Belastingdienst' },
    ], 850025);
    await importBankFile(T.ctx, { filename: 'bank.csv', bytes: csv });
    const { items } = await listBankTransactions(T.ctx, {});
    // What came before the start is in the opening balance already.
    expect(items.map((t) => t.bookingDate).sort()).toEqual(['2025-01-10', '2025-01-15', '2025-01-31']);
    const on = (date: string) => items.find((t) => t.bookingDate === date)!.id;
    const l77 = (await listPurchaseDocuments(T.ctx)).items.find((d) => d.invoiceNumber === 'L-77')!;
    await bookBankTransaction(T.ctx, { id: on('2025-01-10'), booking: { type: 'match', items: [{ kind: 'sales_invoice', id: invoiceId('F2024-0040') }] } });
    await bookBankTransaction(T.ctx, { id: on('2025-01-15'), booking: { type: 'match', items: [{ kind: 'purchase_document', id: l77.id }] } });
    await bookBankTransaction(T.ctx, { id: on('2025-01-31'), booking: { type: 'vat_payment' } });
    expect(await getSalesInvoice(T.ctx, invoiceId('F2024-0040'))).toMatchObject({ paid: true, openCents: 0 });

    const customer = await dutchCustomer(T.ctx, { companyName: 'Nieuwe klant' });
    expect((await finalInvoice(T.ctx, customer.id, { invoiceDate: '2025-02-03', amountCents: 200000 })).number).toBe('2025-0001');
  });

  it('a credit note on an old invoice is checked against its total only (B77) and counts in the return of its own date', async () => {
    const line = async (code: string, cents: number) => ({ description: 'Correctie', unitPriceCents: cents, vatCodeId: await vatCodeId(T.administrationId, code), revenueAccountId: await accountId(T.administrationId, '8000') });
    const draft = await createCreditNoteDraft(T.ctx, { invoiceId: invoiceId('F2024-0041'), invoiceDate: '2025-03-05' });
    await updateSalesInvoiceDraft(T.ctx, { id: draft.id, lines: [await line('V21', 68017)] });
    expect(messages(await refused(finalizeSalesInvoice(T.ctx, { id: draft.id })))).toMatch(/meer|hoger|totaal/);
    await updateSalesInvoiceDraft(T.ctx, { id: draft.id, lines: [await line('V21', 10000)] });
    expect(await finalizeSalesInvoice(T.ctx, { id: draft.id })).toMatchObject({ creditedInvoiceNumber: 'F2024-0041', totalCents: 12100 });
    expect(await getSalesInvoice(T.ctx, invoiceId('F2024-0041'))).toMatchObject({ openCents: 58100 });
  });

  it('the first quarter is as worked out by hand', async () => {
    const q = verwacht.q1;
    expect(byCode(await getTrialBalance(T.ctx, { from: '2025-01-01', to: '2025-03-31' }))).toEqual(q.trialBalance);
    const open = await listOpenItems(T.ctx, { date: '2025-03-31' });
    const openOf = (kind: string) => Object.fromEntries(open.items.filter((i) => i.kind === kind).map((i) => [i.number, i.openCents]));
    expect(openOf('sales_invoice')).toEqual(q.openSales);
    expect(openOf('purchase_document')).toEqual(q.openPurchases);
    expect([open.receivables.unallocatedCents, open.payables.unallocatedCents]).toEqual([verwacht.restDebtors, 0]);
    expect((await getProfitAndLoss(T.ctx, { from: '2025-01-01', to: '2025-03-31' })).resultCents).toBe(q.revenue);
    const vat = await getVatReport(T.ctx, { from: '2025-01-01', to: '2025-03-31' });
    expect(filled(vat)).toEqual({ '1a': { baseCents: q.vat.base1a, vatCents: q.vat.vat1a } });
    expect(vat.totalCents).toBe(q.vat.vat1a);
    const sheet = await getBalanceSheet(T.ctx, { date: '2025-03-31' });
    expect(sheet.assetsCents).toBe(sheet.liabilitiesAndEquityCents);
  });

  it('closes the first quarter without the old VAT, and the year', async () => {
    const quarter = await getVatQuarter(T.ctx, { year: 2025, quarter: 1 });
    expect(quarter.vatReturn!.total.exactCents).toBe(39900);
    for (const q of [1, 2, 3, 4]) await closeVatQuarter(T.ctx, { year: 2025, quarter: q });
    const closing = await closeFiscalYear(T.ctx, { year: 2025 });
    expect(closing).toMatchObject({ resultCents: 190000 });
    expect(byCode(await getTrialBalance(T.ctx, { from: '2026-01-01', to: '2026-01-01' }))['0500']).toBe(-verwacht.yearEnd.equity);
  });
});
