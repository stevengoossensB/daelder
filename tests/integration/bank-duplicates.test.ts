import '../helpers/storage';
import { describe, expect, it } from 'vitest';
import {
  bookBankTransaction,
  confirmRuleProposals,
  createBookingRule,
  getBankTransaction,
  importBankFile,
  listBankAccounts,
  listBankTransactions,
  markBankTransactionDuplicate,
  reverseBankBooking,
  unmarkBankTransactionDuplicate,
} from '../../src/services/bank';
import { getBankRound } from '../../src/services/bank-round';
import { closeFiscalYear, closeVatQuarter, getVatQuarter } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { getPeriodStatus, getWorkCounts } from '../../src/services/reports';
import { ingCsv } from '../helpers/bank';
import { camtBytes } from '../helpers/camt';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { startWith } from '../helpers/opening-balance';

// PLAN.md fase 27, punt 2 (B231): a payment that is stored twice, once from a csv with the counter IBAN and once from a
// CAMT file without it. Invented data only.
const A = 'NL02ABNA0123456789';
const SHOP = { date: '2025-02-03', amountCents: -2500, name: 'Cloudhost Noord' };
const CLIENT = { date: '2025-02-10', amountCents: 9900, name: 'Klant Alfa', iban: 'NL02XBNK0000000002' };
const csv = () => ingCsv(A, [{ ...SHOP, iban: 'NL02XBNK0000000001' }, CLIENT], 0);
const camt = () => camtBytes({ account: A, from: '2025-02-01', to: '2025-02-28', openingCents: 0, txs: [SHOP, CLIENT] });
const files = { csv: () => ({ filename: 'feb.csv', bytes: csv() }), camt: () => ({ filename: 'feb.xml', bytes: camt() }) };

const all = async (ctx: Ctx) => (await listBankTransactions(ctx, { status: 'all' })).items.sort((a, b) => (a.id < b.id ? -1 : 1));
const open = async (ctx: Ctx) => (await listBankTransactions(ctx, { status: 'unprocessed' })).items.map((t) => t.id);
const round = async (ctx: Ctx) => (await getBankRound(ctx)).items[0]!;

/** The pair of the payment to the shop, the one stored first in front, and the payment that is stored once. */
async function storedTwice(name: string, order: ('csv' | 'camt')[] = ['csv', 'camt']) {
  const T = await createTenant(name);
  for (const f of order) await importBankFile(T.ctx, files[f]());
  const items = await all(T.ctx);
  const [first, second] = items.filter((t) => t.amountCents === SHOP.amountCents);
  return { ...T, first: first!, second: second!, client: items.find((t) => t.amountCents === CLIENT.amountCents)! };
}

