import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../../src/services/bank';
import { deleteFeeIdentity, getNationalNumbers, listFeeSlips, saveFeeDecision, saveFeeIdentity, setFeeAccounts } from '../../../src/services/belgium/fee-slips';
import { createContact } from '../../../src/services/contacts';
import { kbcCsv } from '../../helpers/belgian-bank';
import { bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction } from '../../helpers/db';

// BE37: fees per payee from the payments.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
let person: string;
const NATIONAL = '85073003328';

beforeAll(async () => {
  A = await createBelgianTenant('Fiches A');
  B = await createBelgianTenant('Fiches B');
  person = (await createContact(A.ctx, { companyName: 'An Peeters', isSupplier: true, countryCode: 'BE' })).id;
  const invoice = await bookedPurchase(A.ctx, { number: 'F-1', date: '2026-02-01', accountCode: '613000', amountCents: 100_000 });
  await importBankFile(A.ctx, {
    filename: 'kbc.csv',
    bytes: kbcCsv([{ openingCents: 1_000_000, transactions: [
      { date: '2026-02-10', amountCents: -60_500, name: 'Drukkerij Voorbeeld BV' },
      { date: '2026-03-01', amountCents: -40_000, name: 'an peeters' },
      { date: '2026-04-01', amountCents: 5_000, name: 'An Peeters' },
      { date: '2026-05-01', amountCents: -30_000, name: 'Onbekende' },
      { date: '2027-01-05', amountCents: -90_000, name: 'An Peeters' },
    ] }]),
  });
  const fees = await accountId(A.administrationId, '613000');
  for (const t of (await listBankTransactions(A.ctx, {})).items) {
    if (t.amountCents === -60_500) await bookBankTransaction(A.ctx, { id: t.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: invoice.id }], difference: 'leave_open' } });
    else await bookBankTransaction(A.ctx, { id: t.id, booking: { type: 'direct', ledgerAccountId: fees } });
  }
});

describe('fee slips', () => {
  it('counts what was paid in the year without VAT, less refunds, and leaves invoices out', async () => {
    const v = await listFeeSlips(A.ctx, { year: 2026 });
    expect(v.items.map((i) => [i.name, i.invoicedCents, i.otherCents, i.slip.needed])).toEqual([['An Peeters', 0, 35_000, true], ['Drukkerij Voorbeeld BV', 50_000, 0, false]]);
    expect(v.unlinked).toMatchObject([{ name: 'Onbekende', amountCents: 30_000 }]);
    expect(v).toMatchObject({ ready: false, totalCents: 35_000 });
  });

  it('is complete once the choice and the identity are there, and keeps the national number to the owner', async () => {
    const stranger = await createContact(A.ctx, { companyName: 'Onbekende', isSupplier: true, countryCode: 'BE' });
    await saveFeeDecision(A.ctx, { year: 2026, contactId: stranger.id, slip: 'none', reason: 'Was een vergissing' });
    let v = await saveFeeDecision(A.ctx, { year: 2026, contactId: person, slip: 'auto' });
    expect(v.items[0]!.slip.missing).toEqual(['Vul in wie de begunstigde is.']);
    const identity = { contactId: person, kind: 'individual' as const, name: 'Peeters', firstName: 'An', street: 'Kerkstraat', number: '1', postalCode: '9000', city: 'Gent' };
    await expect(saveFeeIdentity(A.ctx, { ...identity, nationalNumber: '85073003329' })).rejects.toThrow('klopt niet');
    await saveFeeIdentity(A.ctx, { ...identity, nationalNumber: '85.07.30-033.28' });
    v = await listFeeSlips(A.ctx, { year: 2026 });
    expect(v).toMatchObject({ ready: true, unlinked: [] });
    expect(JSON.stringify(v)).not.toContain(NATIONAL);
    expect(await getNationalNumbers(A.ctx)).toEqual({ [person]: NATIONAL });
    await expect(getNationalNumbers({ ...A.ctx, source: 'mcp' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(saveFeeIdentity({ ...A.ctx, source: 'mcp' }, { ...identity, nationalNumber: NATIONAL })).rejects.toMatchObject({ code: 'forbidden' });
    // A change without the number keeps it, and nothing of it is in the log.
    await saveFeeIdentity(A.ctx, { ...identity, city: 'Aalst' });
    expect(await getNationalNumbers(A.ctx)).toEqual({ [person]: NATIONAL });
    const log = await asOwner<{ row: string }>('select row_to_json(a)::text as row from audit_log a where administration_id = $1', [A.administrationId]);
    expect(log.rows.some((r) => r.row.includes(NATIONAL) || r.row.includes('Kerkstraat'))).toBe(false);
    await deleteFeeIdentity(A.ctx, { contactId: person });
    expect(await getNationalNumbers(A.ctx)).toEqual({});
    expect((await listFeeSlips(A.ctx, { year: 2026 })).ready).toBe(false);
  });

  it('shows no national number to who may only read', async () => {
    const V = await createBelgianTenant('Fiches lezer', 'viewer');
    expect(await getNationalNumbers(V.ctx)).toBeNull();
  });

  it('follows the chosen accounts, also next year, and stays within one administration', async () => {
    await expect(saveFeeDecision(A.ctx, { year: 2026, contactId: person, slip: 'all' })).rejects.toThrow('Zeg waarom');
    expect((await setFeeAccounts(A.ctx, { year: 2026, accounts: ['602000'] })).items.every((i) => i.otherCents === 0)).toBe(true);
    expect((await listFeeSlips(A.ctx, { year: 2027 })).accounts).toEqual(['602000']);
    await expect(setFeeAccounts(A.ctx, { year: 2026, accounts: ['699999'] })).rejects.toMatchObject({ code: 'not_found' });
    await saveFeeIdentity(A.ctx, { contactId: person, kind: 'individual', name: 'Peeters' });
    await expect(saveFeeDecision(B.ctx, { year: 2026, contactId: person, slip: 'auto' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(saveFeeIdentity(B.ctx, { contactId: person, kind: 'individual', name: 'x' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(deleteFeeIdentity(B.ctx, { contactId: person })).rejects.toMatchObject({ code: 'not_found' });
    await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      expect((await c.query('select * from fee_beneficiaries')).rows).toEqual([]);
      await expect(c.query(`insert into fee_beneficiaries (administration_id, contact_id, kind, name, updated_by_user_id) values ($1, $2, 'individual', 'x', $3)`, [A.administrationId, person, A.userId])).rejects.toThrow(/row-level security/);
    });
  });
});
