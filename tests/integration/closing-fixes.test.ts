import '../helpers/storage';
import type pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, getBankTransaction, importBankFile, listBankTransactions, reverseBankBooking } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter, getVatQuarter, setVatReturnFiledOn } from '../../src/services/closing';
import { type Ctx, ServiceError } from '../../src/services/context';
import { postJournalEntry, reverseJournalEntry } from '../../src/services/journal';
import { createManualEntryDraft, deleteManualEntryDraft, getManualEntry, listManualEntries, postManualEntry, reverseManualEntry } from '../../src/services/manual-entries';
import { bookPurchaseDocument, deletePurchaseDocumentDraft, getPurchaseDocument, reversePurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { getBalanceSheet } from '../../src/services/reports';
import { deleteSalesInvoiceDraft } from '../../src/services/sales-invoices';
import { ingCsv } from '../helpers/bank';
import { accountId, appClient, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { importAuditfile } from '../helpers/ledger-import';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, draft, dutchCustomer, finalInvoice } from '../helpers/sales';

// Boekhoud-reviewer phase 6, round 1: the fixes for closing and memoriaal (B38-B41), each proven on a
// fresh administration, the database rules with raw SQL as the app role.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));
let seq = 800000;

async function accounts(t: Tenant, codes: string[]): Promise<Record<string, string>> {
  const r: Record<string, string> = {};
  for (const c of codes) r[c] = await accountId(t.administrationId, c);
  return r;
}

/** A raw journal entry as the app role inside `c`; lines are [account, amount, vatCodeId?, rubric?, component?]. */
async function rawEntry(c: pg.Client, t: Tenant, date: string, lines: [string, number, string?, string?, string?][], extra: { vatReturnId?: string; fiscalYearClosingId?: string; source?: string } = {}): Promise<string> {
  const e = await c.query<{ id: string }>(
    `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, vat_return_id, fiscal_year_closing_id, created_via)
     values ($1, $2, $3, $3, 'raw', $4, $5, $6, 'system') returning id`,
    [t.administrationId, seq++, date, extra.source ?? 'manual', extra.vatReturnId ?? null, extra.fiscalYearClosingId ?? null],
  );
  let n = 1;
  for (const [account, amount, vatCode, rubric, component] of lines) {
    await c.query(
      `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_code_id, vat_rubric, vat_component)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [t.administrationId, e.rows[0]!.id, n++, account, amount, vatCode ?? null, rubric ?? null, component ?? null],
    );
  }
  return e.rows[0]!.id;
}

const appCtx = (t: Tenant) => ({ userId: t.userId, administrationId: t.administrationId });

async function balanceOn(t: Tenant, account: string, opts: { to?: string; vatFrom?: string; vatTo?: string } = {}): Promise<number> {
  const r = await asOwner<{ s: string }>(
    `select coalesce(sum(l.amount_cents), 0)::text as s from journal_lines l
       join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      where l.administration_id = $1 and l.ledger_account_id = $2 and e.date <= coalesce($3::date, 'infinity')
        and e.vat_date >= coalesce($4::date, '-infinity') and e.vat_date <= coalesce($5::date, 'infinity')`,
    [t.administrationId, account, opts.to ?? null, opts.vatFrom ?? null, opts.vatTo ?? null],
  );
  return Number(r.rows[0]!.s);
}

async function bookedPurchase(ctx: Ctx, invoiceNumber: string, invoiceDate: string) {
  extractorAnswers(answer({ invoice_number: invoiceNumber, invoice_date: invoiceDate, due_date: invoiceDate }));
  const doc = await uploadPurchaseDocument(ctx, { filename: `${invoiceNumber}.pdf`, bytes: pdfBytes() });
  const updated = doc.contactId ? doc : await updatePurchaseDocumentDraft(ctx, { id: doc.id, newSupplier: { companyName: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57', countryCode: 'NL' } });
  const account = await accountId(ctx.administrationId, '4220');
  await updatePurchaseDocumentDraft(ctx, { id: doc.id, lines: updated.lines.map((l) => ({ description: l.description, ledgerAccountId: account, vatCodeId: l.vatCodeId, amountCents: l.amountCents!, vatCents: l.vatCents })) });
  return bookPurchaseDocument(ctx, { id: doc.id });
}

// ===== Tenant F: one fiscal year 2025, closed quarter by quarter =====

let F: Tenant;
let acc: Record<string, string>;
const f = { q3Return: '' };

beforeAll(async () => {
  F = await createTenant('Herstel BV');
  acc = await accounts(F, ['0500', '1190', '1400', '1500', '1550', '1600', '1690', '4200', '4210', '8000']);
  await completeSeller(F.ctx);
  const customer = await dutchCustomer(F.ctx);
  await finalInvoice(F.ctx, customer.id, { invoiceDate: '2025-02-10', amountCents: 10000 });
});

describe('the VAT lock protects the VAT accounts (finding 2, 0008)', () => {
  it('after closing Q1, a rubric-less line on Te vorderen btw in Q1 fails on the database (raw SQL as the app role)', async () => {
    expect(await closeVatQuarter(F.ctx, { year: 2025, quarter: 1 })).toMatchObject({ payableCents: 2100 });
    const err = await inAppTransaction(appCtx(F), async (c) => {
      await rawEntry(c, F, '2025-03-15', [[acc['1400']!, 500], [acc['4200']!, -500]]);
    });
    expect(err?.message).toMatch(/VAT period of 2025-03-15 is closed/);
    expect(await balanceOn(F, acc['1400']!, { vatFrom: '2025-01-01', vatTo: '2025-03-31' })).toBe(0);
  });

  it('postJournalEntry refuses a rubric-less line on a VAT account outside a VAT transfer (B38)', async () => {
    await expect(
      postJournalEntry(F.ctx, { date: '2025-05-01', description: 'los', lines: [{ ledgerAccountId: acc['1400']!, amountCents: 500 }, { ledgerAccountId: acc['4200']!, amountCents: -500 }] }),
    ).rejects.toThrow(/btw-rubriek nodig/);
  });
});

describe('a VAT accounts mismatch can be repaired, and a VAT transfer stays out of the return (findings 3, B38)', () => {
  let stray = '';
  it('a stray rubric-less posting blocks Q2; reversing it in the same quarter repairs it', async () => {
    const err = await inAppTransaction(appCtx(F), async (c) => {
      stray = await rawEntry(c, F, '2025-05-01', [[acc['1400']!, 500], [acc['4200']!, -500]]);
    });
    expect(err).toBeUndefined();
    expect((await getVatQuarter(F.ctx, { year: 2025, quarter: 2 })).blockers).toMatchObject({ vatAccountsMismatch: true });
    await expect(closeVatQuarter(F.ctx, { year: 2025, quarter: 2 })).rejects.toThrow(/boek die tegen in hetzelfde kwartaal/);
    await reverseJournalEntry(F.ctx, { entryId: stray, date: '2025-05-02' });
    expect((await getVatQuarter(F.ctx, { year: 2025, quarter: 2 })).blockers).toMatchObject({ vatAccountsMismatch: false });
    // A second reversal gives a clear message, not "Bestaat al.".
    await expect(reverseJournalEntry(F.ctx, { entryId: stray, date: '2025-05-03' })).rejects.toThrow(/al tegengeboekt/);
  });

  it('a memoriaal VAT transfer (Te vorderen btw to Btw-afdracht, no rubric) is posted and left out of the Q2 closing', async () => {
    const d = await createManualEntryDraft(F.ctx, { date: '2025-05-03', description: 'Overboeking btw', lines: [{ ledgerAccountId: acc['1400']!, amountCents: 300 }, { ledgerAccountId: acc['1550']!, amountCents: -300 }] });
    const posted = await postManualEntry(F.ctx, { id: d.id });
    expect(posted.status).toBe('posted');
    const q2 = await getVatQuarter(F.ctx, { year: 2025, quarter: 2 });
    expect(q2).toMatchObject({ canClose: true, payableCents: 0, blockers: { vatAccountsMismatch: false } });
    const closed = await closeVatQuarter(F.ctx, { year: 2025, quarter: 2 });
    expect(closed).toMatchObject({ closed: true, payableCents: 0, journalEntryId: null });
    // The transfer stays on the account: it was not swept by the closing.
    expect(await balanceOn(F, acc['1400']!, { vatFrom: '2025-04-01', vatTo: '2025-06-30' })).toBe(300);
  });
});

describe('the filing date can be set once after closing (finding 9)', () => {
  it('refuses a filing date inside the quarter, then sets it once', async () => {
    await expect(closeVatQuarter(F.ctx, { year: 2025, quarter: 3, filedOn: '2025-09-30' })).rejects.toThrow(/na afloop/);
    const q3 = await closeVatQuarter(F.ctx, { year: 2025, quarter: 3 });
    expect(q3.filedOn).toBeNull();
    f.q3Return = q3.vatReturnId!;
    await expect(setVatReturnFiledOn(F.ctx, { vatReturnId: f.q3Return, filedOn: '2025-09-15' })).rejects.toThrow(/na afloop/);
    expect(await setVatReturnFiledOn(F.ctx, { vatReturnId: f.q3Return, filedOn: '2025-10-20' })).toMatchObject({ filedOn: '2025-10-20', closed: true });
    expect(code(await setVatReturnFiledOn(F.ctx, { vatReturnId: f.q3Return, filedOn: '2025-10-21' }).catch((e: unknown) => e))).toBe('conflict');
  });

  it('the database refuses a second filing date, any other change and a delete (raw SQL as the app role)', async () => {
    const again = await inAppTransaction(appCtx(F), async (c) => {
      await c.query(`update vat_returns set filed_on = '2025-10-22' where id = $1`, [f.q3Return]);
    });
    expect(again?.message).toMatch(/filing date of a VAT return is already set/);
    const other = await inAppTransaction(appCtx(F), async (c) => {
      await c.query(`update vat_returns set payable_cents = payable_cents + 100 where id = $1`, [f.q3Return]);
    });
    expect(other?.message).toMatch(/A VAT return cannot be changed/);
    const del = await inAppTransaction(appCtx(F), async (c) => {
      await c.query(`delete from vat_returns where id = $1`, [f.q3Return]);
    });
    expect(del?.message).toMatch(/permission denied|not allowed/);
  });
});

describe('closing blockers (finding 8, B40)', () => {
  it('an undated draft purchase document blocks; draft sales invoices and memoriaal entries are counted but do not block', async () => {
    extractorAnswers(answer({ invoice_date: null, due_date: null, delivery_date: null }));
    const undated = await uploadPurchaseDocument(F.ctx, { filename: 'zonder-datum.pdf', bytes: pdfBytes() });
    expect(undated.invoiceDate).toBeNull();
    expect((await getVatQuarter(F.ctx, { year: 2025, quarter: 4 })).blockers).toMatchObject({ draftPurchaseDocuments: 1 });
    await deletePurchaseDocumentDraft(F.ctx, { id: undated.id });
    const sales = await draft(F.ctx, (await dutchCustomer(F.ctx)).id, { invoiceDate: '2025-11-05' });
    const memo = await createManualEntryDraft(F.ctx, { date: '2025-11-06', description: 'concept', lines: [] });
    const q4 = await getVatQuarter(F.ctx, { year: 2025, quarter: 4 });
    expect(q4).toMatchObject({ canClose: true, blockers: { draftPurchaseDocuments: 0, draftSalesInvoices: 1, draftManualEntries: 1 } });
    await deleteSalesInvoiceDraft(F.ctx, { id: sales.id });
    await deleteManualEntryDraft(F.ctx, { id: memo.id });
  });
});

describe('closing the year (findings 1, 6)', () => {
  it('a transaction that arrives after the VAT closing of Q4 blocks the year closing until it is booked (without VAT)', async () => {
    await closeVatQuarter(F.ctx, { year: 2025, quarter: 4 });
    const imp = await importBankFile(F.ctx, { filename: 'laat.csv', bytes: ingCsv('NL13TEST0123456780', [{ date: '2025-12-20', amountCents: -5000, name: 'Eigen rekening', iban: 'NL02XBNK0000000009', description: 'Opname' }]) });
    expect(imp.warnings.map((w) => w.code)).toContain('vat_period_closed');
    await expect(closeFiscalYear(F.ctx, { year: 2025 })).rejects.toThrow(/1 onverwerkte banktransactie/);
    const tx = (await listBankTransactions(F.ctx, { bankAccountId: imp.bankAccountId })).items[0]!;
    await bookBankTransaction(F.ctx, { id: tx.id, booking: { type: 'private' } });
    const closed = await closeFiscalYear(F.ctx, { year: 2025 });
    expect(closed.year).toBe(2025);
  });

  it('a year before the start of the bookkeeping cannot be closed', async () => {
    await expect(closeFiscalYear(F.ctx, { year: 2023 })).rejects.toThrow(/voor de start van de boekhouding/);
  });

  it('a bank import with a never-imported transaction in the closed year is refused as a whole; nothing is stored (N1, B40)', async () => {
    const before = await asOwner<{ n: number }>(`select count(*)::int as n from bank_transactions where administration_id = $1`, [F.administrationId]);
    const docs = await asOwner<{ n: number }>(`select count(*)::int as n from documents where administration_id = $1`, [F.administrationId]);
    await expect(
      importBankFile(F.ctx, {
        filename: 'vergeten.csv',
        bytes: ingCsv('NL13TEST0123456780', [
          { date: '2025-12-28', amountCents: 12100, name: 'Klant', iban: 'NL02XBNK0000000011', description: 'betaling' },
          { date: '2026-01-05', amountCents: -2500, name: 'Winkel', iban: 'NL02XBNK0000000010', description: 'nieuw' },
        ]),
      }),
    ).rejects.toThrow(/1 transactie\(s\) van 28-12-2025 .*afgesloten.*niets geïmporteerd.*heropenscript/);
    expect((await asOwner<{ n: number }>(`select count(*)::int as n from bank_transactions where administration_id = $1`, [F.administrationId])).rows[0]!.n).toBe(before.rows[0]!.n);
    expect((await asOwner<{ n: number }>(`select count(*)::int as n from documents where administration_id = $1`, [F.administrationId])).rows[0]!.n).toBe(docs.rows[0]!.n);
  });

  it('a file whose closed-year transactions are already stored imports only the later ones (N1, B40)', async () => {
    // The 20-12-2025 withdrawal was imported and booked before the year closing (test above).
    const imp = await importBankFile(F.ctx, {
      filename: 'overlap.csv',
      bytes: ingCsv('NL13TEST0123456780', [
        { date: '2025-12-20', amountCents: -5000, name: 'Eigen rekening', iban: 'NL02XBNK0000000009', description: 'Opname' },
        { date: '2026-02-01', amountCents: -800, name: 'Winkel', iban: 'NL02XBNK0000000010', description: 'nieuw' },
      ]),
    });
    expect(imp).toMatchObject({ insertedCount: 1, skippedCount: 1 });
    expect(imp.warnings.map((w) => w.code)).toContain('locked_period');
  });

  it('the balance sheet is in balance on every entry date and quarter end after the quarter and year closings (finding 18)', async () => {
    const dates = await asOwner<{ d: string }>(`select distinct date::text as d from journal_entries where administration_id = $1 order by 1`, [F.administrationId]);
    const all = new Set([...dates.rows.map((r) => r.d), '2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31']);
    for (const date of all) expect([date, (await getBalanceSheet(F.ctx, { date })).balanced]).toEqual([date, true]);
    // On 31-12 the closed year's result is in equity, not in "Resultaat lopend boekjaar".
    expect(await getBalanceSheet(F.ctx, { date: '2025-12-31' })).toMatchObject({ resultCents: 0, balanced: true });
  });
});

describe('memoriaal (findings 10, 15, 18)', () => {
  it('a posted memoriaal is reversed in an open period and shows its reversal; a second reversal is refused clearly', async () => {
    const d = await createManualEntryDraft(F.ctx, { date: '2026-02-10', description: 'Herindeling', lines: [{ ledgerAccountId: acc['4210']!, amountCents: 1500 }, { ledgerAccountId: acc['4200']!, amountCents: -1500 }] });
    const posted = await postManualEntry(F.ctx, { id: d.id });
    expect(posted).toMatchObject({ reversalEntryId: null, reversedOn: null });
    const reversed = await reverseManualEntry(F.ctx, { id: d.id, date: '2026-02-11' });
    expect(reversed).toMatchObject({ status: 'posted', journalEntryId: posted.journalEntryId, reversedOn: '2026-02-11' });
    expect(reversed.reversalEntryId).toEqual(expect.any(String));
    expect((await listManualEntries(F.ctx, { status: 'posted' })).items.find((m) => m.id === d.id)).toMatchObject({ reversedOn: '2026-02-11' });
    await expect(reverseManualEntry(F.ctx, { id: d.id, date: '2026-02-12' })).rejects.toThrow(/al tegengeboekt/);
    // A draft cannot be reversed; a date in the closed year is refused by the database.
    const other = await createManualEntryDraft(F.ctx, { date: '2026-02-13', description: 'concept', lines: [] });
    await expect(reverseManualEntry(F.ctx, { id: other.id, date: '2026-02-14' })).rejects.toThrow(/Alleen een definitieve/);
    await deleteManualEntryDraft(F.ctx, { id: other.id });
  });

  it('moves a supplier payment to another purchase document; open items follow', async () => {
    const doc1 = await bookedPurchase(F.ctx, 'P-1', '2026-03-02');
    const doc2 = await bookedPurchase(F.ctx, 'P-2', '2026-03-03');
    const imp = await importBankFile(F.ctx, { filename: 'betaling.csv', bytes: ingCsv('NL13TEST0123456780', [{ date: '2026-03-20', amountCents: -12100, name: 'Voorbeeld Hosting B.V.', iban: 'NL91ABNA0417164300', description: 'P-2' }]) });
    const tx = (await listBankTransactions(F.ctx, { bankAccountId: imp.bankAccountId })).items.find((t) => t.amountCents === -12100)!;
    // Linked to P-1 by mistake.
    await bookBankTransaction(F.ctx, { id: tx.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc1.id }] } });
    expect((await getPurchaseDocument(F.ctx, doc1.id)).openCents).toBe(0);
    const d = await createManualEntryDraft(F.ctx, {
      date: '2026-03-25',
      description: 'Betaling hoort bij P-2',
      lines: [
        { ledgerAccountId: acc['1600']!, amountCents: -12100, purchaseDocumentId: doc1.id },
        { ledgerAccountId: acc['1600']!, amountCents: 12100, purchaseDocumentId: doc2.id },
      ],
    });
    await postManualEntry(F.ctx, { id: d.id });
    expect((await getPurchaseDocument(F.ctx, doc1.id)).openCents).toBe(12100);
    expect((await getPurchaseDocument(F.ctx, doc2.id)).openCents).toBe(0);
  });

  it('refuses a creditors line on a reversed purchase document', async () => {
    const doc3 = await bookedPurchase(F.ctx, 'P-3', '2026-03-04');
    await reversePurchaseDocument(F.ctx, { id: doc3.id, date: '2026-03-05' });
    const d = await createManualEntryDraft(F.ctx, {
      date: '2026-03-26',
      description: 'Op een tegengeboekt stuk',
      lines: [
        { ledgerAccountId: acc['1600']!, amountCents: 100, purchaseDocumentId: doc3.id },
        { ledgerAccountId: acc['1690']!, amountCents: -100 },
      ],
    });
    await expect(postManualEntry(F.ctx, { id: d.id })).rejects.toThrow(/tegengeboekt stuk/);
    await deleteManualEntryDraft(F.ctx, { id: d.id });
  });

  it('the suppletion warning looks at the total VAT effect of the quarter, not at one entry (B41)', async () => {
    const i21 = await vatCodeId(F.administrationId, 'I21');
    const post = async (date: string) => {
      const d = await createManualEntryDraft(F.ctx, {
        date,
        description: 'Correctie voorbelasting',
        lines: [
          { ledgerAccountId: acc['1400']!, amountCents: 60000, vatCodeId: i21 },
          { ledgerAccountId: acc['4200']!, amountCents: -60000 },
        ],
      });
      return postManualEntry(F.ctx, { id: d.id });
    };
    expect((await post('2026-04-10')).warnings.map((w) => w.code)).not.toContain('suppletion');
    expect((await post('2026-05-10')).warnings.map((w) => w.code)).toContain('suppletion');
  });
});

// B78: a correction with VAT codes is in the return of its own quarter. Above EUR 1.000 it goes through
// a suppletion, so the warning says to book it on the quarter it corrects (B250). Each case follows its advice.
describe('the advice for a VAT correction above EUR 1.000 (B78, B250)', () => {
  const FORGOTTEN: [string, number, string?][] = [['0510', 605000], ['8000', -500000, 'V21'], ['1500', -105000, 'V21']];
  const Q1 = { year: 2026, quarter: 1 };
  const codes = (e: { warnings: { code: string }[] }) => e.warnings.map((w) => w.code);
  const payableQ2 = async (t: Tenant) => (await getVatQuarter(t.ctx, { year: 2026, quarter: 2 })).payableCents;
  const waitingOnQ1 = async (t: Tenant) => (await getVatQuarter(t.ctx, Q1)).openCorrections;
  const post = async (t: Tenant, date: string, lines: [string, number, string?][], correctsQuarter?: typeof Q1) => {
    const d = await createManualEntryDraft(t.ctx, {
      date,
      description: 'Omzet vergeten',
      correctsQuarter,
      lines: await Promise.all(lines.map(async ([account, amountCents, vat]) => ({ ledgerAccountId: await accountId(t.administrationId, account), amountCents, ...(vat ? { vatCodeId: await vatCodeId(t.administrationId, vat) } : {}) }))),
    });
    return postManualEntry(t.ctx, { id: d.id });
  };

  it('a memoriaal: the warning stays until the correction is out of the return', async () => {
    const t = await createTenant('Suppletie memoriaal');
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1, filedOn: '2026-04-20' });
    const wrong = await post(t, '2026-05-01', FORGOTTEN);
    expect(wrong.warnings).toEqual([{ code: 'suppletion', message: expect.stringMatching(/niet ook in deze aangifte.*tegen op haar eigen datum.*met btw-codes en kies daarbij het kwartaal dat ze verbetert/) }]);
    expect(codes(await getManualEntry(t.ctx, wrong.id))).toEqual(['suppletion']);
    expect(await payableQ2(t)).toBe(105000);
    expect(codes(await reverseManualEntry(t.ctx, { id: wrong.id, date: '2026-05-01' }))).toEqual([]);
    const right = await post(t, '2026-05-01', FORGOTTEN, Q1);
    expect(right).toMatchObject({ correctsQuarter: Q1, warnings: [] });
    expect(codes(await getManualEntry(t.ctx, right.id))).toEqual([]);
    expect(await payableQ2(t)).toBe(0);
    expect(await waitingOnQ1(t)).toMatchObject({ netVatCents: 105000, verdict: 'supplement' });
  });

  it('is gone once the quarter is closed, when the advice can no longer be followed', async () => {
    const t = await createTenant('Suppletie gesloten');
    const m = await post(t, '2026-05-01', FORGOTTEN);
    expect(codes(m)).toEqual(['suppletion']);
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 2 });
    expect(codes(await getManualEntry(t.ctx, m.id))).toEqual([]);
  });

  it('a reversal of a memoriaal from an earlier quarter', async () => {
    const t = await createTenant('Suppletie tegenboeking');
    const m = await post(t, '2026-03-01', FORGOTTEN);
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1, filedOn: '2026-04-20' });
    // It is a correction on the first quarter by itself (B254), so there is nothing left to advise.
    const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-05-01', vatCorrection: true });
    expect(codes(reversed)).toEqual([]);
    expect(await payableQ2(t)).toBe(0);
    expect(await waitingOnQ1(t)).toMatchObject({ netVatCents: -105000, verdict: 'supplement' });
  });

  it('a purchase draft that replaces a document from a closed quarter, not one from an open quarter', async () => {
    const t = await createTenant('Suppletie inkoop');
    const doc = await bookedPurchase(t.ctx, 'SUP-1', '2026-02-05');
    const other = await bookedPurchase(t.ctx, 'SUP-2', '2026-04-05');
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1, filedOn: '2026-04-20' });
    const before = await payableQ2(t);
    const draftDoc = await reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-05-01', vatCorrection: true });
    expect(codes(draftDoc)).toContain('replaces_filed_document');
    expect(codes(await bookPurchaseDocument(t.ctx, { id: draftDoc.id, vatCorrection: true }))).not.toContain('replaces_filed_document');
    expect(await payableQ2(t)).toBe(before);
    expect(codes(await reversePurchaseDocument(t.ctx, { id: other.id, date: '2026-05-01' }))).not.toContain('replaces_filed_document');
  });

  it('a purchase draft with a VAT difference above EUR 1.000: booked with the right amounts, the difference waits for a supplement', async () => {
    const t = await createTenant('Suppletie inkoop verschil');
    const a = await accounts(t, ['4220']);
    const i21 = await vatCodeId(t.administrationId, 'I21');
    const line = (amountCents: number, vatCents: number) => [{ description: 'Hosting', ledgerAccountId: a['4220']!, vatCodeId: i21, amountCents, vatCents }];
    // Booked in Q1 as 10.000 + 2.100; the invoice says 16.000 + 3.360.
    extractorAnswers(answer({ invoice_number: 'SUP-3', invoice_date: '2026-02-05', due_date: '2026-02-05' }));
    const doc = await uploadPurchaseDocument(t.ctx, { filename: 'SUP-3.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, newSupplier: { companyName: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57', countryCode: 'NL' }, lines: line(1000000, 210000) });
    await bookPurchaseDocument(t.ctx, { id: doc.id });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1, filedOn: '2026-04-20' });
    const before = await payableQ2(t);
    const draftDoc = await reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-05-01', vatCorrection: true });
    const advice = draftDoc.warnings.find((w) => w.code === 'replaces_filed_document')?.message;
    expect(advice).toMatch(/eerste kwartaal van 2026/);
    expect(advice).not.toMatch(/Btw-afdracht|zonder btw-codes/);
    await updatePurchaseDocumentDraft(t.ctx, { id: draftDoc.id, lines: line(1600000, 336000) });
    await bookPurchaseDocument(t.ctx, { id: draftDoc.id, vatCorrection: true });
    expect(await payableQ2(t)).toBe(before);
    expect(await waitingOnQ1(t)).toMatchObject({ netVatCents: -126000, verdict: 'supplement' });
    expect(await balanceOn(t, a['4220']!)).toBe(1600000);
    expect((await getPurchaseDocument(t.ctx, draftDoc.id)).openCents).toBe(1936000);
  });
});

describe('closing and memoriaal services refuse a viewer and a non-member (finding 18)', () => {
  it('a viewer cannot close, set a filing date, create, post or reverse; a non-member cannot even read', async () => {
    const V = await createTenant('Kijker', 'viewer');
    // Thunks: each call starts only when awaited, so no rejection is left unhandled.
    for (const call of [
      () => closeVatQuarter(V.ctx, { year: 2025, quarter: 1 }),
      () => closeFiscalYear(V.ctx, { year: 2025 }),
      () => setVatReturnFiledOn(V.ctx, { vatReturnId: '00000000-0000-7000-8000-000000000000', filedOn: '2025-04-20' }),
      () => createManualEntryDraft(V.ctx, { date: '2026-01-01', description: 'x', lines: [] }),
      () => postManualEntry(V.ctx, { id: '00000000-0000-7000-8000-000000000000' }),
      () => reverseManualEntry(V.ctx, { id: '00000000-0000-7000-8000-000000000000', date: '2026-01-01' }),
    ]) {
      expect(code(await call().catch((e: unknown) => e))).toBe('forbidden');
    }
    const outsider = { ...F.ctx, administrationId: V.administrationId };
    expect(code(await getVatQuarter(outsider, { year: 2025, quarter: 1 }).catch((e: unknown) => e))).toBe('forbidden');
    expect(code(await listManualEntries(outsider).catch((e: unknown) => e))).toBe('forbidden');
    expect(code(await closeVatQuarter(outsider, { year: 2025, quarter: 1 }).catch((e: unknown) => e))).toBe('forbidden');
  });
});

// ===== Previous year: a lock, not zero balances (finding 7) =====

describe('the previous year must be closed with a lock (finding 7)', () => {
  it('a previous year without result still has to be closed first', async () => {
    const G = await createTenant('Vorig jaar BV');
    const g = await accounts(G, ['1190', '1690']);
    // 2024: only a balance sheet posting, so its result is 0.
    const d = await createManualEntryDraft(G.ctx, { date: '2024-12-01', description: 'Vordering', lines: [{ ledgerAccountId: g['1190']!, amountCents: 1000 }, { ledgerAccountId: g['1690']!, amountCents: -1000 }] });
    await postManualEntry(G.ctx, { id: d.id });
    await closeVatQuarter(G.ctx, { year: 2024, quarter: 4 });
    for (const q of [1, 2, 3, 4]) await closeVatQuarter(G.ctx, { year: 2025, quarter: q });
    await expect(closeFiscalYear(G.ctx, { year: 2025 })).rejects.toThrow(/Sluit eerst boekjaar 2024 af/);
    await closeFiscalYear(G.ctx, { year: 2024 });
    expect((await closeFiscalYear(G.ctx, { year: 2025 })).year).toBe(2025);
  });
});

// ===== An imported year (XAF): VAT-closed, closable; carried VAT balances moved by a transfer (finding 7, O12, finding 20) =====

describe('an XAF-imported year (findings 3, 7, 20; O12, B39)', () => {
  let H: Tenant;
  let h: Record<string, string>;
  beforeAll(async () => {
    H = await createTenant('Import BV');
    await importAuditfile(H.ctx);
    h = await accounts(H, ['0500', '1400', '1500', '1550']);
  });

  it('imported history cannot be reversed: a clear message', async () => {
    const r = await asOwner<{ id: string }>(`select id from journal_entries where administration_id = $1 and source_type in ('opening_balance', 'ledger_import') order by entry_no limit 1`, [H.administrationId]);
    await expect(reverseJournalEntry(H.ctx, { entryId: r.rows[0]!.id, date: '2026-01-05' })).rejects.toThrow(/Geïmporteerde historie is alleen-lezen/);
  });

  it('the imported year counts as VAT-closed: it is closed without VAT returns, and 2026 stays open', async () => {
    const closed = await closeFiscalYear(H.ctx, { year: 2025 });
    expect(closed.year).toBe(2025);
    const imp = await importBankFile(H.ctx, {
      filename: 'h.csv',
      bytes: ingCsv('NL13TEST0123456781', [
        { date: '2025-06-01', amountCents: -100, name: 'Oud', iban: 'NL02XBNK0000000011', description: 'in de import' },
        { date: '2026-01-10', amountCents: -200, name: 'Nieuw', iban: 'NL02XBNK0000000011', description: '2026' },
      ]),
    });
    // Skipped: before the import start date of the new account (the day after the imported year).
    expect(imp).toMatchObject({ insertedCount: 1, skippedCount: 1 });
    const tx = (await listBankTransactions(H.ctx, { bankAccountId: imp.bankAccountId })).items[0]!;
    await bookBankTransaction(H.ctx, { id: tx.id, booking: { type: 'private' } });
  });

  it('O12: the carried VAT balances move to Btw-afdracht with a transfer in Q1 2026, which Q1 does not sweep', async () => {
    const p = await balanceOn(H, h['1500']!, { to: '2025-12-31' });
    const r = await balanceOn(H, h['1400']!, { to: '2025-12-31' });
    expect(p !== 0 || r !== 0).toBe(true);
    const lines = [
      ...(p !== 0 ? [{ ledgerAccountId: h['1500']!, amountCents: -p }] : []),
      ...(r !== 0 ? [{ ledgerAccountId: h['1400']!, amountCents: -r }] : []),
      { ledgerAccountId: h['1550']!, amountCents: p + r },
    ];
    const d = await createManualEntryDraft(H.ctx, { date: '2026-01-02', description: 'Btw-saldi 2025 naar Btw-afdracht', lines });
    await postManualEntry(H.ctx, { id: d.id });
    const q1 = await getVatQuarter(H.ctx, { year: 2026, quarter: 1 });
    expect(q1).toMatchObject({ canClose: true, payableCents: 0, blockers: { vatAccountsMismatch: false, previousQuarterOpen: null } });
    await closeVatQuarter(H.ctx, { year: 2026, quarter: 1 });
    expect(await balanceOn(H, h['1500']!)).toBe(0);
    expect(await balanceOn(H, h['1400']!)).toBe(0);
  });
});

// ===== Concurrency and the 0006 rules in the database (finding 18) =====

describe('closing a quarter waits for a booking that is still running (finding 18)', () => {
  it('the closing includes a VAT booking that commits while the closing waits for the period guard', async () => {
    const C = await createTenant('Gelijktijdig BV');
    const c = await accounts(C, ['1190', '1500', '8000']);
    const v21 = await vatCodeId(C.administrationId, 'V21');
    await completeSeller(C.ctx);
    await finalInvoice(C.ctx, (await dutchCustomer(C.ctx)).id, { invoiceDate: '2025-02-10', amountCents: 10000 });
    const client = await appClient();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [C.userId, C.administrationId]);
      await client.query(`select pg_advisory_xact_lock_shared(app.period_guard_key($1::uuid))`, [C.administrationId]);
      await rawEntry(client, C, '2025-03-01', [
        [c['1190']!, 12100],
        [c['8000']!, -10000, v21, '1a', 'base'],
        [c['1500']!, -2100, v21, '1a', 'vat'],
      ]);
      const closing = closeVatQuarter(C.ctx, { year: 2025, quarter: 1 });
      await new Promise((r) => setTimeout(r, 300));
      await client.query('commit');
      expect(await closing).toMatchObject({ payableCents: 4200 });
    } finally {
      await client.end();
    }
  });
});

describe('the 0006 closing rules in the database (raw SQL as the app role, finding 18)', () => {
  let R: Tenant;
  let r: Record<string, string>;
  beforeAll(async () => {
    R = await createTenant('Regels BV');
    r = await accounts(R, ['0500', '1190', '1550', '8000']);
    const d = await createManualEntryDraft(R.ctx, { date: '2024-03-01', description: 'Omzet zonder btw', lines: [{ ledgerAccountId: r['1190']!, amountCents: 5000 }, { ledgerAccountId: r['8000']!, amountCents: -5000 }] });
    await postManualEntry(R.ctx, { id: d.id });
  });

  const insertReturn = (c: pg.Client, payable: number) =>
    c.query<{ id: string }>(
      `insert into vat_returns (administration_id, period_start, period_end, rubrics, payable_cents, created_via) values ($1, '2024-01-01', '2024-03-31', '{}'::jsonb, $2, 'ui') returning id`,
      [R.administrationId, payable],
    );

  it('a VAT return without its VAT lock fails at commit', async () => {
    const err = await inAppTransaction(appCtx(R), async (c) => {
      await insertReturn(c, 0);
    });
    expect(err?.message).toMatch(/needs the VAT lock of its period/);
  });

  it('a VAT return whose closing entry does not put the payable amount on Btw-afdracht fails', async () => {
    const err = await inAppTransaction(appCtx(R), async (c) => {
      const ret = await insertReturn(c, 100);
      await c.query(`insert into period_locks (administration_id, kind, start_date, end_date, vat_return_id) values ($1, 'vat', '2024-01-01', '2024-03-31', $2)`, [R.administrationId, ret.rows[0]!.id]);
    });
    expect(err?.message).toMatch(/does not put its payable amount on the VAT settlement account/);
  });

  it('a year closing without a full lock fails', async () => {
    const err = await inAppTransaction(appCtx(R), async (c) => {
      await c.query(`insert into fiscal_year_closings (administration_id, year, created_via) values ($1, 2024, 'ui')`, [R.administrationId]);
    });
    expect(err?.message).toMatch(/needs a full lock of the year/);
  });

  it('a year closing that leaves the result on the revenue account fails', async () => {
    const err = await inAppTransaction(appCtx(R), async (c) => {
      await c.query(`insert into fiscal_year_closings (administration_id, year, created_via) values ($1, 2024, 'ui')`, [R.administrationId]);
      await c.query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2024-01-01', '2024-12-31')`, [R.administrationId]);
    });
    expect(err?.message).toMatch(/result and private accounts are not 0 on 31-12/);
  });
});

