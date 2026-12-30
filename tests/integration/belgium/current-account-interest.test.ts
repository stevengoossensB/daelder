import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { createInterestDraft, getCurrentAccountInterest } from '../../../src/services/belgium/current-account-interest';
import { getPayroll } from '../../../src/services/belgium/payroll';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { closeFiscalYear } from '../../../src/services/closing';
import { createManualEntryDraft, deleteManualEntryDraft, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { getYearCheck } from '../../../src/services/year-check';
import { createBelgianTenant } from '../../helpers/belgium';
import { accountId, createTenant } from '../../helpers/db';

// BE93: interest on the current account of the director, from the journal to the draft entry and the yearly check.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const get = (t: Tenant, year = 2025, rates = {}) => getCurrentAccountInterest(t.ctx, { year, ...rates });
const finding = async (t: Tenant, year = 2025) => (await getYearCheck(t.ctx, { year })).steps.find((s) => s.step === 'year_end')!.findings.find((f) => f.key === 'current_account_interest');
async function manual(t: Tenant, date: string, lines: [string, number][]) {
  const d = await createManualEntryDraft(t.ctx, { date, description: 'Beweging', lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(t.administrationId, code), amountCents }))) });
  return postManualEntry(t.ctx, { id: d.id });
}

beforeAll(async () => {
  A = await createBelgianTenant('Rekening-courant A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Rekening-courant B', 'owner', { legalForm: 'company' });
  // Capital of 2.000,00 and reserves of 1.000,00 from the year before; the director starts 10.000,00 in debt.
  await manual(A, '2024-12-31', [['550000', 300_000], ['100000', -200_000], ['140000', -100_000]]);
  await manual(A, '2024-12-31', [['489100', 1_000_000], ['550000', -1_000_000]]);
  await manual(A, '2025-02-01', [['550000', 1_500_000], ['489100', -1_500_000]]);
});

describe('the interest of a year', () => {
  it('comes from the balance of every day and ends in a draft that agrees to the cent', async () => {
    expect(await finding(A)).toMatchObject({ severity: 'check', fingerprint: '31:1000000' });
    // Without a choice only the published rate for the debit side.
    expect(await get(A)).toMatchObject({ openingCents: 1_000_000, endCents: -500_000, debitRateBps: 557, creditRateBps: null, debitInterestCents: 4_731, creditInterestCents: null, limitFromBooksCents: 300_000, entry: null });

    const v = await createInterestDraft(A.ctx, { year: 2025, debitRateBps: 557, creditRateBps: 400 });
    // The dividend part: 2.000,00 above the 3.000,00 of reserves and capital, 334 days at 4%.
    expect(v).toMatchObject({ debitInterestCents: 4_731, creditInterestCents: 18_301, withholdingCents: 5_490, dividendPartCents: 18_301 - 10_981, entry: { status: 'draft', outdated: false } });
    expect(await finding(A)).toBeUndefined();
    await expect(createInterestDraft(A.ctx, { year: 2025, debitRateBps: 557 })).rejects.toMatchObject({ code: 'conflict' });

    const posted = await postManualEntry(A.ctx, { id: v.entry!.manualEntryId });
    expect(posted.date).toBe('2025-12-31');
    const sum = async (code: string) => { const id = await accountId(A.administrationId, code); return posted.lines.filter((l) => l.ledgerAccountId === id).reduce((n, l) => n + l.amountCents, 0); };
    expect(await Promise.all(['489100', '750000', '650000', '453100'].map(sum))).toEqual([4_731 - 12_811, -4_731, 18_301, -5_490]);
    // The entry is not part of its own balance, but is part of the next year.
    expect(await get(A)).toMatchObject({ endCents: -500_000, debitInterestCents: 4_731, creditInterestCents: 18_301, entry: { status: 'posted', outdated: false } });
    expect(await get(A, 2026)).toMatchObject({ openingCents: -500_000 + 4_731 - 12_811 });
    // The withholding tax does not end up among the wages.
    expect((await getPayroll(A.ctx, { year: 2025 })).rows.find((r) => r.key === '453000')).toMatchObject({ openingCents: 0 });
  });

  it('says so when the balance changes afterwards, and starts over after a reversal', async () => {
    await manual(A, '2025-12-01', [['489100', 100_000], ['550000', -100_000]]);
    const v = await get(A);
    expect(v.entry).toMatchObject({ outdated: true, creditInterestCents: 18_301 });
    expect(v.notices.join(' ')).toContain('veranderd sinds de boeking');
    await reverseManualEntry(A.ctx, { id: v.entry!.manualEntryId, date: '2025-12-31' });
    expect(await get(A)).toMatchObject({ entry: null, endCents: -400_000 });
    expect(await finding(A)).toBeDefined();
    const again = await createInterestDraft(A.ctx, { year: 2025, debitRateBps: 0, creditRateBps: 400 });
    expect(again).toMatchObject({ debitInterestCents: 0, benefitCents: 4_640 });
    // A choice for 0% is not interest: the check stays until somebody explains it.
    expect(await finding(A)).toBeDefined();
    await deleteManualEntryDraft(A.ctx, { id: again.entry!.manualEntryId });
    expect((await get(A)).entry).toBeNull();
  });
});

describe('what it refuses', () => {
  it('a year without a known rate, until the user gives one', async () => {
    const v = await get(A, 2026);
    expect(v).toMatchObject({ referenceRateBps: null, debitRateBps: null, debitInterestCents: null });
    // 2020 is known, and its director owed nothing.
    expect(await get(A, 2020)).toMatchObject({ referenceRateBps: 1020, debitDays: 0, periods: [{ days: 366 }] });
    await expect(createInterestDraft(A.ctx, { year: 2025, creditRateBps: 400 })).rejects.toThrow('rentevoet voor de debetstand');
    await expect(createInterestDraft(A.ctx, { year: 2025, debitRateBps: 0 })).rejects.toThrow('geen rente te boeken');
    await expect(createInterestDraft(A.ctx, { year: 2099, debitRateBps: 1 })).rejects.toThrow('vanaf 31 december');
  });

  it('a closed year', async () => {
    await manual(B, '2024-03-01', [['489100', 100_000], ['550000', -100_000]]);
    for (const quarter of [1, 2, 3, 4] as const) await closeVatPeriod(B.ctx, { year: 2024, quarter });
    await closeFiscalYear(B.ctx, { year: 2024 });
    await expect(createInterestDraft(B.ctx, { year: 2024, debitRateBps: 625 })).rejects.toThrow('afgesloten');
  });

  it('an administration without this account, and a Dutch one', async () => {
    const sole = await createBelgianTenant('Rekening-courant eenmanszaak');
    expect(await get(sole)).toMatchObject({ available: false, periods: [] });
    await expect(createInterestDraft(sole.ctx, { year: 2025, debitRateBps: 557 })).rejects.toMatchObject({ code: 'validation' });
    const dutch = await createTenant('Rekening-courant NL');
    await expect(get(dutch)).rejects.toThrow();
    expect((await getYearCheck(dutch.ctx, { year: 2025 })).steps.flatMap((s) => s.findings.map((f) => f.key))).not.toContain('current_account_interest');
    expect((await get(B)).openingCents).toBe(100_000);
  });
});
