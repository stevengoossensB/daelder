import '../helpers/storage';
import { createHash } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setExtractor } from '../../src/lib/extraction';
import {
  bookBankTransaction,
  confirmRuleProposals,
  createBankAccount,
  createBookingRule,
  deleteBookingRule,
  getBankTransaction,
  importBankFile,
  listBankAccounts,
  listBankTransactions,
  listBookingRules,
  reverseBankBooking,
  updateBankAccount,
  updateBookingRule,
} from '../../src/services/bank';
import { ServiceError } from '../../src/services/context';
import { reverseJournalEntry } from '../../src/services/journal';
import { bookPurchaseDocument, getPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { DirectReceiptError, createCreditNoteDraft, createSalesInvoiceDraft, finalizeSalesInvoice, getSalesInvoice } from '../../src/services/sales-invoices';
import { BUNQ_FIXTURE, CAMT_FIXTURE, CSV_FIXTURE, FIXTURE_IBAN, csvFixtureRows, ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// PLAN.md fase 5: import with deduplication and balance checks, a journal entry per booking type,
// partial payments, reversal, booking rules and the database rules on bank transactions.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const IBAN = 'NL13TEST0123456789';
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));

afterEach(() => setExtractor(null));

async function count(table: string, administrationId: string): Promise<number> {
  return (await asOwner<{ n: number }>(`select count(*)::int as n from ${table} where administration_id = $1`, [administrationId])).rows[0]!.n;
}

/** Lines of the current booking of a transaction as [account code, amount, rubric, component]. */
async function bookingLines(transactionId: string) {
  const r = await asOwner<{ code: string; amount_cents: number; vat_rubric: string | null; vat_component: string | null }>(
    `select a.code, l.amount_cents::int, l.vat_rubric, l.vat_component
       from bank_transactions t join journal_lines l on l.entry_id = t.journal_entry_id join ledger_accounts a on a.id = l.ledger_account_id
      where t.id = $1 order by l.line_no`,
    [transactionId],
  );
  return r.rows.map((x) => [x.code, x.amount_cents, x.vat_rubric, x.vat_component]);
}

/** Imports invented transactions and returns only the new ones, oldest first. */
async function importTxs(T: Tenant, txs: Parameters<typeof ingCsv>[1], opening?: number) {
  const before = new Set((await listBankTransactions(T.ctx, { status: 'all', limit: 100 })).items.map((t) => t.id));
  const r = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv(IBAN, txs, opening) });
  const list = await listBankTransactions(T.ctx, { bankAccountId: r.bankAccountId, status: 'all', limit: 100 });
  return { result: r, items: [...list.items].reverse().filter((t) => !before.has(t.id)) };
}