describe('dates before 2000 (B74)', () => {
  const manual = async (t: Tenant, a: Record<string, string>, date: string) => {
    const d = await createManualEntryDraft(t.ctx, { date, description: 'Jaartal', lines: [{ ledgerAccountId: a['1190']!, amountCents: 100 }, { ledgerAccountId: a['0500']!, amountCents: -100 }] });
    return postManualEntry(t.ctx, { id: d.id });
  };

  it('a mistyped year is refused, so the quarter can still be closed', async () => {
    const t = await createTenant('Jaartal BV');
    const a = await accounts(t, ['1190', '0500']);
    await completeSeller(t.ctx);
    const c = await dutchCustomer(t.ctx);
    await finalInvoice(t.ctx, c.id, { invoiceDate: '2026-02-10' });
    for (const date of ['0026-03-01', '1026-03-01', '1999-12-31']) await expect(manual(t, a, date)).rejects.toThrow('Controleer het jaartal');
    await expect(finalInvoice(t.ctx, c.id, { invoiceDate: '1926-02-10' })).rejects.toSatisfy((e) => code(e) === 'validation');
    expect((await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 })).closed).toBe(true);
  });

  it('a date more than a year ahead is refused, and an entry that already has one can be reversed (B121)', async () => {
    const t = await createTenant('Verre toekomst BV');
    const a = await accounts(t, ['1190', '0500']);
    await expect(manual(t, a, '2062-03-01')).rejects.toThrow('01-03-2062 ligt meer dan een jaar in de toekomst');
    await completeSeller(t.ctx);
    const c = await dutchCustomer(t.ctx);
    await expect(finalInvoice(t.ctx, c.id, { invoiceDate: '2062-02-10' })).rejects.toThrow('meer dan een jaar in de toekomst');
    // Booked by an earlier version, which had no limit.
    const old = await asOwner<{ id: string }>(
      `with e as (insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 900, '2062-03-01', '2062-03-01', 'x', 'manual', 'system') returning id),
            l as (insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) select $1, e.id, x.n, x.a, x.c from e, (values (1, $2::uuid, 100), (2, $3::uuid, -100)) x(n, a, c))
       select id from e`,
      [t.administrationId, a['1190'], a['0500']],
    );
    await expect(reverseJournalEntry(t.ctx, { entryId: old.rows[0]!.id, date: '2062-03-02' })).rejects.toThrow('meer dan een jaar in de toekomst');
    expect((await reverseJournalEntry(t.ctx, { entryId: old.rows[0]!.id, date: '2062-03-01' })).id).toBeTruthy();
  });

  it('a reversal more than a year ahead is refused when its original is not, and leaves the entry as it was', async () => {
    const t = await createTenant('Tegenboeking BV');
    const m = await manual(t, await accounts(t, ['1190', '0500']), '2026-03-01');
    await expect(reverseManualEntry(t.ctx, { id: m.id, date: '2062-12-26' })).rejects.toThrow('26-12-2062 ligt meer dan een jaar in de toekomst');
    expect((await reverseManualEntry(t.ctx, { id: m.id, date: '2026-12-26' })).reversedOn).toBe('2026-12-26');
  });

  it('a mistyped delivery date of an EU service is refused too', async () => {
    const t = await createTenant('Leverdatum BV');
    await completeSeller(t.ctx);
    const c = await dutchCustomer(t.ctx, { countryCode: 'DE', vatId: 'DE123456789' });
    await expect(finalInvoice(t.ctx, c.id, { code: 'VEUD', invoiceDate: '2026-02-10', deliveryDate: '1926-02-10' })).rejects.toThrow('10-02-1926');
  });

  it('the first day of 2000 is accepted', async () => {
    const t = await createTenant('Eerste dag BV');
    expect((await manual(t, await accounts(t, ['1190', '0500']), '2000-01-01')).status).toBe('posted');
  });
});

