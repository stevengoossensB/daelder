import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../../src/services/bank';
import { createAccrualDraft, postAccrual, reverseAccrual } from '../../../src/services/belgium/accruals';
import { createAssetDisposalDraft, createFixedAsset } from '../../../src/services/belgium/fixed-assets';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { getTurnoverCheck } from '../../../src/services/belgium/turnover-check';
import { createManualEntryDraft, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { createCreditNoteDraft, finalizeSalesInvoice } from '../../../src/services/sales-invoices';
import { explainFinding, getYearCheck } from '../../../src/services/year-check';
import { ingCsv } from '../../helpers/bank';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, vatCodeId } from '../../helpers/db';
import { finalInvoice, germanCustomer } from '../../helpers/sales';

// BE91: the turnover of a year in the books beside its VAT returns, through the services that make the bookings.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
let A: Tenant;
let M: Tenant;
const check = (t = A, year = 2025) => getTurnoverCheck(t.ctx, { year });
const reasons = async (t = A, year = 2025) => (await check(t, year)).groups.map((g) => [g.reason, g.account.split(' ')[0], g.differenceCents]);
const finding = async (t = A) => (await getYearCheck(t.ctx, { year: 2025 })).steps.find((s) => s.step === 'vat')!.findings.find((f) => f.key === 'vat_turnover');
async function manual(t: Tenant, date: string, description: string, lines: [string, number][]) {
  const d = await createManualEntryDraft(t.ctx, {
    date,
    description,
    lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(t.administrationId, code), amountCents }))),
  });
  return postManualEntry(t.ctx, { id: d.id });
}

/** Money on the bank for a sale with 21% VAT, booked straight on an account. */
async function sold(date: string, amountCents: number, code: string) {
  await importBankFile(A.ctx, { filename: 'bank.csv', bytes: ingCsv('NL91ABNA0417164300', [{ date, amountCents }]) });
  const [tx] = (await listBankTransactions(A.ctx, { status: 'unprocessed', limit: 10 })).items;
  await bookBankTransaction(A.ctx, { id: tx!.id, booking: { type: 'direct', ledgerAccountId: await accountId(A.administrationId, code), vatCodeId: await vatCodeId(A.administrationId, 'V21') } });
}

beforeAll(async () => {
  A = await createBelgianTenant('Omzet A', 'owner', { legalForm: 'company' });
  M = await createBelgianTenant('Omzet per maand', 'owner', { vatPeriod: 'month' });
  await completeBelgianSeller(A.ctx);
  await completeBelgianSeller(M.ctx);
});

