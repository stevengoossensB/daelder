import '../../helpers/storage';
import { writeFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { decimal } from '../../../src/core/belgium/xlsx-writer';
import { readXlsx } from '../../../src/core/belgium/xlsx';
import { readDocument } from '../../../src/services/documents';
import { requestExport } from '../../../src/services/export';
import { createManualEntryDraft, postManualEntry } from '../../../src/services/manual-entries';
import { getTrialBalance } from '../../../src/services/reports';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, createTenant } from '../../helpers/db';
import { readZip } from '../../helpers/zip';

// BE82: the books of a year as an Excel workbook.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;

async function sheets(ctx: Tenant['ctx'], year: number) {
  const made = await requestExport(ctx, { kind: 'year_workbook_xlsx', year });
  const bytes = (await readDocument(ctx, made.id)).bytes;
  if (process.env.WORKBOOK_OUT) writeFileSync(process.env.WORKBOOK_OUT, bytes);
  const files = readZip(bytes);
  const names = [...files.get('xl/workbook.xml')!.toString('utf8').matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]!);
  const cells = readXlsx(new Map([...files].filter(([n]) => n.startsWith('xl/worksheets/')).map(([n, b]) => [n, b.toString('utf8')])));
  return { made, sheets: Object.fromEntries(names.map((n, i) => [n, cells[i]!])) };
}

beforeAll(async () => {
  A = await createBelgianTenant('Werkboek A');
  await bookedPurchase(A.ctx, { number: 'W-1', date: '2025-11-01', accountCode: '613000', amountCents: 10_005 });
  await bookedPurchase(A.ctx, { number: 'W-2', date: '2026-02-01', accountCode: '612400', amountCents: 33_333, description: '=HYPERLINK("https://example.com")' });
  const draft = await createManualEntryDraft(A.ctx, { date: '2026-03-01', description: '=1+1', lines: [{ ledgerAccountId: await accountId(A.administrationId, '570000'), amountCents: 7 }, { ledgerAccountId: await accountId(A.administrationId, '613000'), amountCents: -7 }] });
  await postManualEntry(A.ctx, { id: draft.id });
});

describe('the workbook of a year', () => {
  it('equals the trial balance to the cent, on every sheet', async () => {
    const { made, sheets: s } = await sheets(A.ctx, 2026);
    expect(made).toMatchObject({ exportKind: 'year_workbook_xlsx', originalFilename: 'daelder-boekhouding-2026.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileCount: 1 });
    expect(made.notices!.join()).toContain('nog niet afgesloten');
    const { items } = await getTrialBalance(A.ctx, { from: '2026-01-01', to: '2026-12-31', view: 'as_booked' });
    expect(s.Kolommenbalans!.slice(1, -1)).toEqual(items.map((a) => [a.code, a.name, decimal(a.openingBalanceCents), decimal(a.debitCents), decimal(a.creditCents), decimal(a.closingBalanceCents)]));
    const debit = decimal(items.reduce((n, a) => n + a.debitCents, 0));
    expect(s.Kolommenbalans!.at(-1)).toEqual(['', 'Totaal', '0.00', debit, debit, '0.00']);
    for (const a of items) expect(s.Grootboek!.filter((r) => r[0] === a.code).at(-1)![9], a.code).toBe(decimal(a.closingBalanceCents));
    const cents = (v: string | undefined) => (v ? Number(v.replace('.', '')) : 0);
    expect(decimal(s.Journaal!.slice(1).reduce((n, r) => n + cents(r[11]), 0))).toBe(debit);
    const creditors = items.find((a) => a.code.startsWith('44'))!;
    expect(s.Leveranciers!.at(-1)!.slice(5)).toEqual([decimal(creditors.openingBalanceCents), decimal(creditors.closingBalanceCents)]);
    expect(s.Leveranciers![1]![0]).toBe('Drukkerij Voorbeeld BV');
    expect(s.Journaal!.some((r) => r[3] === '=1+1')).toBe(true);
  });

  it('needs a year with bookings and a Belgian administration, and holds nothing of another one', async () => {
    await expect(requestExport(A.ctx, { kind: 'year_workbook_xlsx' })).rejects.toMatchObject({ code: 'validation' });
    await expect(requestExport(A.ctx, { kind: 'year_workbook_xlsx', year: 2020 })).rejects.toThrow('niets geboekt');
    await expect(requestExport((await createTenant('NL')).ctx, { kind: 'year_workbook_xlsx', year: 2026 })).rejects.toThrow('Belgische');
    const B = await createBelgianTenant('Werkboek B');
    await expect(requestExport(B.ctx, { kind: 'year_workbook_xlsx', year: 2026 })).rejects.toThrow('niets geboekt');
  });
});
