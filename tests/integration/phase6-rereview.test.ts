import '../helpers/storage';
import type pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeFiscalYear, closeVatPeriod } from '../../src/services/closing';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { accountId, asOwner, createTenant, inAppTransaction } from '../helpers/db';

// Boekhoud-reviewer phase 6, re-review: N2 (closing) and X-N1.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const appCtx = (t: Tenant) => ({ userId: t.userId, administrationId: t.administrationId });

describe('a year is not covered while a gap in a quarter is open (N2)', () => {
  it('a VAT lock on only part of the year leaves the year closing refused', async () => {
    const T = await createTenant('Gat BV');
    await asOwner(`update administrations set bookkeeping_start_date = '2024-01-01' where id = $1`, [T.administrationId]);
    for (const q of [1, 2, 3]) await closeVatPeriod(T.ctx, { year: 2024, quarter: q });
    await expect(closeFiscalYear(T.ctx, { year: 2024 })).rejects.toThrow(/Sluit eerst de btw-perioden af: kwartaal 4 2024/);
  });
});

describe('a year closing entry only moves result and equity accounts (X-N1, 0010)', () => {
  let R: Tenant;
  let r: Record<string, string>;
  beforeAll(async () => {
    R = await createTenant('Afsluitpost BV');
    r = {};
    for (const c of ['100000', '416000', '489000', '700000']) r[c] = await accountId(R.administrationId, c);
    const d = await createManualEntryDraft(R.ctx, { date: '2024-03-01', description: 'Omzet zonder btw', lines: [{ ledgerAccountId: r['416000']!, amountCents: 5000 }, { ledgerAccountId: r['700000']!, amountCents: -5000 }] });
    await postManualEntry(R.ctx, { id: d.id });
  });

  it('a raw closing entry that also moves EUR 1.000,00 between two balance sheet accounts fails', async () => {
    const err = await inAppTransaction(appCtx(R), async (c: pg.Client) => {
      const y = await c.query<{ id: string }>(`insert into fiscal_year_closings (administration_id, year, created_via) values ($1, 2024, 'ui') returning id`, [R.administrationId]);
      const e = await c.query<{ id: string }>(
        `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, fiscal_year_closing_id, created_via)
         values ($1, 900001, '2024-12-31', '2024-12-31', 'Afsluiting', 'year_close', $2, 'system') returning id`,
        [R.administrationId, y.rows[0]!.id],
      );
      const lines: [string, number][] = [[r['700000']!, 5000], [r['100000']!, -5000], [r['416000']!, -100000], [r['489000']!, 100000]];
      let n = 1;
      for (const [account, amount] of lines) {
        await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, $3, $4, $5)`, [R.administrationId, e.rows[0]!.id, n++, account, amount]);
      }
      await c.query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2024-01-01', '2024-12-31')`, [R.administrationId]);
    });
    expect(err?.message).toMatch(/The year closing entry of 2024 may only have lines on revenue, expense and equity accounts/);
  });
});