describe('entries before a closed fiscal year (B75)', () => {
  let t: Tenant;
  let a: Record<string, string>;
  const cost = async (date: string) => {
    const d = await createManualEntryDraft(t.ctx, { date, description: 'Late bon', lines: [{ ledgerAccountId: a['4800']!, amountCents: 50000 }, { ledgerAccountId: a['0500']!, amountCents: -50000 }] });
    return postManualEntry(t.ctx, { id: d.id });
  };

  beforeAll(async () => {
    t = await createTenant('Late bon BV');
    a = await accounts(t, ['4800', '0500']);
    await completeSeller(t.ctx);
    const c = await dutchCustomer(t.ctx);
    await finalInvoice(t.ctx, c.id, { invoiceDate: '2024-02-10', amountCents: 100000 });
    await finalInvoice(t.ctx, c.id, { invoiceDate: '2025-02-10', amountCents: 200000 });
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(t.ctx, { year: 2024, quarter });
    await closeFiscalYear(t.ctx, { year: 2024 });
  });

  it('is refused, and the closed year keeps its balance sheet', async () => {
    const before = await getBalanceSheet(t.ctx, { date: '2024-12-31' });
    await expect(cost('2023-12-20')).rejects.toThrow('voor een afgesloten boekjaar');
    await expect(cost('2024-12-20')).rejects.toThrow('is afgesloten');
    expect(await getBalanceSheet(t.ctx, { date: '2024-12-31' })).toEqual(before);
  });

  it('the database refuses it for raw SQL too', async () => {
    const err = await inAppTransaction(appCtx(t), async (c) => {
      await rawEntry(c, t, '2023-12-20', [[a['4800']!, 50000], [a['0500']!, -50000]]);
    });
    expect(err?.message).toMatch(/lies before a closed fiscal year/);
  });

  it('a later year closes with its own result only', async () => {
    await cost('2025-03-01');
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(t.ctx, { year: 2025, quarter });
    expect((await closeFiscalYear(t.ctx, { year: 2025 })).resultCents).toBe(150000);
  });
});