describe('import: every fixture file, deduplication and balance checks', () => {
  it('the CAMT file imports all 66 transactions and creates the bank account on 1000 Bank', async () => {
    const T = await createTenant('Bank import CAMT');
    const r = await importBankFile(T.ctx, { filename: 'ing-camt053.xml', bytes: CAMT_FIXTURE });
    expect(r).toMatchObject({ format: 'camt053', bankAccountCreated: true, parsedCount: 66, insertedCount: 66, duplicateCount: 0, skippedCount: 0, warnings: [], periodStart: '2025-01-01', periodEnd: '2025-12-31' });
    const accounts = await listBankAccounts(T.ctx);
    expect(accounts.items).toEqual([expect.objectContaining({ iban: FIXTURE_IBAN, ledgerAccountCode: '1000', transactionCount: 66, unprocessedCount: 66, lastBookingDate: '2025-12-29' })]);
    const sum = await asOwner<{ s: string }>('select sum(amount_cents)::text as s from bank_transactions where administration_id = $1', [T.administrationId]);
    expect(Number(sum.rows[0]!.s)).toBe(454129 - 158651);
    const doc = await asOwner<{ kind: string }>('select kind from documents where administration_id = $1', [T.administrationId]);
    expect(doc.rows).toEqual([{ kind: 'bank_file' }]);
  });

  it('the same file twice gives zero new transactions; the CSV of the same period after the CAMT too', async () => {
    const T = await createTenant('Bank dubbel');
    await importBankFile(T.ctx, { filename: 'ing-camt053.xml', bytes: CAMT_FIXTURE });
    const again = await importBankFile(T.ctx, { filename: 'ing-camt053.xml', bytes: CAMT_FIXTURE });
    expect(again).toMatchObject({ insertedCount: 0, duplicateCount: 66, bankAccountCreated: false, warnings: [] });
    const csv = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE });
    expect(csv).toMatchObject({ format: 'ing_csv', insertedCount: 0, duplicateCount: 66, warnings: [] });
    expect(await count('bank_transactions', T.administrationId)).toBe(66);
    expect(await count('bank_imports', T.administrationId)).toBe(3);
  });

  it('the CAMT after the CSV adds nothing either', async () => {
    const T = await createTenant('Bank CSV eerst');
    expect((await importBankFile(T.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE })).insertedCount).toBe(66);
    expect((await importBankFile(T.ctx, { filename: 'ing-camt053.xml', bytes: CAMT_FIXTURE })).insertedCount).toBe(0);
  });

  it('the CSV of bunq imports without a balance; an overlapping export in another form adds only what is new', async () => {
    const T = await createTenant('Bank bunq');
    const text = BUNQ_FIXTURE.toString('utf8');
    const bytes = (s: string) => new TextEncoder().encode(s);
    const [header, ...rows] = text.trimEnd().split('\n');
    const first = await importBankFile(T.ctx, { filename: 'bunq.csv', bytes: bytes([header, ...rows.slice(0, 4)].join('\n')) });
    expect(first).toMatchObject({ format: 'bunq_csv', bankAccountCreated: true, parsedCount: 4, insertedCount: 4, warnings: [], periodStart: '2026-01-02', periodEnd: '2026-01-20' });
    const second = await importBankFile(T.ctx, { filename: 'bunq (1).csv', bytes: bytes([header, ...rows.slice(1).reverse()].join('\n').replaceAll('","', '";"')) });
    expect(second).toMatchObject({ parsedCount: 5, insertedCount: 2, duplicateCount: 3, warnings: [] });
    expect((await importBankFile(T.ctx, { filename: 'bunq.csv', bytes: BUNQ_FIXTURE })).insertedCount).toBe(0);
    expect((await listBankAccounts(T.ctx)).items).toEqual([expect.objectContaining({ iban: IBAN, transactionCount: 6 })]);
    const kept = await asOwner<{ mime_type: string }>('select mime_type from documents where administration_id = $1', [T.administrationId]);
    expect(kept.rows.every((d) => d.mime_type === 'text/csv')).toBe(true);
  });

  it('an overlapping file adds only the new transactions, and connects without warning', async () => {
    const T = await createTenant('Bank overlap');
    const older = await importBankFile(T.ctx, { filename: 'oud.csv', bytes: csvFixtureRows((i) => i >= 30) });
    expect(older.insertedCount).toBe(36);
    const newer = await importBankFile(T.ctx, { filename: 'nieuw.csv', bytes: csvFixtureRows((i) => i < 40) });
    expect(newer).toMatchObject({ parsedCount: 40, insertedCount: 30, duplicateCount: 10, warnings: [] });
    expect(await count('bank_transactions', T.administrationId)).toBe(66);
  });

  it('a later file imported first, then the earlier one: the balances connect', async () => {
    const T = await createTenant('Bank achterstevoren');
    await importBankFile(T.ctx, { filename: 'nieuw.csv', bytes: csvFixtureRows((i) => i < 30) });
    const r = await importBankFile(T.ctx, { filename: 'oud.csv', bytes: csvFixtureRows((i) => i >= 30) });
    expect(r.warnings).toEqual([]);
  });

  it('a file with a missing transaction gives a balance warning', async () => {
    const T = await createTenant('Bank gat');
    const r = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: csvFixtureRows((i) => i !== 20) });
    expect(r.insertedCount).toBe(65);
    expect(r.warnings.map((w) => w.code)).toEqual(['running_balance_gap']);
  });

  it('a gap between two imports gives a continuity warning', async () => {
    const T = await createTenant('Bank aansluiting');
    await importBankFile(T.ctx, { filename: 'oud.csv', bytes: csvFixtureRows((i) => i >= 46) });
    const r = await importBankFile(T.ctx, { filename: 'nieuw.csv', bytes: csvFixtureRows((i) => i < 20) });
    expect(r.warnings.map((w) => w.code)).toEqual(['continuity_mismatch']);
    expect(r.warnings[0]!.message).toMatch(/ontbreken transacties/);
  });

  it('a broken file gives an error and imports nothing, not even the account', async () => {
    const T = await createTenant('Bank kapot');
    const broken = CAMT_FIXTURE.toString('utf8').replace('<NbOfNtries>66</NbOfNtries>', '<NbOfNtries>65</NbOfNtries>');
    for (const bytes of [new TextEncoder().encode(broken), CAMT_FIXTURE.subarray(0, 4000), new TextEncoder().encode('%PDF-1.4 geen bankbestand')]) {
      const e = await importBankFile(T.ctx, { filename: 'x', bytes }).catch((x: unknown) => x);
      expect(code(e)).toBe('validation');
    }
    for (const table of ['bank_transactions', 'bank_imports', 'bank_accounts', 'documents']) expect(await count(table, T.administrationId), table).toBe(0);
  });

  it('a transaction stored twice through a differently described file gives a stored balance warning', async () => {
    const T = await createTenant('Bank dubbel opgeslagen');
    const days = (middleIban: string) => ingCsv(IBAN, [
      { date: '2026-05-01', amountCents: 100, iban: 'NL02XBNK0000000001' },
      { date: '2026-05-02', amountCents: 200, iban: middleIban },
      { date: '2026-05-03', amountCents: 300, iban: 'NL02XBNK0000000003' },
    ]);
    expect((await importBankFile(T.ctx, { filename: 'a.csv', bytes: days('NL02XBNK0000000002') })).warnings).toEqual([]);
    const r = await importBankFile(T.ctx, { filename: 'b.csv', bytes: days('NL02XBNK0000000099') });
    expect(r.insertedCount).toBe(1);
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'stored_balance_mismatch' })]);
  });

  describe('a counter account that is not an IBAN', () => {
    const dates = ['2026-05-01', '2026-05-02'];
    const csv = ingCsv(IBAN, dates.map((date) => ({ date, amountCents: 5000, iban: '123456789' })));
    const camt = new TextEncoder().encode(
      `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Acct><Id><IBAN>${IBAN}</IBAN></Id></Acct>` +
        [['OPBD', '1000.00', dates[0]], ['CLBD', '1100.00', dates[1]]].map(([type, amount, date]) => `<Bal><Tp><CdOrPrtry><Cd>${type}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`).join('') +
        dates.map((date) => `<Ntry><Amt Ccy="EUR">50.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><NtryDtls><TxDtls><RltdPties><DbtrAcct><Id><Othr><Id>123456789</Id></Othr></Id></DbtrAcct></RltdPties></TxDtls></NtryDtls></Ntry>`).join('') +
        '</Stmt></BkToCstmrStmt></Document>',
    );

    it.each([['CAMT, then CSV', camt, csv], ['CSV, then CAMT', csv, camt]])('%s: no duplicates', async (name, first, second) => {
      const T = await createTenant(`Bank ${name}`);
      expect((await importBankFile(T.ctx, { filename: 'a', bytes: first })).insertedCount).toBe(2);
      expect(await importBankFile(T.ctx, { filename: 'b', bytes: second })).toMatchObject({ insertedCount: 0, duplicateCount: 2, warnings: [] });
    });

    it('two payments from different accounts in separate files: a warning, and a file of the whole day adds the second', async () => {
      const T = await createTenant('Bank twee betalers');
      const file = (...accounts: string[]) => ingCsv(IBAN, accounts.map((iban) => ({ date: '2026-05-01', amountCents: 5000, iban })));
      expect(await importBankFile(T.ctx, { filename: 'a.csv', bytes: file('123456789') })).toMatchObject({ insertedCount: 1, warnings: [] });
      const second = await importBankFile(T.ctx, { filename: 'b.csv', bytes: file('987654321') });
      expect(second).toMatchObject({ insertedCount: 0, duplicateCount: 1 });
      const warning = second.warnings.find((w) => w.code === 'duplicate_other_account');
      expect(warning?.message).toContain('987654321');
      expect(warning?.message).toContain('123456789');
      const whole = await importBankFile(T.ctx, { filename: 'dag.csv', bytes: file('987654321', '123456789') });
      expect(whole).toMatchObject({ insertedCount: 1, duplicateCount: 1 });
      expect(whole.warnings.map((w) => w.code)).not.toContain('duplicate_other_account');
      const stored = (await listBankTransactions(T.ctx, { status: 'all', limit: 10 })).items.map((t) => t.counterpartyIban).sort();
      expect(stored).toEqual(['123456789', '987654321']);
    });

    it('transactions stored by an earlier version, with another key, are still duplicates', async () => {
      const T = await createTenant('Bank oude sleutel');
      const acc = await createBankAccount(T.ctx, { iban: IBAN, name: 'Zakelijk' });
      await importBankFile(T.ctx, { filename: 'april.csv', bytes: ingCsv(IBAN, [{ date: '2026-04-30', amountCents: 100 }]) });
      // Same day and amount, with and without a counter account: each had its own key.
      const old = [{ iban: '123456789', key: 'a'.repeat(64) }, { iban: undefined, key: 'b'.repeat(64) }];
      for (const o of old) {
        await asOwner(
          `insert into bank_transactions (administration_id, bank_account_id, import_id, booking_date, value_date, amount_cents, counterparty_iban, dedupe_key, dedupe_seq)
           select $1, $2, id, '2026-05-01', '2026-05-01', 5000, $3, $4, 0 from bank_imports where bank_account_id = $2`,
          [T.administrationId, acc.id, o.iban ?? null, o.key],
        );
      }
      const file = (n: number) => ingCsv(IBAN, ['123456789', undefined, undefined].slice(0, n).map((iban) => ({ date: '2026-05-01', amountCents: 5000, iban })));
      expect(await importBankFile(T.ctx, { filename: 'a.csv', bytes: file(2) })).toMatchObject({ insertedCount: 0, duplicateCount: 2 });
      expect(await importBankFile(T.ctx, { filename: 'b.csv', bytes: file(3) })).toMatchObject({ insertedCount: 1, duplicateCount: 2 });
    });
  });

  it('transactions before the import start date of the account are skipped', async () => {
    const T = await createTenant('Bank startdatum');
    const acc = await createBankAccount(T.ctx, { iban: FIXTURE_IBAN, name: 'Zakelijk', importStartDate: '2025-07-01' });
    const r = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE, bankAccountId: acc.id });
    expect(r.skippedCount).toBeGreaterThan(0);
    expect(r.insertedCount + r.skippedCount).toBe(66);
    expect(r.periodStart).toBe('2025-07-01');
    expect(r.warnings).toEqual([]);
    const early = await asOwner<{ n: number }>(`select count(*)::int as n from bank_transactions where administration_id = $1 and booking_date < '2025-07-01'`, [T.administrationId]);
    expect(early.rows[0]!.n).toBe(0);
  });

  it('a file from before the import start date does not disturb the checks of later files', async () => {
    const T = await createTenant('Bank oud bestand');
    await createBankAccount(T.ctx, { iban: IBAN, name: 'Zakelijk', importStartDate: '2026-01-01' });
    const old = await importBankFile(T.ctx, { filename: 'oud.csv', bytes: ingCsv(IBAN, [{ date: '2025-11-10', amountCents: 5000 }, { date: '2025-11-20', amountCents: 5000 }]) });
    expect(old).toMatchObject({ insertedCount: 0, skippedCount: 2, warnings: [] });
    const january = (middleIban: string) => ingCsv(IBAN, [
      { date: '2026-01-05', amountCents: 100, iban: 'NL02XBNK0000000001' },
      { date: '2026-01-06', amountCents: 200, iban: middleIban },
      { date: '2026-01-07', amountCents: 300, iban: 'NL02XBNK0000000003' },
    ], 150000);
    expect((await importBankFile(T.ctx, { filename: 'jan.csv', bytes: january('NL02XBNK0000000002') })).warnings).toEqual([]);
    expect((await importBankFile(T.ctx, { filename: 'feb.csv', bytes: ingCsv(IBAN, [{ date: '2026-02-05', amountCents: 100 }], 150600) })).warnings).toEqual([]);
    // The check on transactions stored twice still runs.
    const twice = await importBankFile(T.ctx, { filename: 'jan2.csv', bytes: january('NL02XBNK0000000099') });
    expect(twice.warnings.map((w) => w.code)).toEqual(['stored_balance_mismatch']);
  });

  it('a file of another account is refused for a chosen bank account', async () => {
    const T = await createTenant('Bank verkeerde rekening');
    const acc = await createBankAccount(T.ctx, { iban: IBAN, name: 'Andere' });
    const e = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE, bankAccountId: acc.id }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
  });

  it('a second bank account gets its own ledger account 1010', async () => {
    const T = await createTenant('Bank twee rekeningen');
    await importBankFile(T.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE });
    const r = await importBankFile(T.ctx, { filename: 'spaar.csv', bytes: ingCsv(IBAN, [{ date: '2026-01-02', amountCents: 500 }]) });
    expect(r.bankAccountCreated).toBe(true);
    expect((await listBankAccounts(T.ctx)).items.map((a) => a.ledgerAccountCode)).toEqual(['1000', '1010']);
    const renamed = await updateBankAccount(T.ctx, { id: r.bankAccountId, name: 'Spaarrekening' });
    expect(renamed.name).toBe('Spaarrekening');
  });

  it('the same idempotency key gives the same answer', async () => {
    const T = await createTenant('Bank idempotent');
    const a = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE, idempotencyKey: 'imp-1' });
    const b = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE, idempotencyKey: 'imp-1' });
    expect(b).toEqual(a);
    expect(await count('bank_imports', T.administrationId)).toBe(1);
  });
});

