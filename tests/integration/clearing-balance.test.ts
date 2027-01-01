import '../helpers/storage';
import { describe, expect, it } from 'vitest';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { updateLedgerAccount } from '../../src/services/ledger-accounts';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { getPeriodStatus } from '../../src/services/reports';
import { camtBytes } from '../helpers/camt';
import { accountId, createTenant } from '../helpers/db';
import { startWith } from '../helpers/opening-balance';

// B247: what stays on Kruisposten and Vraagposten at the end of a quarter and of the year. Invented data only.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
async function post(T: Tenant, date: string, lines: [string, number][]) {
  const draft = await createManualEntryDraft(T.ctx, { date, description: 'Boeking', lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(T.administrationId, code), amountCents }))) });
  return postManualEntry(T.ctx, { id: draft.id });
}
async function balances(T: Tenant, year = 2025) {
  const s = await getPeriodStatus(T.ctx, { year });
  return [...s.quarters, s].map((p) => p.clearingBalances.map((c) => [c.role, c.date, c.balanceCents]));
}

describe('Kruisposten and Vraagposten in the period status', () => {
  it('a transfer of which one half is booked, until the other half is', async () => {
    const T = await createTenant('Kruisposten half');
    const file = (account: string, date: string, amountCents: number) => camtBytes({ account, from: '2025-01-01', to: '2025-06-30', openingCents: 50_000, txs: [{ date, amountCents }] });
    const transfer = async (bytes: Uint8Array) => {
      const r = await importBankFile(T.ctx, { filename: 'bank.xml', bytes });
      const [t] = (await listBankTransactions(T.ctx, { bankAccountId: r.bankAccountId, status: 'unprocessed' })).items;
      await bookBankTransaction(T.ctx, { id: t!.id, booking: { type: 'transfer' } });
    };
    await transfer(file('NL02XBNK0000000001', '2025-03-31', -25_000));
    expect(await balances(T)).toEqual([[['transfers', '2025-03-31', 25_000]], [['transfers', '2025-06-30', 25_000]], [['transfers', '2025-09-30', 25_000]], [['transfers', '2025-12-31', 25_000]], [['transfers', '2025-12-31', 25_000]]]);
    const [item] = (await getPeriodStatus(T.ctx, { year: 2025 })).quarters[0]!.clearingBalances;
    expect(item).toEqual({
      ledgerAccountId: await accountId(T.administrationId, '1090'), code: '1090', name: 'Kruisposten', role: 'transfers', date: '2025-03-31', balanceCents: 25_000,
      message: expect.stringMatching(/^Op 31 maart 2025 staat er nog EUR 250,00 op Kruisposten\. Dat kan kloppen/),
    });
    // Received on the first day of the next quarter: right at the end of March, and nothing left after it.
    await transfer(file('NL02XBNK0000000002', '2025-04-01', 25_000));
    expect(await balances(T)).toEqual([[['transfers', '2025-03-31', 25_000]], [], [], [], []]);
  });

  it('goes by the role, also with another number and name, and names both accounts', async () => {
    const T = await createTenant('Tussenrekeningen');
    await updateLedgerAccount(T.ctx, { id: await accountId(T.administrationId, '1990'), name: 'Uit te zoeken' });
    await post(T, '2025-08-10', [['1990', -700], ['1090', 200], ['4200', 500]]);
    expect(await balances(T)).toEqual([[], [], ...['2025-09-30', '2025-12-31', '2025-12-31'].map((d) => [['transfers', d, 200], ['suspense', d, -700]])]);
    expect((await getPeriodStatus(T.ctx, { year: 2025 })).clearingBalances[1]!.message).toContain('EUR -7,00 op Uit te zoeken');
  });

  it('counts the opening balance; says nothing for a period that is not over or before the start', async () => {
    const T = await createTenant('Tussenrekening beginbalans');
    await startWith(T.ctx, 2025, { '1990': 900, '0500': -900 });
    expect((await balances(T)).map((b) => b.length)).toEqual([1, 1, 1, 1, 1]);
    expect(await balances(T, 2024)).toEqual([[], [], [], [], []]);
    expect(await balances(T, 2099)).toEqual([[], [], [], [], []]);
  });

  it('does not hold up closing a quarter or a year, and A sees nothing of B', async () => {
    const [T, Other] = [await createTenant('Tussenrekening sluiten'), await createTenant('Tussenrekening ander')];
    await post(T, '2025-02-10', [['1990', 900], ['4200', -900]]);
    for (const quarter of [1, 2, 3, 4]) expect((await closeVatQuarter(T.ctx, { year: 2025, quarter })).closed).toBe(true);
    await closeFiscalYear(T.ctx, { year: 2025 });
    expect(await getPeriodStatus(T.ctx, { year: 2025 })).toMatchObject({ yearClosed: { closedAt: expect.any(String) }, clearingBalances: [{ role: 'suspense', balanceCents: 900 }] });
    expect(await balances(Other)).toEqual([[], [], [], [], []]);
  });
});
