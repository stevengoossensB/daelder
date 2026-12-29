import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { getAdministration, updateAdministration } from '../../src/services/administration';
import { bookBankTransaction, createBankAccount, importBankFile, listBankAccounts, listBankTransactions, updateBankAccount } from '../../src/services/bank';
import { closeVatQuarter } from '../../src/services/closing';
import { type Ctx, ServiceError } from '../../src/services/context';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { confirmOpeningBalance, previewOpeningBalance } from '../../src/services/opening-balance';
import { getBalanceSheet } from '../../src/services/reports';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant } from '../helpers/db';
import { balancesOf, startWith } from '../helpers/opening-balance';

// Issue #36: the opening balance next to the bank. The balance of a bank account cannot be corrected after the start
// (B198), and a start that moves back opens a time whose bank transactions were skipped before.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const IBAN = 'NL13TEST0123456789';

async function refusal(p: Promise<unknown>): Promise<string> {
  const e: unknown = await p.catch((x: unknown) => x);
  if (!(e instanceof ServiceError)) throw new Error(`not refused: ${String(e)}`);
  return [e.message, ...(Array.isArray(e.details) ? (e.details as { message: string }[]) : []).map((d) => d.message)].join(' ');
}
const warningsOf = async (ctx: Ctx, startYear: number, amounts: Record<string, number>) => (await previewOpeningBalance(ctx, { startYear, balances: await balancesOf(ctx, amounts) })).warnings;
const balances = async (ctx: Ctx, date: string) => (await getBalanceSheet(ctx, { date })).balances;
const importStart = async (ctx: Ctx) => (await listBankAccounts(ctx, {})).items.map((a) => a.importStartDate);
/** Draft and posting in one, as the screen does. */
async function book(ctx: Ctx, date: string, lines: Record<string, number>) {
  const draft = await createManualEntryDraft(ctx, { date, description: 'Correctie beginbalans', lines: await balancesOf(ctx, lines) });
  return postManualEntry(ctx, { id: draft.id });
}

