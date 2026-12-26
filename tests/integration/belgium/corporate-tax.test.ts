import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { saveCar, setCarBenefit } from '../../../src/services/belgium/cars';
import { getCorporateTax, saveCorporateTax } from '../../../src/services/belgium/corporate-tax';
import { createFixedAsset } from '../../../src/services/belgium/fixed-assets';
import { createManualEntryDraft, postManualEntry } from '../../../src/services/manual-entries';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, createTenant } from '../../helpers/db';

// BE36: the corporate tax from real books.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;

async function entry(t: Tenant, date: string, lines: [code: string, cents: number][]) {
  const e = await createManualEntryDraft(t.ctx, { date, description: 'Testboeking', lines: await Promise.all(lines.map(async ([code, cents]) => ({ ledgerAccountId: await accountId(t.administrationId, code), amountCents: cents }))) });
  await postManualEntry(t.ctx, { id: e.id });
}
const code = (v: Awaited<ReturnType<typeof getCorporateTax>>, c: string) => v.lines.find((l) => l.code === c)?.cents;

beforeAll(async () => {
  A = await createBelgianTenant('Belasting A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Belasting B', 'owner', { legalForm: 'company' });
});

describe('the corporate tax of a year', () => {
  it('goes from the books to the codes, and hands the loss to the next year', async () => {
    await entry(A, '2025-03-01', [['550000', 1_000_00], ['700000', -1_000_00]]);
    await bookedPurchase(A.ctx, { number: 'V-1', date: '2025-04-01', accountCode: '614100', amountCents: 5_000_00, vatCode: 'IGEEN' });
    await bookedPurchase(A.ctx, { number: 'V-2', date: '2025-04-02', accountCode: '615200', amountCents: 100_00, vatCode: 'IGEEN' });
    const car = await saveCar(A.ctx, { name: 'Diesel', fuel: 'diesel', co2: 100, orderedOn: '2022-01-01', inUseFrom: '2022-01-01' });
    await setCarBenefit(A.ctx, { year: 2025, carId: car.id, benefitCents: 1_000_00, privateFuel: false });
    let v = await getCorporateTax(A.ctx, { year: 2025 });
    expect(v).toMatchObject({ assessmentYear: 2026, saved: false, closed: false });
    expect(v.provisional[0]).toContain('nog niet afgesloten');
    v = await saveCorporateTax(A.ctx, { year: 2025, details: { smallCompany: true, smallReason: 'Onder elke grens', reducedRate: true, reducedReason: 'Aan de voorwaarden voldaan', surchargeExempt: true, advanceCents: [0, 0, 0, 0], restaurantCents: 10_000, openingLossCents: 0, openingInvestmentCents: 0 } });
    // Loss 4.100,00; cars 30% of 4.000,00 = 1.200,00; benefit 170,00; restaurant 31,00
    expect([code(v, '1080'), code(v, '1205'), code(v, '1206'), code(v, '1208'), code(v, '1410')]).toEqual([-4_100_00, 1_200_00, 170_00, 31_00, -2_699_00]);
    expect([v.taxableCents, v.taxCents, code(v, '1722')]).toEqual([170_00, 34_00, -2_869_00]);
    expect(v.provisional).toHaveLength(1);

    await entry(A, '2026-03-01', [['550000', 10_000_00], ['700000', -10_000_00]]);
    await entry(A, '2026-12-31', [['670000', 900_00], ['450000', -900_00]]);
    await entry(A, '2026-06-01', [['140000', 200_00], ['489000', -200_00]]);
    const bill = await bookedPurchase(A.ctx, { number: 'V-3', date: '2026-01-05', accountCode: '240000', amountCents: 1_000_00, vatCode: 'IGEEN' });
    const asset = await createFixedAsset(A.ctx, { name: 'Bureau', purchaseDocumentId: bill.id, assetAccountId: await accountId(A.administrationId, '240000'), inUseOn: '2026-01-05', lifeMonths: 60 });
    v = await saveCorporateTax(A.ctx, { year: 2026, details: { smallCompany: true, smallReason: 'Onder elke grens', reducedRate: false, reducedReason: 'Bezoldiging te laag', surchargeExempt: false, advanceCents: [0, 0, 0, 1_000_00], investments: { [asset.id]: { category: 'basic', reason: 'Nieuw en eigen gebruik' } } } });
    // 9.100,00 after tax, less 200,00 paid out; back up by 900,00 tax and 200,00 dividend = 10.000,00
    expect(v.carried).toEqual({ lossCents: 2_869_00, investmentCents: 0 });
    expect([code(v, '1080'), code(v, '1201'), code(v, '1301'), code(v, '1410'), code(v, '1437'), code(v, '1436'), code(v, '1460')]).toEqual([8_900_00, 900_00, 200_00, 10_000_00, 100_00, 2_869_00, 7_031_00]);
    expect(v.taxCents).toBe(1_757_75);
    expect(v.surchargeCents).toBe(118_65 - 45_00);
    expect(v.bookedTaxCents).toBe(900_00);
    expect(v.provisional).toHaveLength(1);
  });

  it('asks for a reason, refuses unknown years and keeps administrations apart', async () => {
    await expect(saveCorporateTax(A.ctx, { year: 2025, details: { reducedRate: true, reducedReason: '' } })).rejects.toThrow('Zeg waarom het verlaagde tarief');
    await expect(saveCorporateTax(A.ctx, { year: 2025, details: { smallCompany: false } })).rejects.toThrow('alleen voor een kleine vennootschap');
    await expect(getCorporateTax(A.ctx, { year: 2024 })).rejects.toThrow('alleen bekend');
    const mine = (await getCorporateTax(A.ctx, { year: 2026 })).investments[0]!.assetId;
    await expect(saveCorporateTax(B.ctx, { year: 2026, details: { investments: { [mine]: { category: 'basic', reason: 'Niet van mij' } } } })).rejects.toMatchObject({ code: 'not_found' });
    expect(await getCorporateTax(B.ctx, { year: 2026 })).toMatchObject({ saved: false, taxableCents: 0, investments: [] });
    const sole = await createBelgianTenant('Belasting eenmanszaak');
    await expect(getCorporateTax(sole.ctx, { year: 2025 })).rejects.toThrow('alleen voor een vennootschap');
  });
});
