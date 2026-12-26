import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { assignCarCosts, getCarYear, saveCar, setCarBenefit } from '../../../src/services/belgium/cars';
import { createDepreciationDraft, createFixedAsset } from '../../../src/services/belgium/fixed-assets';
import { postManualEntry } from '../../../src/services/manual-entries';
import { reversePurchaseDocument } from '../../../src/services/purchases';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, createTenant, inAppTransaction } from '../../helpers/db';

// BE35: cars, the costs booked for them and the part that is not deductible.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;

beforeAll(async () => {
  A = await createBelgianTenant('Wagens A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Wagens B', 'owner', { legalForm: 'company' });
});

describe('the cars of a year', () => {
  it('takes the costs and the depreciation of the only car, and asks when there are two', async () => {
    const bill = await bookedPurchase(A.ctx, { number: 'W-1', date: '2025-01-01', accountCode: '241000', amountCents: 2_000_000, vatCode: 'IGEEN' });
    const asset = await createFixedAsset(A.ctx, { name: 'Benzinewagen', purchaseDocumentId: bill.id, assetAccountId: await accountId(A.administrationId, '241000'), inUseOn: '2025-01-01', lifeMonths: 60 });
    await postManualEntry(A.ctx, { id: (await createDepreciationDraft(A.ctx, { year: 2025 })).id });
    await bookedPurchase(A.ctx, { number: 'W-2', date: '2025-03-01', accountCode: '614200', amountCents: 100_000, vatCode: 'IGEEN', description: 'Verzekering' });
    const wrong = await bookedPurchase(A.ctx, { number: 'W-3', date: '2025-03-02', accountCode: '614100', amountCents: 5_000, vatCode: 'IGEEN' });
    await reversePurchaseDocument(A.ctx, { id: wrong.id, date: '2025-03-02' });
    expect(await getCarYear(A.ctx, { year: 2025 })).toMatchObject({ cars: [], unassignedCents: 100_000 });

    const petrol = await saveCar(A.ctx, { name: 'Benzinewagen', fuel: 'petrol', co2: 119, orderedOn: '2022-11-01', inUseFrom: '2025-01-01', fixedAssetId: asset.id });
    // (4.000,00 + 1.000,00) x 36,5%
    let v = await getCarYear(A.ctx, { year: 2025 });
    expect(v).toMatchObject({ unassignedCents: 0, rejectedCents: 182_500, warnings: [], cars: [{ fixedAsset: 'Benzinewagen', result: { otherBps: 6350, depreciationCents: 400_000, otherCents: 100_000 } }] });

    const phev = await saveCar(A.ctx, { name: 'Hybride', fuel: 'plugin_hybrid', co2: 30, orderedOn: '2023-02-01', inUseFrom: '2025-06-01' });
    await bookedPurchase(A.ctx, { number: 'W-4', date: '2025-07-01', accountCode: '614100', amountCents: 80_000, vatCode: 'IGEEN', description: 'Tankkaart' });
    v = await getCarYear(A.ctx, { year: 2025 });
    expect(v.unassignedCents).toBe(80_000);
    expect(v.warnings[0]).toContain('1 kost');
    const line = v.lines.find((l) => l.carId === null)!;
    await assignCarCosts(A.ctx, { journalLineIds: [line.id], carId: phev.id, fuel: true });
    await setCarBenefit(A.ctx, { year: 2025, carId: petrol.id, benefitCents: 200_000, privateFuel: true });
    v = await getCarYear(A.ctx, { year: 2025 });
    // Petrol: 3.000,00 x 36,5% = 1.095,00; hybrid fuel: 800,00 x 50%
    expect(v).toMatchObject({ unassignedCents: 0, rejectedCents: 109_500 + 40_000, benefitRejectedCents: 80_000 });
    await assignCarCosts(A.ctx, { journalLineIds: [line.id], carId: null });
    expect((await getCarYear(A.ctx, { year: 2025 })).unassignedCents).toBe(80_000);
    await expect(saveCar(A.ctx, { name: 'Dubbel', fuel: 'petrol', orderedOn: '2022-01-01', inUseFrom: '2022-01-01', fixedAssetId: asset.id })).rejects.toThrow('andere auto');
  });

  it('refuses a cost that is not for a car, and what belongs to someone else', async () => {
    const other = await bookedPurchase(A.ctx, { number: 'W-5', date: '2025-08-01', accountCode: '612000', amountCents: 1_000 });
    let lines: { id: string }[] = [];
    await inAppTransaction({ userId: A.userId, administrationId: A.administrationId }, async (c) => {
      lines = (await c.query(`select l.id from journal_lines l join journal_entries e on e.id = l.entry_id join ledger_accounts a on a.id = l.ledger_account_id where e.purchase_document_id = $1 and a.code = '612000'`, [other.id])).rows;
    });
    const car = (await getCarYear(A.ctx, { year: 2025 })).cars[0]!;
    await expect(assignCarCosts(A.ctx, { journalLineIds: [lines[0]!.id], carId: car.id })).rejects.toThrow('rekeningen voor auto');
    await expect(assignCarCosts(B.ctx, { journalLineIds: [lines[0]!.id], carId: car.id })).rejects.toMatchObject({ code: 'not_found' });
    await expect(setCarBenefit(B.ctx, { year: 2025, carId: car.id, benefitCents: 1, privateFuel: false })).rejects.toMatchObject({ code: 'not_found' });
    await expect(saveCar(B.ctx, { id: car.id, name: 'Gekaapt', fuel: 'petrol', orderedOn: '2022-01-01', inUseFrom: '2022-01-01' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(saveCar(A.ctx, { name: 'Achterstevoren', fuel: 'petrol', orderedOn: '2022-01-01', inUseFrom: '2022-02-01', inUseUntil: '2022-01-01' })).rejects.toMatchObject({ code: 'validation' });
    await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      expect((await c.query('select * from cars')).rows).toEqual([]);
      expect((await c.query('select * from car_costs')).rows).toEqual([]);
      await expect(c.query(`insert into cars (administration_id, name, fuel, ordered_on, in_use_from, created_by_user_id) values ($1, 'x', 'petrol', '2025-01-01', '2025-01-01', $2)`, [A.administrationId, A.userId])).rejects.toThrow(/row-level security/);
    });
    await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      await expect(c.query(`insert into car_costs (administration_id, journal_line_id, car_id, created_by_user_id) values ($1, $2, $3, $4)`, [A.administrationId, lines[0]!.id, car.id, A.userId])).rejects.toThrow(/row-level security/);
    });
    const sole = await createBelgianTenant('Wagens eenmanszaak');
    await expect(getCarYear(sole.ctx, { year: 2025 })).rejects.toThrow('alleen voor een vennootschap');
  });
});
