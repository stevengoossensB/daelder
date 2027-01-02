import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { chartOf, legalFormProfile } from '../../src/core/legal-form-profiles';
import { BELGIAN_SUPPORTED_LEGAL_FORMS, SUPPORTED_LEGAL_FORMS } from '../../src/core/legal-forms';
import { completeOnboarding, getAdministration } from '../../src/services/administration';
import { confirmRuleProposals, createBankAccount, createBookingRule, importBankFile, listBankTransactions } from '../../src/services/bank';
import { closeFiscalYear } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { createLedgerAccount, listLedgerAccounts } from '../../src/services/ledger-accounts';
import { confirmLedgerImport, uploadLedgerFile } from '../../src/services/ledger-import';
import { createManualEntryDraft, getManualEntry, listManualEntries, postManualEntry, reverseManualEntry } from '../../src/services/manual-entries';
import { getBalanceSheet, getDashboardView, getYearOverview } from '../../src/services/reports';
import { createResultAppropriationDraft, getResultAppropriation } from '../../src/services/result-appropriation';
import { ownerDb } from '../../src/db/admin';
import { reopenPeriod } from '../../src/services/reopen';
import { accountId, asOwner, createTenant, ownerUrl } from '../helpers/db';
import { ingCsv } from '../helpers/bank';
import { suggestedMapping } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';
import { createPrivateLimited } from '../helpers/private-limited';

// PLAN.md fase 11: the bv in the services and the database, next to the worked out administrations in tests/mcp.

const bv = (name: string) => createPrivateLimited({ name, vatPeriod: 'none' });
async function post(ctx: Ctx, date: string, lines: [string, number][]) {
  const draft = await createManualEntryDraft(ctx, { date, description: 'Boeking', lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(ctx.administrationId, code), amountCents }))) });
  return postManualEntry(ctx, { id: draft.id });
}

async function reopen(ctx: Ctx, year: number) {
  const { db, close } = ownerDb(ownerUrl());
  try {
    await reopenPeriod(db, { administrationId: ctx.administrationId, email: `${ctx.userId}@example.test`, reason: 'Vergeten kosten', target: { kind: 'year', year } }, { confirm: true });
  } finally {
    await close();
  }
}

describe('the setup of a bv', () => {
  it('gives a new administration exactly the chart of a bv', async () => {
    const ctx = await bv('Schema');
    expect((await getAdministration(ctx)).legalForm).toBe('private_limited');
    const { items } = await listLedgerAccounts(ctx, { includeArchived: true });
    expect(items.map((a) => [a.code, a.name, a.type, a.systemRole])).toEqual(chartOf(legalFormProfile('private_limited')).map((a) => [a.code, a.name, a.type, a.systemRole]));
  });

  it('archives the unused equity of an administration that had the chart of the eenmanszaak', async () => {
    const t = await createTenant('Bestaand zonder boekingen');
    await completeOnboarding(t.ctx, { legalForm: 'private_limited' });
    const r = await asOwner<{ code: string; archived: boolean }>(`select code, archived_at is not null as archived from ledger_accounts where administration_id = $1 and type = 'equity' order by code`, [t.administrationId]);
    expect(r.rows.map((a) => [a.code, a.archived])).toEqual([...['0500', '0510', '0520', '0530'].map((c) => [c, true]), ...['0600', '0610', '0620', '0630', '0640', '0650', '0660'].map((c) => [c, false])]);
  });

  it('an equity account from before the choice of a bv keeps its balance at the year closing (issue 26)', async () => {
    const t = await createTenant('Agio van voor de keuze');
    await createLedgerAccount(t.ctx, { code: '0540', name: 'Agio', type: 'equity' });
    await completeOnboarding(t.ctx, { legalForm: 'private_limited', vatPeriod: 'none' });
    await post(t.ctx, '2024-02-01', [['1000', 1000000], ['0540', -1000000]]);
    await post(t.ctx, '2024-03-01', [['4930', 5000], ['1000', -5000]]);
    await closeFiscalYear(t.ctx, { year: 2024 });
    const cents = Object.fromEntries((await getBalanceSheet(t.ctx, { date: '2024-12-31' })).equity.map((a) => [a.code, a.amountCents]));
    expect(cents).toMatchObject({ '0540': 1000000, '0660': -5000 });
  });

  it('an equity account of the user stays after the year closing', async () => {
    const ctx = await bv('Eigen reserve');
    const own = await createLedgerAccount(ctx, { code: '0655', name: 'Reserve onderhoud', type: 'equity' });
    const r = await asOwner<{ closes: boolean }>('select closes_at_year_end as closes from ledger_accounts where id = $1', [own.id]);
    expect(r.rows).toEqual([{ closes: false }]);
  });
});