describe('booking: a journal entry for every type', () => {
  let T: Tenant;
  let customer: string;
  beforeAll(async () => {
    T = await createTenant('Bank boeken');
    await completeSeller(T.ctx);
    customer = (await dutchCustomer(T.ctx, { companyName: 'Klant Alfa B.V.' })).id;
  });

  it('a received payment of a sales invoice: D Bank; C Debtors, and the invoice is paid', async () => {
    const inv = await finalInvoice(T.ctx, customer);
    const { items } = await importTxs(T, [{ date: '2026-06-20', amountCents: 12100, name: 'Klant Alfa B.V.', iban: 'NL02XBNK0000000001', description: `Factuur ${inv.number}` }]);
    const view = await getBankTransaction(T.ctx, items[0]!.id);
    expect(view.suggestions[0]).toMatchObject({ items: [{ id: inv.id, number: inv.number }], reasons: ['number', 'amount', 'name', 'date'] });
    const booked = await bookBankTransaction(T.ctx, { id: view.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] } });
    expect(booked.status).toBe('processed');
    expect(await bookingLines(view.id)).toEqual([['1000', 12100, null, null], ['1100', -12100, null, null]]);
    expect(await getSalesInvoice(T.ctx, inv.id)).toMatchObject({ openCents: 0, paid: true });
    // The IBAN is now known for the contact: the next payment gets the reason "iban".
    const inv2 = await finalInvoice(T.ctx, customer, { amountCents: 5000 });
    const next = await importTxs(T, [{ date: '2026-06-22', amountCents: 6050, iban: 'NL02XBNK0000000001', name: 'Onbekend' }]);
    const v2 = await getBankTransaction(T.ctx, next.items[0]!.id);
    expect(v2.suggestions[0]).toMatchObject({ items: [{ id: inv2.id }], reasons: ['amount', 'iban', 'date'] });
  });

  it('a partial payment leaves the rest open; after the full payment the invoice is paid', async () => {
    const inv = await finalInvoice(T.ctx, customer);
    const { items } = await importTxs(T, [
      { date: '2026-07-01', amountCents: 5000, name: 'Klant Alfa B.V.' },
      { date: '2026-07-15', amountCents: 7100, name: 'Klant Alfa B.V.' },
    ]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] } });
    expect(await getSalesInvoice(T.ctx, inv.id)).toMatchObject({ openCents: 7100, paid: false });
    const second = await getBankTransaction(T.ctx, items[1]!.id);
    expect(second.suggestions[0]!.items[0]).toMatchObject({ id: inv.id, openCents: 7100 });
    await bookBankTransaction(T.ctx, { id: items[1]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] } });
    expect(await getSalesInvoice(T.ctx, inv.id)).toMatchObject({ openCents: 0, paid: true });
  });

  it('reversing sets the transaction back to unprocessed and the invoice open again', async () => {
    const inv = await finalInvoice(T.ctx, customer);
    const { items } = await importTxs(T, [{ date: '2026-08-01', amountCents: 12100, name: 'Klant Alfa B.V.' }]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] } });
    const reversed = await reverseBankBooking(T.ctx, { id: items[0]!.id });
    expect(reversed).toMatchObject({ status: 'unprocessed', journalEntryId: null, booking: null, reversedBookings: 1 });
    expect(await getSalesInvoice(T.ctx, inv.id)).toMatchObject({ openCents: 12100, paid: false });
    // It can be booked again, differently.
    const again = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'private' } });
    expect(again.status).toBe('processed');
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', 12100, null, null], ['0510', -12100, null, null]]);
  });

  it('two invoices in one payment, and an underpayment written off as payment difference (B27)', async () => {
    const a = await finalInvoice(T.ctx, customer, { amountCents: 10000 });
    const b = await finalInvoice(T.ctx, customer, { amountCents: 5000 });
    const { items } = await importTxs(T, [{ date: '2026-08-10', amountCents: 18100, name: 'Klant Alfa B.V.', description: `${a.number} ${b.number}` }]);
    const view = await getBankTransaction(T.ctx, items[0]!.id);
    // 121,00 + 60,50 is not 181,00, so no combined suggestion: both invoices are suggested on their number.
    expect(view.suggestions.slice(0, 2).map((x) => [x.items[0]!.id, x.reasons.includes('number')])).toEqual(expect.arrayContaining([[a.id, true], [b.id, true]]));
    const booked = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: a.id }, { kind: 'sales_invoice', id: b.id }], difference: 'payment_difference', differenceCents: -50 } });
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', 18100, null, null], ['1100', -12100, null, null], ['1100', -6050, null, null], ['4910', 50, null, null]]);
    expect(booked.warnings.map((w) => w.code)).toEqual(['sales_underpaid']);
    expect((await getSalesInvoice(T.ctx, a.id)).paid).toBe(true);
    expect((await getSalesInvoice(T.ctx, b.id)).paid).toBe(true);
  });

  it('an overpayment without write-off is refused; with write-off the surplus goes to 4910', async () => {
    const inv = await finalInvoice(T.ctx, customer, { amountCents: 1000 });
    const { items } = await importTxs(T, [{ date: '2026-08-11', amountCents: 1300 }]);
    const e = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] } }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    // A write-off needs the difference as an explicit amount, and it must be right.
    for (const differenceCents of [undefined, 900]) {
      const w = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }], difference: 'payment_difference', differenceCents } }).catch((x: unknown) => x);
      expect(code(w)).toBe('validation');
    }
    const booked = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }], difference: 'payment_difference', differenceCents: 90 } });
    expect(booked.warnings.map((w) => w.code)).toEqual(['sales_overpaid']);
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', 1300, null, null], ['1100', -1210, null, null], ['4910', -90, null, null]]);
  });

  it('paying a booked purchase document: D Creditors; C Bank, and the document is paid', async () => {
    extractorAnswers(answer());
    const up = await uploadPurchaseDocument(T.ctx, { filename: 'f.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(T.ctx, { id: up.id, newSupplier: { companyName: 'Cloudhost Noord B.V.' } });
    const doc = await bookPurchaseDocument(T.ctx, { id: up.id });
    const { items } = await importTxs(T, [{ date: '2026-03-20', amountCents: -doc.totalCents!, name: 'Cloudhost Noord', description: doc.invoiceNumber ?? '' }]);
    const view = await getBankTransaction(T.ctx, items[0]!.id);
    expect(view.suggestions[0]!.items[0]).toMatchObject({ kind: 'purchase_document', id: doc.id, openCents: -doc.totalCents! });
    await bookBankTransaction(T.ctx, { id: view.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }] } });
    expect(await bookingLines(view.id)).toEqual([['1000', -doc.totalCents!, null, null], ['1600', doc.totalCents!, null, null]]);
    expect(await getPurchaseDocument(T.ctx, doc.id)).toMatchObject({ openCents: 0, paid: true });
  });

  it('direct with I21: D Expense; D VAT receivable (5b); C Bank, with a warning that there is no document', async () => {
    const { items } = await importTxs(T, [{ date: '2026-09-01', amountCents: -12100, name: 'Webwinkel' }]);
    const booked = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '4200'), vatCodeId: await vatCodeId(T.administrationId, 'I21') } });
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', -12100, null, null], ['4200', 10000, null, null], ['1400', 2100, '5b', 'vat']]);
    expect(booked.warnings.map((w) => w.code)).toEqual(['vat_without_document']);
  });

  it('direct with IGEEN: the gross amount on bank costs, no warning', async () => {
    const { items } = await importTxs(T, [{ date: '2026-09-02', amountCents: -1195, name: 'Kosten zakelijk betalingsverkeer' }]);
    const booked = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '4520'), vatCodeId: await vatCodeId(T.administrationId, 'IGEEN') } });
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', -1195, null, null], ['4520', 1195, null, null]]);
    expect(booked.warnings).toEqual([]);
  });

  it.each([
    ['private withdrawal', -5000, { type: 'private' } as const, [['1000', -5000], ['0520', 5000]]],
    ['private deposit', 5000, { type: 'private' } as const, [['1000', 5000], ['0510', -5000]]],
    ['transfer between own accounts', -25000, { type: 'transfer' } as const, [['1000', -25000], ['1090', 25000]]],
    ['VAT payment', -31200, { type: 'vat_payment' } as const, [['1000', -31200], ['1550', 31200]]],
  ])('%s', async (_n, amount, booking, expected) => {
    const { items } = await importTxs(T, [{ date: '2026-09-10', amountCents: amount, name: `Tegenpartij ${amount}` }]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking });
    expect((await bookingLines(items[0]!.id)).map(([c, a]) => [c, a])).toEqual(expected);
  });

  it('a transaction whose amount nets an invoice and a credit note with its own open item', async () => {
    const big = await finalInvoice(T.ctx, customer, { amountCents: 10000 });
    const small = await finalInvoice(T.ctx, customer, { amountCents: 2000 });
    // Pay the small invoice first, so a credit note on it becomes an open item of its own (negative).
    const pay = await importTxs(T, [{ date: '2026-10-02', amountCents: 2420, name: 'Klant Alfa B.V.' }]);
    await bookBankTransaction(T.ctx, { id: pay.items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: small.id }] } });
    const credit = await finalizeSalesInvoice(T.ctx, { id: (await createCreditNoteDraft(T.ctx, { invoiceId: small.id })).id });
    expect((await getSalesInvoice(T.ctx, credit.id)).openCents).toBe(-2420);
    const { items } = await importTxs(T, [{ date: '2026-10-03', amountCents: 12100 - 2420, name: 'Klant Alfa B.V.' }]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: big.id }, { kind: 'sales_invoice', id: credit.id }] } });
    const lines = await asOwner<{ amount: number; ref: string | null }>(
      `select l.amount_cents::int as amount, l.sales_invoice_id as ref from bank_transactions t join journal_lines l on l.entry_id = t.journal_entry_id where t.id = $1 order by l.line_no`,
      [items[0]!.id],
    );
    expect(lines.rows).toEqual([{ amount: 9680, ref: null }, { amount: -12100, ref: big.id }, { amount: 2420, ref: credit.id }]);
    expect((await getSalesInvoice(T.ctx, big.id)).openCents).toBe(0);
    expect((await getSalesInvoice(T.ctx, credit.id)).openCents).toBe(0);
  });

  it('direct with IEUD (EU service, reverse charge): 4b base and VAT, 5b deduction', async () => {
    const { items } = await importTxs(T, [{ date: '2026-09-03', amountCents: -10000, name: 'EU Software GmbH' }]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '4210'), vatCodeId: await vatCodeId(T.administrationId, 'IEUD') } });
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', -10000, null, null], ['4210', 10000, '4b', 'base'], ['1400', 2100, '5b', 'vat'], ['1500', -2100, '4b', 'vat']]);
  });

  it('a sales VAT code on an expense account and a purchase code on a revenue account are refused', async () => {
    const { items } = await importTxs(T, [{ date: '2026-09-04', amountCents: -1210, name: 'Combinatie' }]);
    for (const [account, vat] of [['4200', 'V21'], ['8000', 'I21']] as const) {
      const e = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, account), vatCodeId: await vatCodeId(T.administrationId, vat) } }).catch((x: unknown) => x);
      expect(code(e), `${account} ${vat}`).toBe('validation');
    }
    const r = await createBookingRule(T.ctx, { name: 'Fout', matchField: 'description', matchValue: 'x', ledgerAccountId: await accountId(T.administrationId, '8000'), vatCodeId: await vatCodeId(T.administrationId, 'I21') }).catch((x: unknown) => x);
    expect(code(r)).toBe('validation');
  });

  it('the IBAN of the latest confirmed match wins, so a wrong link is corrected', async () => {
    const other = (await dutchCustomer(T.ctx, { companyName: 'Klant Beta' })).id;
    const a = await finalInvoice(T.ctx, customer, { amountCents: 300 });
    const b = await finalInvoice(T.ctx, other, { amountCents: 400 });
    const { items } = await importTxs(T, [
      { date: '2026-11-01', amountCents: 363, iban: 'NL02XBNK0000000777', name: 'Betaaldienst' },
      { date: '2026-11-02', amountCents: 484, iban: 'NL02XBNK0000000777', name: 'Betaaldienst' },
    ]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: a.id }] } });
    const linked = async () => (await asOwner<{ contact_id: string }>(`select contact_id from contact_ibans where administration_id = $1 and iban = 'NL02XBNK0000000777'`, [T.administrationId])).rows[0]!.contact_id;
    expect(await linked()).toBe(customer);
    await bookBankTransaction(T.ctx, { id: items[1]!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: b.id }] } });
    expect(await linked()).toBe(other);
  });

  it('refuses booking twice, booking on debtors or a bank ledger account, and the generic reversal', async () => {
    const { items } = await importTxs(T, [{ date: '2026-09-20', amountCents: -700, name: 'Dubbel' }]);
    const id = items[0]!.id;
    for (const ledger of ['1100', '1600', '1400', '1000']) {
      const e = await bookBankTransaction(T.ctx, { id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, ledger) } }).catch((x: unknown) => x);
      expect(code(e), ledger).toBe('validation');
    }
    const booked = await bookBankTransaction(T.ctx, { id, booking: { type: 'private' } });
    const e = await bookBankTransaction(T.ctx, { id, booking: { type: 'private' } }).catch((x: unknown) => x);
    expect(code(e)).toBe('conflict');
    const g = await reverseJournalEntry(T.ctx, { entryId: booked.journalEntryId!, date: '2026-09-20' }).catch((x: unknown) => x);
    expect(code(g)).toBe('validation');
  });

  it('a booking in a closed period is refused by the database', async () => {
    const C = await createTenant('Bank afgesloten');
    const { items } = await importTxs(C, [{ date: '2026-01-15', amountCents: -1000, name: 'Iets' }]);
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2026-01-01', '2026-03-31')`, [C.administrationId]);
    const e = await bookBankTransaction(C.ctx, { id: items[0]!.id, booking: { type: 'private' } }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ServiceError);
    expect((e as ServiceError).message).toMatch(/afgesloten/);
    expect((await getBankTransaction(C.ctx, items[0]!.id)).status).toBe('unprocessed');
  });

  it('the same idempotency key books once', async () => {
    const { items } = await importTxs(T, [{ date: '2026-09-25', amountCents: -800, name: 'Eenmalig' }]);
    const id = items[0]!.id;
    const a = await bookBankTransaction(T.ctx, { id, booking: { type: 'private' }, idempotencyKey: 'book-1' });
    const b = await bookBankTransaction(T.ctx, { id, booking: { type: 'private' }, idempotencyKey: 'book-1' });
    expect(b.journalEntryId).toBe(a.journalEntryId);
  });
});

