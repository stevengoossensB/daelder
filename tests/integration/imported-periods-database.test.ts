import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { reverseJournalEntry } from '../../src/services/journal';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { type EarlyEntry, insertEarly, insertEntry } from '../helpers/early-entry';
import { importAuditfile } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';

// Migration 0047: what the database itself refuses before the first day of an imported auditfile, and what it lets
// through for an administration that has an entry there from before that rule.

type Tenant = Awaited<ReturnType<typeof createTenant>>;

async function withImport(name: string): Promise<Tenant> {
  const T = await createTenant(name);
  await importAuditfile(T.ctx, miniXaf({ startDate: '2025-02-15', endDate: '2025-11-30', opening: [['1300', 50000], ['0500', -50000]], txs: [] }), 'a.xaf');
  return T;
}

describe('before the first day of an imported auditfile', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await withImport('Database voor de import');
  });
  const attempt = (e: EarlyEntry) => inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => void (await insertEntry(c, T, e)));

  it.each<[string, EarlyEntry, RegExp]>([
    ['the day before', { date: '2025-02-14' }, /Date 2025-02-14 lies before the imported ledger history/],
    ['a year before', { date: '2024-02-14' }, /Date 2024-02-14 lies before the imported ledger history/],
    ['only the VAT date', { date: '2025-12-01', vatDate: '2025-02-14' }, /VAT date 2025-02-14 lies before the imported ledger history/],
    ['the first day of the import', { date: '2025-02-15' }, /holds imported ledger history/],
  ])('refuses an entry: %s', async (_, entry, message) => expect((await attempt(entry))?.message).toMatch(message));

  it('takes an entry on the day after the import', async () => expect(await attempt({ date: '2025-12-01' })).toBeUndefined());

  it('refuses the reversal there of an entry that is not there itself', async () => {
    const r = await asOwner<{ id: string }>(`select id from journal_entries where administration_id = $1 and date = '2025-12-01'`, [T.administrationId]);
    expect((await attempt({ date: '2025-02-14', reverses: r.rows[0]!.id, lines: [['4900', -100], ['0520', 100]] }))?.message).toMatch(/Date 2025-02-14 lies before the imported ledger history/);
  });
});

describe('with an entry there from before the rule', () => {
  it('takes the reversal of that entry, on its own date', async () => {
    const T = await withImport('Tegenboeken voor de import');
    const id = await insertEarly(T, { date: '2024-12-31' });
    expect(await reverseJournalEntry(T.ctx, { entryId: id, date: '2024-12-31' })).toMatchObject({ entryNo: expect.any(Number) });
  });

  it('takes the closing of its VAT quarter and of its year, and the imported year closes after it', async () => {
    const T = await withImport('Afsluiten voor de import');
    await insertEarly(T, { date: '2024-12-31', lines: [['1100', 12100], ['8000', -10000, 'base'], ['1500', -2100, 'vat']] });
    expect(await closeVatQuarter(T.ctx, { year: 2024, quarter: 4 })).toMatchObject({ payableCents: 2100, journalEntryId: expect.any(String) });
    expect(await closeFiscalYear(T.ctx, { year: 2024 })).toMatchObject({ resultCents: 10000, journalEntryId: expect.any(String) });
    await closeVatQuarter(T.ctx, { year: 2025, quarter: 4 });
    expect(await closeFiscalYear(T.ctx, { year: 2025 })).toMatchObject({ year: 2025 });
  });
});