describe('the database', () => {
  it('knows the same legal forms as the app, per country', async () => {
    const r = await asOwner<{ def: string }>(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'administrations_legal_form_check'`);
    expect([...r.rows[0]!.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort()).toEqual([...SUPPORTED_LEGAL_FORMS, ...BELGIAN_SUPPORTED_LEGAL_FORMS].sort());
  });

  it('keeps the roles of a bv on accounts of their type', async () => {
    const t = await createTenant('Rollen');
    for (const [role, type] of [['other_reserves', 'liability'], ['shareholder_current_account', 'equity'], ['dividend_payable', 'asset'], ['corporate_income_tax', 'revenue']]) {
      await expect(asOwner(`insert into ledger_accounts (administration_id, code, name, type, system_role, closes_at_year_end) values ($1, 'T1', 'x', $2, $3, $2 = 'revenue')`, [t.administrationId, type, role]), role).rejects.toThrow(/private_limited_role_check/);
    }
  });
});

describe('the appropriation', () => {
  it('only sees its own administration', async () => {
    const [a, b] = [await bv('Bv A'), await bv('Bv B')];
    for (const ctx of [a, b]) {
      await post(ctx, '2024-06-01', [['1000', 5000], ['8900', -5000]]);
      await closeFiscalYear(ctx, { year: 2024 });
    }
    const foreign = await accountId(b.administrationId, '0640');
    await expect(createResultAppropriationDraft(a, { year: 2024, date: '2025-05-01', reserves: [{ ledgerAccountId: foreign, amountCents: 100 }] })).rejects.toMatchObject({ code: 'validation' });
    await createResultAppropriationDraft(a, { year: 2024, date: '2025-05-01' });
    expect((await getResultAppropriation(b, { year: 2024 })).draftId).toBeNull();
    expect((await listManualEntries(b)).items.filter((m) => m.status === 'draft')).toEqual([]);
    await expect(createResultAppropriationDraft({ ...a, administrationId: b.administrationId }, { year: 2024, date: '2025-05-01' })).rejects.toMatchObject({ code: expect.stringMatching(/not_found|forbidden/) });
  });

  it('does not put profit on share capital or share premium (B152)', async () => {
    const ctx = await bv('Kapitaal');
    await post(ctx, '2024-06-01', [['1000', 5000], ['8900', -5000]]);
    await closeFiscalYear(ctx, { year: 2024 });
    const own = await createLedgerAccount(ctx, { code: '0545', name: 'Agio', type: 'equity' });
    const offered = (await getResultAppropriation(ctx, { year: 2024 })).reserves.map((r) => r.code);
    expect(offered).toEqual(['0620', '0630', '0640']);
    for (const id of [await accountId(ctx.administrationId, '0600'), await accountId(ctx.administrationId, '0610'), own.id]) {
      await expect(createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-01', reserves: [{ ledgerAccountId: id, amountCents: 100 }] })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('notariële akte') });
    }
  });

  it('makes one draft when two calls run at once', async () => {
    const ctx = await bv('Tegelijk');
    await post(ctx, '2024-06-01', [['1000', 5000], ['8900', -5000]]);
    await closeFiscalYear(ctx, { year: 2024 });
    const both = await Promise.allSettled([1, 2].map(() => createResultAppropriationDraft({ ...ctx, requestId: randomUUID() }, { year: 2024, date: '2025-05-01' })));
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'conflict' });
  });

  it('leaves out the result of a later closed year, and appropriates an opening result from before the bookkeeping', async () => {
    const ctx = await bv('Twee jaren');
    // From the old package: the result of 2023 is on the account, and was never closed here.
    await post(ctx, '2024-01-01', [['1000', 1500], ['0600', -500], ['0660', -1000]]);
    await post(ctx, '2024-06-01', [['1000', 200], ['8900', -200]]);
    await closeFiscalYear(ctx, { year: 2024 });
    await post(ctx, '2025-06-01', [['1000', 30], ['8900', -30]]);
    await closeFiscalYear(ctx, { year: 2025 });
    expect(await getResultAppropriation(ctx, { year: 2023 })).toMatchObject({ yearClosed: true, resultCents: 1000 });
    expect(await getResultAppropriation(ctx, { year: 2024 })).toMatchObject({ resultCents: 1200, otherReservesCents: 0, draftId: null });
    const first = await createResultAppropriationDraft(ctx, { year: 2024, date: '2026-02-01' });
    expect(first.debitCents).toBe(1200);
    await postManualEntry(ctx, { id: first.id });
    const second = await createResultAppropriationDraft(ctx, { year: 2025, date: '2026-02-02' });
    expect(second.debitCents).toBe(30);
    expect(await getResultAppropriation(ctx, { year: 2025 })).toMatchObject({ draftId: second.id });
  });

  it('survives reopening and closing the year again', async () => {
    const ctx = await bv('Heropend');
    await post(ctx, '2024-06-01', [['1000', 5000], ['8900', -5000]]);
    await closeFiscalYear(ctx, { year: 2024 });
    await postManualEntry(ctx, { id: (await createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-01' })).id });
    await reopen(ctx, 2024);
    await expect(createResultAppropriationDraft(ctx, { year: 2024, date: '2025-06-01' })).rejects.toMatchObject({ message: expect.stringContaining('Sluit eerst boekjaar 2024') });
    await post(ctx, '2024-07-01', [['4900', 800], ['1000', -800]]);
    await closeFiscalYear(ctx, { year: 2024 });
    // 4200 instead of 5000: the difference is left on the account, as a loss to take from the reserves.
    expect((await getResultAppropriation(ctx, { year: 2024 })).resultCents).toBe(-800);
  });
});

describe('a result that is already appropriated', () => {
  async function closedYear(name: string) {
    const ctx = await bv(name);
    await post(ctx, '2024-06-01', [['1000', 5000], ['8900', -5000]]);
    await closeFiscalYear(ctx, { year: 2024 });
    return ctx;
  }

  it('is not divided again with an earlier date, but can be after a reversal', async () => {
    const ctx = await closedYear('Eerdere datum');
    const first = await createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-15', dividendWithTaxCents: 1000 });
    expect(first.warnings.map((w) => w.code)).toEqual(['dividend_tax_due']);
    expect((await postManualEntry(ctx, { id: first.id })).warnings).toEqual([]);
    expect((await getResultAppropriation(ctx, { year: 2024 })).resultCents).toBe(0);
    await expect(createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-10' })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('Na 10-05-2025 is er al') });
    await reverseManualEntry(ctx, { id: first.id, date: '2025-05-20' });
    expect((await getResultAppropriation(ctx, { year: 2024 })).resultCents).toBe(5000);
    expect((await createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-20' })).debitCents).toBe(5000);
  });

  it('is not mistaken for a loss of the earlier year', async () => {
    const ctx = await closedYear('Twee jaren samen');
    await post(ctx, '2025-06-01', [['1000', 300], ['8900', -300]]);
    await closeFiscalYear(ctx, { year: 2025 });
    await postManualEntry(ctx, { id: (await createResultAppropriationDraft(ctx, { year: 2025, date: '2026-05-01' })).id });
    expect(await getResultAppropriation(ctx, { year: 2024 })).toMatchObject({ resultCents: 0, appropriateWithYear: 2025 });
    await expect(createResultAppropriationDraft(ctx, { year: 2024, date: '2026-06-01' })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('via boekjaar 2025') });
    expect(await getResultAppropriation(ctx, { year: 2025 })).toMatchObject({ resultCents: 0, appropriateWithYear: null });
  });

  it('warns when the books changed between the draft and making it final', async () => {
    const ctx = await closedYear('Tussentijds gewijzigd');
    const draft = await createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-15' });
    expect((await getManualEntry(ctx, draft.id)).warnings).toEqual([]);
    await post(ctx, '2025-03-01', [['0660', 1000], ['0650', -1000]]);
    expect((await getManualEntry(ctx, draft.id)).warnings.map((w) => w.code)).toEqual(['unappropriated_result_differs']);
    expect((await postManualEntry(ctx, { id: draft.id })).warnings.map((w) => w.code)).toEqual(['unappropriated_result_differs']);
  });

  it('warns when the draft is made final while the year is reopened', async () => {
    const ctx = await closedYear('Concept bij heropend jaar');
    const draft = await createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-15' });
    await reopen(ctx, 2024);
    expect((await getManualEntry(ctx, draft.id)).warnings.map((w) => w.code)).toEqual(['result_year_reopened']);
    expect((await postManualEntry(ctx, { id: draft.id })).warnings.map((w) => w.code)).toEqual(['result_year_reopened']);
  });

  it('gives no notice on 31 December for a year that is appropriated', async () => {
    const ctx = await closedYear('Oudjaarsdag');
    await postManualEntry(ctx, { id: (await createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-15' })).id });
    await post(ctx, '2025-06-01', [['1000', 300], ['8900', -300]]);
    const codes = async (date: string) => (await getDashboardView(ctx, { date })).notices!.map((n) => n.code);
    for (const date of ['2025-05-14', '2026-01-01']) expect([date, await codes(date)]).toEqual([date, ['annual_accounts']]);
    for (const date of ['2025-05-15', '2025-12-30', '2025-12-31']) expect([date, await codes(date)]).toEqual([date, []]);
    await closeFiscalYear(ctx, { year: 2025 });
    expect(await codes('2025-12-31')).toEqual([]);
    expect(await codes('2026-01-01')).toEqual(['annual_accounts']);
  });
});

describe('the notice about the annual accounts (B249)', () => {
  const profit = (ctx: Ctx, year: number, cents: number) => post(ctx, `${year}-06-01`, [['1000', cents], ['8900', -cents]]);
  const appropriate = async (ctx: Ctx, year: number, date: string) => postManualEntry(ctx, { id: (await createResultAppropriationDraft(ctx, { year, date })).id });
  const notice = async (ctx: Ctx, date: string) => {
    const found = (await getDashboardView(ctx, { date })).notices!.filter((n) => n.code === 'annual_accounts');
    expect(found.length).toBeLessThan(2);
    return found[0]?.message ?? null;
  };

  it('names last year and its terms, closed or not', async () => {
    const ctx = await bv('Vorig jaar open');
    await profit(ctx, 2024, 5000);
    const expected = /^Het resultaat van 2024 is nog niet bestemd\. Zonder uitstel moet de jaarrekening uiterlijk 31 juli 2025 zijn vastgesteld .*zonder uitstel uiterlijk 8 juni 2025 en met uitstel uiterlijk 8 november 2025\. In andere gevallen is deponeren met uitstel uiterlijk 31 december 2025\./;
    expect(await notice(ctx, '2024-12-31')).toBeNull();
    expect(await notice(ctx, '2025-02-01')).toMatch(expected);
    await closeFiscalYear(ctx, { year: 2024 });
    expect(await notice(ctx, '2025-02-01')).toMatch(expected);
    expect(await notice(ctx, '2025-09-01')).toContain('zonder uitstel vast te stellen is voorbij: dat was 31 juli 2025.');
  });

  it('names the oldest year with terms that are over, until it is appropriated', async () => {
    const ctx = await bv('Ouder jaar open');
    for (const [year, cents] of [[2024, 5000], [2025, 300]] as const) {
      await profit(ctx, year, cents);
      await closeFiscalYear(ctx, { year });
    }
    const both = await notice(ctx, '2026-02-01');
    expect(both).toMatch(/^Het resultaat van 2024 is nog niet bestemd\. Dat van 2025 ook niet\. De termijnen voor de jaarrekening van 2024 zijn voorbij\. Zonder uitstel moest ze uiterlijk 31 juli 2025 .*8 juni 2025.*8 november 2025.*31 december 2025/);
    expect(both).not.toMatch(/moet |2026/);

    await appropriate(ctx, 2024, '2026-02-02');
    expect(await notice(ctx, '2026-02-01')).toBe(both);
    const last = await notice(ctx, '2026-02-02');
    expect(last).toMatch(/^Het resultaat van 2025 is nog niet bestemd\. Zonder uitstel moet de jaarrekening uiterlijk 31 juli 2026 /);
    expect(last).not.toContain('2024');
    await appropriate(ctx, 2025, '2026-02-03');
    expect(await notice(ctx, '2026-02-03')).toBeNull();
  });

  it('knows the year again after the appropriation is reversed', async () => {
    const ctx = await bv('Bestemming teruggedraaid');
    await profit(ctx, 2024, 5000);
    await closeFiscalYear(ctx, { year: 2024 });
    const { id } = await appropriate(ctx, 2024, '2025-05-15');
    expect(await notice(ctx, '2025-05-19')).toBeNull();
    await reverseManualEntry(ctx, { id, date: '2025-05-20' });
    expect(await notice(ctx, '2025-05-20')).toMatch(/^Het resultaat van 2024 /);
  });

  it('agrees with the balance sheet and the appropriation about a profit and an equal loss', async () => {
    const ctx = await bv('Winst en verlies');
    for (const [year, cents] of [[2024, 300], [2025, -300]] as const) {
      await profit(ctx, year, cents);
      await closeFiscalYear(ctx, { year });
    }
    expect(await notice(ctx, '2026-02-01')).toBeNull();
    expect((await getBalanceSheet(ctx, { date: '2026-02-01' })).beforeAppropriation).toBe(false);
    expect((await getResultAppropriation(ctx, { year: 2025 })).resultCents).toBe(0);
  });

  it('names no year when it is not known', async () => {
    const unknown = 'Op Onverdeeld resultaat blijft een bedrag staan dat bij geen jaar in de boeken past. Daelder kan daarom niet zien van welk jaar er nog een resultaat moet worden bestemd, en noemt geen termijnen voor de jaarrekening.';
    // On the account from before the bookkeeping.
    const old = await bv('Resultaat van voor de start');
    await post(old, '2024-01-01', [['1000', 1500], ['0600', -500], ['0660', -1000]]);
    expect(await notice(old, '2024-02-01')).toBe(unknown);

    // More was taken than there was: no result waits, so there is no notice.
    const more = await bv('Te veel bestemd');
    await profit(more, 2024, 5000);
    await closeFiscalYear(more, { year: 2024 });
    await post(more, '2025-05-15', [['0660', 6000], ['0650', -6000]]);
    expect(await notice(more, '2025-05-15')).toBeNull();
  });

  it('takes the oldest result first when a part is appropriated', async () => {
    const part = await bv('Deel bestemd');
    for (const [year, cents] of [[2024, 5000], [2025, 300]] as const) {
      await profit(part, year, cents);
      await closeFiscalYear(part, { year });
    }
    await post(part, '2026-02-02', [['0660', 300], ['0650', -300]]);
    expect(await notice(part, '2026-02-02')).toMatch(/^Het resultaat van 2024 is nog niet bestemd\. Dat van 2025 ook niet\./);
    expect((await getResultAppropriation(part, { year: 2024 })).appropriateWithYear).toBe(2025);
  });
});

describe('a booking rule for the shareholder', () => {
  it('proposes and books on the current account of the shareholder', async () => {
    const ctx = await bv('Regel aandeelhouder');
    const iban = 'NL13TEST0123456789';
    await createBankAccount(ctx, { iban, name: 'Bank', ledgerAccountId: await accountId(ctx.administrationId, '1000') });
    await createBookingRule(ctx, { name: 'Aandeelhouder', matchField: 'counterparty_name', matchValue: 'aandeelhouder', action: 'private' });
    await importBankFile(ctx, { filename: 'bank.csv', bytes: ingCsv(iban, [{ date: '2026-02-01', amountCents: -2500, name: 'De aandeelhouder' }], 0) });
    const { items } = await listBankTransactions(ctx, { status: 'unprocessed' });
    await confirmRuleProposals(ctx, { ids: items.map((i) => i.id) });
    expect((await getBalanceSheet(ctx, { date: '2026-02-01' })).balances).toEqual({ '1000': -2500, '1200': 2500 });
  });
});

describe('signals', () => {
  it('reports a debt of the shareholder near and above the limit', async () => {
    const ctx = await bv('Excessief lenen');
    await post(ctx, '2026-02-01', [['1200', 40_000_000], ['1000', -40_000_000]]);
    await post(ctx, '2026-03-01', [['1200', 11_000_000], ['1000', -11_000_000]]);
    const notice = async (date: string) => (await getDashboardView(ctx, { date })).notices!.find((n) => n.code === 'excessive_loan')?.message ?? null;
    expect(await notice('2026-01-31')).toBeNull();
    expect(await notice('2026-02-28')).toContain('in de buurt van');
    expect(await notice('2026-03-31')).toContain('boven de grens');
    expect(await notice('2028-01-01')).toContain('EUR 340.000,00');
  });
});

describe('the import of a bv auditfile', () => {
  it('puts capital and reserves on their own accounts, and closes to Onverdeeld resultaat', async () => {
    const ctx = await createPrivateLimited({ name: 'Import', vatPeriod: 'none' });
    const extra = [['0501', 'Geplaatst kapitaal', 'BEivGokGea'], ['0502', 'Overige reserves', 'BEivOvrOrs'], ['0503', 'Winst', 'BEivOreOvw'], ['0600', 'Rekening-courant DGA', 'BSchOvsRcb'], ['1000', 'Kas', 'BLimKas']]
      .map(([id, d, rgs]) => `<ledgerAccount><accID>${id}</accID><accDesc>${d}</accDesc><accTp>B</accTp><RGScode>${rgs}</RGScode></ledgerAccount>`).join('');
    const file = miniXaf({ opening: [['1000', 30000], ['0501', -10000], ['0502', -12000], ['0503', -3000], ['0600', -5000]], txs: [{ date: '2025-05-01', lines: [['1000', 700], ['8000', -700]] }] });
    const bytes = new TextEncoder().encode(new TextDecoder().decode(file).replace('</generalLedger>', `${extra}</generalLedger>`));
    const preview = await uploadLedgerFile(ctx, { filename: 'bv.xaf', bytes });
    await confirmLedgerImport(ctx, { documentId: preview.documentId, ...suggestedMapping(preview) });
    await closeFiscalYear(ctx, { year: 2025 });
    // The profit in the opening balance is not of 2025, and the file does not say which year it is of (B249).
    expect((await getDashboardView(ctx, { date: '2026-02-01' })).notices).toMatchObject([{ code: 'annual_accounts', message: expect.stringMatching(/^Op Onverdeeld resultaat blijft een bedrag staan/) }]);
    const b = await getBalanceSheet(ctx, { date: '2025-12-31' });
    expect(Object.fromEntries(b.equity.map((r) => [r.code, r.amountCents]))).toEqual({ '0600': 10000, '0650': 12000, '0660': 3700 });
    expect(b.balances['1200']).toBe(-5000);
    expect((await getYearOverview(ctx, { year: 2025 })).profitAndLoss.resultBeforeTaxCents).toBe(700);
  });
});