describe('payment and currency differences (B24, B27) and reversal date (B28)', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Bank verschillen');
  });

  async function bookedPurchase(a = answer(), fxRateE6?: number) {
    extractorAnswers(a);
    const up = await uploadPurchaseDocument(T.ctx, { filename: 'f.pdf', bytes: pdfBytes() });
    const updated = await updatePurchaseDocumentDraft(T.ctx, { id: up.id, newSupplier: { companyName: a.supplier.name ?? 'Leverancier', countryCode: a.supplier.country_code ?? 'NL' }, ...(fxRateE6 ? { fxRateE6 } : {}) });
    if (fxRateE6) {
      await updatePurchaseDocumentDraft(T.ctx, {
        id: up.id,
        lines: updated.lines.map((l) => ({ description: l.description, ledgerAccountId: l.ledgerAccountId, vatCodeId: l.vatCodeId, foreignAmountCents: l.foreignAmountCents!, vatCents: l.vatCents })),
      });
    }
    return bookPurchaseDocument(T.ctx, { id: up.id });
  }

  it('a purchase in USD paid for more euros: the difference goes to 4920 Koersverschillen, without warning', async () => {
    const doc = await bookedPurchase(answer({ supplier: { name: 'Example Inc.', vat_id: null, kvk_number: null, country_code: 'US', iban: null }, currency: 'USD', total_amount: '108.50', vat_lines: [], vat_treatment: 'none' }), 1_085_000);
    expect(doc.totalCents).toBe(10000);
    const { items } = await importTxs(T, [{ date: '2026-03-25', amountCents: -10250, name: 'Example Inc.' }]);
    const booked = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }], difference: 'fx_difference', differenceCents: -250 } });
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', -10250, null, null], ['1600', 10000, null, null], ['4920', 250, null, null]]);
    expect(booked.warnings).toEqual([]);
    expect((await getPurchaseDocument(T.ctx, doc.id)).paid).toBe(true);
  });

  it('a currency difference on a euro document is refused', async () => {
    const doc = await bookedPurchase();
    const { items } = await importTxs(T, [{ date: '2026-03-26', amountCents: -(doc.totalCents! - 10), name: 'Leverancier' }]);
    const e = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }], difference: 'fx_difference', differenceCents: 10 } }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
  });

  it('a purchase paid less and written off: 4910 and the warning about input VAT (O11)', async () => {
    const doc = await bookedPurchase();
    const { items } = await importTxs(T, [{ date: '2026-03-27', amountCents: -(doc.totalCents! - 100), name: 'Leverancier' }]);
    const booked = await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }], difference: 'payment_difference', differenceCents: 100 } });
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', -(doc.totalCents! - 100), null, null], ['1600', doc.totalCents!, null, null], ['4910', -100, null, null]]);
    expect(booked.warnings.map((w) => w.code)).toEqual(['purchase_underpaid']);
  });

  it('a reversal is always dated on the original booking; another date is refused', async () => {
    const { items } = await importTxs(T, [{ date: '2026-04-10', amountCents: -300, name: 'Privé' }]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'private' } });
    const e = await reverseBankBooking(T.ctx, { id: items[0]!.id, date: '2026-05-01' }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    expect((e as ServiceError).message).toMatch(/datum van de transactie/);
    await reverseBankBooking(T.ctx, { id: items[0]!.id, date: '2026-04-10' });
    const dates = await asOwner<{ date: string }>(`select date::text from journal_entries where bank_transaction_id = $1 order by entry_no`, [items[0]!.id]);
    expect(dates.rows.map((r) => r.date)).toEqual(['2026-04-10', '2026-04-10']);
  });

  it('a reversal in a closed period is refused, so the transaction stays booked', async () => {
    const C = await createTenant('Bank tegenboeken slot');
    const { items } = await importTxs(C, [{ date: '2026-01-20', amountCents: -300, name: 'Privé' }]);
    await bookBankTransaction(C.ctx, { id: items[0]!.id, booking: { type: 'private' } });
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2026-01-01', '2026-03-31')`, [C.administrationId]);
    const e = await reverseBankBooking(C.ctx, { id: items[0]!.id }).catch((x: unknown) => x);
    expect((e as ServiceError).message).toMatch(/afgesloten/);
    expect((await getBankTransaction(C.ctx, items[0]!.id)).status).toBe('processed');
  });

  it('two payments of the same invoice at the same time never take more than is open', async () => {
    await completeSeller(T.ctx);
    const inv = await finalInvoice(T.ctx, (await dutchCustomer(T.ctx)).id);
    const { items } = await importTxs(T, [
      { date: '2026-06-20', amountCents: 12100, name: 'Klant' },
      { date: '2026-06-21', amountCents: 12100, name: 'Klant' },
    ]);
    const results = await Promise.allSettled(items.map((t) => bookBankTransaction(T.ctx, { id: t.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] } })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(code((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toBe('validation');
    expect(await getSalesInvoice(T.ctx, inv.id)).toMatchObject({ openCents: 0, paid: true });
  });
});

describe('bank account settings', () => {
  it('an archived account imports nothing and is not listed; a used ledger account cannot become a bank account', async () => {
    const T = await createTenant('Bank archief');
    const r = await importBankFile(T.ctx, { filename: 'a.csv', bytes: ingCsv(IBAN, [{ date: '2026-01-02', amountCents: 500 }]) });
    const archived = await updateBankAccount(T.ctx, { id: r.bankAccountId, archived: true });
    expect(archived.id).toBe(r.bankAccountId);
    expect((await listBankAccounts(T.ctx)).items).toEqual([]);
    const e = await importBankFile(T.ctx, { filename: 'b.csv', bytes: ingCsv(IBAN, [{ date: '2026-01-03', amountCents: 600 }]) }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    expect((await listBankAccounts(T.ctx, { includeArchived: true })).items).toEqual([expect.objectContaining({ id: r.bankAccountId, archived: true, ledgerAccountCode: '1000' })]);
    const back = await updateBankAccount(T.ctx, { id: r.bankAccountId, archived: false });
    expect(back).toMatchObject({ archived: false, ledgerAccountCode: '1000' });
    expect((await listBankAccounts(T.ctx)).items.map((a) => a.id)).toEqual([r.bankAccountId]);
    expect((await updateBankAccount(T.ctx, { id: r.bankAccountId })).id).toBe(r.bankAccountId);
    // 1190 has a line after this booking; it cannot become the ledger account of a bank account.
    const { items } = await importTxs(T, [{ date: '2026-01-04', amountCents: -100 }]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '1190') } });
    const used = await createBankAccount(T.ctx, { iban: 'NL20TEST0000000002', name: 'X', ledgerAccountId: await accountId(T.administrationId, '1190') }).catch((x: unknown) => x);
    expect(code(used)).toBe('validation');
  });

  it('1000 Bank with imported history may become a bank account; with other bookings it is skipped for a new account', async () => {
    const H = await createTenant('Bank historie');
    const bank = await accountId(H.administrationId, '1000');
    const equity = await accountId(H.administrationId, '0500');
    // Imported history on 1000 (year close, opening balance, ledger import: fase 6) does not count as use.
    const history = await asOwner<{ id: string }>(
      `with e as (insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 2, '2026-01-01', '2026-01-01', 'Historie', 'year_close', 'system') returning id)
       insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) select $1, e.id, x.n, x.a, x.v from e, (values (1, $2::uuid, 500), (2, $3::uuid, -500)) as x(n, a, v) returning entry_id as id`,
      [H.administrationId, bank, equity],
    );
    expect(history.rows).toHaveLength(2);
    const r = await importBankFile(H.ctx, { filename: 'a.csv', bytes: ingCsv(IBAN, [{ date: '2026-02-01', amountCents: 100 }]) });
    expect((await listBankAccounts(H.ctx)).items.find((a) => a.id === r.bankAccountId)?.ledgerAccountCode).toBe('1000');

    // Another administration where 1000 already has a regular (manual) booking: the import takes 1010.
    const M = await createTenant('Bank 1000 gebruikt');
    await asOwner(
      `with e as (insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 1, '2026-01-01', '2026-01-01', 'Memoriaal', 'manual', 'system') returning id)
       insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) select $1, e.id, x.n, x.a, x.v from e, (values (1, $2::uuid, 500), (2, $3::uuid, -500)) as x(n, a, v)`,
      [M.administrationId, await accountId(M.administrationId, '1000'), await accountId(M.administrationId, '0500')],
    );
    const m = await importBankFile(M.ctx, { filename: 'a.csv', bytes: ingCsv(IBAN, [{ date: '2026-02-01', amountCents: 100 }]) });
    expect((await listBankAccounts(M.ctx)).items.find((a) => a.id === m.bankAccountId)?.ledgerAccountCode).toBe('1010');
  });
});

