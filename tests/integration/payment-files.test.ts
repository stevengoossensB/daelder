import { beforeAll, describe, expect, it } from 'vitest';
import { shiftDate } from '../../src/core/vat-closing';
import { today } from '../../src/core/today';
import { child, children, parseXml, textAt } from '../../src/core/xml';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { type Ctx } from '../../src/services/context';
import { createPaymentFile, downloadPaymentFile, getPaymentFile, listPayables, listPaymentFiles, withdrawPaymentFile } from '../../src/services/payment-files';
import { ingCsv } from '../helpers/bank';
import { bookedPurchase, completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { painErrors } from '../helpers/sepa';

// BE92: SEPA payment files for purchase invoices. All suppliers, accounts and amounts are invented.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
const OWN = 'NL91ABNA0417164300';
const SUPPLIER = 'BE68539007547034';
const OTHER = 'BE43068999999501';
let T: Tenant;
let account: string;
const docs: Record<string, string> = {};

const later = shiftDate(today(), 3);
const file = (items: Parameters<typeof createPaymentFile>[1]['items'], over = {}) => createPaymentFile(T.ctx, { bankAccountId: account, executionDate: later, items, ...over });
const item = async (id: string) => (await listPayables(T.ctx)).items.find((i) => i.documentId === id);

async function paid(ctx: Ctx, amountCents: number, documentId: string, iban = SUPPLIER) {
  await importBankFile(ctx, { filename: 'bank.csv', bytes: ingCsv(OWN, [{ date: today(), amountCents: -amountCents, iban, name: 'Drukkerij' }]) });
  const tx = (await listBankTransactions(ctx, { status: 'unprocessed', limit: 10 })).items.find((x) => x.amountCents === -amountCents);
  await bookBankTransaction(ctx, { id: tx!.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: documentId }] } });
}

beforeAll(async () => {
  T = await createBelgianTenant('Betaalbestand');
  await completeBelgianSeller(T.ctx);
  account = (await importBankFile(T.ctx, { filename: 'start.csv', bytes: ingCsv(OWN, [{ date: '2026-01-05', amountCents: 500_000 }]) })).bankAccountId;
  const book = async (key: string, amountCents: number, ubl = {}) => {
    docs[key] = (await bookedPurchase(T.ctx, { number: key, date: '2026-02-10', accountCode: '610000', amountCents, ubl })).id;
  };
  await book('F-1', 10_000, { paymentId: '+++010/8068/17183+++' });
  await book('F-2', 20_000);
  await book('F-3', 5_000);
  await book('C-1', -1_000, { creditNote: true });
});

describe('what can be paid', () => {
  it('shows what is open with the account and the reference of the invoice', async () => {
    const v = await listPayables(T.ctx);
    expect(v).toMatchObject({ count: 4, openCents: 41_140, inFilesCents: 0, accounts: [{ iban: OWN }] });
    expect(await item(docs['F-1']!)).toMatchObject({ openCents: 12_100, iban: SUPPLIER, reference: '+++010/8068/17183+++', problem: null, warnings: [] });
    expect(await item(docs['F-2']!)).toMatchObject({ openCents: 24_200, reference: 'F-2' });
    expect(await item(docs['C-1']!)).toMatchObject({ openCents: -1_210, daysLate: 0 });
  });
});