describe('turnover beside the VAT returns', () => {
  let january: Awaited<ReturnType<typeof finalInvoice>>;

  it('agrees for ordinary sales and a credit note', async () => {
    const customer = await belgianCustomer(A.ctx, { vatId: 'BE0876543270', enterpriseNumber: '0876543270' });
    january = await finalInvoice(A.ctx, customer.id, { invoiceDate: '2025-01-15', amountCents: 100_000 });
    await finalInvoice(A.ctx, customer.id, { invoiceDate: '2025-04-15', amountCents: 50_000, code: 'VVERL' });
    const small = await finalInvoice(A.ctx, customer.id, { invoiceDate: '2025-04-20', amountCents: 20_000 });
    const credit = await createCreditNoteDraft(A.ctx, { invoiceId: small.id, invoiceDate: '2025-04-21' });
    await finalizeSalesInvoice(A.ctx, { id: credit.id });
    const c = await check();
    expect(c).toMatchObject({ comparable: true, booksCents: 150_000, returnsCents: 150_000, differenceCents: 0, groups: [], grids: { '03': 120_000, '45': 50_000, '49': 20_000 } });
    expect(c.periods.map((p) => [p.label, p.booksCents, p.returnsCents, p.closed])).toEqual([['kwartaal 1', 100_000, 100_000, false], ['kwartaal 2', 50_000, 50_000, false], ['kwartaal 3', 0, 0, false], ['kwartaal 4', 0, 0, false]]);
    expect(await finding()).toBeUndefined();
  });

  it('gives the reason of each difference', async () => {
    // A service to a German customer in December, invoiced in January: the VAT date is the day of delivery.
    await finalInvoice(A.ctx, (await germanCustomer(A.ctx)).id, { invoiceDate: '2026-01-05', deliveryDate: '2025-12-20', amountCents: 30_000, code: 'VEUD' });
    const entry = (await asOwner<{ id: string }>('select id from journal_entries where administration_id = $1 and sales_invoice_id = $2', [A.administrationId, january.id])).rows[0]!.id;
    const accrual = await createAccrualDraft(A.ctx, { journalEntryId: entry, direction: 'next', amountCents: 40_000 });
    await postAccrual(A.ctx, { id: accrual.id });
    // A laptop sold with VAT.
    await sold('2025-06-10', 6_050, '741000');
    const groups = await reasons();
    expect(groups).toContainEqual(['from_other_year', '700100', -30_000]);
    expect(groups).toContainEqual(['accrual', '700000', -40_000]);
    expect(groups).toContainEqual(['other_income', '741000', -5_000]);
    expect(await reasons(A, 2026)).toEqual([['in_other_return', '700100', 30_000], ['accrual', '700000', 40_000]]);
    expect(await finding()).toBeUndefined();
    // Taken back, it is no difference any more.
    await reverseAccrual(A.ctx, { id: accrual.id });
    expect((await reasons()).map((g) => g[0])).not.toContain('accrual');
  });

  it('turnover without a VAT code has to be looked at, and is explained in the year check', async () => {
    const wrong = await manual(A, '2025-07-01', 'Omzet zonder btw-code', [['570000', 9_000], ['700000', -9_000]]);
    expect(await reasons()).toContainEqual(['no_vat_code', '700000', 9_000]);
    expect(await check()).toMatchObject({ openCents: 9_000 });
    const f = (await finding())!;
    expect(f).toMatchObject({ severity: 'check', href: '/rapporten/jaareinde/omzet-btw?jaar=2025', fingerprint: 'no_vat_code:700000:9000', message: expect.stringContaining('EUR 90,00') });
    await explainFinding(A.ctx, { year: 2025, key: f.key, fingerprint: f.fingerprint, reason: 'Zit in de aangifte van het vorige programma' });
    expect((await finding())!.explanation).toMatchObject({ reason: 'Zit in de aangifte van het vorige programma' });
    await reverseManualEntry(A.ctx, { id: wrong.id, date: '2025-07-02' });
    expect(await finding()).toBeUndefined();
  });

  it('a bank booking with a sales code counts on both sides', async () => {
    const before = await check();
    await sold('2025-08-01', 12_100, '700000');
    const after = await check();
    expect([after.booksCents - before.booksCents, after.returnsCents - before.returnsCents, after.differenceCents - before.differenceCents]).toEqual([10_000, 10_000, 0]);
  });

  it('the sale of an asset leaves turnover through the register', async () => {
    const asset = await createFixedAsset(A.ctx, { name: 'Laptop', assetAccountId: await accountId(A.administrationId, '240100'), inUseOn: '2025-01-01', costCents: 90_000, lifeMonths: 36 });
    const draft = await createAssetDisposalDraft(A.ctx, { id: asset.id, kind: 'sale', date: '2025-09-01', proceedsCents: 7_000, proceedsAccountId: await accountId(A.administrationId, '700000') });
    await postManualEntry(A.ctx, { id: draft.id });
    expect(await reasons()).toContainEqual(['asset_sale', '700000', -7_000]);
    expect(await finding()).toBeUndefined();
  });

  it('follows monthly returns and shows which are closed', async () => {
    const customer = await belgianCustomer(M.ctx);
    await finalInvoice(M.ctx, customer.id, { invoiceDate: '2025-01-31', amountCents: 1_000 });
    await closeVatPeriod(M.ctx, { year: 2025, month: 1 });
    const c = await check(M);
    expect(c.periods).toHaveLength(12);
    expect(c.periods[0]).toMatchObject({ label: 'januari', booksCents: 1_000, returnsCents: 1_000, closed: true });
    expect(c.periods[1]!.closed).toBe(false);
    expect(c.notices).toEqual([expect.stringContaining('Nog niet elke btw-periode')]);
  });

  it('is only for a Belgian administration, and only for its members', async () => {
    const N = await createTenant('Omzet NL');
    await expect(getTurnoverCheck(N.ctx, { year: 2025 })).rejects.toThrow('alleen voor een Belgische administratie');
    expect((await getYearCheck(N.ctx, { year: 2025 })).steps.flatMap((s) => s.findings.map((f) => f.key))).not.toContain('vat_turnover');
    await expect(getTurnoverCheck({ ...M.ctx, administrationId: A.administrationId }, { year: 2025 })).rejects.toMatchObject({ code: 'forbidden' });
  });
});
