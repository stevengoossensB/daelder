import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { createBankAccount } from '../../../src/services/bank';
import { deleteFiledAccounts, importFiledAccounts, listFiledAccounts } from '../../../src/services/belgium/filed-accounts';
import { getManualEntry, postManualEntry, reverseManualEntry, updateManualEntryDraft } from '../../../src/services/manual-entries';
import { getBalanceSheet } from '../../../src/services/reports';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction } from '../../helpers/db';
import { filedBytes, filedXbrl } from '../../helpers/nbb';

// BE33: the opening balance from the annual accounts filed last year.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;

/** Each company needs a number of its own, and the file must carry it. */
async function company(name: string, number: string): Promise<Tenant> {
  const t = await createBelgianTenant(name, 'owner', { legalForm: 'company' });
  await asOwner(`update administrations set enterprise_number = $2 where id = $1`, [t.administrationId, number]);
  return t;
}
const file = (enterpriseNumber: string, o = {}) => ({ filename: 'jaarrekening.xbrl', bytes: filedBytes({ enterpriseNumber, ...o }) });

beforeAll(async () => {
  A = await company('Beginbalans A', '0999999922');
  B = await company('Beginbalans B', '0123456749');
});

describe('the opening balance', () => {
  it('is a balanced draft that matches the filed total, and can be split before posting', async () => {
    const bank = await createBankAccount(A.ctx, { iban: 'BE68539007547034', name: 'Zicht' });
    const f = await importFiledAccounts(A.ctx, file('0999999922'));
    expect(f).toMatchObject({ fiscalYear: 2024, modelSize: 'micro', capital: 'no_capital', companyName: 'Voorbeeld Advies', opening: { date: '2025-01-01', status: 'draft', differences: [] } });
    expect(f.rubrics).toContainEqual({ section: 'assets', code: '20/58', label: 'Totaal der activa', currentCents: 5_000_000, priorCents: 4_500_000 });
    const draft = await getManualEntry(A.ctx, f.opening!.manualEntryId);
    expect(draft).toMatchObject({ status: 'draft', differenceCents: 0, documentId: f.documentId });
    expect(draft.warnings.map((w) => w.code)).toEqual(['opening_from_filing']);

    // The user moves the VAT to its own account: other headings, so it is named.
    const [taxes, vat] = [await accountId(A.administrationId, '450000'), await accountId(A.administrationId, '454000')];
    const line = (id: string, amountCents: number) => ({ ledgerAccountId: id, amountCents });
    await updateManualEntryDraft(A.ctx, { id: draft.id, lines: [...draft.lines.filter((l) => l.ledgerAccountId !== taxes), line(taxes, -400_000), line(vat, -200_000)] });
    expect((await listFiledAccounts(A.ctx)).items[0]!.opening!.differences.map((d) => [d.code, d.bookedCents])).toEqual([['450/3', 400_000]]);

    await postManualEntry(A.ctx, { id: draft.id });
    const sheet = await getBalanceSheet(A.ctx, { date: '2025-01-01' });
    expect(sheet.assetsCents).toBe(5_000_000);
    expect(sheet.assets.find((x) => x.accountId === bank.ledgerAccountId)?.amountCents).toBe(1_900_000);
    await expect(deleteFiledAccounts(A.ctx, { id: f.id })).rejects.toThrow('tegen');
    await reverseManualEntry(A.ctx, { id: draft.id, date: '2025-01-01' });
    expect((await listFiledAccounts(A.ctx)).items[0]!.opening!.status).toBe('reversed');
    await deleteFiledAccounts(A.ctx, { id: f.id });
    const again = await importFiledAccounts(A.ctx, file('0999999922'));
    await deleteFiledAccounts(A.ctx, { id: again.id });
    await expect(getManualEntry(A.ctx, again.opening!.manualEntryId)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses another company, another year end and a year that has bookings', async () => {
    await expect(importFiledAccounts(B.ctx, file('0999999922'))).rejects.toThrow('andere onderneming');
    await expect(importFiledAccounts(B.ctx, file('0123456749', { periodEnd: '2024-06-30' }))).rejects.toThrow('31 december');
    await expect(importFiledAccounts(B.ctx, { filename: 'x.pdf', bytes: new TextEncoder().encode('%PDF-1.7') })).rejects.toThrow('XBRL');
    await bookedPurchase(B.ctx, { number: 'BB-1', date: '2025-02-01', accountCode: '612000', amountCents: 1000 });
    await expect(importFiledAccounts(B.ctx, file('0123456749', { periodEnd: '2025-12-31' }))).rejects.toThrow('al boekingen');
    // The figures alone are fine, once per year.
    const kept = await importFiledAccounts(B.ctx, { ...file('0123456749', { periodEnd: '2025-12-31' }), opening: false });
    expect(kept.opening).toBeNull();
    await expect(importFiledAccounts(B.ctx, { ...file('0123456749', { periodEnd: '2025-12-31' }), opening: false })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('is only for a Belgian company', async () => {
    const [sole, dutch] = [await createBelgianTenant('Beginbalans eenmanszaak'), await createTenant('Beginbalans NL')];
    await expect(listFiledAccounts(sole.ctx)).rejects.toThrow('vennootschap');
    await expect(listFiledAccounts(dutch.ctx)).rejects.toThrow('Belgische');
  });
});

it('another administration sees and changes nothing', async () => {
  const mine = (await listFiledAccounts(B.ctx)).items[0]!;
  expect((await listFiledAccounts(A.ctx)).items).toEqual([]);
  await expect(deleteFiledAccounts(A.ctx, { id: mine.id })).rejects.toMatchObject({ code: 'not_found' });
  await inAppTransaction(A, async (c) => {
    expect((await c.query('select * from filed_accounts where administration_id = $1', [B.administrationId])).rows).toEqual([]);
    await expect(c.query(`insert into filed_accounts (administration_id, fiscal_year, document_id, model_size, capital, figures, created_by_user_id) values ($1, 2020, $2, 'micro', 'capital', '{}', $3)`, [B.administrationId, mine.documentId, A.userId])).rejects.toThrow(/row-level security/);
  });
  expect(filedXbrl()).not.toContain('0123456749');
});
