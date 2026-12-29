import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { shiftDate } from '../../src/core/vat-closing';
import { today } from '../../src/core/today';
import { type BankBookingInput, bookBankTransaction, createBookingRule, importBankFile, listBankTransactions, reverseBankBooking } from '../../src/services/bank';
import { dismissRuleSuggestion, listRuleSuggestions } from '../../src/services/rule-suggestions';
import { type CsvTx, ingCsv } from '../helpers/bank';
import { createBelgianTenant } from '../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';

// BE76: booking rules suggested from real bookings. Only invented data.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const HOST = 'NL02XBNK0000000055';
const day = (ago: number) => shiftDate(today(), -ago);
let n = 0;

/** Imports the transactions on a new account and books each of them. */
async function booked(t: Tenant, txs: CsvTx[], booking: BankBookingInput): Promise<string[]> {
  n += 1;
  const { bankAccountId } = await importBankFile(t.ctx, { filename: 'ing.csv', bytes: ingCsv(`NL13TEST012345${String(6000 + n)}`, [...txs].sort((a, b) => (a.date < b.date ? -1 : 1))) });
  const ids = (await listBankTransactions(t.ctx, { bankAccountId, status: 'all' })).items.map((x) => x.id);
  for (const id of ids) await bookBankTransaction(t.ctx, { id, booking });
  return ids;
}
const hosting = (ago: number[], over: Partial<CsvTx> = {}): CsvTx[] => ago.map((a) => ({ date: day(a), amountCents: -1210, name: 'Cloudhost Noord', iban: HOST, description: `Factuur ${a}`, ...over }));
const items = async (t: Tenant) => (await listRuleSuggestions(t.ctx)).items;

describe.each([
  ['Belgian', () => createBelgianTenant('Voorstel BE'), '612000'],
  ['Dutch', () => createTenant('Voorstel NL'), '4220'],
])('a %s administration', (_, make, code) => {
  let T: Tenant;
  let direct: Extract<BankBookingInput, { type: 'direct' }>;
  beforeAll(async () => {
    T = await make();
    direct = { type: 'direct', ledgerAccountId: await accountId(T.administrationId, code), vatCodeId: await vatCodeId(T.administrationId, 'I21') };
  });

  it('gets a suggestion after three times, without the reversed one, and it is gone once there is a rule', async () => {
    const ids = await booked(T, hosting([90, 60, 30]), direct);
    const [s, ...rest] = await items(T);
    expect(rest).toEqual([]);
    expect(s).toEqual({ name: 'Cloudhost Noord', matchField: 'counterparty_iban', matchValue: HOST, direction: 'out', action: 'book', ledgerAccountId: direct.ledgerAccountId, vatCodeId: direct.vatCodeId, partnerId: null, count: 3, lastDate: day(30) });
    await reverseBankBooking(T.ctx, { id: ids[0]! });
    expect(await items(T)).toEqual([]);
    await bookBankTransaction(T.ctx, { id: ids[0]!, booking: direct });
    expect(await items(T)).toHaveLength(1);

    await createBookingRule(T.ctx, { name: s!.name, matchField: s!.matchField, matchOperator: 'equals', matchValue: s!.matchValue, direction: s!.direction, ledgerAccountId: s!.ledgerAccountId, vatCodeId: s!.vatCodeId });
    expect(await items(T)).toEqual([]);
    // The rule proposes the next one the same way.
    const { bankAccountId } = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123457777', hosting([1])) });
    expect((await listBankTransactions(T.ctx, { bankAccountId, status: 'all' })).items[0]).toMatchObject({ ruleProposal: { ledgerAccountId: direct.ledgerAccountId, vatCodeId: direct.vatCodeId } });
  });

  it('keeps private apart from costs, and forgets what is longer ago than two years', async () => {
    await booked(T, [100, 70, 40].map((a) => ({ date: day(a), amountCents: -5000, name: 'Eigen rekening thuis', iban: 'NL02XBNK0000000066' })), { type: 'private' });
    await booked(T, [900, 800, 40].map((a) => ({ date: day(a), amountCents: -700, name: 'Oude gewoonte', iban: 'NL02XBNK0000000077' })), direct);
    expect(await items(T)).toMatchObject([{ name: 'Eigen rekening thuis', action: 'private', ledgerAccountId: null, vatCodeId: null, partnerId: null }]);
  });

  it('does not come back after it was dismissed', async () => {
    const [s] = await items(T);
    await dismissRuleSuggestion(T.ctx, { matchField: s!.matchField, matchValue: s!.matchValue, direction: s!.direction });
    await dismissRuleSuggestion(T.ctx, { matchField: s!.matchField, matchValue: s!.matchValue, direction: s!.direction });
    expect(await items(T)).toEqual([]);
  });

  it('does not suggest an account that is archived', async () => {
    await booked(T, [50, 40, 30].map((a) => ({ date: day(a), amountCents: -900, name: 'Drukkerij', iban: 'NL02XBNK0000000088' })), direct);
    expect(await items(T)).toMatchObject([{ name: 'Drukkerij' }]);
    await asOwner('update ledger_accounts set archived_at = now() where id = $1', [direct.ledgerAccountId]);
    expect(await items(T)).toEqual([]);
    await asOwner('update ledger_accounts set archived_at = null where id = $1', [direct.ledgerAccountId]);
  });
});

it('stays in its own administration, and what was dismissed is never changed or deleted', async () => {
  const [A, B] = [await createTenant('Voorstel A'), await createTenant('Voorstel B')];
  const key = { matchField: 'counterparty_iban' as const, matchValue: HOST, direction: 'out' as const };
  await dismissRuleSuggestion(A.ctx, key);
  await booked(B, hosting([90, 60, 30]), { type: 'private' });
  expect(await items(A)).toEqual([]);
  expect(await items(B)).toHaveLength(1);
  for (const q of ['update dismissed_rule_suggestions set direction = direction', 'delete from dismissed_rule_suggestions']) {
    expect(String(await inAppTransaction(A.ctx, async (tx) => void (await tx.query(q)))), q).toMatch(/permission denied/);
  }
});
