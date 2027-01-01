import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseFiledAccounts } from '../../../src/core/belgium/filed-accounts';
import { annualAccountsFile, annualAccountsPackage, getAnnualAccounts, saveAnnualAccounts } from '../../../src/services/belgium/annual-accounts';
import { getFilingContact, saveFilingContact } from '../../../src/services/belgium/filing-contact';
import { intervatFile } from '../../../src/services/belgium/intervat';
import { importFiledAccounts, listFiledAccounts } from '../../../src/services/belgium/filed-accounts';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { closeFiscalYear } from '../../../src/services/closing';
import { requestExport } from '../../../src/services/export';
import { createManualEntryDraft, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { getBalanceSheet, getProfitAndLoss } from '../../../src/services/reports';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction } from '../../helpers/db';
import { filedBytes } from '../../helpers/nbb';

// BE34: the annual accounts for the National Bank, from a year that started with the filing of the year before.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const NUMBER = '0999999922';

async function memo(date: string, lines: [string, number][]) {
  const draft = await createManualEntryDraft(A.ctx, { date, description: 'Memoriaal', lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(A.administrationId, code), amountCents }))) });
  return postManualEntry(A.ctx, { id: draft.id });
}
const CONTACT = {
  office: 'Voorbeeld Accountants', enterpriseNumber: 'BE 0123.456.749', firstName: 'Bo', lastName: 'Voorbeeld', position: 'Accountant', street: 'Dorp', number: '3', postalCode: '9000', city: 'Gent',
  email: 'bo@voorbeeld.example', phone: '09 000 00 00', filesVat: true,
};
const DETAILS = {
  address: { street: 'Voorbeeldstraat', number: '1', postalCode: '9000', city: 'Gent' },
  court: 'Gent, afdeling Gent' as const,
  lastDeedOn: '2020-03-02',
  approvedOn: '2026-05-20',
  debtOverFiveYearsCents: 100_000,
  directors: [{ firstName: 'An', lastName: 'Voorbeeld', function: 'Bestuurder', street: 'Dorp', number: '2', postalCode: '9000', city: 'Gent', country: 'BE' }],
  valuationRules: 'Afschrijving lineair.',
};

beforeAll(async () => {
  A = await createBelgianTenant('Jaarrekening A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Jaarrekening B', 'owner', { legalForm: 'company' });
  await asOwner(`update administrations set enterprise_number = $2 where id = $1`, [A.administrationId, NUMBER]);
  const filed = await importFiledAccounts(A.ctx, { filename: 'vorige.xbrl', bytes: filedBytes({ enterpriseNumber: NUMBER }) });
  await postManualEntry(A.ctx, { id: filed.opening!.manualEntryId });
  await bookedPurchase(A.ctx, { number: 'JR-1', date: '2025-02-01', accountCode: '240100', amountCents: 200_000 });
  await memo('2025-06-30', [['416000', 1_000_000], ['743000', -1_000_000]]);
  await memo('2025-12-31', [['630200', 50_000], ['240109', -50_000]]);
  const wrong = await memo('2025-12-31', [['630200', 1], ['240109', -1]]);
  await reverseManualEntry(A.ctx, { id: wrong.id, date: '2025-12-31' });
  // The division of the result: a legal reserve and a dividend.
  await memo('2025-12-31', [['140000', 300_000], ['130000', -40_000], ['489100', -260_000]]);
});