// B71: the payment of a document was booked as costs, and that period is closed. A draft would block the
// next closing (B32), so the document is booked and a manual entry takes out what the bank already counted.
// Each case follows the advice up to closing the next quarter or the year.
describe('a document whose payment was booked as costs in a closed period (B71)', () => {
  const message = (d: { warnings: { code: string; message: string }[] }) => d.warnings.find((w) => w.code === 'payment_booked_directly')?.message;

  /** A payment booked as costs, and its document as a draft: EUR 100 plus EUR 21 VAT, times `factor`. */
  async function setup(name: string, o: { paidOn: string; invoiceDate: string; withVat?: boolean; factor?: number }) {
    const t = await createTenant(name);
    const factor = o.factor ?? 1;
    const costs = await accountId(t.administrationId, '4220');
    const i21 = await vatCodeId(t.administrationId, 'I21');
    await importBankFile(t.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: o.paidOn, amountCents: -12100 * factor, name: 'Voorbeeld Hosting B.V.' }]) });
    const [payment] = (await listBankTransactions(t.ctx, { status: 'unprocessed' })).items;
    await bookBankTransaction(t.ctx, { id: payment!.id, booking: { type: 'direct', ledgerAccountId: costs, ...(o.withVat === false ? {} : { vatCodeId: i21 }) } });
    const upload = async () => {
      extractorAnswers(answer({ invoice_date: o.invoiceDate, due_date: null }));
      const up = await uploadPurchaseDocument(t.ctx, { filename: 'f.pdf', bytes: pdfBytes() });
      return updatePurchaseDocumentDraft(t.ctx, {
        id: up.id,
        newSupplier: { companyName: 'Voorbeeld Hosting B.V.' },
        lines: [{ description: 'Hosting', ledgerAccountId: costs, vatCodeId: i21, amountCents: 10000 * factor, vatCents: 2100 * factor }],
      });
    };
    return { t, costs, paymentId: payment!.id, upload };
  }

  /** The manual entry of the advice: the bank booking with opposite amounts, on Crediteuren instead of the bank. */
  async function takeOut(t: Tenant, paymentId: string, documentId: string, date: string) {
    const { journalEntryId } = await getBankTransaction(t.ctx, paymentId);
    const { rows } = await asOwner<{ account: string; bank: boolean; amount: number; vat: string | null }>(
      `select l.ledger_account_id as account, l.amount_cents::int as amount, l.vat_code_id as vat,
              exists (select 1 from bank_accounts b where b.ledger_account_id = l.ledger_account_id) as bank
         from journal_lines l where l.administration_id = $1 and l.entry_id = $2 order by l.line_no`,
      [t.administrationId, journalEntryId],
    );
    const creditors = await accountId(t.administrationId, '1600');
    const m = await createManualEntryDraft(t.ctx, {
      date,
      description: 'Dubbel geboekt',
      lines: rows.map((l) => (l.bank ? { ledgerAccountId: creditors, amountCents: -l.amount, purchaseDocumentId: documentId } : { ledgerAccountId: l.account, amountCents: -l.amount, vatCodeId: l.vat })),
    });
    return postManualEntry(t.ctx, { id: m.id });
  }

  /** Costs and deducted VAT over all periods, without the entries that close a quarter or year. */
  async function counted(t: Tenant) {
    const r = await asOwner<{ costs: number; vat: number }>(
      `select coalesce(sum(l.amount_cents) filter (where a.type = 'expense'), 0)::int as costs, coalesce(sum(l.amount_cents) filter (where l.vat_rubric = '5b'), 0)::int as vat
         from journal_lines l join journal_entries e on e.id = l.entry_id join ledger_accounts a on a.id = l.ledger_account_id
        where l.administration_id = $1 and e.fiscal_year_closing_id is null and e.vat_return_id is null`,
      [t.administrationId],
    );
    return r.rows[0]!;
  }

  it('a document from the next quarter: reverse the payment, book it and match, close the quarter', async () => {
    const { t, paymentId, upload } = await setup('Betaald dicht, stuk open', { paidOn: '2026-03-30', invoiceDate: '2026-04-02' });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    await expect(reverseBankBooking(t.ctx, { id: paymentId })).rejects.toThrow(/afgesloten/);
    const doc = await upload();
    // The payment is reversed as a correction on the closed quarter (B254), and the document counts in its own.
    expect(message(doc)).toMatch(/Boek die bankboeking eerst tegen, boek dan dit stuk/);
    await expect(closeVatQuarter(t.ctx, { year: 2026, quarter: 2 })).rejects.toThrow(/conceptbon/);
    await reverseBankBooking(t.ctx, { id: paymentId, vatCorrection: true });
    expect(message(await bookPurchaseDocument(t.ctx, { id: doc.id }))).toBeUndefined();
    await bookBankTransaction(t.ctx, { id: paymentId, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }] } });
    expect(await counted(t)).toEqual({ costs: 10000, vat: 2100 });
    expect((await getPurchaseDocument(t.ctx, doc.id)).openCents).toBe(0);
    expect((await getVatQuarter(t.ctx, { year: 2026, quarter: 1 })).openCorrections).toMatchObject({ netVatCents: 2100, verdict: 'may_join' });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 2, corrections: [{ year: 2026, quarter: 1, include: true }] });
  });

  it('a document from the closed quarter itself keeps its date: both are corrections that cancel out; the year can be closed', async () => {
    const { t, paymentId, upload } = await setup('Betaald en stuk dicht', { paidOn: '2025-12-20', invoiceDate: '2025-12-15' });
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 4 });
    const doc = await upload();
    expect(message(doc)).toMatch(/Boek die bankboeking eerst tegen, boek dan dit stuk/);
    await expect(bookPurchaseDocument(t.ctx, { id: doc.id, confirmDuplicate: true })).rejects.toThrow(/^De btw van Q4 2025 is al afgesloten\. Deze boeking wordt een correctie/);
    await expect(closeFiscalYear(t.ctx, { year: 2025 })).rejects.toThrow(/conceptbon/);
    // Weeks after the payment: only the date read from the document still finds it.
    expect(message(await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, invoiceDate: '2026-02-01' }))).toMatch(/Boek die bankboeking eerst tegen/);
    await expect(bookPurchaseDocument(t.ctx, { id: doc.id })).rejects.toThrow(/al rechtstreeks als kosten geboekt/);
    await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, invoiceDate: '2025-12-15' });
    await reverseBankBooking(t.ctx, { id: paymentId, vatCorrection: true });
    await bookPurchaseDocument(t.ctx, { id: doc.id, vatCorrection: true });
    await bookBankTransaction(t.ctx, { id: paymentId, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }] } });
    expect((await getVatQuarter(t.ctx, { year: 2025, quarter: 4 })).openCorrections).toMatchObject({ rubrics: [], verdict: 'nothing_to_declare' });
    expect(await counted(t)).toEqual({ costs: 10000, vat: 2100 });
    expect((await getPurchaseDocument(t.ctx, doc.id)).openCents).toBe(0);
    await closeFiscalYear(t.ctx, { year: 2025 });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
  });

  it('a document from a closed quarter, paid in an open one: reverse, book as a correction and match', async () => {
    const { t, paymentId, upload } = await setup('Stuk dicht, betaald open', { paidOn: '2026-04-10', invoiceDate: '2026-03-28' });
    await asOwner(`update administrations set bookkeeping_start_date = '2026-01-01' where id = $1`, [t.administrationId]);
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    const doc = await upload();
    expect(message(doc)).toMatch(/Boek die bankboeking eerst tegen, boek dan dit stuk/);
    await expect(bookPurchaseDocument(t.ctx, { id: doc.id, confirmDuplicate: true })).rejects.toThrow(/^De btw van Q1 2026 is al afgesloten\. Deze boeking wordt een correctie/);
    await reverseBankBooking(t.ctx, { id: paymentId });
    await bookPurchaseDocument(t.ctx, { id: doc.id, vatCorrection: true });
    await bookBankTransaction(t.ctx, { id: paymentId, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }] } });
    expect(await counted(t)).toEqual({ costs: 10000, vat: 2100 });
    expect((await getPurchaseDocument(t.ctx, doc.id)).openCents).toBe(0);
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 2, corrections: [{ year: 2026, quarter: 1, include: true }] });
  });

  it('a document from before the first closed year is closed too (B75) and gets the same advice', async () => {
    const { t, upload } = await setup('Stuk van voor de start', { paidOn: '2025-01-05', invoiceDate: '2024-12-30' });
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(t.ctx, { year: 2025, quarter });
    await closeFiscalYear(t.ctx, { year: 2025 });
    const doc = await upload();
    await expect(bookPurchaseDocument(t.ctx, { id: doc.id, confirmDuplicate: true })).rejects.toThrow(/afgesloten/);
    expect(message(doc)).toMatch(/Geef dit stuk een datum in een open kwartaal en boek het toch/);
    // The later date keeps the question, because the date read from the document still counts.
    expect(message(await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, invoiceDate: '2026-04-01' }))).toMatch(/Boek dit stuk toch/);
  });

  it('both already booked in the closed quarter: the payment is reversed as a correction, and matched', async () => {
    const { t, paymentId, upload } = await setup('Beide geboekt en dicht', { paidOn: '2026-03-30', invoiceDate: '2026-03-28' });
    const doc = await upload();
    await bookPurchaseDocument(t.ctx, { id: doc.id, confirmDuplicate: true });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    expect(message(await getPurchaseDocument(t.ctx, doc.id))).toMatch(/Boek die bankboeking (eerst )?tegen/);
    await reverseBankBooking(t.ctx, { id: paymentId, vatCorrection: true });
    await bookBankTransaction(t.ctx, { id: paymentId, booking: { type: 'match', items: [{ kind: 'purchase_document', id: doc.id }] } });
    expect(await counted(t)).toEqual({ costs: 10000, vat: 2100 });
    // The first return deducted EUR 21 too much; the next one pays it back when the user takes the correction along.
    expect(await closeVatQuarter(t.ctx, { year: 2026, quarter: 2, corrections: [{ year: 2026, quarter: 1, include: true }] })).toMatchObject({ payableCents: 2100 });
  });

  it('a payment booked without VAT: reversed while the year is open, taken out in full after that', async () => {
    const open = await setup('Zonder btw, jaar open', { paidOn: '2025-12-20', invoiceDate: '2026-01-02', withVat: false });
    await closeVatQuarter(open.t.ctx, { year: 2025, quarter: 4 });
    const first = await open.upload();
    expect(message(first)).toBeUndefined();
    const next = await updatePurchaseDocumentDraft(open.t.ctx, { id: first.id, invoiceDate: '2025-12-24' });
    // With VAT it can be booked in the closed quarter too, as a correction.
    expect(message(next)).toMatch(/Boek die bankboeking eerst tegen, boek dan dit stuk/);
    const igeen = await vatCodeId(open.t.administrationId, 'IGEEN');
    const noVat = await updatePurchaseDocumentDraft(open.t.ctx, { id: first.id, lines: [{ description: 'Hosting', ledgerAccountId: open.costs, vatCodeId: igeen, amountCents: 12100 }] });
    expect(message(noVat)).toMatch(/Boek die bankboeking eerst tegen, boek dan dit stuk/);
    await reverseBankBooking(open.t.ctx, { id: open.paymentId });
    await bookPurchaseDocument(open.t.ctx, { id: first.id });

    const closed = await setup('Zonder btw, jaar dicht', { paidOn: '2025-12-30', invoiceDate: '2026-01-02', withVat: false });
    await closeVatQuarter(closed.t.ctx, { year: 2025, quarter: 4 });
    await closeFiscalYear(closed.t.ctx, { year: 2025 });
    const doc = await closed.upload();
    expect(message(doc)).toMatch(/Boek dit stuk toch/);
    await bookPurchaseDocument(closed.t.ctx, { id: doc.id, confirmDuplicate: true });
    await takeOut(closed.t, closed.paymentId, doc.id, '2026-01-02');
    expect(await counted(closed.t)).toEqual({ costs: 10000, vat: 2100 });
    await closeVatQuarter(closed.t.ctx, { year: 2026, quarter: 1 });
  });

  it('above EUR 1.000 VAT in a closed year the suppletion message shows, and the advice says why it does not apply', async () => {
    const { t, paymentId, upload } = await setup('Groot bedrag dicht', { paidOn: '2025-12-30', invoiceDate: '2026-01-02', factor: 60 });
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 4 });
    await closeFiscalYear(t.ctx, { year: 2025 });
    const doc = await upload();
    expect(message(doc)).toMatch(/suppletie die je dan krijgt, geldt hier niet/);
    await bookPurchaseDocument(t.ctx, { id: doc.id, confirmDuplicate: true });
    expect((await takeOut(t, paymentId, doc.id, '2026-01-02')).warnings.map((w) => w.code)).toEqual(['suppletion']);
    expect((await getVatQuarter(t.ctx, { year: 2026, quarter: 1 })).payableCents).toBe(0);
    expect(await counted(t)).toEqual({ costs: 600000, vat: 126000 });
  });
});
