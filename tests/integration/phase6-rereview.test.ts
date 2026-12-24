import '../helpers/storage';
import type pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeFiscalYear, closeVatQuarter, getVatQuarter } from '../../src/services/closing';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { listSalesInvoices } from '../../src/services/sales-invoices';
import { accountId, asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { importAuditfile } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';
import { uploadLedgerFile } from '../../src/services/ledger-import';

// Boekhoud-reviewer phase 6, re-review: N2, N3 (closing) and X-N1, X-N2, X-N6 (XAF import).

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const appCtx = (t: Tenant) => ({ userId: t.userId, administrationId: t.administrationId });

describe('an imported year that starts mid-quarter (N2, B60)', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Halverwege BV');
    const bytes = miniXaf({
      startDate: '2025-03-15',
      // The opening balance is booked on the first day of the period, so the books start mid-quarter.
      opening: [['1300', 2000], ['100000', -2000]],
      txs: [
        { date: '2025-04-10', lines: [['1300', 10000, 'A'], ['700000', -10000]] },
        { date: '2025-11-10', lines: [['1300', 5000, 'A'], ['700000', -5000]] },
      ],
    });
    await importAuditfile(T.ctx, bytes, 'halverwege.xaf');
  });

  it('the start of the bookkeeping is the first imported day and is shown on the quarter (N3)', async () => {
    const q = await getVatQuarter(T.ctx, { year: 2026, quarter: 1 });
    expect(q.bookkeepingStart).toBe('2025-03-15');
  });

  it('can be closed: Q1 is covered by the days before the start plus the imported period', async () => {
    const closed = await closeFiscalYear(T.ctx, { year: 2025 });
    expect(closed.year).toBe(2025);
  });

  it('the next quarter closes after it', async () => {
    const q = await closeVatQuarter(T.ctx, { year: 2026, quarter: 1 });
    expect(q.closed).toBe(true);
  });
});

describe('a year is not covered while a gap in a quarter is open (N2)', () => {
  it('a VAT lock on only part of the year leaves the year closing refused', async () => {
    const T = await createTenant('Gat BV');
    await asOwner(`update administrations set bookkeeping_start_date = '2024-01-01' where id = $1`, [T.administrationId]);
    for (const q of [1, 2, 3]) await closeVatQuarter(T.ctx, { year: 2024, quarter: q });
    await expect(closeFiscalYear(T.ctx, { year: 2024 })).rejects.toThrow(/Sluit eerst de btw-kwartalen af: Q4 2024/);
  });
});

describe('XAF import and period locks in the import year (X-N2, B61)', () => {
  it('a VAT lock inside the import year is a blocker in the preview, not a failure at confirm', async () => {
    const T = await createTenant('Slot BV');
    await asOwner(`update administrations set bookkeeping_start_date = '2025-01-01' where id = $1`, [T.administrationId]);
    await closeVatQuarter(T.ctx, { year: 2025, quarter: 1 });
    const preview = await uploadLedgerFile(T.ctx, { filename: 'slot.xaf', bytes: miniXaf({ txs: [{ date: '2025-04-10', lines: [['1300', 10000, 'A'], ['700000', -10000]] }] }) });
    expect(preview.blockers.join(' ')).toMatch(/afgesloten periode .*01-01-2025 t\/m 31-03-2025/);
  });
});

describe('a document line on debtors without a relation (X-N6, B55)', () => {
  it('becomes an imported invoice of the "zonder relatie" placeholder, not of the opening balance one', async () => {
    const T = await createTenant('Zonder relatie BV');
    await importAuditfile(T.ctx, miniXaf({ txs: [{ date: '2025-06-01', lines: [['1300', 7500], ['700000', -7500]] }] }), 'los.xaf');
    const invoices = (await listSalesInvoices(T.ctx, {})).items.filter((i) => i.isImported);
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ totalCents: 7500, openCents: 7500 });
    expect(invoices[0]!.contactName).toMatch(/^Onbekend \(zonder relatie in de auditfile 2025, /);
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
