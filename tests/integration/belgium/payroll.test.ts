import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../../src/services/bank';
import { explainPayrollDifference, getPayroll, savePayrollStatement, setNoWages } from '../../../src/services/belgium/payroll';
import { deleteManualEntryDraft, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { kbcCsv } from '../../helpers/belgian-bank';
import { createBelgianTenant } from '../../helpers/belgium';
import { accountId, createTenant } from '../../helpers/db';

// BE38: the payroll totals against the books and the bank.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const march = { period: '2026-03', staffGrossCents: 300_000, employerCents: 75_000, employeeCents: 39_210, withholdingCents: 60_790, netCents: 200_000 };

beforeAll(async () => {
  A = await createBelgianTenant('Lonen A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Lonen B');
});

describe('payroll of a year', () => {
  it('books the documents and leaves what the bank shows otherwise as a difference with a name', async () => {
    await expect(savePayrollStatement(A.ctx, { ...march, netCents: 200_001 })).rejects.toThrow('EUR 0,01');
    let v = await savePayrollStatement(A.ctx, march);
    expect(v.statements).toMatchObject([{ period: '2026-03', status: 'draft' }]);
    const entry = await postManualEntry(A.ctx, { id: v.statements[0]!.manualEntryId });
    expect(entry).toMatchObject({ date: '2026-03-31' });
    expect(entry.lines.reduce((n, l) => n + l.amountCents, 0)).toBe(0);
    await expect(savePayrollStatement(A.ctx, march)).rejects.toMatchObject({ code: 'conflict' });
    await expect(savePayrollStatement(A.ctx, { ...march, period: '2026' })).rejects.toThrow('dubbel');

    await importBankFile(A.ctx, { filename: 'kbc.csv', bytes: kbcCsv([{ openingCents: 1_000_000, transactions: [{ date: '2026-03-31', amountCents: -201_000, name: 'Sociaal secretariaat' }, { date: '2026-04-15', amountCents: -114_210, name: 'RSZ' }, { date: '2027-01-15', amountCents: -60_790, name: 'Voorheffing' }] }]) });
    const target = { '-201000': '455000', '-114210': '454000', '-60790': '453000' } as Record<string, string>;
    for (const t of (await listBankTransactions(A.ctx, {})).items) await bookBankTransaction(A.ctx, { id: t.id, booking: { type: 'direct', ledgerAccountId: await accountId(A.administrationId, target[String(t.amountCents)]!) } });
    v = await getPayroll(A.ctx, { year: 2026 });
    expect(v.rows.filter((r) => r.differenceCents !== 0).map((r) => [r.key, r.differenceCents, r.paidJanuaryCents])).toEqual([['453000', -60_790, 60_790], ['455000', 1_000, 0]]);
    expect(v.todo).toEqual(['2 verschillen hebben nog geen uitleg.']);
    await expect(explainPayrollDifference(A.ctx, { year: 2026, key: '455000', differenceCents: 999, name: 'An', text: 'Afronding' })).rejects.toMatchObject({ code: 'conflict' });
    await explainPayrollDifference(A.ctx, { year: 2026, key: '455000', differenceCents: 1_000, name: 'An', text: 'Dubbel betaalde kost' });
    v = await explainPayrollDifference(A.ctx, { year: 2026, key: '453000', differenceCents: -60_790, name: 'An', text: 'In januari betaald' });
    expect(v.done).toBe(true);
    // Next year starts with what was still owed.
    expect((await getPayroll(A.ctx, { year: 2027 })).rows.find((r) => r.key === '453000')).toMatchObject({ openingCents: 60_790, bookedCents: 60_790, differenceCents: 0 });

    // A second month changes the amounts, so the explanation has to be given again.
    const april = await savePayrollStatement(A.ctx, { ...march, period: '2026-04' });
    expect(april.rows.every((r) => r.explanation === null)).toBe(true);
    await deleteManualEntryDraft(A.ctx, { id: april.statements[1]!.manualEntryId });
    expect((await getPayroll(A.ctx, { year: 2026 })).done).toBe(true);
    await reverseManualEntry(A.ctx, { id: entry.id, date: '2026-03-31' });
    expect((await getPayroll(A.ctx, { year: 2026 })).statements).toEqual([]);
  });

  it('knows a year without wages, per administration', async () => {
    expect(await setNoWages(B.ctx, { year: 2026, noWages: true })).toMatchObject({ done: true, noWages: true });
    expect((await getPayroll(B.ctx, { year: 2027 })).done).toBe(false);
    expect((await getPayroll(A.ctx, { year: 2026 })).noWages).toBe(false);
    const v = await savePayrollStatement(B.ctx, { period: '2026', staffGrossCents: 100, netCents: 100 });
    expect(v).toMatchObject({ noWages: false, statements: [{ period: '2026' }] });
    await expect(setNoWages(B.ctx, { year: 2026, noWages: true })).rejects.toMatchObject({ code: 'conflict' });
  });
});
