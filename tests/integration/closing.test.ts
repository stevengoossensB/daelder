import '../helpers/storage';
import type pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { bookBankTransaction, importBankFile, listBankTransactions, reverseBankBooking, updateBankAccount } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter, getVatQuarter, listFiscalYearClosings, listVatReturns } from '../../src/services/closing';
import { reverseJournalEntry } from '../../src/services/journal';
import { createManualEntryDraft, deleteManualEntryDraft, postManualEntry, updateManualEntryDraft } from '../../src/services/manual-entries';
import { deletePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { finalizeSalesInvoice, getSalesInvoice } from '../../src/services/sales-invoices';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, draft, dutchCustomer, finalInvoice } from '../helpers/sales';

// PLAN.md fase 6, afsluiten: a VAT quarter and a fiscal year on a fresh administration (never on the
// shared test administration), the database locks proven with raw SQL as the app role, and the B28
// correction of a bank booking in a closed period with a memoriaal.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let T: Tenant;
const acc: Record<string, string> = {};
const ids = { invoiceA: '', invoiceB: '', tx1: '', tx2: '', privateTx: '', privateAccount: '' };
let seq = 900000;
// The running year is not over yet, and neither is its fourth quarter.
const thisYear = Number(today().slice(0, 4));

/** Sum of the lines on an account, optionally only of entries with a VAT date (or date) in a range. */
async function balance(code: string, opts: { from?: string; to?: string; by?: 'date' | 'vat_date' } = {}): Promise<number> {
  const by = opts.by ?? 'date';
  const r = await asOwner<{ s: string }>(
    `select coalesce(sum(l.amount_cents), 0)::text as s from journal_lines l
       join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      where l.administration_id = $1 and l.ledger_account_id = $2 and e.${by} >= coalesce($3::date, '-infinity') and e.${by} <= coalesce($4::date, 'infinity')`,
    [T.administrationId, acc[code], opts.from ?? null, opts.to ?? null],
  );
  return Number(r.rows[0]!.s);
}

