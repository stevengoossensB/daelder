import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseFiledAccounts } from '../../../src/core/belgium/filed-accounts';
import { renderAnnualAccountsHtml } from '../../../src/lib/pdf/annual-accounts-html';
import { type AnnualAccountsView, annualAccountsFile, getAnnualAccounts, saveAnnualAccounts } from '../../../src/services/belgium/annual-accounts';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { importFiledAccounts } from '../../../src/services/belgium/filed-accounts';
import { closeFiscalYear } from '../../../src/services/closing';
import { requestExport } from '../../../src/services/export';
import { createManualEntryDraft, postManualEntry } from '../../../src/services/manual-entries';
import { getProfitAndLoss } from '../../../src/services/reports';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner } from '../../helpers/db';
import { filedBytes } from '../../helpers/nbb';

// BE111 to BE114: the full model, after a year that was filed in the micro model.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
let A: Tenant;
const NUMBER = '0999999922';

async function memo(tenant: Tenant, date: string, lines: [string, number][]) {
  const draft = await createManualEntryDraft(tenant.ctx, { date, description: 'Memoriaal', lines: await Promise.all(lines.map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(tenant.administrationId, code), amountCents }))) });
  return postManualEntry(tenant.ctx, { id: draft.id });
}
const DETAILS = {
  modelSize: 'full' as const,
  address: { street: 'Voorbeeldstraat', number: '1', postalCode: '9000', city: 'Gent' },
  court: 'Gent, afdeling Gent' as const,
  lastDeedOn: '2020-03-02',
  approvedOn: '2026-05-20',
  debtOverFiveYearsCents: 100_000,
  directors: [{ firstName: 'An', lastName: 'Voorbeeld', function: 'Bestuurder', street: 'Dorp', number: '2', postalCode: '9000', city: 'Gent', country: 'BE' }],
  valuationRules: 'Afschrijving lineair.',
};
const note = (v: AnnualAccountsView, code: string) => v.full!.notes.find((n) => n.code === code);

beforeAll(async () => {
  A = await createBelgianTenant('Volledig model', 'owner', { legalForm: 'company' });
  await asOwner(`update administrations set enterprise_number = $2 where id = $1`, [A.administrationId, NUMBER]);
  const filed = await importFiledAccounts(A.ctx, { filename: 'vorige.xbrl', bytes: filedBytes({ enterpriseNumber: NUMBER }) });
  await postManualEntry(A.ctx, { id: filed.opening!.manualEntryId });
  await bookedPurchase(A.ctx, { number: 'VM-1', date: '2025-02-01', accountCode: '240100', amountCents: 200_000 });
  await memo(A, '2025-06-30', [['416000', 1_000_000], ['743000', -1_000_000]]);
  await memo(A, '2025-12-31', [['630200', 50_000], ['240109', -50_000]]);
});

