import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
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
import { CSV_FIXTURE, ingCsv } from '../helpers/bank';
import { accountId, appClient, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { setExtractor } from '../../src/lib/extraction';
import { completeSeller, belgianCustomer, finalInvoice } from '../helpers/sales';

// SPEC.md: for every service a test with two administrations that proves A reads and changes nothing of B.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const b = { account: '', open: '', booked: '', rule: '', invoice: '', purchase: '' };
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));

beforeAll(async () => {
  A = await createTenant('Bank isolatie A');
  B = await createTenant('Bank isolatie B');
  const imp = await importBankFile(B.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE });
  b.account = imp.bankAccountId;
  const txs = (await listBankTransactions(B.ctx, { status: 'all', limit: 100 })).items;
  b.open = txs[0]!.id;
  b.booked = txs[1]!.id;
  await bookBankTransaction(B.ctx, { id: b.booked, booking: { type: 'private' } });
  b.rule = (await createBookingRule(B.ctx, { name: 'Regel van B', matchField: 'counterparty_name', matchValue: 'cloudhost', action: 'private' })).id;
  await completeSeller(B.ctx);
  b.invoice = (await finalInvoice(B.ctx, (await belgianCustomer(B.ctx)).id)).id;
  extractorAnswers(answer());
  const up = await uploadPurchaseDocument(B.ctx, { filename: 'b.pdf', bytes: pdfBytes() });
  await updatePurchaseDocumentDraft(B.ctx, { id: up.id, newSupplier: { companyName: 'Leverancier van B' } });
  b.purchase = (await bookPurchaseDocument(B.ctx, { id: up.id })).id;
  setExtractor(null);
  // A has data of its own, so an empty answer is not the reason a test passes.
  await importBankFile(A.ctx, { filename: 'a.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-03-01', amountCents: 12100, name: 'Klant van A' }]) });
});

describe('bank services: A sees and changes nothing of B', () => {
  it('listBankAccounts, listBankTransactions and listBookingRules return only A', async () => {
    expect((await listBankAccounts(A.ctx)).items.map((x) => x.iban)).toEqual(['NL13TEST0123456789']);
    const txs = (await listBankTransactions(A.ctx, { status: 'all', limit: 100 })).items;
    expect(txs.map((t) => t.counterpartyName)).toEqual(['Klant van A']);
    expect((await listBankTransactions(A.ctx, { bankAccountId: b.account })).items).toEqual([]);
    expect((await listBookingRules(A.ctx)).items).toEqual([]);
  });

  it('getBankTransaction of B is not found, and suggestions never show invoices of B', async () => {
    expect(code(await getBankTransaction(A.ctx, b.open).catch((e: unknown) => e))).toBe('not_found');
    const own = (await listBankTransactions(A.ctx, { limit: 1 })).items[0]!;
    const view = await getBankTransaction(A.ctx, own.id);
    expect(JSON.stringify(view)).not.toContain(b.invoice);
  });

  it('booking, reversing and confirming touch nothing of B', async () => {
    expect(code(await bookBankTransaction(A.ctx, { id: b.open, booking: { type: 'private' } }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await reverseBankBooking(A.ctx, { id: b.booked }).catch((e: unknown) => e))).toBe('not_found');
    const own = (await listBankTransactions(A.ctx, { limit: 1 })).items[0]!;
    expect(code(await bookBankTransaction(A.ctx, { id: own.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: b.invoice }] } }).catch((e: unknown) => e))).toBe('validation');
    expect(code(await bookBankTransaction(A.ctx, { id: own.id, booking: { type: 'direct', ledgerAccountId: await accountId(B.administrationId, '619000') } }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await bookBankTransaction(A.ctx, { id: own.id, booking: { type: 'direct', ledgerAccountId: await accountId(A.administrationId, '619000'), vatCodeId: await vatCodeId(B.administrationId, 'I21') } }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await bookBankTransaction(A.ctx, { id: own.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: b.purchase }] } }).catch((e: unknown) => e))).toBe('validation');
    expect(await confirmRuleProposals(A.ctx, { ids: [b.open] })).toEqual({ booked: [], failed: [] });
    const r = await asOwner<{ entry: string | null }>('select journal_entry_id as entry from bank_transactions where id = $1', [b.open]);
    expect(r.rows[0]!.entry).toBeNull();
  });

  it('A cannot import into, rename or link the ledger account of B', async () => {
    expect(code(await importBankFile(A.ctx, { filename: 'x.csv', bytes: CSV_FIXTURE, bankAccountId: b.account }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await updateBankAccount(A.ctx, { id: b.account, name: 'Overgenomen' }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await createBankAccount(A.ctx, { iban: 'NL20TEST0000000001', name: 'X', ledgerAccountId: await accountId(B.administrationId, '550000') }).catch((e: unknown) => e))).toBe('not_found');
  });

  it('A cannot change or delete a rule of B, or create one on an account of B', async () => {
    expect(code(await updateBookingRule(A.ctx, { id: b.rule, isActive: false }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await deleteBookingRule(A.ctx, { id: b.rule }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await createBookingRule(A.ctx, { name: 'X', matchField: 'description', matchValue: 'x', ledgerAccountId: await accountId(B.administrationId, '619000') }).catch((e: unknown) => e))).toBe('not_found');
    expect((await listBookingRules(B.ctx)).items[0]).toMatchObject({ id: b.rule, isActive: true });
  });

  it('the same file in A is its own account with its own transactions (deduplication per administration)', async () => {
    const r = await importBankFile(A.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE });
    expect(r).toMatchObject({ insertedCount: 66, bankAccountCreated: true });
    expect(r.bankAccountId).not.toBe(b.account);
  });

  it('as the app role with raw SQL: no rows of B, and no reference into B', async () => {
    const c = await appClient();
    try {
      for (const table of ['bank_accounts', 'bank_imports', 'bank_transactions', 'booking_rules', 'contact_ibans']) {
        const r = await c.query<{ n: number }>(`select count(*)::int as n from ${table}`);
        expect(r.rows[0]!.n, `${table} without context`).toBe(0);
      }
    } finally {
      await c.end();
    }
    const err = await inAppTransaction({ userId: A.userId, administrationId: A.administrationId }, async (c) => {
      await c.query(`insert into booking_rules (administration_id, name, match_field, match_operator, match_value, action, ledger_account_id) values ($1, 'x', 'description', 'contains', 'x', 'book', $2)`, [A.administrationId, await accountId(B.administrationId, '619000')]);
    });
    expect(err).toBeInstanceOf(Error);
    const seen = await inAppTransaction({ userId: A.userId, administrationId: A.administrationId }, async (c) => {
      const r = await c.query<{ n: number }>('select count(*)::int as n from bank_transactions where administration_id = $1', [B.administrationId]);
      expect(r.rows[0]!.n).toBe(0);
    });
    expect(seen).toBeUndefined();
  });
});
