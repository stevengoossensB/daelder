import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../../src/services/bank';
import { addListedState, confirmPayeeCountry, getListedStates, removeListedState } from '../../../src/services/belgium/listed-states';
import { createContact, updateContact } from '../../../src/services/contacts';
import { kbcCsv } from '../../helpers/belgian-bank';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, createTenant } from '../../helpers/db';

// BE81: payments to listed States, from the journal.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
let dubai: string;

beforeAll(async () => {
  A = await createBelgianTenant('Staten A', 'owner', { legalForm: 'company' });
  B = await createBelgianTenant('Staten B', 'owner', { legalForm: 'company' });
  dubai = (await createContact(A.ctx, { companyName: 'Voorbeeld Trading FZE', isSupplier: true, countryCode: 'AE', addressLine1: 'Straat 1', city: 'Dubai' })).id;
  await createContact(A.ctx, { companyName: 'Malta Voorbeeld Ltd', isSupplier: true, countryCode: 'MT' });
  await importBankFile(A.ctx, {
    filename: 'kbc.csv',
    bytes: kbcCsv([{ openingCents: 50_000_000, transactions: [
      { date: '2026-01-10', amountCents: -6_000_000, name: 'Voorbeeld Trading FZE' },
      { date: '2026-02-10', amountCents: -1_000_000, name: 'Panama Voorbeeld SA', iban: 'VG96VPVG0000012345678901' },
      { date: '2026-03-10', amountCents: -2_000_000, name: 'Malta Voorbeeld Ltd' },
      { date: '2026-04-10', amountCents: 500_000, name: 'Voorbeeld Trading FZE' },
      { date: '2026-05-10', amountCents: -700_000, name: 'Nog niet geboekt' },
      { date: '2027-01-10', amountCents: -9_000_000, name: 'Voorbeeld Trading FZE' },
    ] }]),
  });
  const cost = await accountId(A.administrationId, '613000');
  for (const t of (await listBankTransactions(A.ctx, {})).items) if (t.amountCents !== -700_000) await bookBankTransaction(A.ctx, { id: t.id, booking: { type: 'direct', ledgerAccountId: cost } });
});

describe('payments to listed States', () => {
  it('finds the payees by the country of the contact or the account, and counts only what left the bank in the year', async () => {
    const v = await getListedStates(A.ctx, { year: 2026 });
    expect(v.payees.map((p) => [p.name, p.contactCountry, p.bankCountries, p.countingCents])).toEqual([['Voorbeeld Trading FZE', 'AE', [], 6_000_000], ['Panama Voorbeeld SA', null, ['VG'], 1_000_000]]);
    expect(v).toMatchObject({ state: 'below', confirmedCents: 0, openCents: 7_000_000, otherCountries: [{ country: 'MT', paidCents: 2_000_000, askGlobalForum: true }] });
    expect(v.payees[0]!.address).toBe('Straat 1, Dubai');
    expect(v.warnings.join(' ')).toContain('1 betaling is nog niet geboekt');
  });

  it('adds the debt that grew in the year, and is due only once the countries are confirmed', async () => {
    const doc = await bookedPurchase(A.ctx, { number: 'S-1', date: '2026-06-01', accountCode: '613000', amountCents: 4_000_000 });
    await updateContact(A.ctx, { id: doc.contactId!, countryCode: 'BM' });
    let v = await getListedStates(A.ctx, { year: 2026 });
    // 40,000 with VAT is 48,400 of debt.
    expect(v).toMatchObject({ state: 'check', openCents: 7_000_000 + 4_840_000 });
    for (const p of v.payees) v = await confirmPayeeCountry(A.ctx, { year: 2026, key: p.key, country: p.contactCountry ?? 'VG', nature: 'Diensten', address: p.address || 'Straat 2, Tortola' });
    expect(v).toMatchObject({ state: 'due', openCents: 0, confirmedCents: 11_840_000 });
    expect(v.payees.flatMap((p) => p.missing)).toEqual([]);
    // The country in the books was wrong: the payee stays on the page and counts for nothing.
    v = await confirmPayeeCountry(A.ctx, { year: 2026, key: dubai, country: 'BE' });
    expect(v).toMatchObject({ state: 'below', confirmedCents: 5_840_000 });
    expect(v.payees.find((p) => p.contactId === dubai)).toMatchObject({ countingCents: 0, missing: [] });
    // A debt that was there before the year is no increase.
    expect((await getListedStates(A.ctx, { year: 2027 })).payees.map((p) => [p.name, p.countingCents])).toEqual([['Voorbeeld Trading FZE', 9_000_000]]);
  });

  it('counts a country that the user added, with a source, until it is taken off again', async () => {
    await expect(addListedState(A.ctx, { year: 2026, country: 'VU', source: 'Lijst van Staten' })).rejects.toThrow('staat al op een lijst');
    await expect(addListedState(A.ctx, { year: 2026, country: 'ZZ', source: 'Lijst van Staten' })).rejects.toMatchObject({ code: 'validation' });
    await expect(addListedState(A.ctx, { year: 2026, country: 'MT', from: '2025-12-31', source: 'Lijst van Staten' })).rejects.toThrow('binnen 2026');
    const v = await addListedState(A.ctx, { year: 2026, country: 'MT', source: 'Lijst van Staten' });
    expect(v.payees.find((p) => p.name === 'Malta Voorbeeld Ltd')).toMatchObject({ countingCents: 2_000_000, payments: [{ lists: ['added'] }] });
    expect(v.otherCountries).toEqual([]);
    expect((await removeListedState(A.ctx, { year: 2026, country: 'MT' })).added).toEqual([]);
  });

  it('starts at the first year with lists, only for a Belgian company, within one administration', async () => {
    await expect(getListedStates((await createBelgianTenant('Staten eenmanszaak')).ctx, { year: 2026 })).rejects.toThrow('vennootschap');
    await expect(getListedStates(A.ctx, { year: 2024 })).rejects.toMatchObject({ code: 'validation' });
    await expect(getListedStates((await createTenant('NL')).ctx, { year: 2026 })).rejects.toThrow('Belgische');
    expect((await getListedStates(B.ctx, { year: 2026 })).payees).toEqual([]);
    await expect(confirmPayeeCountry(B.ctx, { year: 2026, key: dubai, country: 'AE' })).rejects.toMatchObject({ code: 'not_found' });
  });
});