describe('the full model', () => {
  it('shows every heading in detail, with the same result as the reports', async () => {
    const v = await saveAnnualAccounts(A.ctx, { year: 2025, details: DETAILS });
    const of = (code: string) => v.rubrics.find((r) => r.code === code);
    const pl = await getProfitAndLoss(A.ctx, { from: '2025-01-01', to: '2025-12-31' });
    expect(of('9905')!.currentCents).toBe(pl.resultCents);
    expect(of('74')!.currentCents).toBe(1_000_000);
    expect(of('9900')).toBeUndefined();
    // The opening balance tells what the micro filing left out.
    expect(of('173')).toMatchObject({ currentCents: 1_000_000, priorCents: 1_000_000 });
    expect(note(v, '8193P')).toMatchObject({ current: 1_200_000, prior: null, section: '6.3.3', derived: false });
    expect(note(v, '8163')).toMatchObject({ current: 200_000 });
    expect(note(v, '8273')).toMatchObject({ current: 50_000 });
    expect(note(v, '8843')).toMatchObject({ current: 100_000 });
    expect(note(v, '8842')).toMatchObject({ current: 900_000, derived: true });
    expect(v.full!.lineTables).toEqual([]);
    expect(v.sizeLimitsExceeded).toBe(0);
  });

  it('lists every code when asked, and what last year still needs', async () => {
    const v = await getAnnualAccounts(A.ctx, { year: 2025, form: true });
    expect(v.full!.notes.length).toBeGreaterThan(300);
    expect(note(v, '9145')).toMatchObject({ current: 0, prior: 0, type: 'am1' });
    expect(v.full!.lineTables.map((t) => t.id)).toContain('6.10-1');
    expect(v.full!.priorHeadings.map((h) => h.code)).toContain('70');
    expect(v.warnings.join('\n')).toMatch(/Vorig jaar: de onderdelen van Te bestemmen winst/);
  });

  it('keeps what is typed per code, and takes it away with null', async () => {
    await saveAnnualAccounts(A.ctx, { year: 2025, details: { full: { values: { '9145': 42_000, '9086': 3 }, texts: { '6.14-t1': 'Geen regeling.' } } } });
    const v = await saveAnnualAccounts(A.ctx, { year: 2025, details: { full: { values: { '9086': null, '9146': 0 }, lines: { '6.14-9': [{ title: 'Borg voor de huur', amountCents: 10_000 }] } } } });
    expect(v.input.full).toMatchObject({ values: { '9145': 42_000, '9146': 0 }, texts: { '6.14-t1': 'Geen regeling.' }, lines: { '6.14-9': [{ title: 'Borg voor de huur', amountCents: 10_000, priorCents: 0, shares: 0 }] } });
    for (const full of [{ values: { '99999': 1 } }, { values: { '8842': 1 } }, { lines: { '9.9': [] } }, { texts: { x: 'y' } }, { participations: [{ name: 'X' }] }]) await expect(saveAnnualAccounts(A.ctx, { year: 2025, details: { full: full as never } })).rejects.toMatchObject({ code: 'validation' });
  });

  it('writes the number of a participation one way', async () => {
    const p = { name: 'Dochter', enterpriseNumber: 'BE 0999.999.922', street: 'Dorp', number: '1', postalCode: '9000', city: 'Gent', country: 'BE', kind: 'Aandelen', shares: 10, directBps: 5_000, subsidiariesBps: 0, accountsOn: null, currency: 'EUR', equityCents: 0, resultCents: 0 };
    expect((await saveAnnualAccounts(A.ctx, { year: 2025, details: { full: { participations: [p] } } })).input.full.participations[0]!.enterpriseNumber).toBe('0999999922');
    expect((await saveAnnualAccounts(A.ctx, { year: 2025, details: { full: { participations: [] } } })).input.full.participations).toEqual([]);
  });

  it('refuses the file while a control of the National Bank fails', async () => {
    const v = await saveAnnualAccounts(A.ctx, { year: 2025, details: { full: { values: { '8163': 100_000 } } } });
    expect(v.missing.join('\n')).toContain('Toelichting 6.3.3: 24 = 8193 + 8253 - 8323 klopt niet');
    await expect(annualAccountsFile(A.ctx, 2025)).rejects.toThrow('nog niet volledig');
    await saveAnnualAccounts(A.ctx, { year: 2025, details: { full: { values: { '8163': null } } } });
  });

  it('makes a file that Daelder reads back, and a readable version', async () => {
    for (const quarter of [1, 2, 3, 4] as const) await closeVatPeriod(A.ctx, { year: 2025, quarter });
    await closeFiscalYear(A.ctx, { year: 2025 });
    const v = await getAnnualAccounts(A.ctx, { year: 2025 });
    expect(v.missing).toEqual([]);
    const back = parseFiledAccounts((await annualAccountsFile(A.ctx, 2025)).xml);
    expect(back).toMatchObject({ size: 'full', capital: 'no_capital' });
    for (const r of v.rubrics) expect(back.current[r.section][r.code] ?? 0, r.code).toBe(r.currentCents);
    for (const n of v.full!.notes) expect(back.notes.current[n.code] ?? 0, n.code).toBe(n.current);
    const html = renderAnnualAccountsHtml(v);
    for (const part of ['volledig model', '6.3.3 Materiële vaste activa', 'Borg voor de huur', 'Geen regeling.']) expect(html).toContain(part);
    expect((await requestExport(A.ctx, { kind: 'annual_accounts_pdf', year: 2025 })).mimeType).toBe('application/pdf');
  });

  it('goes on next year from the books: the purchase value and the notes of the year before', async () => {
    await memo(A, '2026-12-31', [['630200', 60_000], ['240109', -60_000]]);
    const v = await getAnnualAccounts(A.ctx, { year: 2026 });
    expect(v).toMatchObject({ prior: 'books', input: { modelSize: 'full', full: { values: {}, texts: { '6.14-t1': 'Geen regeling.' }, lines: {} } } });
    expect(note(v, '8193P')!.current).toBe(1_400_000);
    expect(note(v, '8323P')!.current).toBe(50_000);
    expect(note(v, '9145')).toMatchObject({ prior: 42_000 });
  });

  it('starts another administration from a filing in the full model', async () => {
    const B = await createBelgianTenant('Volledig model vervolg', 'owner', { legalForm: 'company' });
    await asOwner(`update administrations set enterprise_number = $2 where id = $1`, [B.administrationId, NUMBER]);
    const { xml } = await annualAccountsFile(A.ctx, 2025);
    const filed = await importFiledAccounts(B.ctx, { filename: 'volledig.xbrl', bytes: new TextEncoder().encode(xml) });
    expect(filed).toMatchObject({ modelSize: 'full', opening: { differences: [] } });
    await postManualEntry(B.ctx, { id: filed.opening!.manualEntryId });
    const full = await saveAnnualAccounts(B.ctx, { year: 2026, details: { modelSize: 'full' } });
    expect(full.full!.priorHeadings).toEqual([]);
    // The opening balance has 13.500,00 net; the filing says what that was made of.
    expect(note(full, '8193P')!.current).toBe(1_400_000);
    expect(note(full, '8323P')!.current).toBe(50_000);
    expect(note(full, '9145')).toMatchObject({ prior: 42_000 });
    const small = await saveAnnualAccounts(B.ctx, { year: 2026, details: { modelSize: 'abridged' } });
    expect(small.full).toBeNull();
    expect(small.rubrics.find((r) => r.code === '9900')!.priorCents).toBe(1_000_000);
    expect(small.rubrics.find((r) => r.code === '172/3')!.priorCents).toBe(1_000_000);
  });
});
