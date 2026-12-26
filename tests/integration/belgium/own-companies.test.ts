import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { updateAdministration } from '../../../src/services/administration';
import { compareOwnCompanies, listOwnCompanies } from '../../../src/services/belgium/own-companies';
import { importBankFile } from '../../../src/services/bank';
import { type Ctx } from '../../../src/services/context';
import { createManualEntryDraft, postManualEntry } from '../../../src/services/manual-entries';
import { belgianCustomer, bookedPurchase, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { KBC_IBAN, kbcCsv } from '../../helpers/belgian-bank';
import { accountId, asOwner, createTenant } from '../../helpers/db';
import { finalInvoice } from '../../helpers/sales';

// BE42: two administrations of one user side by side. All companies are invented.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
let stranger: Tenant;
let Bctx: Ctx;
const OTHER_IBAN = 'BE43068999999501';

beforeAll(async () => {
  A = await createBelgianTenant('Eigen A');
  B = await createBelgianTenant('Eigen B');
  stranger = await createBelgianTenant('Vreemde C');
  // The user of A is also a member of B, as a viewer.
  await asOwner(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'viewer')`, [B.administrationId, A.userId]);
  Bctx = B.ctx;
  await completeBelgianSeller(A.ctx, 'Eigen A');
  // The supplier of the helper is company B.
  await updateAdministration(Bctx, { name: 'Eigen B', enterpriseNumber: '0876543270', vatId: 'BE0876543270' });
});

describe('two own companies', () => {
  it('is for a member of both, not for MCP, and reads each side as that member', async () => {
    expect(await listOwnCompanies(A.ctx)).toEqual([{ id: B.administrationId, name: 'Eigen B' }]);
    expect(await listOwnCompanies(B.ctx)).toEqual([]);
    await expect(compareOwnCompanies(B.ctx, { year: 2026, otherId: A.administrationId })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(compareOwnCompanies(A.ctx, { year: 2026, otherId: stranger.administrationId })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(compareOwnCompanies({ ...A.ctx, source: 'mcp' }, { year: 2026, otherId: B.administrationId })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(compareOwnCompanies(A.ctx, { year: 2026, otherId: A.administrationId })).rejects.toThrow('andere administratie');
    const v = await compareOwnCompanies(A.ctx, { year: 2026, otherId: B.administrationId });
    expect(v.warnings.filter((w) => w.includes('geen contact'))).toHaveLength(2);
  });

  it('shows invoices, payments and balances that do not mirror, and books nothing', async () => {
    const customer = await belgianCustomer(A.ctx, { companyName: 'Eigen B', enterpriseNumber: '0876543270' });
    const missing = await finalInvoice(A.ctx, customer.id, { amountCents: 10_000 });
    await bookedPurchase(A.ctx, { number: 'B-7', date: '2026-05-01', accountCode: '612300', amountCents: 10_000 });
    const from = (iban: string, other: string, sign: 1 | -1, day: string) => kbcCsv([{ iban, openingCents: 100_000, transactions: [{ date: day, amountCents: sign * 5_000, name: 'Eigen', iban: other }] }]);
    await importBankFile(A.ctx, { filename: 'a.csv', bytes: from(KBC_IBAN, OTHER_IBAN, -1, '2026-06-01') });
    await importBankFile(Bctx, { filename: 'b.csv', bytes: from(OTHER_IBAN, KBC_IBAN, 1, '2026-06-03') });
    const post = async (t: Tenant, lines: [string, number][]) => {
      const draft = await createManualEntryDraft(t.ctx, { date: '2026-07-01', description: 'Rekening-courant', lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(t.administrationId, code), amountCents }))) });
      await postManualEntry(t.ctx, { id: draft.id });
    };
    await post(A, [['489000', 2_000], ['743000', -2_000]]);
    await post(B, [['612300', 1_500], ['489000', -1_500]]);

    const count = async () => (await asOwner<{ n: number }>('select count(*)::int as n from journal_entries where administration_id = any($1)', [[A.administrationId, B.administrationId]])).rows[0]!.n;
    const before = await count();
    const v = await compareOwnCompanies(A.ctx, { year: 2026, otherId: B.administrationId, accountId: await accountId(A.administrationId, '489000'), otherAccountId: await accountId(B.administrationId, '489000') });
    expect(v.sales).toMatchObject({ matched: [], onlyOurs: [{ reference: missing.number, amountCents: 12_100 }], onlyTheirs: [] });
    expect(v.purchases).toMatchObject({ matched: [], onlyOurs: [{ reference: 'B-7', amountCents: -12_100 }] });
    expect(v.payments).toMatchObject({ matched: [[{ amountCents: -5_000 }, { amountCents: 5_000 }]], onlyOurs: [], onlyTheirs: [] });
    expect(v.accounts).toMatchObject({ differenceCents: 500, mirror: { onlyOurs: [{ amountCents: 2_000 }], onlyTheirs: [{ amountCents: -1_500 }] } });
    expect(await count()).toBe(before);
    expect(v.warnings).toEqual(['Eigen B heeft geen contact met het ondernemingsnummer van Eigen A.']);

  });
});
