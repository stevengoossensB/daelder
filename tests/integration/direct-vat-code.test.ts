import '../helpers/storage';
import { describe, expect, it } from 'vitest';
import { bookBankTransaction, confirmRuleProposals, countProposals, createBookingRule, getBankTransaction, importBankFile, listBankTransactions, listBookingRules, updateBookingRule } from '../../src/services/bank';
import { listVatCodes } from '../../src/services/vat-codes';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';

// B245: a sale that is reported per customer needs an invoice, so its VAT code is refused in a direct booking and in a
// booking rule. Invented data only.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const REFUSED = /btw-id van de klant.*Maak een verkoopfactuur.*koppel de transactie daaraan/;
const REFUSED_OUT = /btw-id van de klant.*Maak een creditfactuur voor deze klant en koppel de transactie daaraan/;

async function received(name: string, amounts = [100_000]) {
  const T = await createTenant(name);
  await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', amounts.map((amountCents, i) => ({ date: `2026-05-0${i + 1}`, amountCents, name: 'Kunde GmbH' }))) });
  return { T, ids: (await listBankTransactions(T.ctx, { status: 'unprocessed' })).items.map((t) => t.id) };
}
const direct = async (T: Tenant, account: string, code: string) => ({ type: 'direct' as const, ledgerAccountId: await accountId(T.administrationId, account), vatCodeId: await vatCodeId(T.administrationId, code) });
const rule = async (T: Tenant, code: string | null) => ({ name: 'Duitse klant', matchField: 'counterparty_name' as const, matchValue: 'Kunde', ledgerAccountId: await accountId(T.administrationId, '8000'), vatCodeId: code && (await vatCodeId(T.administrationId, code)) });

/** A rule as it could be made before the code was refused. */
async function oldRule(T: Tenant) {
  const r = await createBookingRule(T.ctx, await rule(T, null));
  await asOwner('update booking_rules set vat_code_id = $1 where id = $2', [await vatCodeId(T.administrationId, 'VEUD'), r.id]);
  return r.id;
}

describe('a direct booking', () => {
  it.each(['VEUD', 'VVERL'])('with %s is refused, says what to do and books nothing', async (code) => {
    const { T, ids } = await received(`Direct ${code}`);
    await expect(bookBankTransaction(T.ctx, { id: ids[0]!, booking: await direct(T, '8000', code) })).rejects.toMatchObject({ code: 'validation', message: expect.stringMatching(REFUSED) });
    expect(await getBankTransaction(T.ctx, ids[0]!)).toMatchObject({ status: 'unprocessed', journalEntryId: null });
    expect((await bookBankTransaction(T.ctx, { id: ids[0]!, booking: await direct(T, '8000', 'V21') })).status).toBe('processed');
  });

  it('of money that goes back to such a customer names a credit invoice, also in the proposal of a rule from before', async () => {
    const { T, ids } = await received('Direct VEUD terug', [-10_000]);
    await expect(bookBankTransaction(T.ctx, { id: ids[0]!, booking: await direct(T, '8000', 'VEUD') })).rejects.toMatchObject({ code: 'validation', message: expect.stringMatching(REFUSED_OUT) });
    expect(await getBankTransaction(T.ctx, ids[0]!)).toMatchObject({ status: 'unprocessed', journalEntryId: null });
    await oldRule(T);
    expect((await getBankTransaction(T.ctx, ids[0]!)).ruleProposal).toMatchObject({ refusal: expect.stringMatching(REFUSED_OUT) });
    await expect(createBookingRule(T.ctx, { ...(await rule(T, 'VEUD')), direction: 'out' })).rejects.toThrow(REFUSED_OUT);
  });

  it('of a service from abroad stays, with the VAT in the quarter of the payment, and says so', async () => {
    const { T, ids } = await received('Direct IEUD', [-10_000, -10_000]);
    for (const [i, code, rubrics] of [[0, 'IEUD', '4b en 5b'], [1, 'IBEUD', '4a en 5b']] as const) {
      const booked = await bookBankTransaction(T.ctx, { id: ids[i]!, booking: await direct(T, '4200', code) });
      expect(booked.warnings).toEqual([{ code: 'vat_without_document', message: expect.stringMatching(new RegExp(`rubriek ${rubrics}.*kwartaal van de betaling.*Inkoop met de leverdatum`)) }]);
      const entry = await asOwner<{ vat_date: string }>('select vat_date::text from journal_entries where id = $1', [booked.journalEntryId]);
      expect(entry.rows).toEqual([{ vat_date: `2026-05-0${i + 1}` }]);
    }
  });
});

describe('a booking rule', () => {
  it('cannot be made with such a code or changed to it', async () => {
    const T = await createTenant('Regel geweigerd');
    await expect(createBookingRule(T.ctx, await rule(T, 'VEUD'))).rejects.toThrow(REFUSED);
    expect((await listBookingRules(T.ctx)).items).toEqual([]);
    const made = await createBookingRule(T.ctx, await rule(T, 'V21'));
    const vatCode = await vatCodeId(T.administrationId, 'VVERL');
    await expect(updateBookingRule(T.ctx, { id: made.id, vatCodeId: vatCode })).rejects.toThrow(REFUSED);
    // Also not when the rule is off, or is switched off at the same time.
    await expect(updateBookingRule(T.ctx, { id: made.id, vatCodeId: vatCode, isActive: false })).rejects.toThrow(REFUSED);
    expect((await listBookingRules(T.ctx)).items).toEqual([made]);
  });

  it('from before still matches, says why it cannot be booked, and books nothing', async () => {
    const { T, ids } = await received('Oude regel');
    const id = await oldRule(T);
    const [t] = (await listBankTransactions(T.ctx, { status: 'unprocessed' })).items;
    expect(t!.ruleProposal).toMatchObject({ ruleId: id, refusal: expect.stringMatching(REFUSED) });
    expect((await getBankTransaction(T.ctx, ids[0]!)).ruleProposal).toEqual(t!.ruleProposal);
    expect([...(await countProposals(T.ctx))!.values()]).toEqual([]);
    expect(await confirmRuleProposals(T.ctx)).toEqual({ booked: [], failed: [{ id: ids[0], message: expect.stringMatching(REFUSED) }] });
  });

  it('from before can be switched off or get another code, and is not changed otherwise', async () => {
    const { T } = await received('Oude regel uit');
    const id = await oldRule(T);
    await expect(updateBookingRule(T.ctx, { id, name: 'Andere naam' })).rejects.toThrow(REFUSED);
    expect(await updateBookingRule(T.ctx, { id, isActive: false })).toMatchObject({ isActive: false, vatCodeId: await vatCodeId(T.administrationId, 'VEUD') });
    await expect(updateBookingRule(T.ctx, { id, isActive: true })).rejects.toThrow(REFUSED);
    expect(await updateBookingRule(T.ctx, { id, isActive: true, vatCodeId: await vatCodeId(T.administrationId, 'V21') })).toMatchObject({ isActive: true });
    const [t] = (await listBankTransactions(T.ctx, { status: 'unprocessed' })).items;
    expect(t!.ruleProposal).not.toHaveProperty('refusal');
  });
});

it('the standard list still has the codes, for invoices', async () => {
  const T = await createTenant('Codes blijven');
  expect((await listVatCodes(T.ctx)).items.map((c) => c.code)).toEqual(expect.arrayContaining(['VEUD', 'VVERL']));
});
