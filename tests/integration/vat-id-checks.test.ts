import '../helpers/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { updateContact } from '../../src/services/contacts';
import { checkContactVatId, getVatIdStatus, vatIdQuestion } from '../../src/services/vat-id-checks';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { startFakeVies } from '../helpers/fake-vies';
import { completeSeller, draft, germanCustomer } from '../helpers/sales';

// BE75: VAT numbers in VIES, against a stand-in. Only invented companies.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let vies: Awaited<ReturnType<typeof startFakeVies>>;
let BE: Tenant;
let NL: Tenant;
beforeAll(async () => {
  vies = await startFakeVies();
  process.env.VIES_URL = vies.url;
  BE = await createBelgianTenant('VIES BE');
  await completeBelgianSeller(BE.ctx, 'VIES BE');
  NL = await createTenant('VIES NL');
  await completeSeller(NL.ctx, 'VIES NL');
});
afterAll(async () => {
  delete process.env.VIES_URL;
  await vies.close();
});
beforeEach(() => {
  vies.state.problem = null;
  vies.state.requests = [];
  vies.state.numbers = new Map([['DE123456789', { name: 'Kunde GmbH', address: 'Hauptstrasse 5\n10115 Berlin' }], ['BE0999999922', { name: 'Eigen', address: '---' }]]);
});
const rows = async (contactId: string) => (await asOwner<{ valid: boolean }>('select valid from vat_id_checks where contact_id = $1 order by checked_at', [contactId])).rows;
const age = (contactId: string, days: number) => asOwner(`alter table vat_id_checks disable trigger user; update vat_id_checks set checked_at = checked_at - interval '${days} days' where contact_id = '${contactId}'; alter table vat_id_checks enable trigger user`);

describe.each([['Belgian', () => BE], ['Dutch', () => NL]])('a %s administration', (_, of) => {
  it('keeps the answer with its date, and sends only the number', async () => {
    const { ctx } = of();
    const c = await germanCustomer(ctx);
    expect(await getVatIdStatus(ctx, { contactId: c.id })).toEqual({ contactId: c.id, vatId: 'DE123456789', state: 'none', checks: [] });
    const s = await checkContactVatId(ctx, { contactId: c.id });
    expect(s).toMatchObject({ state: 'valid', checks: [{ vatId: 'DE123456789', valid: true, name: 'Kunde GmbH', address: 'Hauptstrasse 5\n10115 Berlin' }] });
    expect(vies.state.requests.map((r) => JSON.parse(r) as unknown)).toEqual([{ countryCode: 'DE', vatNumber: '123456789' }]);

    vies.state.numbers.clear();
    expect(await checkContactVatId(ctx, { contactId: c.id })).toMatchObject({ state: 'invalid', checks: [{ valid: false, name: null }, { valid: true }] });
    // Another number starts again; the earlier checks stay as proof.
    await updateContact(ctx, { id: c.id, vatId: 'FR12345678901' });
    expect(await getVatIdStatus(ctx, { contactId: c.id })).toMatchObject({ state: 'none', checks: [{ vatId: 'DE123456789' }, {}] });
  });

  it('asks nothing before an invoice to a number that is valid, and checks it once a day', async () => {
    const { ctx } = of();
    const c = await germanCustomer(ctx);
    const inv = await draft(ctx, c.id, { code: 'VEUD', deliveryDate: '2026-06-15' });
    expect(await vatIdQuestion(ctx, { invoiceId: inv.id })).toBeNull();
    expect(await vatIdQuestion(ctx, { invoiceId: inv.id })).toBeNull();
    expect(vies.state.requests).toHaveLength(1);
    await age(c.id, 1);
    expect(await vatIdQuestion(ctx, { invoiceId: inv.id })).toBeNull();
    expect(await rows(c.id)).toHaveLength(2);
  });

  it('asks before an invoice to a number that is not valid', async () => {
    const { ctx } = of();
    const c = await germanCustomer(ctx);
    const inv = await draft(ctx, c.id, { code: 'VEUD' });
    vies.state.numbers.clear();
    expect(await vatIdQuestion(ctx, { invoiceId: inv.id })).toMatch(/DE123456789 is volgens VIES niet geldig/);
  });

  it('does not look at an invoice with VAT', async () => {
    const { ctx } = of();
    const inv = await draft(ctx, (await germanCustomer(ctx)).id, { code: 'V21' });
    expect(await vatIdQuestion(ctx, { invoiceId: inv.id })).toBeNull();
    expect(vies.state.requests).toEqual([]);
  });
});