async function rawEntry(c: pg.Client, date: string, lines: [string, number, string?, string?, string?][], source = 'manual') {
  const e = await c.query<{ id: string }>(
    `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via)
     values ($1, $2, $3, $3, 'raw', $4, 'system') returning id`,
    [T.administrationId, seq++, date, source],
  );
  let n = 1;
  for (const [account, amount, code, rubric, component] of lines) {
    await c.query(
      `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_code_id, vat_rubric, vat_component)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [T.administrationId, e.rows[0]!.id, n++, account, amount, code ?? null, rubric ?? null, component ?? null],
    );
  }
}

const app = () => ({ userId: T.userId, administrationId: T.administrationId });
const quarterBalanceZero = async (from: string, to: string) => {
  expect(await balance('1400', { from, to, by: 'vat_date' })).toBe(0);
  expect(await balance('1500', { from, to, by: 'vat_date' })).toBe(0);
};

beforeAll(async () => {
  T = await createTenant('Afsluiten BV');
  for (const code of ['0500', '0520', '1100', '1400', '1500', '1550', '4200', '4210', '4930', '8000']) acc[code] = await accountId(T.administrationId, code);
  await completeSeller(T.ctx);
  const customer = await dutchCustomer(T.ctx);
  // Q1 2025: two invoices; 1.000,99 x 21% = 210,2079 -> 210,21.
  ids.invoiceA = (await finalInvoice(T.ctx, customer.id, { invoiceDate: '2025-02-10', amountCents: 100099 })).id;
  ids.invoiceB = (await finalInvoice(T.ctx, customer.id, { invoiceDate: '2025-02-11', amountCents: 10000 })).id;
  const imp = await importBankFile(T.ctx, {
    filename: 'q1.csv',
    bytes: ingCsv('NL13TEST0123456789', [
      { date: '2025-03-05', amountCents: 12100, name: 'Klant BV', iban: 'NL02XBNK0000000001', description: 'Betaling' },
      { date: '2025-03-10', amountCents: -12100, name: 'Softwarehuis', iban: 'NL02XBNK0000000002', description: 'Licentie' },
    ]),
  });
  const txs = (await listBankTransactions(T.ctx, { bankAccountId: imp.bankAccountId, status: 'all' })).items;
  ids.tx1 = txs.find((t) => t.amountCents === 12100)!.id;
  ids.tx2 = txs.find((t) => t.amountCents === -12100)!.id;
  // The payment of invoice B is linked to invoice A by mistake; the licence is booked with 21% VAT
  // although it had none. Both are found after Q1 is closed.
  await bookBankTransaction(T.ctx, { id: ids.tx1, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: ids.invoiceA }] } });
  await bookBankTransaction(T.ctx, { id: ids.tx2, booking: { type: 'direct', ledgerAccountId: acc['4200']!, vatCodeId: await vatCodeId(T.administrationId, 'I21') } });
});

describe('closing a VAT quarter', () => {
  it('shows what closing would file (B9) and refuses out of order or before the quarter has ended', async () => {
    const q1 = await getVatQuarter(T.ctx, { year: 2025, quarter: 1 });
    expect(q1).toMatchObject({ closed: false, canClose: true, payableCents: 21000, roundingCents: -21 });
    expect(q1.vatReturn?.rubrics['1a']).toEqual({ exact: { baseCents: 110099, vatCents: 23121 }, rounded: { baseCents: 110000, vatCents: 23100 } });
    expect(q1.vatReturn?.input5b).toEqual({ exactCents: 2100, roundedCents: 2100 });
    await expect(closeVatQuarter(T.ctx, { year: 2025, quarter: 2 })).rejects.toThrow(/sluit eerst Q1 2025 af/);
    await expect(closeVatQuarter(T.ctx, { year: thisYear, quarter: 4 })).rejects.toThrow(/nog niet voorbij/);
  });

  it('after closing, Te betalen and Te vorderen btw are 0 for the quarter and the payable amount is on Btw-afdracht', async () => {
    const closed = await closeVatQuarter(T.ctx, { year: 2025, quarter: 1, filedOn: '2025-04-20' });
    expect(closed).toMatchObject({ closed: true, payableCents: 21000, roundingCents: -21, filedOn: '2025-04-20', periodStart: '2025-01-01', periodEnd: '2025-03-31' });
    expect(closed.journalEntryId).not.toBeNull();
    await quarterBalanceZero('2025-01-01', '2025-03-31');
    expect(await balance('1550')).toBe(-21000);
    expect(await balance('4930')).toBe(-21);
    const lock = await asOwner('select kind, start_date::text, end_date::text, vat_return_id from period_locks where administration_id = $1', [T.administrationId]);
    expect(lock.rows).toEqual([{ kind: 'vat', start_date: '2025-01-01', end_date: '2025-03-31', vat_return_id: closed.vatReturnId }]);
    const entry = await asOwner('select source_type, date::text, vat_return_id from journal_entries where id = $1', [closed.journalEntryId]);
    expect(entry.rows[0]).toEqual({ source_type: 'vat_return', date: '2025-03-31', vat_return_id: closed.vatReturnId });
    expect((await listVatReturns(T.ctx)).items.map((r) => r.quarter)).toEqual([1]);
    await expect(closeVatQuarter(T.ctx, { year: 2025, quarter: 1 })).rejects.toThrow(/al afgesloten/);
  });

  it('a new VAT booking in the closed quarter fails on the database constraint (raw SQL as the app role)', async () => {
    const v21 = await vatCodeId(T.administrationId, 'V21');
    const err = await inAppTransaction(app(), (c) => rawEntry(c, '2025-03-20', [[acc['1100']!, 12100], [acc['8000']!, -10000, v21, '1a', 'base'], [acc['1500']!, -2100, v21, '1a', 'vat']]));
    expect(err?.message).toMatch(/VAT period of 2025-03-20 is closed/);
    // Through the service: a sales invoice dated in the quarter cannot be finalized.
    const d = await draft(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Late Klant BV' })).id, { invoiceDate: '2025-03-20' });
    await expect(finalizeSalesInvoice(T.ctx, { id: d.id })).rejects.toThrow(/btw-periode .*afgesloten|afgesloten/);
    // A VAT lock closes the VAT only: a booking without VAT effect still commits.
    expect(await inAppTransaction(app(), (c) => rawEntry(c, '2025-03-20', [[acc['4210']!, 100], [acc['4200']!, -100]]))).toBeUndefined();
  });

  it('the bank booking with VAT is reversed only as a correction on the closed quarter (B28, B254)', async () => {
    await expect(reverseBankBooking(T.ctx, { id: ids.tx2 })).rejects.toMatchObject({ code: 'validation', details: { vatCorrection: { year: 2025, quarter: 1 } } });
  });

  it('a closing entry or VAT lock cannot be added later to a closed return', async () => {
    const [ret] = (await listVatReturns(T.ctx)).items;
    const err = await inAppTransaction(app(), async (c) => {
      const e = await c.query<{ id: string }>(
        `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, vat_return_id, created_via)
         values ($1, $2, '2025-03-31', '2025-03-31', 'extra', 'vat_return', $3, 'system') returning id`,
        [T.administrationId, seq++, ret!.vatReturnId],
      );
      await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 1, $3, 100), ($1, $2, 2, $4, -100)`, [T.administrationId, e.rows[0]!.id, acc['1550'], acc['4930']]);
    });
    expect(err?.message).toMatch(/only be made in the transaction of its VAT return/);
    expect(await reverseJournalEntry(T.ctx, { entryId: ret!.journalEntryId!, date: '2025-04-01' }).catch((e: Error) => e.message)).toMatch(/afsluitboeking/);
  });
});

