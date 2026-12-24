import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeFiscalYear, closeVatQuarter, getVatQuarter, listFiscalYearClosings, listPeriodLocks, listVatReturns } from '../../src/services/closing';
import { ServiceError } from '../../src/services/context';
import {
  createManualEntryDraft,
  deleteManualEntryDraft,
  getManualEntry,
  listManualEntries,
  postManualEntry,
  updateManualEntryDraft,
} from '../../src/services/manual-entries';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// SPEC.md: for every service a test with two administrations that proves A reads and changes nothing of B.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const b = { draft: '', posted: '', invoice: '', revenue: '', costs: '', debtors: '', vatReturn: '' };
const a = { revenue: '', costs: '' };
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));

beforeAll(async () => {
  A = await createTenant('Afsluiten isolatie A');
  B = await createTenant('Afsluiten isolatie B');
  b.revenue = await accountId(B.administrationId, '700000');
  b.costs = await accountId(B.administrationId, '612000');
  b.debtors = await accountId(B.administrationId, '400000');
  a.revenue = await accountId(A.administrationId, '700000');
  a.costs = await accountId(A.administrationId, '612000');
  await completeSeller(B.ctx);
  b.invoice = (await finalInvoice(B.ctx, (await dutchCustomer(B.ctx)).id, { invoiceDate: '2024-02-01' })).id;
  b.draft = (await createManualEntryDraft(B.ctx, { date: '2024-05-01', description: 'Concept van B', lines: [{ ledgerAccountId: b.costs, amountCents: 100 }, { ledgerAccountId: b.revenue, amountCents: -100 }] })).id;
  const p = await createManualEntryDraft(B.ctx, { date: '2024-05-02', description: 'Definitief van B', lines: [{ ledgerAccountId: b.costs, amountCents: 200 }, { ledgerAccountId: await accountId(B.administrationId, '612300'), amountCents: -200 }] });
  b.posted = (await postManualEntry(B.ctx, { id: p.id })).id;
  b.vatReturn = (await closeVatQuarter(B.ctx, { year: 2024, quarter: 1 })).vatReturnId!;
  // A has data of its own, so an empty answer is not the reason a test passes.
  await createManualEntryDraft(A.ctx, { date: '2024-05-01', description: 'Concept van A', lines: [{ ledgerAccountId: a.costs, amountCents: 100 }, { ledgerAccountId: a.revenue, amountCents: -100 }] });
});

describe('memoriaal services: A sees and changes nothing of B', () => {
  it('get and list return only A', async () => {
    expect((await listManualEntries(A.ctx)).items.map((m) => m.description)).toEqual(['Concept van A']);
    expect(code(await getManualEntry(A.ctx, b.draft).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await getManualEntry(A.ctx, b.posted).catch((e: unknown) => e))).toBe('not_found');
  });

  it('update, delete and post of B fail and change nothing', async () => {
    expect(code(await updateManualEntryDraft(A.ctx, { id: b.draft, description: 'gekaapt' }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await deleteManualEntryDraft(A.ctx, { id: b.draft }).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await postManualEntry(A.ctx, { id: b.draft }).catch((e: unknown) => e))).toBe('not_found');
    expect(await getManualEntry(B.ctx, b.draft)).toMatchObject({ status: 'draft', description: 'Concept van B' });
  });

  it('a draft of A cannot refer to an account, VAT code or invoice of B', async () => {
    const refs = [
      { ledgerAccountId: b.costs, amountCents: 100 },
      { ledgerAccountId: a.costs, amountCents: 100, vatCodeId: await vatCodeId(B.administrationId, 'I21') },
      { ledgerAccountId: await accountId(A.administrationId, '400000'), amountCents: 100, salesInvoiceId: b.invoice },
    ];
    for (const line of refs) {
      const err = await createManualEntryDraft(A.ctx, { date: '2024-05-01', description: 'x', lines: [line, { ledgerAccountId: a.revenue, amountCents: -100 }] }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ServiceError);
      expect((err as ServiceError).message).toMatch(/bestaat niet in deze administratie/);
    }
    expect(await asOwner<{ n: number }>(`select count(*)::int as n from manual_entries where administration_id = $1`, [A.administrationId]).then((r) => r.rows[0]!.n)).toBe(1);
  });

  it('as the app role with raw SQL, A sees no memoriaal of B and cannot post one for B', async () => {
    const err = await inAppTransaction({ userId: A.userId, administrationId: A.administrationId }, async (c) => {
      const r = await c.query(`select id from manual_entries where id = any($1)`, [[b.draft, b.posted]]);
      expect(r.rows).toEqual([]);
      const u = await c.query(`update manual_entries set description = 'x' where id = $1`, [b.draft]);
      expect(u.rowCount).toBe(0);
      await c.query(`insert into manual_entries (administration_id, date, description, lines, created_via) values ($1, '2024-01-01', 'x', '[]', 'ui')`, [B.administrationId]);
    });
    expect(err?.message).toMatch(/row-level security/);
  });
});

describe('closing services: A sees and closes nothing of B', () => {
  it('B closing a quarter does not close it for A', async () => {
    expect((await listVatReturns(A.ctx)).items).toEqual([]);
    expect((await listPeriodLocks(A.ctx)).items).toEqual([]);
    expect(await getVatQuarter(A.ctx, { year: 2024, quarter: 1 })).toMatchObject({ closed: false, vatReturnId: null });
    expect((await listVatReturns(B.ctx)).items.map((r) => r.vatReturnId)).toEqual([b.vatReturn]);
  });

  it('A closes its own quarters and year without touching B', async () => {
    for (const q of [1, 2, 3, 4]) await closeVatQuarter(A.ctx, { year: 2024, quarter: q });
    const y = await closeFiscalYear(A.ctx, { year: 2024 });
    expect(y.year).toBe(2024);
    expect((await listFiscalYearClosings(B.ctx)).items).toEqual([]);
    expect((await listPeriodLocks(B.ctx)).items.map((l) => l.kind)).toEqual(['vat']);
    expect(await getVatQuarter(B.ctx, { year: 2024, quarter: 2 })).toMatchObject({ closed: false });
  });

  it('as the app role with raw SQL, A sees no closing row of B and cannot lock a period of B', async () => {
    const err = await inAppTransaction({ userId: A.userId, administrationId: A.administrationId }, async (c) => {
      expect((await c.query(`select id from vat_returns where administration_id = $1`, [B.administrationId])).rows).toEqual([]);
      expect((await c.query(`select id from period_locks where administration_id = $1`, [B.administrationId])).rows).toEqual([]);
      await c.query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2030-01-01', '2030-12-31')`, [B.administrationId]);
    });
    expect(err?.message).toMatch(/outside the active administration|row-level security/);
  });
});
