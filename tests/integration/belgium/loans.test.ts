import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, createBankAccount, getBankTransaction, importBankFile, listBankTransactions, reverseBankBooking } from '../../../src/services/bank';
import { getAnnualAccounts } from '../../../src/services/belgium/annual-accounts';
import { createLoan, createLoanYearEndDrafts, deleteLoan, listLoanPaymentOptions, listLoans, rescheduleLoan } from '../../../src/services/belgium/loans';
import type { Ctx } from '../../../src/services/context';
import { createManualEntryDraft, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { getYearCheck } from '../../../src/services/year-check';
import { ingCsv } from '../../helpers/bank';
import { createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction } from '../../helpers/db';

// BE94: a loan from the register through the bank, the end of the year and a new schedule.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const IBAN = 'NL13TEST0123456789';
let A: Tenant;
let B: Tenant;
let bank: Map<string, string>;
let van: string;

async function manual(t: Tenant, date: string, lines: [string, number][]) {
  const d = await createManualEntryDraft(t.ctx, { date, description: 'Lening', lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(t.administrationId, code), amountCents }))) });
  return postManualEntry(t.ctx, { id: d.id });
}
async function transactions(ctx: Ctx, rows: [string, number][]) {
  await createBankAccount(ctx, { iban: IBAN, name: 'Bank', ledgerAccountId: await accountId(ctx.administrationId, '550000') });
  await importBankFile(ctx, { filename: 'bank.csv', bytes: Buffer.from(ingCsv(IBAN, rows.map(([date, amountCents]) => ({ date, amountCents, name: 'Voorbeeldbank' })), 0)) });
  return new Map((await listBankTransactions(ctx, { status: 'unprocessed' })).items.map((t) => [t.bookingDate, t.id]));
}
const loan = async (t: Tenant, id: string, year = 2025) => (await listLoans(t.ctx, { year })).items.find((l) => l.id === id)!;
const findings = async (t: Tenant, year = 2025) => (await getYearCheck(t.ctx, { year })).steps.flatMap((s) => s.findings).filter((f) => f.key === 'loans' || f.key === 'loan_register').map((f) => f.key);
/** What an entry does per account code. */
async function linesOf(entry: { lines: { ledgerAccountId: string; amountCents: number }[] }, t: Tenant) {
  const codes = new Map((await asOwner<{ id: string; code: string }>('select id, code from ledger_accounts where administration_id = $1', [t.administrationId])).rows.map((a) => [a.id, a.code]));
  return entry.lines.map((l) => [codes.get(l.ledgerAccountId), l.amountCents]);
}
async function paymentLines(date: string) {
  const { rows } = await asOwner<{ code: string; amount: string }>(
    `select a.code, l.amount_cents::text as amount from loan_payments p join journal_lines l on l.entry_id = p.journal_entry_id join journal_entries e on e.id = l.entry_id
       join ledger_accounts a on a.id = l.ledger_account_id where p.administration_id = $1 and e.date = $2 and a.code <> '550000' order by a.code`, [A.administrationId, date]);
  return rows.map((r) => [r.code, Number(r.amount)]);
}

beforeAll(async () => {
  A = await createBelgianTenant('Leningen A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Leningen B', 'owner', { legalForm: 'company' });
  bank = await transactions(A.ctx, [['2025-12-15', -56_000], ['2026-01-15', -55_750], ['2026-02-02', -100_000], ['2026-02-20', 10_000]]);
  // 12.000,00 at 6% in 24 months: 500,00 of capital each, 60,00 of interest the first time and 2,50 less every month.
  await manual(A, '2025-11-15', [['570000', 1_200_000], ['173000', -1_200_000]]);
});

