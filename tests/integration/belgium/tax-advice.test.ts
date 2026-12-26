import { beforeAll, describe, expect, it } from 'vitest';
import { getCorporateTax } from '../../../src/services/belgium/corporate-tax';
import { getTaxAdvice, saveTaxAdvice } from '../../../src/services/belgium/tax-advice';
import { createManualEntryDraft, postManualEntry } from '../../../src/services/manual-entries';
import { createBelgianTenant } from '../../helpers/belgium';
import { accountId, createTenant, inAppTransaction } from '../../helpers/db';

// BE44: advice next to the figures it was written on.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;

async function entry(lines: [code: string, cents: number][]) {
  const e = await createManualEntryDraft(A.ctx, { date: '2026-03-01', description: 'Testboeking', lines: await Promise.all(lines.map(async ([code, cents]) => ({ ledgerAccountId: await accountId(A.administrationId, code), amountCents: cents }))) });
  await postManualEntry(A.ctx, { id: e.id });
}
const recommendation = { title: 'Voorafbetalen', text: 'Betaal vooraf om de vermeerdering te vermijden. <script>alert(1)</script>', legalBasis: 'Art. 218 WIB 92', amountCents: 1_000_00, deadline: '2026-12-20' };

beforeAll(async () => {
  A = await createBelgianTenant('Advies A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Advies B', 'owner', { legalForm: 'company' });
});

describe('tax advice', () => {
  it('has the figures of the calculations, keeps every version and says when the figures changed', async () => {
    await entry([['550000', 10_000_00], ['700000', -10_000_00]]);
    await entry([['618000', 2_000_00], ['550000', -2_000_00]]);
    const tax = await getCorporateTax(A.ctx, { year: 2026 });
    const before = await getTaxAdvice(A.ctx, { year: 2026 });
    expect(before).toMatchObject({ closed: false, corporateTax: { taxCents: tax.taxCents, dueCents: tax.dueCents }, directorPay: { bookedCents: 2_000_00, minimumCents: tax.minDirectorPayCents }, provisional: tax.provisional, advices: [] });

    await expect(saveTaxAdvice(A.ctx, { year: 2026, summary: 'Zonder basis', recommendations: [{ ...recommendation, legalBasis: '' }] })).rejects.toThrow();
    await expect(saveTaxAdvice(A.ctx, { year: 2026, summary: 'Zonder aanbeveling', recommendations: [] })).rejects.toThrow();
    const first = await saveTaxAdvice(A.ctx, { year: 2026, summary: 'Eerste versie', recommendations: [recommendation], idempotencyKey: 'a1' });
    expect(first.advices).toMatchObject([{ summary: 'Eerste versie', recommendations: [recommendation], provisional: true, figuresChanged: false }]);
    expect((await saveTaxAdvice(A.ctx, { year: 2026, summary: 'Eerste versie', recommendations: [recommendation], idempotencyKey: 'a1' })).advices).toHaveLength(1);

    await entry([['550000', 5_000_00], ['700000', -5_000_00]]);
    expect((await getTaxAdvice(A.ctx, { year: 2026 })).advices[0]).toMatchObject({ figuresChanged: true, figures: { taxCents: tax.taxCents } });
    const second = await saveTaxAdvice(A.ctx, { year: 2026, summary: 'Tweede versie', recommendations: [recommendation] });
    expect(second.advices.map((a) => [a.summary, a.figuresChanged])).toEqual([['Tweede versie', false], ['Eerste versie', true]]);
  });

  it('stays within one administration and never changes', async () => {
    expect((await getTaxAdvice(B.ctx, { year: 2026 })).advices).toEqual([]);
    await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      expect((await c.query('select * from tax_advices')).rows).toEqual([]);
      await expect(c.query(`insert into tax_advices (administration_id, fiscal_year, summary, recommendations, figures, provisional, created_by_user_id) values ($1, 2026, 'x', '[]', '{}', true, $2)`, [A.administrationId, A.userId])).rejects.toThrow(/row-level security/);
    });
    await inAppTransaction({ userId: A.userId, administrationId: A.administrationId }, async (c) => {
      await expect(c.query(`update tax_advices set summary = 'x'`)).rejects.toThrow(/permission denied/);
    });
    const soleTrader = await createBelgianTenant('Advies C');
    await expect(getTaxAdvice(soleTrader.ctx, { year: 2026 })).rejects.toThrow();
  });
});