it.each([['MS_UNAVAILABLE', /land van dit btw-nummer antwoordt nu niet/], ['SERVICE_UNAVAILABLE', /VIES antwoordt nu niet/], ['html', /VIES antwoordt nu niet/], ['INVALID_INPUT', /kan dit btw-nummer niet lezen/]])('keeps nothing when VIES says %s', async (problem, message) => {
  const c = await germanCustomer(BE.ctx);
  vies.state.problem = problem;
  await expect(checkContactVatId(BE.ctx, { contactId: c.id })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(message) as string });
  expect(await getVatIdStatus(BE.ctx, { contactId: c.id })).toMatchObject({ state: 'none', checks: [] });
});

it('goes on without VIES when the last check is recent, and otherwise says how old it is', async () => {
  const c = await germanCustomer(BE.ctx);
  const inv = await draft(BE.ctx, c.id, { code: 'VEUG' });
  await checkContactVatId(BE.ctx, { contactId: c.id });
  await age(c.id, 30);
  vies.state.problem = 'MS_UNAVAILABLE';
  expect(await vatIdQuestion(BE.ctx, { invoiceId: inv.id })).toBeNull();
  await age(c.id, 70);
  expect(await getVatIdStatus(BE.ctx, { contactId: c.id })).toMatchObject({ state: 'old' });
  expect(await vatIdQuestion(BE.ctx, { invoiceId: inv.id })).toMatch(/antwoordt nu niet.*De vorige controle is van \d+-\d+-\d{4}; toen was het nummer geldig/);
  expect(await rows(c.id)).toHaveLength(1);
});

it('leaves the domestic reverse charge alone, and refuses what VIES does not have', async () => {
  const domestic = await belgianCustomer(BE.ctx, { vatId: 'BE0123456749' });
  expect(await vatIdQuestion(BE.ctx, { invoiceId: (await draft(BE.ctx, domestic.id, { code: 'VVERL' })).id })).toBeNull();
  expect(vies.state.requests).toEqual([]);
  const none = await belgianCustomer(BE.ctx);
  await expect(checkContactVatId(BE.ctx, { contactId: none.id })).rejects.toMatchObject({ message: 'Dit contact heeft geen btw-nummer.' });
  const british = await belgianCustomer(BE.ctx, { vatId: 'GB123456789', countryCode: 'GB' });
  await expect(checkContactVatId(BE.ctx, { contactId: british.id })).rejects.toMatchObject({ code: 'validation' });
  expect(await getVatIdStatus(BE.ctx, { contactId: british.id })).toMatchObject({ state: 'not_in_vies' });
});

it('stays in its own administration, and a check is never changed or deleted', async () => {
  const c = await germanCustomer(BE.ctx);
  await checkContactVatId(BE.ctx, { contactId: c.id });
  await expect(getVatIdStatus(NL.ctx, { contactId: c.id })).rejects.toMatchObject({ code: 'not_found' });
  await expect(checkContactVatId(NL.ctx, { contactId: c.id })).rejects.toMatchObject({ code: 'not_found' });
  expect(vies.state.requests).toHaveLength(1);
  for (const q of ['update vat_id_checks set valid = false', 'delete from vat_id_checks']) {
    expect(String(await inAppTransaction(BE.ctx, async (tx) => void (await tx.query(q)))), q).toMatch(/permission denied/);
  }
});