describe('the balance of a bank account', () => {
  it('is named before booking, with or without a balance, and also for an account that is archived', async () => {
    const t = await createTenant('Bank waarschuwing');
    // Not linked yet: nothing to name. The text at the balance itself says it for every bank account.
    expect(await warningsOf(t.ctx, 2025, { '1000': 100, '0500': -100 })).toEqual([]);
    const account = await createBankAccount(t.ctx, { iban: IBAN, name: 'Zakelijk', ledgerAccountId: await accountId(t.administrationId, '1000') });
    const about = (what: string) => [expect.stringMatching(new RegExp(`^1000 .* \\(${IBAN}\\) ${what}\\. Vergelijk dat met je bankafschrift van 31-12-2024: na het boeken kan het saldo van een bankrekening niet meer worden verbeterd\\.$`))];
    expect(await warningsOf(t.ctx, 2025, { '1000': 123456, '0500': -123456 })).toEqual(about('staat op EUR 1\\.234,56'));
    expect(await warningsOf(t.ctx, 2025, { '1100': 100, '0500': -100 })).toEqual(expect.arrayContaining(about('heeft geen saldo')));
    await updateBankAccount(t.ctx, { id: account.id, archived: true });
    expect(await warningsOf(t.ctx, 2025, { '1000': 100, '0500': -100 })).toEqual(about('staat op EUR 1,00'));
    expect((await warningsOf(t.ctx, 2025, { '1100': 100, '0500': -100 })).filter((w) => w.includes(IBAN))).toEqual([]);
  });

  it('is compared with a bank file that says what it was', async () => {
    const t = await createTenant('Bank vergelijken');
    // 500,00 before the first line, 480,00 on 31 December, 580,00 after it.
    await importBankFile(t.ctx, { filename: 'bank.csv', bytes: ingCsv(IBAN, [{ date: '2024-12-30', amountCents: -2000, name: 'Oud' }, { date: '2025-01-03', amountCents: 10000, name: 'Nieuw' }], 50000) });
    const [bank] = (await listBankAccounts(t.ctx, {})).items;
    const { rows } = await asOwner<{ code: string }>('select code from ledger_accounts where id = $1', [bank!.ledgerAccountId]);
    const code = rows[0]!.code;
    expect(await warningsOf(t.ctx, 2025, { [code]: 48000, '0500': -48000 })).toEqual([]);
    for (const [typed, difference] of [[50000, '20,00'], [58000, '100,00']] as const) {
      expect(await warningsOf(t.ctx, 2025, { [code]: typed, '0500': -typed })).toEqual([expect.stringMatching(new RegExp(`volgens het ingelezen bankbestand was het op 31-12-2024 EUR 480,00: een verschil van EUR ${difference}\\. Zoek dat eerst uit`))]);
    }
    expect((await warningsOf(t.ctx, 2025, { '1100': 100, '0500': -100 }))[0]).toMatch(/heeft geen saldo, maar volgens het ingelezen bankbestand was het op 31-12-2024 EUR 480,00/);
    // This file begins too late to say anything about 31 December 2023.
    expect((await warningsOf(t.ctx, 2024, { [code]: 48000, '0500': -48000 }))[0]).toMatch(/Vergelijk dat met je bankafschrift van 31-12-2023/);
  });

  it('cannot be corrected by a manual entry after the start; another balance can', async () => {
    const t = await createTenant('Bank corrigeren');
    await createBankAccount(t.ctx, { iban: IBAN, name: 'Zakelijk', ledgerAccountId: await accountId(t.administrationId, '1000') });
    await startWith(t.ctx, 2025, { '1000': 100000, '1690': -30000, '0500': -70000 });
    expect(await refusal(book(t.ctx, '2025-01-01', { '1000': 500, '0500': -500 }))).toMatch(/De grootboekrekening van een bankrekening wordt alleen via de banktransacties geboekt/);
    await book(t.ctx, '2025-01-01', { '1690': -1500, '0500': 1500 });
    expect(await balances(t.ctx, '2025-01-01')).toEqual({ '1000': 100000, '1690': -31500, '0500': -68500 });
  });

  it('nor when the account is linked after the start', async () => {
    const t = await createTenant('Bank later koppelen');
    await startWith(t.ctx, 2025, { '1000': 100000, '0500': -100000 });
    await createBankAccount(t.ctx, { iban: IBAN, name: 'Zakelijk', ledgerAccountId: await accountId(t.administrationId, '1000') });
    expect(await refusal(book(t.ctx, '2025-01-01', { '1000': 500, '0500': -500 }))).toMatch(/wordt alleen via de banktransacties geboekt/);
  });
});