describe('memoriaal: correcting a bank booking of a closed quarter in an open period (B21, B28, B31)', () => {
  it('a different account and VAT code: the deduction is corrected in the open quarter', async () => {
    const i21 = await vatCodeId(T.administrationId, 'I21');
    const d = await createManualEntryDraft(T.ctx, {
      date: '2025-04-15',
      description: 'Correctie licentie maart: geen btw, rekening software',
      lines: [
        { ledgerAccountId: acc['4210']!, amountCents: 12100 },
        { ledgerAccountId: acc['4200']!, amountCents: -10000 },
      ],
    });
    expect(d).toMatchObject({ status: 'draft', differenceCents: 2100, journalEntryId: null });
    // An unbalanced draft is fine; posting it is not.
    await expect(postManualEntry(T.ctx, { id: d.id })).rejects.toThrow(/in balans/);
    // The VAT line needs its code: the rubric follows from it.
    await updateManualEntryDraft(T.ctx, { id: d.id, lines: [...d.lines, { ledgerAccountId: acc['1400']!, amountCents: -2100 }] });
    await expect(postManualEntry(T.ctx, { id: d.id })).rejects.toThrow(/btw-code nodig/);
    await updateManualEntryDraft(T.ctx, { id: d.id, lines: [...d.lines, { ledgerAccountId: acc['1400']!, amountCents: -2100, vatCodeId: i21 }] });
    const posted = await postManualEntry(T.ctx, { id: d.id });
    expect(posted).toMatchObject({ status: 'posted', differenceCents: 0, warnings: [] });
    const lines = await asOwner('select vat_rubric, vat_component, amount_cents::int from journal_lines where entry_id = $1 order by line_no', [posted.journalEntryId]);
    expect(lines.rows).toEqual([
      { vat_rubric: null, vat_component: null, amount_cents: 12100 },
      { vat_rubric: null, vat_component: null, amount_cents: -10000 },
      { vat_rubric: '5b', vat_component: 'vat', amount_cents: -2100 },
    ]);
    const q2 = await getVatQuarter(T.ctx, { year: 2025, quarter: 2 });
    expect(q2.vatReturn?.input5b.exactCents).toBe(-2100);
  });

  it('a posted memoriaal is immutable (also as the app role with raw SQL)', async () => {
    const [posted] = (await asOwner<{ id: string }>(`select id from manual_entries where administration_id = $1 and status = 'posted'`, [T.administrationId])).rows;
    expect(await inAppTransaction(app(), (c) => c.query(`update manual_entries set description = 'x' where id = $1`, [posted!.id]).then(() => undefined))).toMatchObject({ message: expect.stringMatching(/cannot be changed/) });
    expect(await inAppTransaction(app(), (c) => c.query(`delete from manual_entries where id = $1`, [posted!.id]).then(() => undefined))).toMatchObject({ message: expect.stringMatching(/cannot be deleted/) });
    await expect(deleteManualEntryDraft(T.ctx, { id: posted!.id })).rejects.toThrow(/al definitief/);
    await expect(postManualEntry(T.ctx, { id: posted!.id })).rejects.toThrow(/al definitief/);
  });

  it('the database requires a posted memoriaal to have exactly the journal entry of its lines', async () => {
    const lines = [{ ledgerAccountId: acc['4210'], amountCents: 500, description: null, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null }, { ledgerAccountId: acc['4200'], amountCents: -500, description: null, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null }];
    const noEntry = await inAppTransaction(app(), async (c) => {
      const r = await c.query<{ id: string }>(`insert into manual_entries (administration_id, date, description, lines, created_via) values ($1, '2025-05-01', 'raw', $2, 'system') returning id`, [T.administrationId, JSON.stringify(lines)]);
      await c.query(`update manual_entries set status = 'posted', posted_at = now() where id = $1`, [r.rows[0]!.id]);
    });
    expect(noEntry?.message).toMatch(/needs exactly one journal entry/);
    const otherAmount = await inAppTransaction(app(), async (c) => {
      const r = await c.query<{ id: string }>(`insert into manual_entries (administration_id, date, description, lines, created_via) values ($1, '2025-05-01', 'raw', $2, 'system') returning id`, [T.administrationId, JSON.stringify(lines)]);
      await c.query(`update manual_entries set status = 'posted', posted_at = now() where id = $1`, [r.rows[0]!.id]);
      const e = await c.query<{ id: string }>(
        `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, manual_entry_id, created_via) values ($1, $2, '2025-05-01', '2025-05-01', 'raw', 'manual', $3, 'system') returning id`,
        [T.administrationId, seq++, r.rows[0]!.id],
      );
      await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 1, $3, 600), ($1, $2, 2, $4, -600)`, [T.administrationId, e.rows[0]!.id, acc['4210'], acc['4200']]);
    });
    expect(otherAmount?.message).toMatch(/does not match its lines/);
  });

  it('refuses debtors lines without invoice and a VAT code on the wrong account', async () => {
    const d = await createManualEntryDraft(T.ctx, { date: '2025-05-01', description: 'fout', lines: [{ ledgerAccountId: acc['1100']!, amountCents: 100 }, { ledgerAccountId: acc['4200']!, amountCents: -100 }] });
    await expect(postManualEntry(T.ctx, { id: d.id })).rejects.toThrow(/Regel 1: Een regel op Debiteuren verwijst naar een verkoopfactuur/);
    await updateManualEntryDraft(T.ctx, { id: d.id, lines: [{ ledgerAccountId: acc['8000']!, amountCents: 100, vatCodeId: await vatCodeId(T.administrationId, 'I21') }, { ledgerAccountId: acc['4200']!, amountCents: -100 }] });
    await expect(postManualEntry(T.ctx, { id: d.id })).rejects.toThrow(/inkoopcode/);
    await deleteManualEntryDraft(T.ctx, { id: d.id });
  });
});

describe('closing preconditions', () => {
  it('a draft purchase document in the quarter blocks closing', async () => {
    extractorAnswers(answer({ invoice_date: '2025-05-02', due_date: '2025-05-16' }));
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
    expect(doc.status).toBe('draft');
    expect((await getVatQuarter(T.ctx, { year: 2025, quarter: 2 })).blockers).toMatchObject({ draftPurchaseDocuments: 1 });
    await expect(closeVatQuarter(T.ctx, { year: 2025, quarter: 2 })).rejects.toThrow(/1 conceptbon/);
    await deletePurchaseDocumentDraft(T.ctx, { id: doc.id });
  });

  it('an unprocessed transaction of an archived bank account blocks closing', async () => {
    const imp = await importBankFile(T.ctx, { filename: 'spaar.csv', bytes: ingCsv('NL13TEST0987654321', [{ date: '2025-05-20', amountCents: -5000, name: 'Eigen rekening', iban: 'NL02XBNK0000000003', description: 'Opname' }]) });
    ids.privateAccount = imp.bankAccountId;
    ids.privateTx = (await listBankTransactions(T.ctx, { bankAccountId: imp.bankAccountId })).items[0]!.id;
    await updateBankAccount(T.ctx, { id: imp.bankAccountId, archived: true });
    const q2 = await getVatQuarter(T.ctx, { year: 2025, quarter: 2 });
    expect(q2).toMatchObject({ canClose: false, blockers: { unprocessedBankTransactions: 1, draftPurchaseDocuments: 0 } });
    await expect(closeVatQuarter(T.ctx, { year: 2025, quarter: 2 })).rejects.toThrow(/onverwerkte banktransactie.*gearchiveerde/);
    await updateBankAccount(T.ctx, { id: imp.bankAccountId, archived: false });
    await bookBankTransaction(T.ctx, { id: ids.privateTx, booking: { type: 'private' } });
    await updateBankAccount(T.ctx, { id: imp.bankAccountId, archived: true });
  });

  it('closes Q2 with the corrected deduction', async () => {
    const q2 = await closeVatQuarter(T.ctx, { year: 2025, quarter: 2 });
    // 5b -21,00 (the correction): 21 euro to pay.
    expect(q2).toMatchObject({ payableCents: 2100, roundingCents: 0 });
    await quarterBalanceZero('2025-04-01', '2025-06-30');
    expect(await balance('1550')).toBe(-23100);
  });
});

describe('closing a fiscal year', () => {
  it('requires the VAT locks of every quarter', async () => {
    await expect(closeFiscalYear(T.ctx, { year: 2025 })).rejects.toThrow(/Sluit eerst de btw-kwartalen af: Q3, Q4 2025/);
    await closeVatQuarter(T.ctx, { year: 2025, quarter: 3 });
    const q4 = await closeVatQuarter(T.ctx, { year: 2025, quarter: 4 });
    // An empty quarter: a return of 0 and no closing entry.
    expect(q4).toMatchObject({ payableCents: 0, journalEntryId: null, closed: true });
    await expect(closeFiscalYear(T.ctx, { year: thisYear })).rejects.toThrow(/nog niet voorbij/);
  });

  it('brings the result and the private accounts to equity per 31-12, then locks the year', async () => {
    const closing = await closeFiscalYear(T.ctx, { year: 2025 });
    // Revenue 1.100,99; software 121,00 (4200 nets to 0 after the correction); rounding gain 0,21.
    expect(closing).toMatchObject({ year: 2025, resultCents: 98020, privateCents: 5000 });
    for (const code of ['8000', '4200', '4210', '4930', '0520']) expect(await balance(code, { to: '2025-12-31' }), code).toBe(0);
    expect(await balance('0500')).toBe(-93020);
    const entry = await asOwner('select source_type, date::text from journal_entries where id = $1', [closing.journalEntryId]);
    expect(entry.rows[0]).toEqual({ source_type: 'year_close', date: '2025-12-31' });
    expect((await listFiscalYearClosings(T.ctx)).items).toEqual([expect.objectContaining({ year: 2025, resultCents: 98020, privateCents: 5000 })]);
    await expect(closeFiscalYear(T.ctx, { year: 2025 })).rejects.toThrow(/al afgesloten/);
  });

  it('after the year closing every entry in that year fails (raw SQL as the app role and through the services)', async () => {
    for (const date of ['2025-01-01', '2025-06-01', '2025-12-31']) {
      const err = await inAppTransaction(app(), (c) => rawEntry(c, date, [[acc['4210']!, 100], [acc['4200']!, -100]]));
      expect(err?.message, date).toMatch(new RegExp(`^Period of ${date} is closed$`));
    }
    // Also another year closing entry into the locked year.
    const yc = await inAppTransaction(app(), (c) => rawEntry(c, '2025-12-31', [[acc['8000']!, 100], [acc['0500']!, -100]], 'year_close'));
    expect(yc?.message).toMatch(/Period of 2025-12-31 is closed/);
    const d = await createManualEntryDraft(T.ctx, { date: '2025-08-01', description: 'te laat', lines: [{ ledgerAccountId: acc['4210']!, amountCents: 100 }, { ledgerAccountId: acc['4200']!, amountCents: -100 }] });
    await expect(postManualEntry(T.ctx, { id: d.id })).rejects.toThrow(/periode van deze boeking is afgesloten/);
    await deleteManualEntryDraft(T.ctx, { id: d.id });
  });

  it('moves the payment of the closed year to the right invoice with a memoriaal in the open year; open items follow', async () => {
    expect((await getSalesInvoice(T.ctx, ids.invoiceA)).openCents).toBe(121120 - 12100);
    expect((await getSalesInvoice(T.ctx, ids.invoiceB)).openCents).toBe(12100);
    // The bank booking itself cannot be reversed: its year is closed.
    await expect(reverseBankBooking(T.ctx, { id: ids.tx1 })).rejects.toThrow(/afgesloten/);
    const d = await createManualEntryDraft(T.ctx, {
      date: '2026-01-15',
      description: 'Betaling 05-03-2025 hoort bij factuur B',
      lines: [
        { ledgerAccountId: acc['1100']!, amountCents: 12100, salesInvoiceId: ids.invoiceA },
        { ledgerAccountId: acc['1100']!, amountCents: -12100, salesInvoiceId: ids.invoiceB },
      ],
    });
    const posted = await postManualEntry(T.ctx, { id: d.id });
    expect(posted.warnings).toEqual([]);
    expect((await getSalesInvoice(T.ctx, ids.invoiceA)).openCents).toBe(121120);
    expect((await getSalesInvoice(T.ctx, ids.invoiceB))).toMatchObject({ openCents: 0, paid: true });
    const contacts = await asOwner<{ n: number }>('select count(*)::int as n from journal_lines where entry_id = $1 and contact_id is not null', [posted.journalEntryId]);
    expect(contacts.rows[0]!.n).toBe(2);
    // Moving it once more to B overpays B: posted, with a warning.
    const again = await createManualEntryDraft(T.ctx, {
      date: '2026-01-16',
      description: 'Nog eens',
      lines: [
        { ledgerAccountId: acc['1100']!, amountCents: 100, salesInvoiceId: ids.invoiceA },
        { ledgerAccountId: acc['1100']!, amountCents: -100, salesInvoiceId: ids.invoiceB },
      ],
    });
    expect((await postManualEntry(T.ctx, { id: again.id })).warnings).toEqual([expect.objectContaining({ code: 'document_overpaid' })]);
  });

  it('a reversed memoriaal keeps the reference to the invoice, so the open item comes back', async () => {
    const [last] = (await asOwner<{ id: string }>(`select e.id from journal_entries e where e.administration_id = $1 and e.manual_entry_id is not null order by e.entry_no desc limit 1`, [T.administrationId])).rows;
    await reverseJournalEntry(T.ctx, { entryId: last!.id, date: '2026-01-17' });
    expect((await getSalesInvoice(T.ctx, ids.invoiceB)).openCents).toBe(0);
  });
});

describe('memoriaal: a VAT correction above EUR 1.000 (B21)', () => {
  it('is posted with a warning about the suppletion', async () => {
    const d = await createManualEntryDraft(T.ctx, {
      date: '2026-02-01',
      description: 'Vergeten aftrek',
      lines: [
        { ledgerAccountId: acc['1400']!, amountCents: 100001, vatCodeId: await vatCodeId(T.administrationId, 'I21') },
        { ledgerAccountId: acc['4200']!, amountCents: -100001 },
      ],
    });
    expect((await postManualEntry(T.ctx, { id: d.id })).warnings).toEqual([expect.objectContaining({ code: 'suppletion' })]);
  });
});

describe('MCP', () => {
  it('closing a quarter or year and posting a memoriaal are not MCP tools', () => {
    const names = Object.keys(TOOL_MANIFEST);
    expect(names).toContain('create_manual_entry_draft');
    for (const n of names) expect(n).not.toMatch(/close|closing|lock|post_manual|finalize|vat_return|fiscal_year/);
  });
});
