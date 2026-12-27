import '../../helpers/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../../src/db/admin';
import { closePools } from '../../../src/db/pools';
import { getStorage } from '../../../src/lib/storage';
import { saveCar } from '../../../src/services/belgium/cars';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { createFixedAsset } from '../../../src/services/belgium/fixed-assets';
import { setNoWages } from '../../../src/services/belgium/payroll';
import { saveTaxAdvice } from '../../../src/services/belgium/tax-advice';
import { type Ctx } from '../../../src/services/context';
import { deleteAdministration } from '../../../src/services/delete-administration';
import { requestExport } from '../../../src/services/export';
import { READ_ONLY_REFUSAL } from '../../../src/services/permissions';
import { uploadPurchaseDocument } from '../../../src/services/purchases';
import { BELGIAN_TABLES, bookedPurchase, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, inAppTransaction, ownerUrl } from '../../helpers/db';
import { switchReadOnly } from '../../helpers/read-only';
import { ublBytes } from '../../helpers/ubl';

// BE50: read-only and deleting (SPEC.md points 14 and 16) hold for a Belgian administration and its own tables too.

let A: Ctx;
let B: Ctx;

const advice = (year: number) => ({ year, summary: 'Samenvatting van het advies', assumptions: '', recommendations: [{ title: 'Voorafbetalen', text: 'Betaal op tijd vooraf.', legalBasis: 'art. 218 WIB 92', amountCents: 100, deadline: '2026-04-10' }] });
const car = { name: 'Auto', fuel: 'electric', orderedOn: '2025-01-01', inUseFrom: '2025-01-01' } as const;

/** Bookings, a closed VAT period and rows in the Belgian registers. */
async function company(name: string): Promise<Ctx> {
  const { ctx } = await createBelgianTenant(name, 'owner', { legalForm: 'company' });
  await completeBelgianSeller(ctx, name);
  const machine = await bookedPurchase(ctx, { number: 'M-1', date: '2025-02-01', accountCode: '230000', amountCents: 500000, vatCode: 'I21' });
  await createFixedAsset(ctx, { name: 'Machine', assetAccountId: await accountId(ctx.administrationId, '230000'), costCents: 500000, inUseOn: '2025-02-01', lifeMonths: 60, purchaseDocumentId: machine.id });
  await saveCar(ctx, car);
  await setNoWages(ctx, { year: 2025, noWages: true });
  await saveTaxAdvice(ctx, advice(2025));
  await closeVatPeriod(ctx, { year: 2025, quarter: 1 });
  return ctx;
}

const counts = async (ctx: Ctx) => {
  const out: Record<string, number> = {};
  for (const t of [...BELGIAN_TABLES, 'journal_entries', 'journal_lines', 'purchase_documents', 'documents', 'vat_returns', 'period_locks']) out[t] = (await asOwner(`select 1 from ${t} where administration_id = $1`, [ctx.administrationId])).rowCount!;
  return out;
};

beforeAll(async () => {
  [A, B] = [await company('Weg'), await company('Blijft')];
}, 60_000);
afterAll(() => closePools());

it('knows every Belgian table', async () => {
  const r = await asOwner<{ t: string }>(`select tablename as t from pg_tables where schemaname = 'public' and tablename = any($1)`, [BELGIAN_TABLES]);
  expect(r.rowCount).toBe(BELGIAN_TABLES.length);
});

describe('read-only', () => {
  beforeAll(async () => void (await switchReadOnly(A.administrationId, true)));

  it.each<[string, () => Promise<unknown>]>([
    ['a car', () => saveCar(A, { ...car, name: 'Tweede' })],
    ['a year without wages', () => setNoWages(A, { year: 2024, noWages: true })],
    ['tax advice', () => saveTaxAdvice(A, advice(2025))],
    ['closing a VAT period', () => closeVatPeriod(A, { year: 2025, quarter: 2 })],
    ['an e-invoice', () => uploadPurchaseDocument(A, { filename: 'factuur.xml', bytes: ublBytes({ id: 'R-1' }) })],
  ])('refuses %s', async (_, call) => {
    await expect(call()).rejects.toMatchObject({ code: 'forbidden', message: READ_ONLY_REFUSAL });
  });

  it('is refused by the database on every Belgian table', async () => {
    for (const t of BELGIAN_TABLES) expect((await inAppTransaction({ administrationId: A.administrationId }, async (c) => void (await c.query(`delete from ${t} where false`))))?.message, t).toMatch(/read-only|permission denied/);
  });

  it('leaves exporting, and the other administration', async () => {
    expect((await requestExport(A, { kind: 'tables_csv' })).fileCount).toBeGreaterThan(1);
    await saveCar(B, { ...car, name: 'Tweede' });
  });
});

it('deleting takes every row and file of it, and nothing of another one', async () => {
  const [before, other] = [await counts(A), await counts(B)];
  for (const t of ['fixed_assets', 'cars', 'year_inputs', 'tax_advices', 'vat_returns', 'journal_lines']) expect(before[t], t).toBeGreaterThan(0);
  const { db, close } = ownerDb(ownerUrl());
  try {
    await deleteAdministration(db, getStorage(), A.administrationId, 10);
  } finally {
    await close();
  }
  expect(Object.values(await counts(A)).every((n) => n === 0)).toBe(true);
  expect(await getStorage().listAdministration(A.administrationId)).toEqual([]);
  expect(await counts(B)).toEqual(other);
});
