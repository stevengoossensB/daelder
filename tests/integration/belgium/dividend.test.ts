import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { getAnnualAccounts } from '../../../src/services/belgium/annual-accounts';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { getCorporateTax } from '../../../src/services/belgium/corporate-tax';
import { createDividendDraft, createDividendGrantDraft, getDividend, saveDividendDocuments } from '../../../src/services/belgium/dividend';
import { closeFiscalYear } from '../../../src/services/closing';
import { createManualEntryDraft, deleteManualEntryDraft, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { getProfitAndLoss } from '../../../src/services/reports';
import { createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant } from '../../helpers/db';

// BE95: from the net asset test to the withholding tax, next to the annual accounts (BE34) and the corporate tax (BE36).

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const id = (t: Tenant, code: string) => accountId(t.administrationId, code);
async function manual(t: Tenant, date: string, lines: [string, number][]) {
  const d = await createManualEntryDraft(t.ctx, { date, description: 'Beweging', lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await id(t, code), amountCents }))) });
  return postManualEntry(t.ctx, { id: d.id });
}
async function linesOf(t: Tenant, manualEntryId: string) {
  const { rows } = await asOwner<{ code: string; amount: string }>(
    `select a.code, l.amount_cents::text as amount from journal_entries e join journal_lines l on l.entry_id = e.id join ledger_accounts a on a.id = l.ledger_account_id where e.administration_id = $1 and e.manual_entry_id = $2 order by l.line_no`, [t.administrationId, manualEntryId]);
  return rows.map((r) => [r.code, Number(r.amount)]);
}
const STATEMENT = { name: 'Voorbeeld Bestuurder', on: '2026-06-20', text: 'Genoeg geld en ontvangsten voor de volgende twaalf maanden.' };

beforeAll(async () => {
  A = await createBelgianTenant('Dividend A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Dividend B', 'owner', { legalForm: 'company' });
  // Contribution of 500,00, reserves of 400,00 and a result carried forward of 100,00; a profit of 1.000,00 in 2025.
  await manual(A, '2024-12-31', [['570000', 100_000], ['111000', -50_000], ['133000', -40_000], ['140000', -10_000]]);
  await manual(A, '2025-06-30', [['570000', 100_000], ['700000', -100_000]]);
});

