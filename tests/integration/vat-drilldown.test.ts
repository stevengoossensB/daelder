import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { getVatReport } from '../../src/services/reports';
import { createTenant } from '../helpers/db';
import { belgianCustomer, completeSeller, finalInvoice } from '../helpers/sales';

let T: Awaited<ReturnType<typeof createTenant>>;

beforeAll(async () => {
  T = await createTenant('Drill-down BV');
  await completeSeller(T.ctx);
  await finalInvoice(T.ctx, (await belgianCustomer(T.ctx)).id, { invoiceDate: '2025-02-10', amountCents: 10000 });
});

describe('VAT drill-down totals', () => {
  it.each([
    ['the base', '03', 10000],
    ['the VAT due', '54', 2100],
    ['a grid without lines', '59', 0],
  ] as const)('%s: the lines add up to grid %s', async (_n, grid, cents) => {
    const r = await getVatReport(T.ctx, { year: 2025, quarter: 1, drillDown: { grid } });
    expect(r.grids[grid]).toBe(cents);
    expect(r.drillDown).toMatchObject({ grid, totalReportedCents: cents });
    expect(r.drillDown!.items.reduce((a, l) => a + l.reportedCents, 0)).toBe(cents);
  });
});