describe('a payment that is stored twice (B231)', () => {
  it.each([[['csv', 'camt']], [['camt', 'csv']]] as ('csv' | 'camt')[][][])('%j: gets a hint, and once marked it counts nowhere', async (order) => {
    const { ctx, first, second, client, administrationId } = await storedTwice(`Dubbel ${order.join()}`, order);
    expect(await all(ctx)).toHaveLength(3);
    expect([first, second, client].map((t) => t.possibleDuplicateOfId)).toEqual([null, first.id, null]);
    expect(await round(ctx)).toMatchObject({ balance: { status: 'mismatch' }, unprocessedCount: 3, possibleDuplicateCount: 1, firstPossibleDuplicateId: second.id });
    expect((await getBankTransaction(ctx, second.id)).otherTransaction).toMatchObject({ id: first.id, counterpartyName: 'Cloudhost Noord', booked: false });

    const marked = await markBankTransactionDuplicate(ctx, { id: second.id, duplicateOfId: first.id });
    expect(marked).toMatchObject({ status: 'processed', journalEntryId: null, booking: null, duplicateOfId: first.id, possibleDuplicateOfId: null, otherTransaction: { id: first.id }, suggestions: [] });
    expect((await open(ctx)).sort()).toEqual([first.id, client.id].sort());
    expect((await listBankTransactions(ctx, { status: 'processed' })).items.map((t) => t.id)).toEqual([second.id]);
    expect((await listBankAccounts(ctx)).items[0]).toMatchObject({ unprocessedCount: 2, transactionCount: 2 });
    expect(await getWorkCounts(ctx)).toMatchObject({ unprocessedCount: 2 });
    expect(await round(ctx)).toMatchObject({ balance: { status: 'ok', balanceCents: 7400 }, ledger: { status: 'ok', unbookedCents: 7400 }, unprocessedCount: 2, possibleDuplicateCount: 0, firstPossibleDuplicateId: null });

    // Both files again: everything is known, and the stored total agrees with the file.
    for (const f of [files.csv(), files.camt()]) expect(await importBankFile(ctx, f)).toMatchObject({ insertedCount: 0, duplicateCount: 2, warnings: [] });
    expect(await all(ctx)).toHaveLength(3);
    const log = await asOwner(`select entity_id, summary from audit_log where administration_id = $1 and action = 'bank_transaction.mark_duplicate'`, [administrationId]);
    expect(log.rows).toEqual([{ entity_id: second.id, summary: { duplicateOfId: first.id } }]);

    // And back.
    expect(await unmarkBankTransactionDuplicate(ctx, { id: second.id })).toMatchObject({ status: 'unprocessed', duplicateOfId: null, possibleDuplicateOfId: first.id });
    expect(await round(ctx)).toMatchObject({ balance: { status: 'mismatch' }, unprocessedCount: 3 });
  });

  it('no longer blocks closing the quarter and the year, and stays marked in a closed year', async () => {
    const { ctx, first, second, client } = await storedTwice('Dubbel afsluiten');
    // The one stored later is booked: then the first one gets the hint.
    for (const id of [second.id, client.id]) await bookBankTransaction(ctx, { id, booking: { type: 'private' } });
    expect((await getBankTransaction(ctx, first.id)).possibleDuplicateOfId).toBe(second.id);
    expect((await getVatQuarter(ctx, { year: 2025, quarter: 1 })).blockers).toMatchObject({ unprocessedBankTransactions: 1 });
    await expect(closeVatQuarter(ctx, { year: 2025, quarter: 1 })).rejects.toThrow(/1 onverwerkte banktransactie/);

    await markBankTransactionDuplicate(ctx, { id: first.id, duplicateOfId: second.id });
    expect((await getVatQuarter(ctx, { year: 2025, quarter: 1 })).blockers).toMatchObject({ unprocessedBankTransactions: 0 });
    await closeVatQuarter(ctx, { year: 2025, quarter: 1 });
    // Only the VAT of the quarter is closed: it can still be booked, so the mark can go, and come back.
    await unmarkBankTransactionDuplicate(ctx, { id: first.id });
    expect(await open(ctx)).toEqual([first.id]);
    expect(await markBankTransactionDuplicate(ctx, { id: first.id, duplicateOfId: second.id })).toMatchObject({ duplicateMarkIsFinal: false });

    for (const quarter of [2, 3, 4]) await closeVatQuarter(ctx, { year: 2025, quarter });
    await closeFiscalYear(ctx, { year: 2025 });
    await expect(unmarkBankTransactionDuplicate(ctx, { id: first.id })).rejects.toThrow(/afgesloten boekjaar/);
    expect(await getBankTransaction(ctx, first.id)).toMatchObject({ duplicateOfId: second.id, duplicateMarkIsFinal: true });
    expect((await getPeriodStatus(ctx, { year: 2025 })).quarters[0]!.bankBalances).toMatchObject([{ ledgerCents: 7400, unbookedCents: 0, cause: null }]);
    // The files still find everything in the closed year.
    expect(await importBankFile(ctx, files.csv())).toMatchObject({ insertedCount: 0, skippedCount: 2 });
  });

  it('stays marked in a period from before the opening balance', async () => {
    const { ctx, first, second } = await storedTwice('Dubbel voor begin');
    await markBankTransactionDuplicate(ctx, { id: second.id, duplicateOfId: first.id });
    await startWith(ctx, 2026, { '1000': 7400, '0500': -7400 });
    await expect(unmarkBankTransactionDuplicate(ctx, { id: second.id })).rejects.toThrow(/geïmporteerde periode/);
    // It is said beforehand too, and not for a transaction after the start.
    expect((await getBankTransaction(ctx, first.id)).duplicateMarkIsFinal).toBe(true);
    await importBankFile(ctx, { filename: 'jan.csv', bytes: ingCsv(A, [{ ...SHOP, date: '2026-01-05' }]) });
    const later = (await all(ctx)).find((t) => t.bookingDate === '2026-01-05')!;
    expect((await getBankTransaction(ctx, later.id)).duplicateMarkIsFinal).toBe(false);
  });

  it('cannot be booked, also not by a rule', async () => {
    const { ctx, first, second } = await storedTwice('Dubbel boeken');
    await createBookingRule(ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'cloudhost', action: 'private' });
    expect((await round(ctx)).proposalCount).toBe(2);
    await markBankTransactionDuplicate(ctx, { id: second.id, duplicateOfId: first.id });
    expect((await round(ctx)).proposalCount).toBe(1);
    expect((await getBankTransaction(ctx, second.id)).ruleProposal).toBeNull();
    await expect(bookBankTransaction(ctx, { id: second.id, booking: { type: 'private' } })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('als dubbel gemarkeerd') });
    expect(await confirmRuleProposals(ctx)).toMatchObject({ booked: [{ id: first.id }], failed: [] });
    // The one that counts can be reversed and stays the one that counts.
    await reverseBankBooking(ctx, { id: first.id });
    expect(await open(ctx)).toContain(first.id);
  });

  it('confirming all proposals leaves a possible duplicate to the user, and says so', async () => {
    const { ctx, first, second } = await storedTwice('Dubbel bevestigen');
    await createBookingRule(ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'cloudhost', action: 'private' });
    const message = expect.stringMatching(/^De transactie van 03-02-2025 van EUR -25,00 staat er mogelijk dubbel in/);
    expect(await confirmRuleProposals(ctx)).toEqual({ booked: [{ id: first.id, entryId: expect.any(String), warnings: [] }], failed: [{ id: second.id, message }] });
    // Again, now that the other one is booked.
    expect(await confirmRuleProposals(ctx)).toEqual({ booked: [], failed: [{ id: second.id, message: expect.stringContaining('(al geboekt)') }] });
    expect(await open(ctx)).toContain(second.id);
    // The user can still book it: two real payments exist.
    expect(await bookBankTransaction(ctx, { id: second.id, booking: { type: 'private' } })).toMatchObject({ status: 'processed' });
  });

  it('two payments that the import told apart get no hint, but can be marked by hand', async () => {
    const { ctx } = await createTenant('Dubbel zonder hint');
    await importBankFile(ctx, { filename: 'ochtend.xml', bytes: camtBytes({ account: A, from: SHOP.date, openingCents: 0, txs: [SHOP] }) });
    await importBankFile(ctx, { filename: 'dag.xml', bytes: camtBytes({ account: A, from: SHOP.date, openingCents: 0, txs: [SHOP, SHOP] }) });
    const [one, two] = await all(ctx);
    expect([one, two].map((t) => t!.possibleDuplicateOfId)).toEqual([null, null]);
    expect(await markBankTransactionDuplicate(ctx, { id: two!.id, duplicateOfId: one!.id })).toMatchObject({ duplicateOfId: one!.id });
  });

  it('refuses what is not the same payment, what is booked, and a chain', async () => {
    const { ctx, first, second, client } = await storedTwice('Dubbel weigeren');
    const other = (await importBankFile(ctx, { filename: 'b.csv', bytes: ingCsv('NL13TEST0123456789', [SHOP, { ...SHOP, date: '2025-02-04' }]) })).bankAccountId;
    const [elsewhere] = (await listBankTransactions(ctx, { bankAccountId: other, status: 'unprocessed' })).items;
    const mark = (id: string, duplicateOfId: string) => markBankTransactionDuplicate(ctx, { id, duplicateOfId });
    await expect(mark(first.id, first.id)).rejects.toThrow(/van zichzelf/);
    await expect(mark(first.id, client.id)).rejects.toThrow(/hetzelfde bedrag/);
    await expect(mark(first.id, elsewhere!.id)).rejects.toThrow(/dezelfde bankrekening/);
    await expect(unmarkBankTransactionDuplicate(ctx, { id: first.id })).rejects.toThrow(/niet als dubbel/);

    await bookBankTransaction(ctx, { id: second.id, booking: { type: 'private' } });
    await expect(mark(second.id, first.id)).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('Boek eerst tegen') });
    await reverseBankBooking(ctx, { id: second.id });
    await mark(second.id, first.id);
    await expect(mark(second.id, first.id)).rejects.toThrow(/al als dubbel/);
    await expect(mark(first.id, second.id)).rejects.toThrow(/zelf als dubbel/);
    // A third one of the same day and amount: the one that others point to stays the one that counts.
    await importBankFile(ctx, { filename: 'derde.csv', bytes: ingCsv(A, [{ ...SHOP, iban: 'NL02XBNK0000000003' }]) });
    const third = (await all(ctx)).find((t) => t.counterpartyIban === 'NL02XBNK0000000003')!;
    expect(third.possibleDuplicateOfId).toBeNull();
    await expect(mark(first.id, third.id)).rejects.toThrow(/dubbele van deze/);
  });

  it('two marks at the same moment never point to each other', async () => {
    const { ctx, first, second } = await storedTwice('Dubbel tegelijk');
    const done = await Promise.allSettled([markBankTransactionDuplicate(ctx, { id: first.id, duplicateOfId: second.id }), markBankTransactionDuplicate(ctx, { id: second.id, duplicateOfId: first.id })]);
    expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await all(ctx)).filter((t) => t.duplicateOfId)).toHaveLength(1);
  });
});