describe('a start before the date that the bookkeeping began on', () => {
  const amounts = { '1000': 100000, '0500': -100000 };
  const later = async (name: string, date: string): Promise<Tenant> => {
    const t = await createTenant(name);
    await updateAdministration(t.ctx, { bookkeepingStartDate: date });
    return t;
  };

  it('is refused once a period is closed, and changes nothing', async () => {
    const t = await later('Start terug afgesloten', '2025-04-01');
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 2 });
    const text = await refusal(startWith(t.ctx, 2025, amounts));
    expect(text).toMatch(/Je boekhouding in Daelder begint op 01-04-2025, en er is al een periode afgesloten\. Met een beginbalans per 01-01-2025 zou ze eerder beginnen, terwijl de tijd daartussen al met je vorige pakket is verwerkt en aangegeven\./);
    expect((await getAdministration(t.ctx)).bookkeepingStartDate).toBe('2025-04-01');
    expect((await asOwner('select 1 from journal_entries where administration_id = $1', [t.administrationId])).rowCount).toBe(0);
  });

  describe('from 5 January to 1 January', () => {
    let T: Tenant;
    const file = ingCsv(IBAN, [
      { date: '2024-12-31', amountCents: -1000, name: 'Voor de start' },
      { date: '2025-01-02', amountCents: -2500, name: 'Overgeslagen' },
      { date: '2025-01-06', amountCents: 7500, name: 'Ingelezen' },
    ], 101000);
    const dates = async () => (await listBankTransactions(T.ctx, {})).items.map((x) => x.bookingDate).sort();

    beforeAll(async () => {
      T = await later('Start 5 januari', '2025-01-05');
      const first = await importBankFile(T.ctx, { filename: 'bank.csv', bytes: file });
      expect(first.insertedCount).toBe(1);
      expect(await importStart(T.ctx)).toEqual(['2025-01-05']);
    });

    it('is allowed, with both dates and what has to come in still', async () => {
      const [bank] = (await listBankAccounts(T.ctx, {})).items;
      const { rows } = await asOwner<{ code: string }>('select code from ledger_accounts where id = $1', [bank!.ledgerAccountId]);
      const input = { startYear: 2025, balances: await balancesOf(T.ctx, { [rows[0]!.code]: 100000, '0500': -100000 }) };
      const preview = await previewOpeningBalance(T.ctx, input);
      expect(preview.problems).toEqual([]);
      const about = expect.stringMatching(/^Je boekhouding begint nu op 05-01-2025 en gaat naar 01-01-2025\. Alles vanaf 01-01-2025 hoort dan in Daelder: boek ook wat er tussen die twee datums is gebeurd\. De bankbestanden lees je bij Bank opnieuw in, vanaf 01-01-2025: transacties van voor 05-01-2025 zijn toen overgeslagen\. Wat er al staat komt niet dubbel\.$/);
      expect(preview.warnings).toContainEqual(about);
      expect((await confirmOpeningBalance(T.ctx, input)).warnings).toEqual([about]);
      expect((await getAdministration(T.ctx)).bookkeepingStartDate).toBe('2025-01-01');
    });

    it('takes the bank account along: the same file now gives what it skipped, once, and it can be booked', async () => {
      expect(await importStart(T.ctx)).toEqual(['2025-01-01']);
      expect((await importBankFile(T.ctx, { filename: 'bank.csv', bytes: file })).insertedCount).toBe(1);
      expect(await dates()).toEqual(['2025-01-02', '2025-01-06']);
      expect((await importBankFile(T.ctx, { filename: 'bank.csv', bytes: file })).insertedCount).toBe(0);
      const skipped = (await listBankTransactions(T.ctx, {})).items.find((x) => x.bookingDate === '2025-01-02')!;
      await bookBankTransaction(T.ctx, { id: skipped.id, booking: { type: 'private' } });
      const sheet = await getBalanceSheet(T.ctx, { date: '2025-01-05' });
      expect(Object.values(sheet.balances)).toContain(97500);
    });
  });

  it('leaves an import date that somebody chose, and says where to change it', async () => {
    const t = await later('Start eigen importdatum', '2025-01-05');
    const account = await createBankAccount(t.ctx, { iban: IBAN, name: 'Zakelijk', ledgerAccountId: await accountId(t.administrationId, '1000'), importStartDate: '2025-02-01' });
    const about = expect.stringMatching(new RegExp(`^Bankrekening ${IBAN} slaat transacties van voor 01-02-2025 over\\. Zet bij Bank de importstartdatum op 01-01-2025 en lees de bestanden vanaf die dag in\\.$`));
    expect(await warningsOf(t.ctx, 2025, amounts)).toContainEqual(about);
    expect((await startWith(t.ctx, 2025, amounts)).warnings).toContainEqual(about);
    expect(await importStart(t.ctx)).toEqual(['2025-02-01']);
    await updateBankAccount(t.ctx, { id: account.id, importStartDate: '2025-01-01' });
    expect((await importBankFile(t.ctx, { filename: 'b.csv', bytes: ingCsv(IBAN, [{ date: '2025-01-02', amountCents: -100, name: 'X' }]) })).insertedCount).toBe(1);
  });

  it('says nothing when the date stays, was not set, or moves forward', async () => {
    for (const [name, date] of [['Start gelijk', '2025-01-01'], ['Start leeg', null], ['Start vooruit', '2024-07-01']] as const) {
      const t = await createTenant(name);
      if (date) await updateAdministration(t.ctx, { bookkeepingStartDate: date });
      expect(await warningsOf(t.ctx, 2025, amounts), name).toEqual([]);
      expect((await startWith(t.ctx, 2025, amounts)).warnings, name).toEqual([]);
      expect((await getAdministration(t.ctx)).bookkeepingStartDate, name).toBe('2025-01-01');
    }
  });
});
