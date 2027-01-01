import '../helpers/storage';
import { describe, expect, it } from 'vitest';
import { renderYearOverviewHtml } from '../../src/lib/pdf/year-overview-html';
import { completeOnboarding } from '../../src/services/administration';
import { listPeople } from '../../src/services/advances';
import { listAuditLog } from '../../src/services/audit-log';
import { bookBankTransaction, createBankAccount, createBookingRule, importBankFile, listBankTransactions, listBookingRules, reverseBankBooking, updateBookingRule } from '../../src/services/bank';
import { closeFiscalYear } from '../../src/services/closing';
import { createContact, getContact, updateContact } from '../../src/services/contacts';
import { type Ctx } from '../../src/services/context';
import { postJournalEntry, reverseJournalEntry } from '../../src/services/journal';
import { createLedgerAccount, listLedgerAccounts, updateLedgerAccount } from '../../src/services/ledger-accounts';
import { confirmLedgerImport, previewLedgerImport, uploadLedgerFile } from '../../src/services/ledger-import';
import { createManualEntryDraft, postManualEntry, reverseManualEntry } from '../../src/services/manual-entries';
import { bookPurchaseDocument, registerPrivatePayment, reversePrivatePayment, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { getBalanceSheet, getDashboardView, getProfitAndLoss, getYearOverview, listOpenItems } from '../../src/services/reports';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { createFoundation } from '../helpers/foundation';
import { miniXaf } from '../helpers/mini-xaf';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';

// PLAN.md fase 15: the stichting and vereniging in the services and the database, next to the worked out
// administrations in tests/mcp/foundation.test.ts.

const code = (e: unknown) => (e as { code?: string }).code;
const IBAN = 'NL13TEST0123456789';
const stichting = (name: string) => createFoundation({ name, vatPeriod: 'none' });
/** Chosen later, on a chart that already had the accounts of an eenmanszaak: every installation from before 0.4.0. */
async function later(name: string): Promise<Ctx> {
  const t = await createTenant(name);
  await completeOnboarding(t.ctx, { legalForm: 'foundation_or_association', vatPeriod: 'none' });
  return t.ctx;
}
const person = async (ctx: Ctx, companyName: string) => (await createContact(ctx, { companyName, isCustomer: false, isSupplier: false })).id;
const owed = async (ctx: Ctx) => Object.fromEntries((await listOpenItems(ctx, {})).advances!.people.map((p) => [p.name, p.openCents]));

async function post(ctx: Ctx, date: string, lines: [string, number, string?][]) {
  const draft = await createManualEntryDraft(ctx, {
    date, description: 'Boeking',
    lines: await Promise.all(lines.map(async ([c, amountCents, contactId]) => ({ ledgerAccountId: await accountId(ctx.administrationId, c), amountCents, ...(contactId ? { contactId } : {}) }))),
  });
  return postManualEntry(ctx, { id: draft.id });
}

let receipts = 0;
/** A booked receipt of EUR 121,00, not paid. */
async function receipt(ctx: Ctx): Promise<string> {
  const ref = `BON-${++receipts}`;
  extractorAnswers(answer({ invoice_number: ref, invoice_date: '2025-02-01' }));
  const d = await uploadPurchaseDocument(ctx, { filename: `${ref}.pdf`, bytes: pdfBytes() });
  await updatePurchaseDocumentDraft(ctx, { id: d.id, newSupplier: { companyName: `Winkel ${ref}`, countryCode: 'NL' }, lines: [{ description: 'Spullen', ledgerAccountId: await accountId(ctx.administrationId, '4750'), amountCents: 12100 }] });
  await bookPurchaseDocument(ctx, { id: d.id });
  return d.id;
}

/** Transactions at the bank, by date. */
async function bank(ctx: Ctx, rows: { date: string; amountCents: number; name?: string; iban?: string }[]): Promise<Map<string, string>> {
  await createBankAccount(ctx, { iban: IBAN, name: 'Bank', ledgerAccountId: await accountId(ctx.administrationId, '1000') });
  await importBankFile(ctx, { filename: 'bank.csv', bytes: Buffer.from(ingCsv(IBAN, rows.map((r) => ({ name: 'Tegenpartij', ...r })), 0)) });
  return new Map((await listBankTransactions(ctx, { status: 'unprocessed' })).items.map((t) => [t.bookingDate, t.id]));
}

describe('the setup', () => {
  it.each([['new', stichting, []], ['chosen later', later, ['0500', '0510', '0520', '0530']]] as const)('gives free capital, reserves and funds and archives the rest (%s)', async (_, make, archived) => {
    const ctx = await make('Schema');
    const { items } = await listLedgerAccounts(ctx, { includeArchived: true, limit: 100 });
    const equity = items.filter((a) => a.type === 'equity');
    expect(equity.filter((a) => !a.archived).map((a) => [a.code, a.name])).toEqual([['0800', 'Vrij vermogen'], ['0810', 'Bestemmingsreserves'], ['0820', 'Bestemmingsfondsen']]);
    expect(equity.filter((a) => a.archived).map((a) => a.code)).toEqual(archived);
    expect(items.filter((a) => ['1650', '4750', '8200', '8210', '8220', '8230'].includes(a.code)).map((a) => a.type)).toEqual(['liability', 'expense', 'revenue', 'revenue', 'revenue', 'revenue']);
    const closing = await asOwner(`select code from ledger_accounts where administration_id = $1 and type = 'equity' and closes_at_year_end`, [ctx.administrationId]);
    expect(closing.rows).toEqual([]);
  });

  it('switches off private rules from before the choice', async () => {
    const t = await createTenant('Regel van eerder');
    const rule = await createBookingRule(t.ctx, { name: 'P', matchField: 'description', matchValue: 'x', action: 'private' });
    await completeOnboarding(t.ctx, { legalForm: 'foundation_or_association', vatPeriod: 'none' });
    expect((await listBookingRules(t.ctx)).items).toMatchObject([{ id: rule.id, isActive: false }]);
    await expect(updateBookingRule(t.ctx, { id: rule.id, isActive: true })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(asOwner('update booking_rules set is_active = true where id = $1', [rule.id])).rejects.toThrow(/no private booking/);
  });
});

describe('no private', () => {
  it('at the bank, in a rule or as an account, made, renamed, restored or imported', async () => {
    const ctx = await later('Geen privé');
    const tx = await bank(ctx, [{ date: '2025-01-05', amountCents: -1000 }]);
    await expect(bookBankTransaction(ctx, { id: tx.get('2025-01-05')!, booking: { type: 'private' } })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(createBookingRule(ctx, { name: 'P', matchField: 'description', matchValue: 'x', action: 'private' })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(createLedgerAccount(ctx, { code: '0599', name: 'Privé-opnamen', type: 'equity' })).rejects.toThrow('geen privérekeningen');
    const own = await createLedgerAccount(ctx, { code: '0830', name: 'Continuïteitsreserve', type: 'equity' });
    await expect(updateLedgerAccount(ctx, { id: own.id, name: 'prive bestuur' })).rejects.toThrow('geen privérekeningen');
    await expect(updateLedgerAccount(ctx, { id: await accountId(ctx.administrationId, '0520'), archived: false })).rejects.toThrow('geen privérekeningen');
    expect((await listLedgerAccounts(ctx, { limit: 100 })).items.some((a) => /priv/i.test(a.name))).toBe(false);

    const into = await stichting('Import privé');
    const file = await uploadLedgerFile(into, { filename: 'a.xaf', bytes: miniXaf({ year: 2024, txs: [{ date: '2024-02-01', lines: [['8000', -1000], ['0500', 1000]] }] }) });
    const preview = await previewLedgerImport(into, { documentId: file.documentId });
    const accountMapping = Object.fromEntries(preview.accounts.map((a) => [a.xafId, a.xafId === '0500' ? { kind: 'new' as const, code: '0599', name: 'Privé', type: 'equity' as const } : { kind: 'new' as const, code: `9${a.xafId}`, name: 'Overig', type: 'asset' as const }]));
    await expect(confirmLedgerImport(into, { documentId: file.documentId, accountMapping, vatCodeMapping: {}, startsAtZero: true })).rejects.toThrow('heeft geen privé');
  });
});

describe('the year closing', () => {
  it('brings a result to the free capital and leaves reserves and funds', async () => {
    const ctx = await stichting('Afsluiten');
    await post(ctx, '2024-03-01', [['1000', 90000], ['8210', -90000]]);
    await post(ctx, '2024-04-01', [['4750', 100000], ['1000', -100000]]);
    await post(ctx, '2024-05-01', [['0800', 7000], ['0810', -4000], ['0820', -3000]]);
    await closeFiscalYear(ctx, { year: 2024 });
    const sheet = await getBalanceSheet(ctx, { date: '2024-12-31' });
    expect(sheet.equity.filter((r) => r.amountCents !== 0).map((r) => [r.code, r.amountCents])).toEqual([['0800', -17000], ['0810', 4000], ['0820', 3000]]);
  });

  it('shows where the result of the year went, before and after closing (B170)', async () => {
    const ctx = await stichting('Bestemming');
    const shown = async () => {
      const { allocation, resultCents } = await getProfitAndLoss(ctx, { year: 2024 });
      return { rows: allocation!.accounts.map((a) => [a.code, a.amountCents]), pending: allocation!.pendingCents, earlier: allocation!.earlierYearsCents, direct: allocation!.directCents, resultCents };
    };
    await post(ctx, '2024-03-01', [['1000', 90000], ['8210', -90000]]);
    await post(ctx, '2024-12-31', [['0800', 70000], ['0810', -40000], ['0820', -30000]]);
    // Spent straight from the reserve: not a cost in the statement, so it is pointed out.
    await post(ctx, '2024-06-01', [['0810', 500], ['1000', -500]]);
    expect(await shown()).toEqual({ rows: [['0800', -70000], ['0810', 40000], ['0820', 30000]], pending: 90000, earlier: 0, direct: -500, resultCents: 90000 });
    await closeFiscalYear(ctx, { year: 2024 });
    expect(await shown()).toEqual({ rows: [['0800', 20000], ['0810', 40000], ['0820', 30000]], pending: 0, earlier: 0, direct: -500, resultCents: 90000 });
    expect((await getYearOverview(ctx, { year: 2024 })).profitAndLoss.allocation).toMatchObject({ pendingCents: 0, directCents: -500 });
    // Not over a quarter, and not for another legal form.
    expect(await getProfitAndLoss(ctx, { year: 2024, quarter: 1 })).not.toHaveProperty('allocation');
    expect(await getProfitAndLoss((await createTenant('Zaak')).ctx, { year: 2024 })).not.toHaveProperty('allocation');
  });
});

describe('a receipt somebody paid in advance', () => {
  it('makes a debt to a new or known person, who is no customer or supplier', async () => {
    const ctx = await stichting('Voorgeschoten');
    const [first, second, third] = [await receipt(ctx), await receipt(ctx), await receipt(ctx)];
    await expect(registerPrivatePayment(ctx, { id: first })).rejects.toThrow('wie dit heeft voorgeschoten');
    await registerPrivatePayment(ctx, { id: first, newPersonName: 'Hanna' });
    await expect(registerPrivatePayment(ctx, { id: second, newPersonName: 'hanna' })).rejects.toThrow('Kies dat contact');
    const [hanna] = (await listPeople(ctx))!.filter((p) => p.name === 'Hanna');
    expect(hanna).toMatchObject({ openCents: 12100 });
    expect(await getContact(ctx, hanna!.id)).toMatchObject({ isCustomer: false, isSupplier: false });
    await expect(registerPrivatePayment(ctx, { id: second, contactId: hanna!.id, newPersonName: 'Ivo' })).rejects.toThrow('niet beide');
    await registerPrivatePayment(ctx, { id: second, contactId: hanna!.id });
    await updateContact(ctx, { id: hanna!.id, archived: true });
    await expect(registerPrivatePayment(ctx, { id: third, contactId: hanna!.id })).rejects.toThrow('gearchiveerd');
    await expect(registerPrivatePayment(ctx, { id: third, newPersonName: 'Hanna' })).rejects.toThrow('gearchiveerd contact');
    // Archived, but still to be paid back.
    expect((await listPeople(ctx))!.find((p) => p.id === hanna!.id)).toMatchObject({ openCents: 24200 });
    const { items } = await listAuditLog(ctx, { limit: 100 });
    expect(items.map((i) => i.description)).toContain('Bon als voorgeschoten geboekt');
    expect(items.some((i) => /priv/i.test(i.description))).toBe(false);
  });

  it('is unknown for another legal form', async () => {
    const t = await createTenant('Eenmanszaak');
    expect(await listPeople(t.ctx)).toBeNull();
    const id = await person(t.ctx, 'Hanna');
    const line = { ledgerAccountId: await accountId(t.administrationId, '4900'), amountCents: 100, contactId: id };
    await expect(createManualEntryDraft(t.ctx, { date: '2025-01-01', description: 'x', lines: [line] })).rejects.toThrow('alleen bij een stichting of vereniging');
    const tx = await bank(t.ctx, [{ date: '2025-01-05', amountCents: -1000 }]);
    await expect(bookBankTransaction(t.ctx, { id: tx.get('2025-01-05')!, booking: { type: 'repay_advance', contactId: id } })).rejects.toThrow('alleen bij een stichting of vereniging');
    await expect(registerPrivatePayment(t.ctx, { id: t.administrationId, newPersonName: 'Hanna' })).rejects.toSatisfy((e) => code(e) === 'not_found');
  });
});

describe('paying back through the bank', () => {
  it('takes the debt off, never more than is owed, and gives it back when reversed', async () => {
    const ctx = await stichting('Terugbetalen');
    const [hanna, ivo] = [await person(ctx, 'Hanna'), await person(ctx, 'Ivo')];
    await registerPrivatePayment(ctx, { id: await receipt(ctx), contactId: hanna });
    const tx = await bank(ctx, [{ date: '2025-03-01', amountCents: -12100, iban: 'NL91ABNA0417164300' }, { date: '2025-03-02', amountCents: -1 }, { date: '2025-03-03', amountCents: 500 }]);
    const repay = (date: string, contactId: string) => bookBankTransaction(ctx, { id: tx.get(date)!, booking: { type: 'repay_advance', contactId } });
    await expect(repay('2025-03-01', ivo)).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(repay('2025-03-03', hanna)).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(bookBankTransaction(ctx, { id: tx.get('2025-03-01')!, booking: { type: 'direct', ledgerAccountId: await accountId(ctx.administrationId, '1650'), vatCodeId: null } })).rejects.toThrow('per persoon');
    await expect(createBookingRule(ctx, { name: 'T', matchField: 'description', matchValue: 'x', action: 'book', ledgerAccountId: await accountId(ctx.administrationId, '1650') })).rejects.toThrow('per persoon');
    await repay('2025-03-01', hanna);
    expect(await owed(ctx)).toEqual({});
    await expect(repay('2025-03-02', hanna)).rejects.toSatisfy((e) => code(e) === 'validation');
    await reverseBankBooking(ctx, { id: tx.get('2025-03-01')! });
    expect(await owed(ctx)).toEqual({ Hanna: 12100 });
  });

  it('refuses a repayment from before the advance, so nobody is ever paid back too much on a balance sheet', async () => {
    const ctx = await stichting('Volgorde');
    const hanna = await person(ctx, 'Hanna');
    const id = await receipt(ctx);
    await registerPrivatePayment(ctx, { id, contactId: hanna, date: '2025-02-10' });
    const tx = await bank(ctx, [{ date: '2025-02-09', amountCents: -12100 }, { date: '2025-02-20', amountCents: -12100 }]);
    const repay = (date: string) => bookBankTransaction(ctx, { id: tx.get(date)!, booking: { type: 'repay_advance', contactId: hanna } });
    await expect(repay('2025-02-09')).rejects.toThrow('Op of na de datum van deze betaling');
    await expect(post(ctx, '2025-02-09', [['1650', 1, hanna], ['4200', -1]])).rejects.toThrow('Vanaf 09-02-2025');
    await repay('2025-02-20');
    // Between the advance and its repayment too: the debt is spoken for.
    await expect(post(ctx, '2025-02-15', [['1650', 1, hanna], ['4200', -1]])).rejects.toThrow('Vanaf 15-02-2025');
    await expect(reversePrivatePayment(ctx, { id, date: '2025-02-15' })).rejects.toThrow('draai dan eerst die terugbetaling terug');
  });

  it('does not repay an advance that is reversed at the same time', async () => {
    const ctx = await stichting('Tegelijk terug');
    const hanna = await person(ctx, 'Hanna');
    const id = await receipt(ctx);
    await registerPrivatePayment(ctx, { id, contactId: hanna });
    const tx = await bank(ctx, [{ date: '2025-03-01', amountCents: -12100 }]);
    const results = await Promise.allSettled([bookBankTransaction(ctx, { id: tx.get('2025-03-01')!, booking: { type: 'repay_advance', contactId: hanna } }), reversePrivatePayment(ctx, { id, date: '2025-03-01' })]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await owed(ctx)).toEqual({});
  });

  it('pays one debt once when two people book at the same time', async () => {
    const ctx = await stichting('Tegelijk');
    const hanna = await person(ctx, 'Hanna');
    await registerPrivatePayment(ctx, { id: await receipt(ctx), contactId: hanna });
    const tx = await bank(ctx, [{ date: '2025-03-01', amountCents: -12100 }, { date: '2025-03-02', amountCents: -12100 }]);
    const results = await Promise.allSettled([...tx.values()].map((id) => bookBankTransaction(ctx, { id, booking: { type: 'repay_advance', contactId: hanna } })));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await owed(ctx)).toEqual({});
  });
});

describe('the account for advances', () => {
  it('takes no line without a person from another booking, in the service or the database', async () => {
    const ctx = await stichting('Regels');
    const hanna = await person(ctx, 'Hanna');
    const entry = await post(ctx, '2025-01-02', [['4750', 1000], ['1650', -1000, hanna]]);
    await post(ctx, '2025-01-03', [['1650', 400, hanna], ['1000', -400]]);
    await expect(reverseJournalEntry(ctx, { entryId: entry.journalEntryId!, date: '2025-01-04' })).rejects.toSatisfy((e) => code(e) === 'validation');
    const line = async (c: string, amountCents: number) => ({ ledgerAccountId: await accountId(ctx.administrationId, c), amountCents });
    await expect(postJournalEntry(ctx, { date: '2025-01-05', description: 'x', lines: [await line('4750', 5), await line('1650', -5)] })).rejects.toThrow('de persoon');
    const document = await receipt(ctx);
    const raw = await inAppTransaction({ userId: ctx.userId, administrationId: ctx.administrationId }, async (c) => {
      const e = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, purchase_document_id, created_via) values ($1, 900, '2025-02-05', '2025-02-05', 'raw', 'private_payment', $2, 'system') returning id`, [ctx.administrationId, document]);
      await c.query('insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 1, $3, -5)', [ctx.administrationId, e.rows[0]!.id, await accountId(ctx.administrationId, '1650')]);
    });
    expect(raw?.message).toMatch(/needs a person/);
  });

  it('lets a memoriaal divide an imported balance without a person, and nothing more', async () => {
    const ctx = await stichting('Verdelen');
    const hanna = await person(ctx, 'Hanna');
    // Another package may name nobody on a line, and an opening balance never does (B151).
    const file = await uploadLedgerFile(ctx, { filename: 'a.xaf', bytes: miniXaf({ year: 2024, txs: [{ date: '2024-02-01', lines: [['4000', 1000], ['0500', -1000]] }] }) });
    const preview = await previewLedgerImport(ctx, { documentId: file.documentId });
    const target = { 1300: '1100', 1600: '1600', 4000: '4750', 8000: '8210', '0500': '1650' } as Record<string, string>;
    const accountMapping = Object.fromEntries(await Promise.all(preview.accounts.map(async (a) => [a.xafId, { kind: 'existing' as const, ledgerAccountId: await accountId(ctx.administrationId, target[a.xafId]!) }])));
    const vatCodeMapping = Object.fromEntries(await Promise.all(preview.vatCodes.map(async (v) => [v.xafId, await vatCodeId(ctx.administrationId, 'GEEN')])));
    const { warnings } = await confirmLedgerImport(ctx, { documentId: file.documentId, accountMapping, vatCodeMapping, startsAtZero: true });
    expect(warnings.join(' ')).toContain('EUR 10,00 zonder persoon');
    expect((await listOpenItems(ctx, {})).advances).toEqual({ totalCents: 1000, people: [], withoutPersonCents: 1000 });
    await expect(post(ctx, '2025-01-02', [['1650', 1001], ['1650', -1001, hanna]])).rejects.toThrow('Kies bij elke regel');
    // Dividing it can be taken back.
    const wrong = await post(ctx, '2025-01-02', [['1650', 1000], ['1650', -1000, hanna]]);
    await reverseManualEntry(ctx, { id: wrong.id, date: '2025-01-03' });
    expect((await listOpenItems(ctx, {})).advances).toEqual({ totalCents: 1000, people: [], withoutPersonCents: 1000 });
    await post(ctx, '2025-01-04', [['1650', 1000], ['1650', -1000, hanna]]);
    expect((await listOpenItems(ctx, {})).advances).toEqual({ totalCents: 1000, people: [{ contactId: hanna, name: 'Hanna', openCents: 1000 }], withoutPersonCents: 0 });
  });
});

describe('isolation', () => {
  it('knows no person or debt of another administration', async () => {
    const [a, b] = [await stichting('A'), await stichting('B')];
    const other = await person(b, 'Hanna');
    await post(b, '2025-01-02', [['4750', 1000], ['1650', -1000, other]]);
    expect(await owed(a)).toEqual({});
    expect(await listPeople(a)).toEqual([]);
    await expect(registerPrivatePayment(a, { id: await receipt(a), contactId: other })).rejects.toSatisfy((e) => code(e) === 'not_found');
    await expect(post(a, '2025-01-02', [['4750', 1000], ['1650', -1000, other]])).rejects.toThrow('bestaat niet');
    const tx = await bank(a, [{ date: '2025-01-05', amountCents: -1000 }]);
    await expect(bookBankTransaction(a, { id: tx.get('2025-01-05')!, booking: { type: 'repay_advance', contactId: other } })).rejects.toSatisfy((e) => code(e) === 'not_found');
  });
});

describe('the words and dates', () => {
  it('uses the own words when an auditfile moves the result of an earlier year (B79)', async () => {
    const ctx = await stichting('Oud saldo');
    const file = miniXaf({ year: 2024, opening: [['1300', 1000], ['8000', -1000]], txs: [{ date: '2024-05-20', lines: [['8000', 1000], ['0500', -1000]] }] });
    const { warnings } = await uploadLedgerFile(ctx, { filename: 'a.xaf', bytes: file });
    const [warning] = warnings.filter((w) => w.includes('verkeerd'));
    expect(warning).toMatch(/^De staat van baten en lasten van 2024 .*een verkeerd saldo.*rekeningen voor baten en lasten/);
    expect(warning).not.toMatch(/winst|omzet/);
  });

  it('warns about the annual documents until the year is closed, and names the report in the PDF', async () => {
    const ctx = await stichting('Jaarstukken');
    expect((await getDashboardView(ctx, { date: '2025-02-01' })).notices).toEqual([]);
    await post(ctx, '2024-03-01', [['1000', 90000], ['8210', -90000]]);
    const { notices } = await getDashboardView(ctx, { date: '2025-02-01' });
    expect(notices).toMatchObject([{ code: 'annual_documents' }]);
    expect(notices![0]!.message).toMatch(/30 juni 2025[\s\S]*vennootschapsbelasting/);
    // Also when it is long ago.
    expect((await getDashboardView(ctx, { date: '2027-02-01' })).notices).toMatchObject([{ message: expect.stringContaining('Boekjaar 2024') }]);
    const html = renderYearOverviewHtml({ ...(await getYearOverview(ctx, { year: 2024 })), generatedOn: '2025-01-01' });
    expect(html).toContain('Staat van baten en lasten');
    expect(html).not.toMatch(/winst|omzet/i);
    await closeFiscalYear(ctx, { year: 2024 });
    expect((await getDashboardView(ctx, { date: '2025-02-01' })).notices).toEqual([]);
  });
});