describe('booking rules and the bulk confirmation', () => {
  it('a rule proposes, the bulk action books the proposals and nothing else', async () => {
    const T = await createTenant('Bank regels');
    const hosting = await accountId(T.administrationId, '4220');
    const i21 = await vatCodeId(T.administrationId, 'I21');
    const rule = await createBookingRule(T.ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'cloudhost', direction: 'out', ledgerAccountId: hosting, vatCodeId: i21 });
    await createBookingRule(T.ctx, { name: 'Privé', priority: 10, matchField: 'description', matchValue: 'zakgeld', action: 'private' });
    const { items } = await importTxs(T, [
      { date: '2026-04-01', amountCents: -1210, name: 'Cloudhost Noord B.V.' },
      { date: '2026-04-02', amountCents: -2420, name: 'CLOUDHOST NOORD' },
      { date: '2026-04-03', amountCents: -5000, name: 'Cloudhost Noord', description: 'zakgeld' },
      { date: '2026-04-04', amountCents: 1210, name: 'Cloudhost Noord B.V.' },
      { date: '2026-04-05', amountCents: -999, name: 'Iemand anders' },
    ]);
    expect(items.map((t) => t.ruleProposal?.ruleName ?? null)).toEqual(['Hosting', 'Hosting', 'Privé', null, null]);
    expect((await getBankTransaction(T.ctx, items[0]!.id)).ruleProposal).toMatchObject({ ruleId: rule.id, ledgerAccountId: hosting, vatCodeId: i21 });
    // Nothing is booked by the rule itself.
    expect(await count('journal_entries', T.administrationId)).toBe(0);
    const r = await confirmRuleProposals(T.ctx, { idempotencyKey: 'bulk-1' });
    expect(r.booked.map((b) => b.id)).toEqual(items.slice(0, 3).map((t) => t.id));
    // The warnings of every booking come back: VAT deducted without a document.
    expect(r.booked.map((b) => b.warnings.map((w) => w.code))).toEqual([['vat_without_document'], ['vat_without_document'], []]);
    expect(r.failed).toEqual([]);
    // The same key again gives the same answer.
    expect(await confirmRuleProposals(T.ctx, { idempotencyKey: 'bulk-1' })).toEqual(r);
    expect(await bookingLines(items[0]!.id)).toEqual([['1000', -1210, null, null], ['4220', 1000, null, null], ['1400', 210, '5b', 'vat']]);
    expect(await bookingLines(items[2]!.id)).toEqual([['1000', -5000, null, null], ['0520', 5000, null, null]]);
    expect((await listBankTransactions(T.ctx, { status: 'unprocessed' })).items.map((t) => t.id)).toEqual([items[3]!.id, items[4]!.id]);
    expect((await confirmRuleProposals(T.ctx)).booked).toEqual([]);
  });

  it('a bulk run that was cut off and repeated with the same key also reports what it booked before', async () => {
    const T = await createTenant('Bank regels herhaald');
    await createBookingRule(T.ctx, { name: 'Privé', matchField: 'counterparty_name', matchValue: 'privé', action: 'private' });
    const { items } = await importTxs(T, [
      { date: '2026-04-01', amountCents: -100, name: 'Privé' },
      { date: '2026-04-02', amountCents: -200, name: 'Privé' },
    ]);
    // The first run booked the first transaction and then stopped (as the bulk action derives its keys).
    const prefix = `confirm:${createHash('sha256').update('bulk-x').digest('hex')}:`;
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'private' }, idempotencyKey: `${prefix}${items[0]!.id}` });
    const r = await confirmRuleProposals(T.ctx, { idempotencyKey: 'bulk-x' });
    expect(r.booked.map((b) => b.id).sort()).toEqual(items.map((t) => t.id).sort());
    expect(await confirmRuleProposals(T.ctx, { idempotencyKey: 'bulk-x' })).toEqual(r);
  });

  it('a document whose payment a rule already booked needs confirmation; after reversing the payment it books once (B71)', async () => {
    const T = await createTenant('Bank regel eerst');
    const hosting = await accountId(T.administrationId, '4220');
    await createBookingRule(T.ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'voorbeeld hosting', direction: 'out', ledgerAccountId: hosting, vatCodeId: await vatCodeId(T.administrationId, 'I21') });
    const { items } = await importTxs(T, [{ date: '2026-03-10', amountCents: -12100, name: 'Voorbeeld Hosting B.V.' }]);
    const paymentId = items[0]!.id;
    expect((await confirmRuleProposals(T.ctx)).booked).toHaveLength(1);
    const inputVat = async () => (await asOwner<{ n: number }>(`select coalesce(sum(amount_cents), 0)::int as n from journal_lines where administration_id = $1 and vat_rubric = '5b'`, [T.administrationId])).rows[0]!.n;
    const direct = (d: { warnings: { code: string; bankTransactionId?: string }[] }) => d.warnings.filter((w) => w.code === 'payment_booked_directly').map((w) => w.bankTransactionId);

    // The warning is there before the supplier exists as a contact.
    extractorAnswers(answer());
    const up = await uploadPurchaseDocument(T.ctx, { filename: 'f.pdf', bytes: pdfBytes() });
    expect(up.contactId).toBeNull();
    expect(direct(up)).toEqual([paymentId]);
    await updatePurchaseDocumentDraft(T.ctx, { id: up.id, newSupplier: { companyName: 'Voorbeeld Hosting B.V.' } });
    expect(code(await bookPurchaseDocument(T.ctx, { id: up.id }).catch((x: unknown) => x))).toBe('conflict');
    expect(await inputVat()).toBe(2100);

    // As the warning says: reverse the payment, book the document, match the payment.
    await reverseBankBooking(T.ctx, { id: paymentId });
    expect(direct(await getPurchaseDocument(T.ctx, up.id))).toEqual([]);
    const doc = await bookPurchaseDocument(T.ctx, { id: up.id });
    await bookBankTransaction(T.ctx, { id: paymentId, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }] } });
    expect(await inputVat()).toBe(2100);
    const paid = await getPurchaseDocument(T.ctx, doc.id);
    expect([paid.paid, direct(paid)]).toEqual([true, []]);

    // A confirmed booking goes through, is in the audit log, and keeps the warning while the document is open.
    const next = await importTxs(T, [{ date: '2026-06-10', amountCents: -12100, name: 'Voorbeeld Hosting B.V.' }]);
    await confirmRuleProposals(T.ctx);
    extractorAnswers(answer({ invoice_number: 'VH-2026-0099', invoice_date: '2026-06-02', due_date: null }));
    const second = await uploadPurchaseDocument(T.ctx, { filename: 'g.pdf', bytes: pdfBytes() });
    const booked = await bookPurchaseDocument(T.ctx, { id: second.id, confirmDuplicate: true });
    expect(direct(booked)).toEqual([next.items[0]!.id]);
    const log = await asOwner<{ summary: { confirmedPaymentBookedDirectly?: string } }>(`select summary from audit_log where action = 'purchase_document.book' and entity_id = $1`, [second.id]);
    expect(log.rows.map((r) => r.summary.confirmedPaymentBookedDirectly)).toEqual([next.items[0]!.id]);
  });

  it('a payment booked as private does not stop the document', async () => {
    const T = await createTenant('Bank privé eerst');
    const { items } = await importTxs(T, [{ date: '2026-03-10', amountCents: -12100, name: 'Voorbeeld Hosting B.V.' }]);
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'private' } });
    extractorAnswers(answer());
    const up = await uploadPurchaseDocument(T.ctx, { filename: 'f.pdf', bytes: pdfBytes() });
    expect(up.warnings.map((w) => w.code)).not.toContain('payment_booked_directly');
  });

  it('the bulk action reports what cannot be booked and leaves it unprocessed', async () => {
    const T = await createTenant('Bank regels slot');
    await createBookingRule(T.ctx, { name: 'Alles privé', matchField: 'counterparty_name', matchValue: 'privé', action: 'private' });
    const { items } = await importTxs(T, [
      { date: '2026-01-10', amountCents: -100, name: 'Privé' },
      { date: '2026-05-10', amountCents: -200, name: 'Privé' },
    ]);
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2026-01-01', '2026-03-31')`, [T.administrationId]);
    const r = await confirmRuleProposals(T.ctx);
    expect(r.booked.map((b) => b.id)).toEqual([items[1]!.id]);
    expect(r.failed).toEqual([{ id: items[0]!.id, message: expect.stringMatching(/afgesloten/) }]);
  });

  it('the bulk action leaves a payment of an open invoice or purchase document to the user', async () => {
    const T = await createTenant('Bank regels open stuk');
    await completeSeller(T.ctx, T.ctx.requestId);
    extractorAnswers(answer());
    const up = await uploadPurchaseDocument(T.ctx, { filename: 'f.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(T.ctx, { id: up.id, newSupplier: { companyName: 'Cloudhost Noord B.V.' } });
    const doc = await bookPurchaseDocument(T.ctx, { id: up.id });
    const inv = await finalInvoice(T.ctx, (await dutchCustomer(T.ctx)).id, { amountCents: 20000 });
    const code = async (c: string) => vatCodeId(T.administrationId, c);
    await createBookingRule(T.ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'cloudhost', direction: 'out', ledgerAccountId: await accountId(T.administrationId, '4220'), vatCodeId: await code('I21') });
    await createBookingRule(T.ctx, { name: 'Omzet', matchField: 'counterparty_name', matchValue: 'klant', direction: 'in', ledgerAccountId: await accountId(T.administrationId, '8000'), vatCodeId: await code('V21') });
    const { items } = await importTxs(T, [
      { date: '2026-06-20', amountCents: -doc.totalCents!, name: 'Cloudhost Noord B.V.', description: `Factuur ${doc.invoiceNumber}` },
      { date: '2026-06-21', amountCents: 24200, name: 'Klant BV', description: `Factuur ${inv.number}` },
    ]);
    const entries = await count('journal_entries', T.administrationId);
    const r = await confirmRuleProposals(T.ctx, { idempotencyKey: 'bulk-open' });
    expect(r.booked).toEqual([]);
    expect(r.failed.map((f) => f.id)).toEqual(items.map((t) => t.id));
    expect(r.failed[0]!.message).toContain(doc.invoiceNumber!);
    expect(r.failed[1]!.message).toContain(inv.number!);
    expect(await count('journal_entries', T.administrationId)).toBe(entries);
    // Once the document is paid, the rule books the next payment to the same supplier.
    await bookBankTransaction(T.ctx, { id: items[0]!.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }] } });
    const next = await importTxs(T, [{ date: '2026-07-20', amountCents: -doc.totalCents!, name: 'Cloudhost Noord B.V.' }]);
    expect((await confirmRuleProposals(T.ctx)).booked.map((b) => b.id)).toEqual([next.items[0]!.id]);
  });

  it('rules: validation, update, order and delete', async () => {
    const T = await createTenant('Bank regels beheer');
    const e = await createBookingRule(T.ctx, { name: 'Zonder rekening', matchField: 'description', matchValue: 'x' }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    const onDebtors = await createBookingRule(T.ctx, { name: 'Debiteuren', matchField: 'description', matchValue: 'x', ledgerAccountId: await accountId(T.administrationId, '1100') }).catch((x: unknown) => x);
    expect(code(onDebtors)).toBe('validation');
    const a = await createBookingRule(T.ctx, { name: 'B-regel', priority: 50, matchField: 'description', matchValue: 'abc', ledgerAccountId: await accountId(T.administrationId, '4900') });
    const b = await createBookingRule(T.ctx, { name: 'A-regel', priority: 50, matchField: 'description', matchValue: 'abc', ledgerAccountId: await accountId(T.administrationId, '4200') });
    expect((await listBookingRules(T.ctx)).items.map((r) => r.id)).toEqual([b.id, a.id]);
    const updated = await updateBookingRule(T.ctx, { id: a.id, priority: 1, isActive: false });
    expect(updated).toMatchObject({ priority: 1, isActive: false });
    const toPrivate = await updateBookingRule(T.ctx, { id: a.id, action: 'private' });
    expect(toPrivate).toMatchObject({ action: 'private', ledgerAccountId: null });
    await deleteBookingRule(T.ctx, { id: a.id });
    expect((await listBookingRules(T.ctx)).items.map((r) => r.id)).toEqual([b.id]);
  });
});