describe('choosing the other transaction by hand (B241)', () => {
  const candidates = async (ctx: Ctx, id: string) => (await getBankTransaction(ctx, id)).duplicateCandidates;

  /** Three payments of one day and amount: one from a first file, two more from a second one. No IBAN, so no hint. */
  async function threeEqual(name: string) {
    const T = await createTenant(name);
    await importBankFile(T.ctx, { filename: 'ochtend.xml', bytes: camtBytes({ account: A, from: SHOP.date, openingCents: 0, txs: [{ ...SHOP, description: 'Order 1' }] }) });
    await importBankFile(T.ctx, { filename: 'dag.xml', bytes: camtBytes({ account: A, from: SHOP.date, openingCents: 0, txs: [SHOP, SHOP, SHOP, { ...SHOP, amountCents: -2600 }, { ...SHOP, amountCents: 2500 }] }) });
    await importBankFile(T.ctx, { filename: 'later.xml', bytes: camtBytes({ account: A, from: '2025-02-04', openingCents: 0, txs: [{ ...SHOP, date: '2025-02-04' }] }) });
    await importBankFile(T.ctx, { filename: 'sparen.xml', bytes: camtBytes({ account: 'NL13TEST0123456789', from: SHOP.date, openingCents: 0, txs: [SHOP] }) });
    const bankAccountId = (await listBankAccounts(T.ctx)).items.find((a) => a.iban === A)!.id;
    const [one, two, three] = (await all(T.ctx)).filter((t) => t.bankAccountId === bankAccountId && t.bookingDate === SHOP.date && t.amountCents === SHOP.amountCents);
    return { ...T, one: one!, two: two!, three: three! };
  }

  it('gives the others of the same account, day and amount, those of another file first', async () => {
    const { ctx, one, two, three } = await threeEqual('Kiezen');
    expect([one, two, three].map((t) => t.possibleDuplicateOfId)).toEqual([null, null, null]);
    const other = { counterpartyName: 'Cloudhost Noord', counterpartyIban: null, booked: false };
    expect(await candidates(ctx, three.id)).toEqual([
      { ...other, id: one.id, description: 'Order 1', filename: 'ochtend.xml', sameFile: false },
      { ...other, id: two.id, description: 'Betaling', filename: 'dag.xml', sameFile: true },
    ]);
    await bookBankTransaction(ctx, { id: one.id, booking: { type: 'private' } });
    expect((await candidates(ctx, three.id)).map((c) => c.booked)).toEqual([true, false]);

    expect(await markBankTransactionDuplicate(ctx, { id: three.id, duplicateOfId: (await candidates(ctx, three.id))[0]!.id })).toMatchObject({ duplicateOfId: one.id, duplicateCandidates: [] });
    // What is marked is no candidate, and the first one has nothing to choose: it is booked.
    expect((await candidates(ctx, two.id)).map((c) => c.id)).toEqual([one.id]);
    expect(await candidates(ctx, one.id)).toEqual([]);
    // Not booked any more, but another one points to it, so it cannot be marked.
    await reverseBankBooking(ctx, { id: one.id });
    expect(await candidates(ctx, one.id)).toEqual([]);
    await unmarkBankTransactionDuplicate(ctx, { id: three.id });
    expect((await candidates(ctx, one.id)).map((c) => c.id)).toEqual([two.id, three.id]);
  });

  it('gives at most 20', async () => {
    const { ctx } = await createTenant('Kiezen veel');
    await importBankFile(ctx, { filename: 'dag.xml', bytes: camtBytes({ account: A, from: SHOP.date, openingCents: 0, txs: Array.from({ length: 23 }, () => SHOP) }) });
    expect(await candidates(ctx, (await all(ctx))[0]!.id)).toHaveLength(20);
  });

  it('gives nothing of another administration', async () => {
    const [mine, theirs] = [await storedTwice('Kiezen A'), await storedTwice('Kiezen B')];
    expect((await candidates(mine.ctx, mine.first.id)).map((c) => c.id)).toEqual([mine.second.id]);
    expect((await candidates(mine.ctx, mine.client.id))).toEqual([]);
    await expect(getBankTransaction(mine.ctx, theirs.first.id)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('a payment that is booked twice (B241)', () => {
  async function bookedTwice(name: string, order?: ('csv' | 'camt')[]) {
    const T = await storedTwice(name, order);
    for (const id of [T.first.id, T.second.id]) await bookBankTransaction(T.ctx, { id, booking: { type: 'private' } });
    return T;
  }

  it.each([[['csv', 'camt']], [['camt', 'csv']]] as ('csv' | 'camt')[][][])('%j: points from the later one to the earlier one, and the round names the pair', async (order) => {
    const { ctx, first, second, client } = await bookedTwice(`Twee keer ${order.join()}`, order);
    expect((await all(ctx)).map((t) => [t.id, t.possibleDuplicateOfId])).toEqual([first, second, client].map((t) => [t.id, t.id === second.id ? first.id : null]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)));
    expect((await listBankTransactions(ctx, { status: 'processed' })).items.find((t) => t.id === second.id)).toMatchObject({ possibleDuplicateOfId: first.id });
    expect(await getBankTransaction(ctx, second.id)).toMatchObject({ status: 'processed', possibleDuplicateOfId: first.id, otherTransaction: { id: first.id, booked: true }, duplicateCandidates: [] });
    expect(await getBankTransaction(ctx, first.id)).toMatchObject({ possibleDuplicateOfId: null, otherTransaction: null });
    // Nothing of it is waiting to be processed, so that count stays 0.
    expect(await round(ctx)).toMatchObject({ balance: { status: 'mismatch' }, unprocessedCount: 1, possibleDuplicateCount: 0, firstPossibleDuplicateId: null, bookedTwiceCount: 1, firstBookedTwiceId: second.id });
    // A booked one is reversed first (B231).
    await expect(markBankTransactionDuplicate(ctx, { id: second.id, duplicateOfId: first.id })).rejects.toThrow(/Boek eerst tegen/);
  });

  it.each(['first', 'second'] as const)('after reversing the %s one it gets the hint, and marking it makes the balance right', async (which) => {
    const T = await bookedTwice(`Twee keer tegen ${which}`);
    const [reversed, kept] = which === 'first' ? [T.first, T.second] : [T.second, T.first];
    expect(await reverseBankBooking(T.ctx, { id: reversed.id })).toMatchObject({ status: 'unprocessed', possibleDuplicateOfId: kept.id, otherTransaction: { booked: true }, duplicateCandidates: [{ id: kept.id, booked: true }] });
    expect((await getBankTransaction(T.ctx, kept.id)).possibleDuplicateOfId).toBeNull();
    expect(await round(T.ctx)).toMatchObject({ possibleDuplicateCount: 1, firstPossibleDuplicateId: reversed.id, bookedTwiceCount: 0, firstBookedTwiceId: null });
    await markBankTransactionDuplicate(T.ctx, { id: reversed.id, duplicateOfId: kept.id });
    expect(await round(T.ctx)).toMatchObject({ balance: { status: 'ok' }, ledger: { status: 'ok' }, possibleDuplicateCount: 0, bookedTwiceCount: 0 });
  });

  it('gives no hint when the import told them apart, and confirming all proposals does not name a booked pair', async () => {
    const { ctx } = await createTenant('Twee keer zonder hint');
    await importBankFile(ctx, { filename: 'ochtend.xml', bytes: camtBytes({ account: A, from: SHOP.date, openingCents: 0, txs: [SHOP] }) });
    await importBankFile(ctx, { filename: 'dag.xml', bytes: camtBytes({ account: A, from: SHOP.date, openingCents: 0, txs: [SHOP, SHOP] }) });
    for (const t of await all(ctx)) await bookBankTransaction(ctx, { id: t.id, booking: { type: 'private' } });
    expect((await all(ctx)).map((t) => t.possibleDuplicateOfId)).toEqual([null, null]);
    expect(await round(ctx)).toMatchObject({ bookedTwiceCount: 0, firstBookedTwiceId: null });

    const pair = await bookedTwice('Twee keer bevestigen');
    await createBookingRule(pair.ctx, { name: 'Alles', matchField: 'counterparty_name', matchValue: 'a', action: 'private' });
    expect(await confirmRuleProposals(pair.ctx)).toMatchObject({ booked: [{ id: pair.client.id }], failed: [] });
  });
});

describe('the database keeps the same rules (0037_bank_duplicates.sql)', () => {
  const asApp = (t: { userId: string; administrationId: string }, id: string, change: string) =>
    inAppTransaction({ userId: t.userId, administrationId: t.administrationId }, async (c) => {
      const r = await c.query(`update bank_transactions set ${change} where id = $1`, [id]);
      if (r.rowCount !== 1) throw new Error('nothing updated');
    });
  const REFUSED = /cannot be marked as a duplicate|bank_transactions_duplicate_check/;

  it('as the app role: itself, another payment, a booked one, a chain and other fields are refused', async () => {
    const t = await storedTwice('Dubbel database');
    const { ctx, first, second, client } = t;
    expect((await asApp(t, first.id, `duplicate_of_id = '${first.id}'`))?.message).toMatch(REFUSED);
    expect((await asApp(t, first.id, `duplicate_of_id = '${client.id}'`))?.message).toMatch(REFUSED);
    await bookBankTransaction(ctx, { id: first.id, booking: { type: 'private' } });
    expect((await asApp(t, first.id, `duplicate_of_id = '${second.id}'`))?.message).toMatch(REFUSED);
    expect(await asApp(t, second.id, `duplicate_of_id = '${first.id}'`)).toBeUndefined();
    await reverseBankBooking(ctx, { id: first.id });
    expect((await asApp(t, first.id, `duplicate_of_id = '${second.id}'`))?.message).toMatch(REFUSED);
    expect((await asApp(t, second.id, `duplicate_of_id = null, amount_cents = 1`))?.message).toMatch(/cannot be changed/);
  });

  it('A sees, marks and points to nothing of B', async () => {
    const [mine, theirs] = [await storedTwice('Dubbel A'), await storedTwice('Dubbel B')];
    const code = { code: 'not_found' };
    await expect(markBankTransactionDuplicate(mine.ctx, { id: theirs.second.id, duplicateOfId: theirs.first.id })).rejects.toMatchObject(code);
    await expect(markBankTransactionDuplicate(mine.ctx, { id: mine.second.id, duplicateOfId: theirs.first.id })).rejects.toMatchObject(code);
    // The same payment in both: the hint stays within the administration.
    expect(mine.second.possibleDuplicateOfId).toBe(mine.first.id);
    expect((await asApp(mine, mine.second.id, `duplicate_of_id = '${theirs.first.id}'`))?.message).toMatch(REFUSED);
    // Without the trigger the foreign key would still refuse it, also for the owner role.
    const key = await asOwner<{ def: string }>(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'bank_transactions_duplicate_of_fk'`);
    expect(key.rows[0]!.def).toBe('FOREIGN KEY (administration_id, duplicate_of_id) REFERENCES bank_transactions(administration_id, id)');
    await markBankTransactionDuplicate(theirs.ctx, { id: theirs.second.id, duplicateOfId: theirs.first.id });
    await expect(unmarkBankTransactionDuplicate(mine.ctx, { id: theirs.second.id })).rejects.toMatchObject(code);
    expect((await getBankTransaction(theirs.ctx, theirs.second.id)).duplicateOfId).toBe(theirs.first.id);
  });
});
