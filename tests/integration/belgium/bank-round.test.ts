import '../../helpers/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importBankFile } from '../../../src/services/bank';
import { confirmBankUpToDate, dueBankAccounts, getBankRound } from '../../../src/services/bank-round';
import { readDocument } from '../../../src/services/documents';
import { getYearCheck } from '../../../src/services/year-check';
import { KBC_IBAN, argentaXlsx, codaFile } from '../../helpers/belgian-bank';
import { createBelgianTenant } from '../../helpers/belgium';

// Bringing the bank up to date in a Belgian administration (docs/beslissingen-belgie.md BE85).

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T11:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

const coda = (date: string, previousDate: string) => ({ filename: 'a.cod', bytes: codaFile({ number: 1, date, previousDate, openingCents: 100_000, transactions: [{ date, amountCents: 12_100, name: 'KLANT ALFA' }] }) });

describe('the round in Belgium', () => {
  it('waits for the return of the month or the quarter, with the Belgian due date', async () => {
    const [m, q] = [await createBelgianTenant('Ronde maand', 'owner', { vatPeriod: 'month' }), await createBelgianTenant('Ronde kwartaal', 'owner', { vatPeriod: 'quarter' })];
    // Halfway November: the month is not complete, the third quarter is.
    for (const T of [m, q]) await importBankFile(T.ctx, coda('2026-11-10', '2026-11-09'));
    expect((await dueBankAccounts(m.ctx))[0]!.due).toEqual({ through: '2026-11-30', vatReturn: { year: 2026, quarter: 4, dueDate: '2026-12-21', period: 'november' } });
    expect((await dueBankAccounts(q.ctx))[0]!.due).toEqual({ through: '2026-11-30', vatReturn: null });
    const late = await createBelgianTenant('Ronde laat', 'owner', { vatPeriod: 'quarter' });
    await importBankFile(late.ctx, coda('2026-09-10', '2026-09-09'));
    expect((await dueBankAccounts(late.ctx))[0]!.due!.vatReturn).toMatchObject({ quarter: 3, dueDate: '2026-10-25', period: 'kwartaal 3' });
  });

  it('gives Belgian steps, and a confirmation also counts in the yearly check', async () => {
    const T = await createBelgianTenant('Ronde stappen');
    const { bankAccountId } = await importBankFile(T.ctx, coda('2026-09-10', '2026-09-09'));
    const [a] = (await getBankRound(T.ctx)).items;
    expect(a).toMatchObject({ iban: KBC_IBAN, balance: { status: 'ok', balanceCents: 112_100 } });
    expect(a!.guide.steps.join(' ')).toMatch(/vanaf 10 september 2026.*CODA of CAMT\.053/);
    expect(a!.guide.note).not.toContain('Nederlandse');
    const missing = async () => JSON.stringify((await getYearCheck(T.ctx, { year: 2026 })).steps).match(/oktober/) !== null;
    expect(await missing()).toBe(true);
    await confirmBankUpToDate(T.ctx, { bankAccountId });
    expect(await missing()).toBe(false);
  });

  it('keeps an Excel workbook of Argenta as a workbook, not as a zip', async () => {
    const T = await createBelgianTenant('Ronde Argenta');
    const r = await importBankFile(T.ctx, { filename: 'argenta.xlsx', bytes: argentaXlsx([{ date: '2026-12-05', amountCents: 100, name: 'KLANT' }]) });
    expect((await readDocument(T.ctx, r.documentId)).meta.mimeType).toContain('spreadsheetml');
  });
});