describe('database rules on bank transactions (as the app role)', () => {
  let T: Tenant;
  let booked: string;
  let open: string;
  beforeAll(async () => {
    T = await createTenant('Bank database');
    const { items } = await importTxs(T, [
      { date: '2026-02-01', amountCents: -1000, name: 'Een' },
      { date: '2026-02-02', amountCents: -2000, name: 'Twee' },
    ]);
    booked = items[0]!.id;
    open = items[1]!.id;
    await bookBankTransaction(T.ctx, { id: booked, booking: { type: 'private' } });
  });
  const app = (fn: Parameters<typeof inAppTransaction>[1]) => inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, fn);

  it('imported data cannot change and transactions cannot be deleted', async () => {
    expect(await app((c) => c.query('update bank_transactions set amount_cents = 1 where id = $1', [open]).then(() => undefined))).toBeInstanceOf(Error);
    expect(await app((c) => c.query('update bank_transactions set description = $2 where id = $1', [open, 'anders']).then(() => undefined))).toBeInstanceOf(Error);
    expect(await app((c) => c.query('delete from bank_transactions where id = $1', [open]).then(() => undefined))).toBeInstanceOf(Error);
  });

  it('journal_entry_id can only point to a booking of this transaction', async () => {
    const entry = (await asOwner<{ id: string }>('select journal_entry_id as id from bank_transactions where id = $1', [booked])).rows[0]!.id;
    expect(await app((c) => c.query('update bank_transactions set journal_entry_id = null where id = $1', [booked]).then(() => undefined))).toMatchObject({ message: expect.stringMatching(/current booking/) });
    expect(await app((c) => c.query('update bank_transactions set journal_entry_id = $2 where id = $1', [open, entry]).then(() => undefined))).toBeInstanceOf(Error);
  });

  it('a bank entry must book exactly the transaction amount on the bank ledger account', async () => {
    const bank = await accountId(T.administrationId, '1000');
    const priv = await accountId(T.administrationId, '0520');
    const err = await app(async (c) => {
      const e = await c.query<{ id: string }>(
        `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, bank_transaction_id, created_via)
         values ($1, 99999, '2026-02-02', '2026-02-02', 'test', 'bank_transaction', $2, 'ui') returning id`,
        [T.administrationId, open],
      );
      await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 1, $3, -1500), ($1, $2, 2, $4, 1500)`, [T.administrationId, e.rows[0]!.id, bank, priv]);
      await c.query('update bank_transactions set journal_entry_id = $2 where id = $1', [open, e.rows[0]!.id]);
    });
    expect(err?.message).toMatch(/does not match its amount/);
  });

  it('the bank ledger account cannot be booked by a manual entry', async () => {
    const bank = await accountId(T.administrationId, '1000');
    const priv = await accountId(T.administrationId, '0510');
    const err = await app(async (c) => {
      const e = await c.query<{ id: string }>(
        `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 99998, '2026-02-02', '2026-02-02', 'test', 'manual', 'ui') returning id`,
        [T.administrationId],
      );
      await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 1, $3, 100), ($1, $2, 2, $4, -100)`, [T.administrationId, e.rows[0]!.id, bank, priv]);
    });
    expect(err?.message).toMatch(/only booked through its bank transactions/);
  });

  it('import rows are append-only', async () => {
    expect(await app((c) => c.query('update bank_imports set inserted_count = 0').then(() => undefined))).toBeInstanceOf(Error);
    expect(await app((c) => c.query('delete from bank_imports').then(() => undefined))).toBeInstanceOf(Error);
  });
});