describe('the figures', () => {
  it('are provisional before the year is closed, and match the reports', async () => {
    const v = await getAnnualAccounts(A.ctx, { year: 2025 });
    expect(v).toMatchObject({ closed: false, saved: false, prior: 'filing', input: { modelSize: 'micro', legalForm: 'bv' } });
    expect(v.missing[0]).toContain('Sluit eerst boekjaar 2025 af');
    const of = (code: string) => v.rubrics.find((r) => r.code === code);
    const sheet = await getBalanceSheet(A.ctx, { date: '2025-12-31' });
    const pl = await getProfitAndLoss(A.ctx, { from: '2025-01-01', to: '2025-12-31' });
    expect(of('20/58')!.currentCents).toBe(sheet.assetsCents);
    expect(of('9905')!.currentCents).toBe(pl.resultCents);
    expect(of('9905')).toMatchObject({ currentCents: 950_000, priorCents: -250_000 });
    // Loss of 2.500,00 carried in + 9.500,00 - 3.000,00
    expect(of('14')).toMatchObject({ currentCents: 400_000, priorCents: -250_000 });
    expect(of('14P')!.currentCents).toBe(-250_000);
    expect(of('6920')!.currentCents).toBe(40_000);
    expect(of('694')!.currentCents).toBe(260_000);
    expect(v.notes).toEqual([{ title: 'Materiële vaste activa', rubrics: expect.arrayContaining([expect.objectContaining({ code: '8199P', cents: 1_200_000 }), expect.objectContaining({ code: '8169', cents: 200_000 }), expect.objectContaining({ code: '8279', cents: 50_000 })]) }]);
    await expect(annualAccountsFile(A.ctx, 2025)).rejects.toThrow('nog niet volledig');
  });

  it('become a file that Daelder itself reads back', async () => {
    for (const quarter of [1, 2, 3, 4] as const) await closeVatPeriod(A.ctx, { year: 2025, quarter });
    await closeFiscalYear(A.ctx, { year: 2025 });
    const v = await saveAnnualAccounts(A.ctx, { year: 2025, details: DETAILS });
    expect(v).toMatchObject({ closed: true, saved: true, missing: [] });
    const file = await annualAccountsFile(A.ctx, 2025);
    expect(file.filename).toBe(`jaarrekening-${NUMBER}-2025.xbrl`);
    const back = parseFiledAccounts(file.xml);
    for (const r of v.rubrics) {
      expect(back.current[r.section][r.code] ?? 0, r.code).toBe(r.currentCents);
      expect(back.prior[r.section][r.code] ?? 0, r.code).toBe(r.priorCents);
    }
    const stored = await requestExport(A.ctx, { kind: 'annual_accounts_xbrl', year: 2025 });
    expect(stored).toMatchObject({ originalFilename: file.filename, mimeType: 'application/xml' });
    expect((await requestExport(A.ctx, { kind: 'annual_accounts_pdf', year: 2025 })).mimeType).toBe('application/pdf');
    // The package: with the contact person once there is one.
    const names = async () => {
      const zip = await requestExport(A.ctx, { kind: 'annual_accounts_zip', year: 2025 });
      expect(zip).toMatchObject({ originalFilename: `jaarrekening-${NUMBER}-2025.zip`, mimeType: 'application/zip' });
      return (await annualAccountsPackage(A.ctx, 2025)).files.map((f) => f.name);
    };
    expect(await names()).toEqual(['Jaarrekening A-data.xbrl', 'Jaarrekening A-vendor.xbrl']);
    await expect(saveFilingContact(A.ctx, { contact: { ...CONTACT, email: 'geen' } })).rejects.toThrow('e-mailadres');
    await asOwner('update administrations set vat_id = $2 where id = $1', [A.administrationId, `BE${NUMBER}`]);
    await saveFilingContact(A.ctx, { contact: CONTACT });
    expect(await names()).toEqual(['Jaarrekening A-data.xbrl', 'Jaarrekening A-contact.xbrl', 'Jaarrekening A-vendor.xbrl']);
    expect((await intervatFile(A.ctx, { kind: 'intervat_vat_return', year: 2025, quarter: 4 })).xml).toContain('<Name>Voorbeeld Accountants</Name>');
    expect(await getFilingContact(B.ctx)).toEqual({ contact: null });
    await saveFilingContact(A.ctx, { contact: null });
    expect(await getFilingContact(A.ctx)).toEqual({ contact: null });
    expect((await intervatFile(A.ctx, { kind: 'intervat_vat_return', year: 2025, quarter: 4 })).xml).not.toContain('Representative');
    // Next year starts from these answers, without the ones that belong to one year.
    expect((await getAnnualAccounts(A.ctx, { year: 2026 })).input).toMatchObject({ court: DETAILS.court, directors: DETAILS.directors, approvedOn: null, debtOverFiveYearsCents: null });
    expect((await getAnnualAccounts(A.ctx, { year: 2026 })).prior).toBe('books');
    expect((await listFiledAccounts(A.ctx)).items).toHaveLength(1);
  });
});

describe('who may', () => {
  it('keeps the details inside the administration', async () => {
    expect((await getAnnualAccounts(B.ctx, { year: 2025 })).input.directors).toEqual([]);
    await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      expect((await c.query('select * from year_inputs')).rows).toEqual([]);
      await expect(c.query(`insert into year_inputs (administration_id, fiscal_year, kind, data, updated_by_user_id) values ($1, 2020, 'annual_accounts', '{}', $2)`, [A.administrationId, A.userId])).rejects.toThrow(/row-level security/);
    });
  });

  it('refuses a sole proprietorship, a Dutch administration and nonsense', async () => {
    const sole = await createBelgianTenant('Jaarrekening eenmanszaak');
    await expect(getAnnualAccounts(sole.ctx, { year: 2025 })).rejects.toThrow('alleen voor een vennootschap');
    const nl = await createTenant('Jaarrekening NL');
    await expect(getAnnualAccounts(nl.ctx, { year: 2025 })).rejects.toThrow('Belgische administratie');
    await expect(saveAnnualAccounts(B.ctx, { year: 2025, details: { court: 'Amsterdam' as never } })).rejects.toMatchObject({ code: 'validation' });
  });
});
