import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { completeOnboarding } from '../../src/services/administration';
import { closeFiscalYear } from '../../src/services/closing';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { reopenPeriod } from '../../src/services/reopen';
import { getBalanceSheet, getLedgerAccountStatement, getProfitAndLoss, getTrialBalance } from '../../src/services/reports';
import { accountId, createTenant, ownerUrl } from '../helpers/db';

// The trial balance and the ledger card before closing and as booked (PLAN.md fase 27 punt 7, B236).

let T: Awaited<ReturnType<typeof createTenant>>;

async function post(date: string, lines: [string, number][]) {
  const draft = await createManualEntryDraft(T.ctx, { date, description: `Boeking ${date}`, lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(T.administrationId, code), amountCents }))) });
  await postManualEntry(T.ctx, { id: draft.id });
}

/** Opening, debit, credit and closing per account code, with the row of earlier years under its own name. */
async function rows(year: number, view?: 'before_closing' | 'as_booked') {
  const tb = await getTrialBalance(T.ctx, { year, view });
  const all = [...tb.items, ...(tb.earlierYearsResult ? [{ code: 'eerdere jaren', ...tb.earlierYearsResult }] : [])];
  expect(all.reduce((s, r) => s + r.openingBalanceCents, 0)).toBe(0);
  expect(all.reduce((s, r) => s + r.closingBalanceCents, 0)).toBe(0);
  for (const r of tb.items) {
    const card = await getLedgerAccountStatement(T.ctx, { ledgerAccountId: r.accountId, year, view });
    expect([card.view, card.openingBalanceCents, card.debitCents, card.creditCents, card.closingBalanceCents], r.code).toEqual([tb.view, r.openingBalanceCents, r.debitCents, r.creditCents, r.closingBalanceCents]);
  }
  return Object.fromEntries(all.map((r) => [r.code, [r.openingBalanceCents, r.debitCents, r.creditCents, r.closingBalanceCents]]));
}

beforeAll(async () => {
  T = await createTenant('Weergaven');
  await completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship', vatPeriod: 'none' });
  await post('2024-03-01', [['1000', 5_000_000], ['8000', -5_000_000]]);
  await post('2024-04-01', [['4210', 1_000_000], ['1000', -1_000_000]]);
  await post('2024-05-01', [['0520', 2_000_000], ['1000', -2_000_000]]);
  await post('2025-02-01', [['1000', 5_000], ['8000', -5_000]]);
});

const BEFORE_CLOSING_2024 = {
  '0520': [0, 2_000_000, 0, 2_000_000],
  '1000': [0, 5_000_000, 3_000_000, 2_000_000],
  '4210': [0, 1_000_000, 0, 1_000_000],
  '8000': [0, 0, 5_000_000, -5_000_000],
};

describe('while the earlier year is open', () => {
  it('the new year starts with revenue at 0 and the result of the earlier year on its own row', async () => {
    expect(await rows(2025)).toEqual({ '0520': [2_000_000, 0, 0, 2_000_000], '1000': [2_000_000, 5_000, 0, 2_005_000], '8000': [0, 0, 5_000, -5_000], 'eerdere jaren': [-4_000_000, 0, 0, -4_000_000] });
    expect((await getProfitAndLoss(T.ctx, { year: 2025 })).resultCents).toBe(5_000);
    expect((await getBalanceSheet(T.ctx, { date: '2025-12-31' })).priorYearsResultCents).toBe(4_000_000);
    const card = await getLedgerAccountStatement(T.ctx, { ledgerAccountId: await accountId(T.administrationId, '8000'), year: 2025 });
    expect(card).toMatchObject({ view: 'before_closing', closingEntries: [], earlierYearsResult: { openingBalanceCents: -5_000_000, closingBalanceCents: -5_000_000 }, lineCount: 1 });
  });

  it('as booked, revenue goes on from the earlier year', async () => {
    expect((await rows(2025, 'as_booked'))['8000']).toEqual([-5_000_000, 0, 5_000, -5_005_000]);
  });
});

describe('after closing, reopening and closing again', () => {
  it('a closed year keeps its figures per account, and the reports name the closing entry', async () => {
    const closed = await closeFiscalYear(T.ctx, { year: 2024 });
    expect(await rows(2024)).toEqual(BEFORE_CLOSING_2024);
    const entry = { entryId: closed.journalEntryId, date: '2024-12-31', description: 'Afsluiting boekjaar 2024' };
    expect((await getTrialBalance(T.ctx, { year: 2024 })).closingEntries).toEqual([expect.objectContaining(entry)]);
    const card = async (code: string) => getLedgerAccountStatement(T.ctx, { ledgerAccountId: await accountId(T.administrationId, code), year: 2024 });
    expect((await card('8000')).closingEntries).toEqual([expect.objectContaining(entry)]);
    expect((await card('1000')).closingEntries).toEqual([]);

    const booked = await rows(2024, 'as_booked');
    expect(booked).toMatchObject({ '8000': [0, 5_000_000, 5_000_000, 0], '4210': [0, 1_000_000, 1_000_000, 0], '0520': [0, 2_000_000, 2_000_000, 0], '0500': [0, 0, 2_000_000, -2_000_000] });
    expect(await getTrialBalance(T.ctx, { year: 2024, view: 'as_booked' })).toMatchObject({ view: 'as_booked', closingEntries: [], earlierYearsResult: null });
    // The next year opens with the result in the equity, and has no row of earlier years.
    expect(await rows(2025)).toEqual({ '0500': [-2_000_000, 0, 0, -2_000_000], '1000': [2_000_000, 5_000, 0, 2_005_000], '8000': [0, 0, 5_000, -5_000] });
  });

  it('the closing, its reversal and the new closing are all left out', async () => {
    const { db, close } = ownerDb(ownerUrl());
    try {
      await reopenPeriod(db, { administrationId: T.administrationId, email: `${T.userId}@example.test`, reason: 'Vergeten bon', target: { kind: 'year', year: 2024 } }, { confirm: true });
    } finally {
      await close();
    }
    expect(await rows(2024)).toEqual(BEFORE_CLOSING_2024);
    expect((await rows(2025))['eerdere jaren']).toEqual([-4_000_000, 0, 0, -4_000_000]);
    await closeFiscalYear(T.ctx, { year: 2024 });
    expect(await rows(2024)).toEqual(BEFORE_CLOSING_2024);
    expect((await getTrialBalance(T.ctx, { year: 2024 })).closingEntries).toHaveLength(3);
  });
});
