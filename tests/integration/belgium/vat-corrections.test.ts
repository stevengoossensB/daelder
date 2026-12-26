import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { getBelgianVatReport } from '../../../src/services/belgium/reports';
import { createVatCorrectionDraft } from '../../../src/services/belgium/vat-corrections';
import { getDocument, readDocument } from '../../../src/services/documents';
import { requestExport } from '../../../src/services/export';
import { createManualEntryDraft, getManualEntry, postManualEntry, reverseManualEntry, updateManualEntryDraft } from '../../../src/services/manual-entries';
import { completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction } from '../../helpers/db';
import { pdfBytes } from '../../helpers/purchases';

// BE28: a VAT correction in grid 61 or 62, from the draft to the return and the file for Intervat.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
let A: Tenant;
let B: Tenant;
let cost: string;
const correction = (over: Partial<Parameters<typeof createVatCorrectionDraft>[1]> = {}) => ({ grid: '61' as const, date: '2025-02-10', amountCents: 12345, ledgerAccountId: cost, reason: 'Vergissing in de vorige aangifte', ...over });
const q1 = { year: 2025, quarter: 1 };

beforeAll(async () => {
  A = await createBelgianTenant('Regularisatie A');
  B = await createBelgianTenant('Regularisatie B');
  await completeBelgianSeller(A.ctx);
  cost = await accountId(A.administrationId, '612300');
});

describe('a VAT correction', () => {
  it('goes from a draft with its reason and document to the grid, the drill-down and the file for Intervat', async () => {
    const bytes = pdfBytes();
    const owed = await createVatCorrectionDraft(A.ctx, correction({ file: { filename: 'beslissing.PDF', bytes }, idempotencyKey: 'c-61' }));
    expect(owed).toMatchObject({ status: 'draft', description: 'Btw-regularisatie rooster 61: Vergissing in de vorige aangifte', debitCents: 12345, differenceCents: 0 });
    expect(owed.lines.map((l) => [l.ledgerAccountId, l.amountCents, l.vatGrid, l.vatCodeId])).toEqual([[await accountId(A.administrationId, '451000'), -12345, '61', null], [cost, 12345, undefined, null]]);
    expect(await getDocument(A.ctx, owed.documentId!)).toMatchObject({ kind: 'vat_correction', originalFilename: 'beslissing.pdf', mimeType: 'application/pdf' });
    expect(Buffer.from((await readDocument(A.ctx, owed.documentId!)).bytes)).toEqual(Buffer.from(bytes));
    // The same key gives the same draft, and a draft books nothing.
    expect((await createVatCorrectionDraft(A.ctx, correction({ file: { filename: 'beslissing.PDF', bytes }, idempotencyKey: 'c-61' }))).id).toBe(owed.id);
    expect((await getBelgianVatReport(A.ctx, q1)).grids['61']).toBe(0);

    // The memoriaal form saves all lines again: the grid stays.
    const saved = await updateManualEntryDraft(A.ctx, { id: owed.id, lines: owed.lines.map((l) => ({ ...l })) });
    expect(saved.lines).toEqual(owed.lines);
    expect(saved.documentId).toBe(owed.documentId);
    const refund = await createVatCorrectionDraft(A.ctx, correction({ grid: '62', amountCents: 2345, reason: 'Btw vergeten af te trekken' }));
    expect(refund).not.toHaveProperty('documentId');
    for (const d of [owed, refund]) expect(await postManualEntry(A.ctx, { id: d.id })).toMatchObject({ status: 'posted', warnings: [] });

    const report = await getBelgianVatReport(A.ctx, { ...q1, drillDown: { grid: '61' } });
    expect(report.grids).toMatchObject({ '61': 12345, '62': 2345 });
    expect(report).toMatchObject({ dueCents: 12345, deductibleCents: 2345, totalCents: 10000, notices: [], unsupportedGrids: [] });
    expect(report.drillDown).toMatchObject({ totalReportedCents: 12345, items: [{ entryDescription: owed.description, sourceType: 'manual', sourceId: owed.id, vatCode: null, vatRubric: '61', reportedCents: 12345 }] });

    // Closing takes them along, and after that the period refuses a correction.
    expect(await closeVatPeriod(A.ctx, q1)).toMatchObject({ payableCents: 10000 });
    const file = await requestExport(A.ctx, { kind: 'intervat_vat_return', ...q1 });
    const xml = Buffer.from((await readDocument(A.ctx, file.id)).bytes).toString('utf8');
    expect(xml).toContain('<ns2:Amount GridNumber="61">123.45</ns2:Amount><ns2:Amount GridNumber="62">23.45</ns2:Amount><ns2:Amount GridNumber="71">100.00</ns2:Amount>');
    await expect(createVatCorrectionDraft(A.ctx, correction())).rejects.toMatchObject({ code: 'validation', message: expect.stringMatching(/afgesloten/) });
    const viaMemoriaal = await createManualEntryDraft(A.ctx, { date: '2025-02-10', description: 'Omweg', lines: owed.lines });
    await expect(postManualEntry(A.ctx, { id: viaMemoriaal.id })).rejects.toMatchObject({ code: 'validation', message: expect.stringMatching(/afgesloten/) });
  });

  it('a reversal in the same period takes it out of the grid again', async () => {
    const d = await createVatCorrectionDraft(A.ctx, correction({ date: '2025-05-06' }));
    await postManualEntry(A.ctx, { id: d.id });
    await reverseManualEntry(A.ctx, { id: d.id, date: '2025-05-07' });
    expect((await getBelgianVatReport(A.ctx, { year: 2025, quarter: 2 })).grids['61']).toBe(0);
  });

  it.each<[string, Partial<Parameters<typeof createVatCorrectionDraft>[1]>]>([
    ['no reason', { reason: '  ' }],
    ['an amount of 0', { amountCents: 0 }],
    ['a negative amount', { amountCents: -100 }],
    ['a file that is no pdf or photo', { file: { filename: 'x.pdf', bytes: new TextEncoder().encode('<html><body>geen pdf</body></html>') } }],
  ])('refuses %s', async (_n, over) => {
    await expect(createVatCorrectionDraft(A.ctx, correction({ date: '2025-06-01', ...over }))).rejects.toMatchObject({ code: 'validation' });
  });

  it('refuses a VAT, customer or supplier account as the other side', async () => {
    for (const code of ['411000', '451000', '400000', '440000']) {
      await expect(createVatCorrectionDraft(A.ctx, correction({ date: '2025-06-01', ledgerAccountId: await accountId(A.administrationId, code) }))).rejects.toMatchObject({ code: 'validation' });
    }
  });

  it('refuses the wrong side or a VAT code next to the grid when the draft is made final', async () => {
    const payable = await accountId(A.administrationId, '451000');
    const d = await createManualEntryDraft(A.ctx, { date: '2025-06-01', description: 'Debet in 61', lines: [{ ledgerAccountId: payable, amountCents: 100, vatGrid: '61' }, { ledgerAccountId: cost, amountCents: -100 }] });
    await expect(postManualEntry(A.ctx, { id: d.id })).rejects.toMatchObject({ code: 'validation', message: expect.stringMatching(/61 boek je credit/) });
    expect((await getManualEntry(A.ctx, d.id)).status).toBe('draft');
  });
});