describe('a dividend over a year', () => {
  it('shows the net asset test and refuses more than it allows', async () => {
    const v = await getDividend(A.ctx, { year: 2025 });
    expect(v).toMatchObject({ date: '2025-12-31', legalForm: 'bv', tests: { netAssets: true, liquidity: true }, resultCents: 100_000, availableCents: 110_000, roomCents: 150_000, legalReserveProposalCents: 0, netAssets: { netCents: 200_000, unavailableCents: 50_000, cashCents: 200_000 }, items: [] });
    const reserve = await id(A, '133000');
    await expect(createDividendDraft(A.ctx, { year: 2025, date: '2025-12-31', dividendCents: 120_000 })).rejects.toThrow('overgedragen winst');
    await expect(createDividendDraft(A.ctx, { year: 2025, date: '2025-12-31', dividendCents: 120_000, unavailableCents: 100_000, reserves: [{ ledgerAccountId: reserve, amountCents: -20_000 }] })).rejects.toThrow('nettoactieftest slaagt niet');
    await expect(createDividendDraft(A.ctx, { year: 2025, date: '2025-12-31', dividendCents: 1_000, reserves: [{ ledgerAccountId: reserve, amountCents: -40_001 }] })).rejects.toThrow('staat maar');
    await expect(createDividendDraft(A.ctx, { year: 2025, date: '2025-12-31', dividendCents: 1_000, reserves: [{ ledgerAccountId: await id(A, '111000'), amountCents: -1 }] })).rejects.toThrow('reserverekening');
    expect((await getDividend(A.ctx, { year: 2025, unavailableCents: 250_000 })).notices.join(' ')).toContain('nettoactieftest slaagt niet');
    expect((await getDividend(A.ctx, { year: 2025, legalForm: 'nv' })).legalReserveProposalCents).toBe(0);
  });

  it('agrees with the annual accounts and the corporate tax, before and after closing', async () => {
    const reserves = [{ ledgerAccountId: await id(A, '130000'), amountCents: 5_000 }, { ledgerAccountId: await id(A, '133000'), amountCents: 15_000 }];
    const first = await createDividendDraft(A.ctx, { year: 2025, date: '2025-12-31', dividendCents: 60_000, reserves });
    await expect(createDividendDraft(A.ctx, { year: 2025, date: '2025-12-31', dividendCents: 1 })).rejects.toMatchObject({ code: 'conflict' });
    // A draft that is deleted is gone here too.
    await deleteManualEntryDraft(A.ctx, { id: first.items[0]!.manualEntryId });
    expect((await getDividend(A.ctx, { year: 2025 })).items).toEqual([]);
    const taxBefore = (await getCorporateTax(A.ctx, { year: 2025 })).taxableCents;
    const { items } = await createDividendDraft(A.ctx, { year: 2025, date: '2025-12-31', dividendCents: 60_000, reserves });
    const item = items[0]!;
    expect(item).toMatchObject({ status: 'draft', netAssetsCents: 200_000, unavailableCents: 55_000, grant: null });
    expect(item.report).toContain('ONTWERP');
    const grant = { year: 2025, id: item.id, grantedOn: '2026-07-01', parts: [{ kind: 'reduced' as const, cents: 60_000 }], statement: STATEMENT };
    await expect(createDividendGrantDraft(A.ctx, grant)).rejects.toThrow('definitief');
    await postManualEntry(A.ctx, { id: item.manualEntryId });
    expect(await linesOf(A, item.manualEntryId)).toEqual([['692000', 5_000], ['130000', -5_000], ['692100', 15_000], ['133000', -15_000], ['694000', 60_000], ['471000', -60_000]]);

    const check = async () => {
      const accounts = await getAnnualAccounts(A.ctx, { year: 2025 });
      const rubric = (code: string) => accounts.rubrics.find((r) => r.code === code)?.currentCents;
      // The model of a bv has no legal reserve: 130 comes under the reserves by the articles (BE112).
      expect([rubric('9905'), rubric('694/7'), rubric('14'), rubric('1311'), rubric('133')]).toEqual([100_000, 60_000, 30_000, 5_000, 55_000]);
      expect(accounts.warnings.join(' ')).not.toContain('volgt niet uit het resultaat');
      const tax = await getCorporateTax(A.ctx, { year: 2025 });
      // Paying out does not change what is taxed.
      expect(tax.taxableCents).toBe(taxBefore);
      expect((await getProfitAndLoss(A.ctx, { from: '2025-01-01', to: '2025-12-31' })).resultCents).toBe(100_000);
    };
    await check();
    await closeVatPeriod(A.ctx, { year: 2024, quarter: 4 });
    await closeFiscalYear(A.ctx, { year: 2024 });
    for (const quarter of [1, 2, 3, 4]) await closeVatPeriod(A.ctx, { year: 2025, quarter });
    expect((await closeFiscalYear(A.ctx, { year: 2025 })).resultCents).toBe(100_000);
    await check();
    await expect(createDividendDraft(A.ctx, { year: 2025, date: '2025-12-31', dividendCents: 1_000 })).rejects.toThrow('afgesloten');
  });

  it('withholds the tax on the day of granting, after the statement about the liquidity', async () => {
    const item = (await getDividend(A.ctx, { year: 2025 })).items[0]!;
    const grant = { year: 2025, id: item.id, grantedOn: '2026-07-01', parts: [{ kind: 'reduced' as const, cents: 40_000 }, { kind: 'ordinary' as const, cents: 20_000 }] };
    await expect(createDividendGrantDraft(A.ctx, grant)).rejects.toThrow('liquiditeitstest');
    await expect(createDividendGrantDraft(A.ctx, { ...grant, statement: { ...STATEMENT, on: '2026-07-02' } })).rejects.toThrow('voor de toekenning');
    await expect(createDividendGrantDraft(A.ctx, { ...grant, statement: STATEMENT, parts: grant.parts.slice(1) })).rejects.toThrow('niet gelijk');
    const done = await createDividendGrantDraft(A.ctx, { ...grant, statement: STATEMENT });
    expect(done.grant).toMatchObject({ withheldCents: 7_200 + 6_000, netCents: 46_800, returnBefore: '2026-07-16', status: 'draft' });
    await postManualEntry(A.ctx, { id: done.grant!.manualEntryId! });
    expect(await linesOf(A, done.grant!.manualEntryId!)).toEqual([['471000', 13_200], ['453100', -13_200]]);
    await expect(createDividendGrantDraft(A.ctx, { ...grant, statement: STATEMENT })).rejects.toMatchObject({ code: 'conflict' });
    await reverseManualEntry(A.ctx, { id: done.grant!.manualEntryId!, date: '2026-07-01' });
    expect((await getDividend(A.ctx, { year: 2025 })).items[0]!.grant).toBeNull();
    const text = await saveDividendDocuments(A.ctx, { year: 2025, id: item.id, minutes: 'Eigen tekst' });
    expect([text.minutes, text.report]).toEqual(['Eigen tekst', item.report]);
  });

  it('can pay out during the next year, without the profit of that year', async () => {
    await manual(A, '2026-02-01', [['570000', 500_000], ['700000', -500_000]]);
    const v = await getDividend(A.ctx, { year: 2026, date: '2026-03-01' });
    expect(v).toMatchObject({ availableCents: 30_000, resultCents: 500_000 });
    await expect(createDividendDraft(A.ctx, { year: 2026, date: '2026-03-01', dividendCents: 30_001 })).rejects.toThrow('overgedragen winst');
    const made = await createDividendDraft(A.ctx, { year: 2026, date: '2026-03-01', dividendCents: 30_000, legalForm: 'nv' });
    expect(made.items[0]).toMatchObject({ report: null, legalForm: 'nv' });
    await postManualEntry(A.ctx, { id: made.items[0]!.manualEntryId });
    expect(await getDividend(A.ctx, { year: 2026, date: '2026-03-01' })).toMatchObject({ availableCents: 0 });
    // An nv has no liquidity test, and a parent company can be exempt: nothing to book then.
    const done = await createDividendGrantDraft(A.ctx, { year: 2026, id: made.items[0]!.id, grantedOn: '2026-03-02', parts: [{ kind: 'exempt', cents: 30_000 }] });
    expect(done.grant).toMatchObject({ withheldCents: 0, manualEntryId: null, status: null });
  });
});

describe('the boundaries', () => {
  it('keeps every administration to itself', async () => {
    const item = (await getDividend(A.ctx, { year: 2025 })).items[0]!;
    expect((await getDividend(B.ctx, { year: 2025 })).items).toEqual([]);
    await expect(saveDividendDocuments(B.ctx, { year: 2025, id: item.id, minutes: 'x' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(createDividendDraft(B.ctx, { year: 2025, date: '2025-12-31', dividendCents: 0, reserves: [{ ledgerAccountId: await id(A, '133000'), amountCents: 1 }] })).rejects.toMatchObject({ code: 'validation' });
  });
  it('is only for a Belgian company', async () => {
    const nl = await createTenant('Dividend NL');
    const sole = await createBelgianTenant('Dividend eenmanszaak');
    for (const t of [nl, sole]) await expect(getDividend(t.ctx, { year: 2025 })).rejects.toMatchObject({ code: 'validation' });
  });
});
