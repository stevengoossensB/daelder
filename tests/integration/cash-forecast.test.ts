import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { formatEuro } from '../../src/core/money';
import { addDays } from '../../src/core/sales-invoice';
import { today } from '../../src/core/today';
import { bookBankTransaction, createBankAccount, importBankFile, listBankTransactions } from '../../src/services/bank';
import { createLoan } from '../../src/services/belgium/loans';
import { deleteExpectedPayment, getCashForecast, saveExpectedPayment } from '../../src/services/cash-forecast';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { createRecurringInvoice } from '../../src/services/recurring-invoices';
import { getTrialBalance } from '../../src/services/reports';
import { ingCsv } from '../helpers/bank';
import { belgianCustomer, bookedPurchase, completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { accountId, createTenant, inAppTransaction } from '../helpers/db';
import { completeSeller, draft, dutchCustomer, finalInvoice } from '../helpers/sales';

// BE98: what the bank balance may do, from what is known. All amounts are invented; the dates move along with today.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const NOW = today();
const IBAN = 'NL13TEST0123456789';
/** Long enough for the VAT of the running quarter, which is due the month after it. */
const WEEKS = 20;

/** Two bank transactions: one booked, one still waiting. */
async function bankWith(t: Tenant, bankCode: string, counterCode: string, bookedCents: number, waitingCents: number, on = NOW) {
  await createBankAccount(t.ctx, { iban: IBAN, name: 'Zakelijk', ledgerAccountId: await accountId(t.administrationId, bankCode) });
  await importBankFile(t.ctx, { filename: 'bank.csv', bytes: Buffer.from(ingCsv(IBAN, [{ date: on, amountCents: bookedCents, name: 'Een' }, { date: on, amountCents: waitingCents, name: 'Twee' }], 0)) });
  const txs = (await listBankTransactions(t.ctx, { status: 'unprocessed' })).items;
  await bookBankTransaction(t.ctx, { id: txs.find((x) => x.amountCents === bookedCents)!.id, booking: { type: 'direct', ledgerAccountId: await accountId(t.administrationId, counterCode) } });
}
const forecastOf = (t: Tenant) => getCashForecast(t.ctx, { weeks: WEEKS });
type Forecast = Awaited<ReturnType<typeof forecastOf>>;
const of = (f: Forecast, kind: string) => f.items.filter((i) => i.kind === kind);
const sum = (rows: { amountCents: number }[]) => rows.reduce((n, r) => n + r.amountCents, 0);
const codes = (f: Forecast) => f.unknown.map((u) => u.code);

it('starts empty, and says so', async () => {
  const t = await createTenant('Prognose leeg');
  const f = await getCashForecast(t.ctx);
  expect(f).toMatchObject({ date: NOW, openingCents: 0, accounts: [], items: [], expected: [], laterCount: 0, lowest: { cents: 0 } });
  expect(f.weeks).toHaveLength(13);
  expect(codes(f)).toEqual(expect.arrayContaining(['no_bank_account', 'not_added']));
  await expect(getCashForecast(t.ctx, { weeks: 53 })).rejects.toThrow();
});

describe('a Dutch administration', () => {
  let t: Tenant;
  let customer: string;
  beforeAll(async () => {
    t = await createTenant('Prognose NL');
    await completeSeller(t.ctx);
    customer = (await dutchCustomer(t.ctx, { paymentTermDays: 14 })).id;
    await bankWith(t, '1000', '1190', 500_000, 7_700);
  });

  it('adds open invoices, late ones today, and VAT', async () => {
    const late = await finalInvoice(t.ctx, customer, { invoiceDate: addDays(NOW, -40), amountCents: 20_000 });
    const open = await finalInvoice(t.ctx, customer, { invoiceDate: NOW });
    const f = await forecastOf(t);
    expect(f.openingCents).toBe(500_000);
    expect(f.accounts).toEqual([{ name: 'Zakelijk', iban: IBAN, balanceCents: 500_000, lastTransactionOn: NOW }]);
    expect(of(f, 'sales_invoice')).toEqual([
      expect.objectContaining({ id: late.id, dueOn: addDays(NOW, -26), countsOn: NOW, amountCents: 24_200 }),
      expect.objectContaining({ id: open.id, dueOn: addDays(NOW, 14), countsOn: addDays(NOW, 14), amountCents: 12_100 }),
    ]);
    // Both invoices are in this quarter or the one before it: together 63,00 to pay.
    expect(sum(of(f, 'vat'))).toBe(-6_300);
    expect(f.weeks[0]!.inCents).toBeGreaterThanOrEqual(24_200);
    expect(f.weeks.at(-1)!.closingCents).toBe(500_000 + 24_200 + 12_100 - 6_300);
    expect(codes(f)).toEqual(expect.arrayContaining(['unprocessed', 'late', 'vat_running', 'not_added']));
    expect(f.unknown.find((u) => u.code === 'unprocessed')!.message).toContain(formatEuro(7_700));
    expect(f.unknown.find((u) => u.code === 'late')!.message).toContain(formatEuro(24_200));
  });

  it('adds what a recurring invoice will bring, with VAT and the payment term of the customer', async () => {
    const inv = await draft(t.ctx, customer, { invoiceDate: NOW, amountCents: 5_000 });
    const next = addDays(NOW, 7);
    const r = await createRecurringInvoice(t.ctx, { invoiceId: inv.id, intervalMonths: 1, nextDate: next, endDate: addDays(next, 1) });
    const f = await forecastOf(t);
    expect(of(f, 'recurring_invoice')).toEqual([expect.objectContaining({ id: r.id, dueOn: addDays(next, 14), amountCents: 6_050 })]);
    // The draft itself does not count.
    expect(codes(f)).toContain('sales_drafts');
    expect(of(f, 'sales_invoice')).toHaveLength(2);
  });

  it('adds what the user expects, and leaves the books alone', async () => {
    const year = Number(NOW.slice(0, 4));
    const before = [await getTrialBalance(t.ctx, { year }), (await forecastOf(t)).weeks.at(-1)!.closingCents] as const;
    const once = await saveExpectedPayment(t.ctx, { description: 'Subsidie', amountCents: 40_000, firstOn: addDays(NOW, 3) });
    expect(once).toMatchObject({ intervalMonths: null, endOn: null, nextOn: addDays(NOW, 3) });
    const wages = await saveExpectedPayment(t.ctx, { description: 'Lonen', amountCents: -10_000, firstOn: addDays(NOW, 2), intervalMonths: 1, endOn: addDays(NOW, 70) });
    const f = await forecastOf(t);
    expect(of(f, 'expected').filter((i) => i.id === wages.id)).toHaveLength(3);
    expect(f.weeks.at(-1)!.closingCents).toBe(before[1] + 40_000 - 30_000);
    expect(f.expected.map((e) => e.description)).toEqual(['Lonen', 'Subsidie']);
    expect(await getTrialBalance(t.ctx, { year })).toEqual(before[0]);

    // Changing replaces it; a date in the past has nothing to come.
    const changed = await saveExpectedPayment(t.ctx, { id: wages.id, description: 'Lonen', amountCents: -5_000, firstOn: addDays(NOW, -5) });
    expect(changed).toMatchObject({ id: wages.id, amountCents: -5_000, intervalMonths: null, endOn: null, nextOn: null });
    expect(of(await forecastOf(t), 'expected').map((i) => i.id)).toEqual([once.id]);
    await deleteExpectedPayment(t.ctx, { id: once.id });
    await deleteExpectedPayment(t.ctx, { id: wages.id });
    expect((await forecastOf(t)).weeks.at(-1)!.closingCents).toBe(before[1]);
    await expect(deleteExpectedPayment(t.ctx, { id: once.id })).rejects.toThrow('Verwacht bedrag');
  });

  it('refuses an amount that says nothing', async () => {
    const q = { description: 'Huur', amountCents: -1_000, firstOn: NOW };
    await expect(saveExpectedPayment(t.ctx, { ...q, amountCents: 0 })).rejects.toThrow('niet 0');
    await expect(saveExpectedPayment(t.ctx, { ...q, endOn: NOW })).rejects.toThrow('dat terugkeert');
    await expect(saveExpectedPayment(t.ctx, { ...q, intervalMonths: 1, endOn: addDays(NOW, -1) })).rejects.toThrow('voor de eerste datum');
    await expect(saveExpectedPayment(t.ctx, { ...q, description: ' ' })).rejects.toThrow();
  });
});

describe('a Belgian administration', () => {
  let t: Tenant;
  beforeAll(async () => {
    t = await createBelgianTenant('Prognose BE', 'owner', { legalForm: 'company' });
    await completeBelgianSeller(t.ctx);
    await bankWith(t, '550000', '570000', 300_000, -100, addDays(NOW, -10));
  });

  it('takes purchases and loan repayments off, and does not count on a refund', async () => {
    const purchase = await bookedPurchase(t.ctx, { number: 'P1', date: NOW, accountCode: '612300', amountCents: 10_000 });
    const start = addDays(NOW, -1);
    const d = await createManualEntryDraft(t.ctx, { date: start, description: 'Lening', lines: [{ ledgerAccountId: await accountId(t.administrationId, '570000'), amountCents: 120_000 }, { ledgerAccountId: await accountId(t.administrationId, '173000'), amountCents: -120_000 }] });
    await postManualEntry(t.ctx, { id: d.id });
    const loan = await createLoan(t.ctx, { name: 'Bestelwagen', lender: 'Voorbeeldbank', startOn: start, principalCents: 120_000, method: 'equal_capital', rateMilli: 6_000, count: 2, firstDueOn: addDays(NOW, 5) });
    const f = await forecastOf(t);
    expect(of(f, 'purchase_document')).toEqual([expect.objectContaining({ id: purchase.id, amountCents: -12_100 })]);
    // 600,00 of capital each, with half a percent of what is still open: 6,00 and 3,00.
    expect(of(f, 'loan')).toMatchObject([{ id: loan.id, amountCents: -60_600, dueOn: addDays(NOW, 5) }, { id: loan.id, amountCents: -60_300 }]);
    expect(of(f, 'vat')).toEqual([]);
    expect(f.unknown.find((u) => u.code === 'vat_refund')!.message).toContain(formatEuro(2_100));
    expect(codes(f)).toContain('bank_old');
    expect(f.weeks.at(-1)!.closingCents).toBe(300_000 - 12_100 - 120_900);
    expect(f.lowest.cents).toBe(f.weeks.at(-1)!.closingCents);
  });

  it('counts VAT on sales', async () => {
    const c = await belgianCustomer(t.ctx);
    await finalInvoice(t.ctx, c.id, { invoiceDate: NOW, amountCents: 30_000 });
    const f = await forecastOf(t);
    expect(sum(of(f, 'vat'))).toBe(-(6_300 - 2_100));
    expect(codes(f)).not.toContain('vat_refund');
  });
});

it('stays inside its administration', async () => {
  const [a, b] = [await createTenant('Prognose A'), await createTenant('Prognose B')];
  const own = await saveExpectedPayment(a.ctx, { description: 'Huur', amountCents: -1_000, firstOn: NOW });
  expect((await getCashForecast(b.ctx)).expected).toEqual([]);
  await expect(saveExpectedPayment(b.ctx, { id: own.id, description: 'Huur', amountCents: 1, firstOn: NOW })).rejects.toThrow('Verwacht bedrag');
  await expect(deleteExpectedPayment(b.ctx, { id: own.id })).rejects.toThrow('Verwacht bedrag');
  const as = { userId: b.userId, administrationId: b.administrationId };
  expect(await inAppTransaction(as, async (c) => {
    expect((await c.query('select * from expected_payments')).rows).toEqual([]);
    expect((await c.query('update expected_payments set amount_cents = 1')).rowCount).toBe(0);
    expect((await c.query('delete from expected_payments')).rowCount).toBe(0);
  })).toBeUndefined();
  expect(String(await inAppTransaction(as, async (c) => void (await c.query("insert into expected_payments (administration_id, description, amount_cents, first_on, created_by_user_id) values ($1, 'x', 1, $2, $3)", [a.administrationId, NOW, b.userId]))))).toMatch(/row-level security/);
  expect((await getCashForecast(a.ctx)).expected).toHaveLength(1);
});