describe('isolation and the Dutch rules', () => {
  it('no account, entry or document of another administration', async () => {
    await expect(createVatCorrectionDraft(B.ctx, correction())).rejects.toMatchObject({ code: 'validation' });
    const d = await createVatCorrectionDraft(A.ctx, correction({ date: '2025-06-02', file: { filename: 'a.pdf', bytes: pdfBytes() } }));
    await expect(getManualEntry(B.ctx, d.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(getDocument(B.ctx, d.documentId!)).rejects.toMatchObject({ code: 'not_found' });
    // Also with raw SQL as the app role: a memoriaal of B cannot refer to a document of A.
    const err = await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      await c.query(`insert into manual_entries (administration_id, date, description, lines, document_id, created_via) values ($1, '2025-06-02', 'x', '[]', $2, 'ui')`, [B.administrationId, d.documentId]);
    });
    expect(err?.message).toMatch(/manual_entries_document_fk/);
  });

  it('a viewer cannot make one', async () => {
    const v = await createBelgianTenant('Regularisatie kijker', 'viewer');
    await expect(createVatCorrectionDraft(v.ctx, correction({ ledgerAccountId: await accountId(v.administrationId, '612300') }))).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('a Dutch administration has no such corrections, in the service and in the database', async () => {
    const nl = await createTenant('Regularisatie NL');
    const [payable, costs] = [await accountId(nl.administrationId, '1500'), await accountId(nl.administrationId, '4200')];
    await expect(createVatCorrectionDraft(nl.ctx, correction({ ledgerAccountId: costs }))).rejects.toMatchObject({ code: 'validation' });
    await expect(createManualEntryDraft(nl.ctx, { date: '2025-06-01', description: 'x', lines: [{ ledgerAccountId: payable, amountCents: -100, vatGrid: '61' }, { ledgerAccountId: costs, amountCents: 100 }] })).rejects.toMatchObject({ code: 'validation' });
  });

  it.each([
    ['61 in a Dutch administration', 'NL', 'manual', '61', 'vat', /does not belong to the VAT code/],
    ['54 without a VAT code', 'BE', 'manual', '54', 'vat', /does not belong to the VAT code/],
    ['61 outside a memoriaal', 'BE', 'year_close', '61', 'vat', /does not belong to the VAT code/],
    ['61 in a memoriaal', 'BE', 'manual', '61', 'vat', undefined],
  ])('the database: %s', async (_n, country, source, rubric, component, refused) => {
    const t = country === 'NL' ? await createTenant('Regularisatie db NL') : B;
    const [vat, other] = [await accountId(t.administrationId, country === 'NL' ? '1500' : '451000'), await accountId(t.administrationId, country === 'NL' ? '4200' : '612300')];
    const err = await inAppTransaction({ userId: t.userId, administrationId: t.administrationId }, async (c) => {
      const { rows } = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 9001, '2025-06-01', '2025-06-01', 'x', $2, 'system') returning id`, [t.administrationId, source]);
      await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_rubric, vat_component) values ($1, $2, 1, $3, -100, $5, $6), ($1, $2, 2, $4, 100, null, null)`, [t.administrationId, rows[0]!.id, vat, other, rubric, component]);
    });
    if (refused) expect(err?.message).toMatch(refused);
    else expect(err).toBeUndefined();
    expect((await asOwner<{ n: number }>(`select count(*)::int as n from journal_entries where administration_id = $1 and entry_no = 9001`, [t.administrationId])).rows[0]!.n).toBe(refused ? 0 : 1);
  });
});