describe('a loan in the register', () => {
  it('follows its schedule and splits a repayment from the bank', async () => {
    expect(await findings(A)).toEqual([]);
    const l = await createLoan(A.ctx, { name: 'Bestelwagen', lender: 'Voorbeeldbank', startOn: '2025-11-15', principalCents: 1_200_000, method: 'equal_capital', rateMilli: 6_000, count: 24, firstDueOn: '2025-12-15' });
    van = l.id;
    expect(l).toMatchObject({ longAccount: expect.stringMatching(/^173000/), remainingCents: 1_200_000, scheduleDifferenceCents: 0, canDelete: true });
    expect(l.instalments).toHaveLength(24);
    expect(l.instalments.at(-1)).toMatchObject({ balanceCents: 0 });
    const [option] = await listLoanPaymentOptions(A.ctx);
    expect(option).toMatchObject({ loanId: van, next: { dueOn: '2025-12-15', principalCents: 50_000, interestCents: 6_000 } });

    const id = bank.get('2025-12-15')!;
    const first = { type: 'loan_payment' as const, loanId: van, instalmentId: option!.next!.instalmentId };
    await bookBankTransaction(A.ctx, { id, booking: first });
    expect(await paymentLines('2025-12-15')).toEqual([['173000', 50_000], ['650000', 6_000]]);
    expect(await loan(A, van)).toMatchObject({ remainingCents: 1_150_000, canDelete: false, yearEnd: { withinYearCents: 600_000, overFiveYearsCents: 0, reclassCents: 600_000 } });
    await expect(bookBankTransaction(A.ctx, { id: bank.get('2026-01-15')!, booking: first })).rejects.toMatchObject({ code: 'conflict' });

    // Taken back, the instalment is open again.
    await reverseBankBooking(A.ctx, { id });
    expect((await listLoanPaymentOptions(A.ctx))[0]!.next!.dueOn).toBe('2025-12-15');
    expect((await getBankTransaction(A.ctx, id)).status).toBe('unprocessed');
    await bookBankTransaction(A.ctx, { id, booking: first });
    await expect(deleteLoan(A.ctx, { id: van })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('prepares the end of the year and takes the next repayment from the account for this year', async () => {
    expect(await findings(A)).toEqual(['loans']);
    const { manualEntryIds } = await createLoanYearEndDrafts(A.ctx, { year: 2025 });
    expect(manualEntryIds).toHaveLength(2);
    expect((await loan(A, van)).yearEndStatus).toBe('draft');
    await expect(createLoanYearEndDrafts(A.ctx, { year: 2025 })).rejects.toMatchObject({ code: 'validation' });
    const [end, next] = [await postManualEntry(A.ctx, { id: manualEntryIds[0]! }), await postManualEntry(A.ctx, { id: manualEntryIds[1]! })];
    const interest = (await loan(A, van)).yearEnd.interestCents;
    // 16 or 17 of the 31 days until the instalment of 57,50.
    expect(interest).toBeGreaterThan(2_900);
    expect(interest).toBeLessThan(3_200);
    expect([end.date, next.date]).toEqual(['2025-12-31', '2026-01-01']);
    expect(await linesOf(end, A)).toEqual([['173000', 600_000], ['423000', -600_000], ['650000', interest], ['492000', 0 - interest]]);
    expect(await linesOf(next, A)).toEqual([['650000', 0 - interest], ['492000', interest]]);
    expect((await listLoans(A.ctx, { year: 2025 })).comparison.map((c) => [c.account.slice(0, 6), c.registerCents, c.differenceCents])).toEqual([['173000', 550_000, 0], ['423000', 600_000, 0]]);
    expect(await findings(A)).toEqual([]);
    expect((await getAnnualAccounts(A.ctx, { year: 2025 })).loansOverFiveYearsCents).toBe(0);

    await bookBankTransaction(A.ctx, { id: bank.get('2026-01-15')!, booking: { type: 'loan_payment', loanId: van, instalmentId: (await listLoanPaymentOptions(A.ctx))[0]!.next!.instalmentId } });
    expect(await paymentLines('2026-01-15')).toEqual([['423000', 50_000], ['650000', 5_750]]);
  });

  it('asks for a new schedule after an extra repayment and leaves what is booked', async () => {
    await expect(bookBankTransaction(A.ctx, { id: bank.get('2026-02-20')!, booking: { type: 'loan_payment', loanId: van, instalmentId: null } })).rejects.toMatchObject({ code: 'validation' });
    await bookBankTransaction(A.ctx, { id: bank.get('2026-02-02')!, booking: { type: 'loan_payment', loanId: van, instalmentId: null } });
    expect(await loan(A, van, 2026)).toMatchObject({ remainingCents: 1_000_000, extraRepaidCents: 100_000, scheduleDifferenceCents: -100_000 });
    await expect(createLoanYearEndDrafts(A.ctx, { year: 2026 })).rejects.toThrow('nieuw aflossingsplan');
    const plan = { method: 'equal_instalments' as const, rateMilli: 5_500, count: 20, firstDueOn: '2026-02-15' };
    await expect(rescheduleLoan(A.ctx, { id: van, fromOn: '2026-01-10', ...plan })).rejects.toThrow('al betaald');
    const v = await rescheduleLoan(A.ctx, { id: van, fromOn: '2026-02-02', ...plan });
    expect(v).toMatchObject({ remainingCents: 1_000_000, scheduleDifferenceCents: 0 });
    expect(v.schedules.map((s) => s.principalCents)).toEqual([1_200_000, 1_000_000]);
    expect(v.instalments).toHaveLength(22);
    expect(v.instalments.at(-1)!.balanceCents).toBe(0);
    // The year before does not change.
    expect(await loan(A, van, 2025)).toMatchObject({ yearEnd: { withinYearCents: 600_000 }, yearEndStatus: 'posted' });
  });

  it('starts over when the entry at the end of the year is reversed', async () => {
    const entry = (await loan(A, van)).bookings.find((b) => b.kind === 'reclass')!.manualEntryId;
    await reverseManualEntry(A.ctx, { id: entry, date: '2025-12-31' });
    const v = await listLoans(A.ctx, { year: 2025 });
    expect(v.comparison.every((c) => c.differenceCents === 0)).toBe(true);
  });
});

describe('a loan from earlier books', () => {
  it('starts with what is left, on the two accounts, with the schedule of the bank', async () => {
    await manual(B, '2025-01-01', [['570000', 700_000], ['173000', -600_000], ['423000', -100_000]]);
    const bankPlan = Array.from({ length: 7 }, (_, n) => ({ dueOn: `${2025 + n}-06-30`, principalCents: 100_000, interestCents: (7 - n) * 1_000 }));
    const input = { name: 'Gebouw', lender: 'Voorbeeldbank', startOn: '2025-01-01', principalCents: 700_000, openingShortCents: 100_000, method: 'own' as const };
    await expect(createLoan(B.ctx, { ...input, instalments: bankPlan.slice(1) })).rejects.toThrow('niet gelijk');
    const l = await createLoan(B.ctx, { ...input, instalments: bankPlan });
    const v = await listLoans(B.ctx, { year: 2025 });
    // In 2031 falls due after more than five years from 31 December 2025.
    expect(v.overFiveYearsCents).toBe(100_000);
    expect(v.comparison.map((c) => c.differenceCents)).toEqual([0, 0]);
    // A debt that is not in the register shows as a difference.
    await manual(B, '2025-03-01', [['570000', 5_000], ['173000', -5_000]]);
    expect((await listLoans(B.ctx, { year: 2025 })).comparison[0]).toMatchObject({ differenceCents: 5_000 });
    expect(await findings(B)).toContain('loan_register');
    await deleteLoan(B.ctx, { id: l.id });
    expect((await listLoans(B.ctx, { year: 2025 })).items).toEqual([]);
  });
});

describe('the boundaries', () => {
  it('keeps every administration to itself, and the schedule as it is', async () => {
    expect((await listLoans(B.ctx, { year: 2025 })).items).toEqual([]);
    await expect(deleteLoan(B.ctx, { id: van })).rejects.toMatchObject({ code: 'not_found' });
    await expect(rescheduleLoan(B.ctx, { id: van, fromOn: '2026-03-01', method: 'at_end', rateMilli: 0, count: 1, firstDueOn: '2027-01-01' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(createLoan(B.ctx, { name: 'Vreemd', lender: 'Bank', startOn: '2025-01-01', principalCents: 100, longAccountId: await accountId(A.administrationId, '173000'), method: 'at_end', rateMilli: 0, count: 1, firstDueOn: '2026-01-01' })).rejects.toMatchObject({ code: 'validation' });
    for (const table of ['loans', 'loan_schedules', 'loan_instalments', 'loan_payments', 'loan_bookings']) {
      let seen: number | null = null;
      expect(await inAppTransaction({ userId: B.ctx.userId, administrationId: B.administrationId }, async (c) => void (seen = (await c.query(`select 1 from ${table} where administration_id = $1`, [A.administrationId])).rowCount))).toBeUndefined();
      expect([table, seen]).toEqual([table, 0]);
    }
    expect(await inAppTransaction({ userId: A.ctx.userId, administrationId: A.administrationId }, async (c) => void (await c.query('update loan_instalments set interest_cents = 0')))).toBeInstanceOf(Error);
  });

  it('does not exist for a Dutch administration', async () => {
    const nl = await createTenant('Leningen NL');
    await expect(listLoans(nl.ctx, { year: 2025 })).rejects.toMatchObject({ code: 'validation' });
    expect(await listLoanPaymentOptions(nl.ctx)).toEqual([]);
  });
});