describe('a receipt that is already booked as revenue when its invoice becomes final (B123)', () => {
  it('asks first, and finalizes after a confirmation or after the reversal', async () => {
    const T = await createTenant('Ontvangst eerst');
    await completeSeller(T.ctx);
    const c = await dutchCustomer(T.ctx, { companyName: 'Vroege Betaler BV' });
    const { items } = await importTxs(T, [
      { date: '2026-05-04', amountCents: 12100, name: 'Vroege Betaler' },
      { date: '2026-05-05', amountCents: 12100, name: 'Iemand anders' },
    ]);
    const direct = { type: 'direct' as const, ledgerAccountId: await accountId(T.administrationId, '8000'), vatCodeId: await vatCodeId(T.administrationId, 'V21') };
    for (const t of items) await bookBankTransaction(T.ctx, { id: t.id, booking: direct });
    const { invoiceId, before } = await (async () => {
      const d = await createSalesInvoiceDraft(T.ctx, { contactId: c.id, invoiceDate: '2026-05-20', lines: [{ description: 'Advies', unitPriceCents: 10000, vatCodeId: direct.vatCodeId, revenueAccountId: direct.ledgerAccountId }] });
      return { invoiceId: d.id, before: d };
    })();
    expect(before.totalCents).toBe(12100);
    const e = await finalizeSalesInvoice(T.ctx, { id: invoiceId }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(DirectReceiptError);
    expect(e).toMatchObject({ code: 'conflict', bankTransactionId: items[0]!.id, message: expect.stringMatching(/04-05-2026 van EUR 121,00 \(Vroege Betaler\).*Boek die bankboeking eerst tegen/) });
    expect(await getSalesInvoice(T.ctx, invoiceId)).toMatchObject({ status: 'draft', number: null });
    const done = await finalizeSalesInvoice(T.ctx, { id: invoiceId, confirmDirectReceipt: true });
    expect(done).toMatchObject({ status: 'final', openCents: 12100 });
    // The next one is asked for the same receipt, until that is reversed.
    const next = await createSalesInvoiceDraft(T.ctx, { contactId: c.id, invoiceDate: '2026-05-21', lines: [{ description: 'Advies', unitPriceCents: 10000, vatCodeId: direct.vatCodeId, revenueAccountId: direct.ledgerAccountId }] });
    await expect(finalizeSalesInvoice(T.ctx, { id: next.id })).rejects.toBeInstanceOf(DirectReceiptError);
    await reverseBankBooking(T.ctx, { id: items[0]!.id });
    // Refusals used no number.
    expect(Number((await finalizeSalesInvoice(T.ctx, { id: next.id })).number!.slice(-3))).toBe(Number(done.number!.slice(-3)) + 1);
  });
});