describe('making a file', () => {
  it('refuses what is wrong, and stores nothing', async () => {
    const id = docs['F-2']!;
    await expect(file([{ documentId: id, amountCents: 24_201 }])).rejects.toThrow('EUR 242,00 open');
    await expect(file([{ documentId: id, amountCents: -100 }])).rejects.toThrow('open');
    await expect(file([{ documentId: id, amountCents: 100, iban: 'BE68539007547035' }])).rejects.toThrow('controlegetal');
    await expect(file([{ documentId: id, amountCents: 100, iban: '' }])).rejects.toThrow('geen IBAN');
    await expect(file([{ documentId: docs['C-1']!, amountCents: -1_210 }])).rejects.toThrow('kies ook een factuur');
    await expect(file([{ documentId: id, amountCents: 1_000 }, { documentId: docs['C-1']!, amountCents: -1_210 }])).rejects.toThrow('niets te betalen');
    await expect(file([{ documentId: id, amountCents: 100 }], { executionDate: shiftDate(today(), -1) })).rejects.toThrow('verleden');
    await expect(file([{ documentId: id, amountCents: 100 }], { executionDate: shiftDate(today(), 800) })).rejects.toThrow('jaar vooruit');
    await expect(createPaymentFile({ ...T.ctx, source: 'mcp' }, { bankAccountId: account, executionDate: later, items: [{ documentId: id, amountCents: 100 }] })).rejects.toThrow('alleen in de app');
    expect(await listPaymentFiles(T.ctx)).toEqual([]);
  });

  it('gives a valid file, keeps the invoices open and warns for a second file', async () => {
    const { id } = await file([{ documentId: docs['F-1']!, amountCents: 12_100 }]);
    const { filename, xml } = await downloadPaymentFile(T.ctx, { id });
    expect(filename).toMatch(/^BET-\d{8}-[0-9a-f]{8}\.xml$/);
    expect(await painErrors(xml)).toEqual([]);
    const root = child(parseXml(xml), 'CstmrCdtTrfInitn')!;
    expect(textAt(root, 'GrpHdr', 'InitgPty', 'Nm')).toBe('Frugal Test Eenmanszaak');
    const [payment] = children(child(root, 'PmtInf')!, 'CdtTrfTxInf');
    expect([textAt(payment!, 'Amt', 'InstdAmt'), textAt(payment!, 'CdtrAcct', 'Id', 'IBAN'), textAt(payment!, 'RmtInf', 'Strd', 'CdtrRefInf', 'Ref')]).toEqual(['121.00', SUPPLIER, '010806817183']);
    expect(await getPaymentFile(T.ctx, { id })).toMatchObject({ status: 'open', totalCents: 12_100, payments: [{ booked: false, documents: [{ invoiceNumber: 'F-1' }] }] });
    // Nothing is booked, so it is still open, but the app says that it is on its way.
    expect(await item(docs['F-1']!)).toMatchObject({ openCents: 12_100, inFilesCents: 12_100, warnings: [{ code: 'already_in_file' }] });
    await expect(file([{ documentId: docs['F-1']!, amountCents: 12_100 }])).rejects.toMatchObject({ code: 'conflict', details: [{ code: 'already_in_file' }] });
    await expect(downloadPaymentFile({ ...T.ctx, source: 'mcp' }, { id })).rejects.toThrow('alleen in de app');
  });

  it('can be withdrawn once, and then the invoice is free again', async () => {
    const [f] = await listPaymentFiles(T.ctx);
    await withdrawPaymentFile(T.ctx, { id: f!.id });
    await expect(withdrawPaymentFile(T.ctx, { id: f!.id })).rejects.toThrow('al ingetrokken');
    await expect(downloadPaymentFile(T.ctx, { id: f!.id })).rejects.toThrow('ingetrokken');
    expect(await getPaymentFile(T.ctx, { id: f!.id })).toMatchObject({ status: 'withdrawn' });
    expect(await item(docs['F-1']!)).toMatchObject({ inFilesCents: 0, warnings: [] });
  });

  it('settles a credit note, and a partial payment leaves the rest', async () => {
    const { id } = await file([{ documentId: docs['F-2']!, amountCents: 10_000 }, { documentId: docs['C-1']!, amountCents: -1_210 }]);
    expect(await getPaymentFile(T.ctx, { id })).toMatchObject({ totalCents: 8_790, payments: [{ amountCents: 8_790, reference: 'F-2 C-1' }] });
    expect(await item(docs['F-2']!)).toMatchObject({ openCents: 24_200, inFilesCents: 10_000 });
    // The rest of it is not a second payment of the same.
    const rest = await file([{ documentId: docs['F-2']!, amountCents: 14_200 }]);
    await withdrawPaymentFile(T.ctx, { id: rest.id });
  });

  it('two files at the same moment do not both pay one invoice', async () => {
    const both = await Promise.allSettled([1, 2].map(() => file([{ documentId: docs['F-3']!, amountCents: 6_050 }])));
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });
});

describe('after the bank', () => {
  it('is booked once the transaction is, and cannot be withdrawn any more', async () => {
    const f = (await listPaymentFiles(T.ctx)).find((x) => x.status === 'open' && x.totalCents === 6_050)!;
    await paid(T.ctx, 6_050, docs['F-3']!);
    expect(await getPaymentFile(T.ctx, { id: f.id })).toMatchObject({ status: 'booked', payments: [{ booked: true }] });
    expect(await item(docs['F-3']!)).toBeUndefined();
    await expect(file([{ documentId: docs['F-3']!, amountCents: 6_050 }])).rejects.toThrow('al betaald');
    await expect(withdrawPaymentFile(T.ctx, { id: f.id })).rejects.toThrow('al geboekt');
  });

  it('warns when a supplier suddenly has another account', async () => {
    const payment = [{ documentId: docs['F-1']!, amountCents: 12_100, iban: OTHER }];
    await expect(file(payment)).rejects.toMatchObject({ code: 'conflict', details: [{ code: 'iban_changed', message: expect.stringContaining(OTHER) }] });
    const { id } = await file(payment, { confirmed: true });
    expect(await getPaymentFile(T.ctx, { id })).toMatchObject({ payments: [{ iban: OTHER }] });
    const log = await asOwner(`select summary from audit_log where administration_id = $1 and action = 'payment_file.create' and entity_id = $2`, [T.administrationId, id]);
    expect(log.rows[0]).toMatchObject({ summary: { warnings: ['iban_changed'] } });
  });
});

describe('the database itself', () => {
  it('lets nobody change a file or let it not add up', async () => {
    const [f] = await listPaymentFiles(T.ctx);
    const refusal = async (sql: string, values: unknown[] = []) => (await inAppTransaction(T, async (c) => void (await c.query(sql, values))))?.message;
    expect(await refusal('update payment_files set total_cents = 1 where id = $1', [f!.id])).toContain('does not change');
    expect(await refusal('update payment_file_payments set iban = $1', [SUPPLIER])).toContain('permission denied');
    expect(await refusal('delete from payment_files')).toContain('permission denied');
    const insert = `insert into payment_files (administration_id, bank_account_id, message_id, execution_date, total_cents, xml, created_by_user_id) values ($1, $2, 'X', '2026-01-01', 5, 'x', 'u')`;
    expect(await refusal(insert, [T.administrationId, account])).toContain('do not add up');
  });

  it('is of one administration', async () => {
    const B = await createTenant('Betaalbestand B');
    const [f] = await listPaymentFiles(T.ctx);
    expect(await listPayables(B.ctx)).toMatchObject({ count: 0, items: [] });
    expect(await listPaymentFiles(B.ctx)).toEqual([]);
    await expect(getPaymentFile(B.ctx, { id: f!.id })).rejects.toThrow('niet gevonden');
    const error = await inAppTransaction(B, async (c) => {
      for (const t of ['payment_files', 'payment_file_payments', 'payment_file_documents']) expect((await c.query(`select 1 from ${t}`)).rowCount).toBe(0);
    });
    expect(error).toBeUndefined();
  });
});
