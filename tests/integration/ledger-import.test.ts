import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { bookBankTransaction, getBankTransaction, importBankFile, listBankAccounts, listBankTransactions } from '../../src/services/bank';
import { closeFiscalYear, listFiscalYearClosings } from '../../src/services/closing';
import { vatOnBase } from '../../src/core/vat';
import { ServiceError } from '../../src/services/context';
import { postJournalEntry } from '../../src/services/journal';
import { confirmLedgerImport, listLedgerImports, previewLedgerImport, uploadLedgerFile } from '../../src/services/ledger-import';
import { getAdministration } from '../../src/services/administration';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { getBalanceSheet, getProfitAndLoss, getTrialBalance, getVatReport, todayInNetherlands } from '../../src/services/reports';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { VERWACHT, XAF_32, XAF_40, importAuditfile, suggestedMapping } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';

// PLAN.md fase 6: after importing the anonymised Moneybird auditfile into a fresh administration, the
// kolommenbalans, balance sheet, profit and loss and VAT overview equal the Moneybird reports
// that belong to it (tests/fixtures/xaf/verwacht.json, made by scripts/anonymize-xaf.ts; invented figures).
// Checked twice: from journal_lines directly, and through the report services the app shows (B56, B57).

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

interface Line {
  accountId: string;
  code: string;
  type: string;
  role: string | null;
  source: string;
  date: string;
  amount: number;
  rubric: string | null;
  component: string | null;
  vatCode: string | null;
  salesInvoiceId: string | null;
  purchaseDocumentId: string | null;
}

async function journal(administrationId: string): Promise<Line[]> {
  const r = await asOwner<Record<string, string | null> & { ledger_account_id: string }>(
    `select l.ledger_account_id, a.code, a.type, a.system_role, e.source_type, e.date::text as date, l.amount_cents::text as amount,
            l.vat_rubric, l.vat_component, c.code as vat_code, l.sales_invoice_id, l.purchase_document_id
       from journal_lines l
       join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
       join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
       left join vat_codes c on c.administration_id = l.administration_id and c.id = l.vat_code_id
      where l.administration_id = $1`,
    [administrationId],
  );
  return r.rows.map((x) => ({
    accountId: x.ledger_account_id!,
    code: x.code!,
    type: x.type!,
    role: x.system_role ?? null,
    source: x.source_type!,
    date: x.date!,
    amount: Number(x.amount),
    rubric: x.vat_rubric ?? null,
    component: x.vat_component ?? null,
    vatCode: x.vat_code ?? null,
    salesInvoiceId: x.sales_invoice_id ?? null,
    purchaseDocumentId: x.purchase_document_id ?? null,
  }));
}

/** XAF account id to ledger account id, as stored on the import. */
async function storedMapping(administrationId: string): Promise<Record<string, string>> {
  const r = await asOwner<{ account_mapping: Record<string, string> }>('select account_mapping from ledger_imports where administration_id = $1', [administrationId]);
  return r.rows[0]!.account_mapping;
}

/** Adds up expected values of XAF accounts per target ledger account. */
function perTarget<T extends { code: string }>(rows: readonly T[], mapping: Record<string, string>, value: (r: T) => number): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const v = value(r);
    const target = mapping[r.code];
    if (!target) {
      expect(v, `unmapped account ${r.code} has a value`).toBe(0);
      continue;
    }
    out.set(target, (out.get(target) ?? 0) + v);
  }
  return out;
}

const nonZero = (m: Map<string, number>) => Object.fromEntries([...m].filter(([, v]) => v !== 0));

function group(lines: readonly Line[], key: (l: Line) => string | null): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    const k = key(l);
    if (k === null) continue;
    out.set(k, (out.get(k) ?? 0) + l.amount);
  }
  return out;
}

describe('XAF import of the anonymised Moneybird auditfile (4.0)', () => {
  let T: Tenant;
  let imported: Awaited<ReturnType<typeof importAuditfile>>;
  let lines: Line[];
  let mapping: Record<string, string>;

  beforeAll(async () => {
    T = await createTenant('XAF import');
    imported = await importAuditfile(T.ctx, XAF_40, 'moneybird-2025.xaf');
    lines = await journal(T.administrationId);
    mapping = await storedMapping(T.administrationId);
  });

  it('the preview shows the file, a complete suggested mapping and the open items', () => {
    const p = imported.preview;
    expect(p).toMatchObject({ format: 'xaf_4_0', fiscalYear: 2025, periodStart: '2025-01-01', periodEnd: '2025-12-31', blockers: [], warnings: [] });
    expect(p.counts).toEqual({ accounts: 50, usedAccounts: 27, vatCodes: 4, relations: 13, openingLines: 34, journals: 5, transactions: 120, lines: 285 });
    expect(p.totals.transactionsDebitCents).toBe(VERWACHT.kolommenbalans.totaalDebetCents);
    expect(p.accounts.filter((a) => a.used).every((a) => a.suggestion !== null)).toBe(true);
    expect(p.vatCodes.filter((v) => v.used).map((v) => v.suggestedVatCode).sort()).toEqual(['I21', 'IBEUD', 'IEUD', 'V21']);
    expect(p.openItems.map((i) => [i.side, i.openCents])).toEqual([
      ['creditors', -8467],
      ['creditors', -1819],
      ['creditors', -154045],
      ['creditors', -7961],
    ]);
  });

  it('books the opening balance and one entry per transaction, with contacts and open items', async () => {
    expect(imported.result).toMatchObject({
      fiscalYear: 2025,
      format: 'xaf_4_0',
      entryCount: 120,
      accountsCreated: 2,
      contactsCreated: 13,
      contactsMatched: 0,
      salesInvoicesImported: 0,
      purchaseDocumentsImported: 4,
      bankAccountsCreated: 3,
      bookkeepingStartDate: '2026-01-01',
      warnings: [],
    });
    expect(imported.result.openingEntryId).not.toBeNull();
    const entries = await asOwner<{ source_type: string; n: number }>('select source_type, count(*)::int as n from journal_entries where administration_id = $1 group by 1 order by 1', [T.administrationId]);
    expect(entries.rows).toEqual([
      { source_type: 'ledger_import', n: 120 },
      { source_type: 'opening_balance', n: 1 },
    ]);
    const withImport = await asOwner<{ n: number }>('select count(*)::int as n from journal_entries where administration_id = $1 and ledger_import_id = $2', [T.administrationId, imported.result.ledgerImportId]);
    expect(withImport.rows[0]!.n).toBe(121);
    expect((await getAdministration(T.ctx)).bookkeepingStartDate).toBe('2026-01-01');
    expect((await listLedgerImports(T.ctx)).items).toMatchObject([{ id: imported.result.ledgerImportId, fiscalYear: 2025, format: 'xaf_4_0', entryCount: 120 }]);
    const people = await asOwner<{ n: number }>("select count(*)::int as n from contacts where administration_id = $1 and external_ref like 'xaf:%'", [T.administrationId]);
    expect(people.rows[0]!.n).toBe(14); // 13 relations plus the placeholder for the opening balance
  });

  it('kolommenbalans: opening balance, debit, credit and balance per account equal Moneybird', () => {
    const rows = VERWACHT.kolommenbalans.rekeningen;
    const opening = group(lines, (l) => (l.source === 'opening_balance' ? l.accountId : null));
    const debit = group(lines.filter((l) => l.amount > 0), (l) => (l.source === 'ledger_import' ? l.accountId : null));
    const credit = group(lines.filter((l) => l.amount < 0), (l) => (l.source === 'ledger_import' ? l.accountId : null));
    const balance = group(lines, (l) => l.accountId);
    expect(nonZero(opening)).toEqual(nonZero(perTarget(rows, mapping, (r) => r.beginbalansCents)));
    expect(nonZero(debit)).toEqual(nonZero(perTarget(rows, mapping, (r) => r.debetCents)));
    expect(nonZero(new Map([...credit].map(([k, v]) => [k, -v])))).toEqual(nonZero(perTarget(rows, mapping, (r) => r.creditCents)));
    expect(nonZero(balance)).toEqual(nonZero(perTarget(rows, mapping, (r) => r.saldoCents)));
    expect(sum([...debit.values()])).toBe(VERWACHT.kolommenbalans.totaalDebetCents);
    expect(-sum([...credit.values()])).toBe(VERWACHT.kolommenbalans.totaalCreditCents);
  });

  it('balance sheet per 31-12-2025 equals Moneybird, including the result of open years', () => {
    const bal = VERWACHT.balans;
    const sheet = lines.filter((l) => ['asset', 'liability', 'equity'].includes(l.type));
    const result2025 = -sum(lines.filter((l) => ['revenue', 'expense'].includes(l.type)).map((l) => l.amount));
    // Earlier years are the opening balance of 9999 (Resultaat openstaande boekjaren) in the auditfile.
    const earlier = bal.resultaatOpenstaandeBoekjaren.perJaar.eerder;
    const expected = perTarget(bal.bladeren, mapping, (r) => r.saldoCents);
    expected.set(mapping['9999']!, (expected.get(mapping['9999']!) ?? 0) - earlier);
    expect(nonZero(group(sheet, (l) => l.accountId))).toEqual(nonZero(expected));
    expect(result2025).toBe(bal.resultaatOpenstaandeBoekjaren.perJaar['2025']);
    expect(earlier + result2025).toBe(bal.resultaatOpenstaandeBoekjaren.getoondCents);
    // In balance: assets equal liabilities, equity and the result.
    expect(sum(sheet.map((l) => l.amount)) - result2025).toBe(0);
  });

  it('profit and loss per account and per month equals Moneybird', () => {
    const wv = VERWACHT.winstEnVerlies;
    const pl = lines.filter((l) => ['revenue', 'expense'].includes(l.type));
    expect(nonZero(group(pl, (l) => l.accountId))).toEqual(nonZero(perTarget(wv.rekeningen, mapping, (r) => r.jaarSaldoCents)));
    for (let month = 1; month <= 12; month++) {
      const inMonth = pl.filter((l) => Number(l.date.slice(5, 7)) === month);
      const expected = perTarget(wv.rekeningen, mapping, (r) => (r.soort === 'omzet' ? -1 : 1) * r.perMaandGetoondCents[month - 1]!);
      expect(nonZero(group(inMonth, (l) => l.accountId)), `month ${month}`).toEqual(nonZero(expected));
      expect(-sum(inMonth.map((l) => l.amount)), `result of month ${month}`).toBe(wv.nettoresultaatPerMaandCents[month - 1]);
    }
    expect(-sum(pl.map((l) => l.amount))).toBe(wv.nettoresultaatCents);
  });

  it('VAT overview equals Moneybird', () => {
    const row = (rubrics: string) => VERWACHT.btwOverzicht.find((r) => r.rubrieken.join('+') === rubrics)!;
    const rubric = (r: string, c: string) => sum(lines.filter((l) => l.rubric === r && l.component === c).map((l) => l.amount));
    expect(-rubric('1a', 'base')).toBe(row('1a').grondslagCents);
    expect(-rubric('1a', 'vat')).toBe(row('1a').btwCents);
    expect(rubric('4b', 'base')).toBe(row('4b+5b').grondslagCents);
    expect(rubric('4a', 'base')).toBe(row('4a+5b').grondslagCents);
    const i21 = lines.filter((l) => l.vatCode === 'I21');
    expect(sum(i21.filter((l) => l.component === null).map((l) => l.amount))).toBe(row('5b').grondslagCents);
    expect(sum(i21.filter((l) => l.component === 'vat').map((l) => l.amount))).toBe(row('5b').btwCents);
    // Reverse charge: Moneybird shows no VAT on the invoice; 5b and the VAT due equal the movements
    // on Te vorderen btw (debit) and Te betalen btw (credit) in the kolommenbalans.
    const kb = (c: string) => VERWACHT.kolommenbalans.rekeningen.find((r) => r.code === c)!;
    expect(rubric('5b', 'vat')).toBe(kb('16221.04').debetCents);
    expect(-(rubric('1a', 'vat') + rubric('4a', 'vat') + rubric('4b', 'vat'))).toBe(kb('16221.03').creditCents);
  });

  it('the kolommenbalans report (getTrialBalance) equals Moneybird per account and in total', async () => {
    const tb = await getTrialBalance(T.ctx, { year: 2025 });
    const rows = VERWACHT.kolommenbalans.rekeningen;
    const pick = (f: (i: (typeof tb.items)[number]) => number) => nonZero(new Map(tb.items.map((i) => [i.accountId, f(i)])));
    expect(pick((i) => i.openingBalanceCents)).toEqual(nonZero(perTarget(rows, mapping, (r) => r.beginbalansCents)));
    expect(pick((i) => i.debitCents)).toEqual(nonZero(perTarget(rows, mapping, (r) => r.debetCents)));
    expect(pick((i) => i.creditCents)).toEqual(nonZero(perTarget(rows, mapping, (r) => r.creditCents)));
    expect(pick((i) => i.closingBalanceCents)).toEqual(nonZero(perTarget(rows, mapping, (r) => r.saldoCents)));
    expect(sum(tb.items.map((i) => i.debitCents))).toBe(VERWACHT.kolommenbalans.totaalDebetCents);
    expect(sum(tb.items.map((i) => i.creditCents))).toBe(VERWACHT.kolommenbalans.totaalCreditCents);
  });

  it('the balance sheet report equals Moneybird per account; totals follow from our account types (B57)', async () => {
    const bs = await getBalanceSheet(T.ctx, { date: '2025-12-31' });
    expect(bs.balanced).toBe(true);
    const bal = VERWACHT.balans;
    const accounts = await asOwner<{ id: string; code: string; type: string }>('select id, code, type from ledger_accounts where administration_id = $1', [T.administrationId]);
    const byId = new Map(accounts.rows.map((a) => [a.id, a]));
    const earlier = bal.resultaatOpenstaandeBoekjaren.perJaar.eerder;
    const expected = perTarget(bal.bladeren, mapping, (r) => r.saldoCents);
    expected.set(mapping['9999']!, (expected.get(mapping['9999']!) ?? 0) - earlier);
    const expectedByCode = nonZero(new Map([...expected].map(([id, v]) => [byId.get(id)!.code, v])));
    const sheetCodes = new Set(accounts.rows.filter((a) => ['asset', 'liability', 'equity'].includes(a.type)).map((a) => a.code));
    expect(nonZero(new Map(Object.entries(bs.balances).filter(([c]) => sheetCodes.has(c))))).toEqual(expectedByCode);
    // Our sides follow the account type; Moneybird shows a negative group on the other side (B57).
    const ofType = (type: string) => sum([...expected].filter(([id]) => byId.get(id)!.type === type).map(([, v]) => v));
    expect(bs.assetsCents).toBe(ofType('asset'));
    expect(bs.liabilitiesCents).toBe(-ofType('liability'));
    expect(bs.equityCents).toBe(-ofType('equity'));
    expect(bs.currentYearResultCents).toBe(bal.resultaatOpenstaandeBoekjaren.perJaar['2025']);
    expect(bs.assetsCents).toBe(bs.liabilitiesCents + bs.equityCents + bs.resultCents);
  });

  it('the profit and loss report equals Moneybird per account and in total', async () => {
    const wv = VERWACHT.winstEnVerlies;
    const pl = await getProfitAndLoss(T.ctx, { year: 2025 });
    const actual = new Map([...pl.revenue.map((r) => [r.accountId, -r.amountCents] as const), ...pl.expenses.map((r) => [r.accountId, r.amountCents] as const)]);
    expect(nonZero(actual)).toEqual(nonZero(perTarget(wv.rekeningen, mapping, (r) => r.jaarSaldoCents)));
    expect(pl.revenueTotalCents).toBe(VERWACHT.winstEnVerlies.totaalOmzetCents);
    expect(pl.expenseTotalCents).toBe(VERWACHT.winstEnVerlies.totaalKostenCents);
    expect(pl.resultCents).toBe(wv.nettoresultaatCents);
  });

  it('the VAT report equals Moneybird; the reverse-charge VAT per rubric follows from its base', async () => {
    const v = await getVatReport(T.ctx, { year: 2025 });
    const row = (rubrics: string) => VERWACHT.btwOverzicht.find((r) => r.rubrieken.join('+') === rubrics)!;
    const kb = (c: string) => VERWACHT.kolommenbalans.rekeningen.find((r) => r.code === c)!;
    expect(v.rubrics['1a']).toEqual({ baseCents: row('1a').grondslagCents, vatCents: row('1a').btwCents });
    expect(v.rubrics['4a'].baseCents).toBe(row('4a+5b').grondslagCents);
    expect(v.rubrics['4b'].baseCents).toBe(row('4b+5b').grondslagCents);
    // Moneybird shows no reverse-charge VAT; per rubric it is 21% of the Moneybird base, within one
    // cent per base line (so 4a and 4b cannot have been swapped), and 5b and 5a follow from the VAT accounts.
    for (const r of ['4a', '4b'] as const) {
      const baseLines = lines.filter((l) => l.rubric === r && l.component === 'base').length;
      expect(Math.abs(v.rubrics[r].vatCents - vatOnBase(v.rubrics[r].baseCents, 2100)), r).toBeLessThanOrEqual(baseLines);
    }
    expect(v.input5bCents).toBe(kb('16221.04').debetCents);
    expect(v.due5aCents).toBe(kb('16221.03').creditCents);
  });

  it('open creditors per document equal the Moneybird aging report', async () => {
    const r = await asOwner<{ date: string; number: string | null; open: string }>(
      `select d.invoice_date::text as date, d.invoice_number as number,
              (select coalesce(sum(l.amount_cents), 0) from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
                where l.administration_id = d.administration_id and l.purchase_document_id = d.id and a.system_role = 'creditors')::text as open
         from purchase_documents d where d.administration_id = $1 and d.is_imported order by d.invoice_date, 3`,
      [T.administrationId],
    );
    const aging = VERWACHT.openstaandeCrediteuren;
    const fromOpening = r.rows.filter((d) => d.number?.startsWith('Beginbalans'));
    const inYear = r.rows.filter((d) => !d.number?.startsWith('Beginbalans'));
    expect(inYear.map((d) => ({ datum: d.date, openCents: -Number(d.open) })).sort((a, b) => (a.datum < b.datum ? -1 : 1))).toEqual(aging.documentenInBoekjaar);
    expect(sum(fromOpening.map((d) => -Number(d.open)))).toBe(aging.vanVoorBoekjaarCents);
    expect(-sum(r.rows.map((d) => Number(d.open)))).toBe(aging.totaalCents);
  });

  it('each IBAN in the file is a bank account on the ledger account its XAF account was mapped to', async () => {
    const banks = (await listBankAccounts(T.ctx)).items;
    expect(banks.map((b) => b.iban).sort()).toEqual(['NL15TEST0000000003', 'NL42TEST0000000002', 'NL69TEST0000000001']);
    const targets = new Set(Object.values(mapping));
    for (const b of banks) {
      expect(targets.has(b.ledgerAccountId)).toBe(true);
      expect(b.importStartDate).toBe('2026-01-01');
    }
    expect(new Set(banks.map((b) => b.ledgerAccountId)).size).toBe(3);
  });

  it('open creditors at year end are imported purchase documents that add up to Crediteuren', async () => {
    const docs = await asOwner<{ id: string; total: string; is_imported: boolean; status: string }>(
      "select id, total_cents::text as total, is_imported, status from purchase_documents where administration_id = $1 order by invoice_date",
      [T.administrationId],
    );
    expect(docs.rows.map((d) => [d.is_imported, d.status])).toEqual(Array(4).fill([true, 'booked']));
    const open = group(lines.filter((l) => l.role === 'creditors'), (l) => l.purchaseDocumentId);
    expect(sum([...open.values()])).toBe(VERWACHT.kolommenbalans.rekeningen.find((r) => r.code === '16011')!.saldoCents);
    expect([...open.values()].sort((a, b) => a - b)).toEqual([-154045, -8467, -7961, -1819]);
    // Lines on creditors without a document add up to nothing: every open amount is in a document.
    expect(sum(lines.filter((l) => l.role === 'creditors' && !l.purchaseDocumentId).map((l) => l.amount))).toBe(0);
  });

  it('imported history is read-only: no new entry in 2025, while 2026 is open', async () => {
    const bank = await accountId(T.administrationId, '1190');
    const equity = await accountId(T.administrationId, '0500');
    const in2025 = await postJournalEntry(T.ctx, { date: '2025-06-30', description: 'Correctie', lines: [{ ledgerAccountId: bank, amountCents: 100 }, { ledgerAccountId: equity, amountCents: -100 }] }).catch((e: unknown) => e);
    expect(code(in2025)).toBe('validation');
    expect((in2025 as ServiceError).message).toMatch(/periode/);
    await postJournalEntry(T.ctx, { date: '2026-01-02', description: 'Na de import', lines: [{ ledgerAccountId: bank, amountCents: 100 }, { ledgerAccountId: equity, amountCents: -100 }] });
    // Directly as the app role: an entry in the period, an extra entry of the import, an imported document later.
    const ctx = { userId: T.userId, administrationId: T.administrationId };
    const rawEntry = (date: string, source: string, importId: string | null) =>
      inAppTransaction(ctx, async (c) => {
        const e = await c.query<{ id: string }>(
          `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, ledger_import_id, created_via) values ($1, 9000 + floor(random() * 1000)::int, $2, $2, 'x', $3, $4, 'ui') returning id`,
          [T.administrationId, date, source, importId],
        );
        await c.query('insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 1, $3, 1), ($1, $2, 2, $4, -1)', [T.administrationId, e.rows[0]!.id, bank, equity]);
      });
    expect((await rawEntry('2025-03-01', 'manual', null))?.message).toMatch(/imported ledger history/);
    // Only a real year close (with its fiscal_year_closings row) is exempt, not any entry called year_close.
    expect((await rawEntry('2025-03-01', 'year_close', null))?.message).toMatch(/imported ledger history/);
    expect((await rawEntry('2025-03-01', 'ledger_import', imported.result.ledgerImportId))?.message).toMatch(/only created by that import/);
    expect(await rawEntry('2026-03-01', 'manual', null)).toBeUndefined();
    const rawDoc = await inAppTransaction(ctx, async (c) => {
      const contact = await c.query<{ id: string }>('select id from contacts where administration_id = $1 limit 1', [T.administrationId]);
      await c.query(
        `insert into purchase_documents (administration_id, status, contact_id, invoice_date, subtotal_cents, vat_cents, total_cents, booked_at, is_imported, ledger_import_id)
         values ($1, 'booked', $2, '2025-12-01', 100, 0, 100, now(), true, $3)`,
        [T.administrationId, contact.rows[0]!.id, imported.result.ledgerImportId],
      );
    });
    expect(rawDoc?.message).toMatch(/only created by their ledger import/);
    const rawUpdate = await inAppTransaction(ctx, (c) => c.query('update ledger_imports set entry_count = 1 where administration_id = $1', [T.administrationId]).then(() => undefined));
    expect(rawUpdate?.message).toMatch(/permission denied/);
    // One import per administration in the database: an earlier year cannot be added below the imported one.
    const second = await inAppTransaction(ctx, async (c) => {
      await c.query(
        `insert into ledger_imports (administration_id, document_id, format, fiscal_year, period_start, period_end, account_mapping, vat_code_mapping, entry_count, created_via)
         values ($1, $2, 'xaf_4_0', 2024, '2024-01-01', '2024-12-31', '{}', '{}', 0, 'ui')`,
        [T.administrationId, imported.preview.documentId],
      );
    });
    expect(second?.message).toMatch(/already has a ledger import/);
  });

  it('the same fiscal year twice is refused, also as XAF 3.2', async () => {
    const again = await confirmLedgerImport(T.ctx, { documentId: imported.preview.documentId, ...imported.mapping }).catch((e: unknown) => e);
    expect(code(again)).toBe('conflict');
    expect((again as ServiceError).message).toMatch(/Boekjaar 2025 is al geïmporteerd/);
    const other = await uploadLedgerFile(T.ctx, { filename: 'auditfile-3.2.xaf', bytes: XAF_32 });
    expect(other.blockers.join(' ')).toMatch(/Boekjaar 2025 is al geïmporteerd/);
    const refused = await confirmLedgerImport(T.ctx, { documentId: other.documentId, ...suggestedMapping(other) }).catch((e: unknown) => e);
    expect(code(refused)).toBe('conflict');
    const entries = await asOwner<{ n: number }>("select count(*)::int as n from journal_entries where administration_id = $1 and source_type in ('opening_balance', 'ledger_import')", [T.administrationId]);
    expect(entries.rows[0]!.n).toBe(121);
  });

  it('an imported open purchase invoice is paid by a later bank transaction', async () => {
    const [camera] = (await asOwner<{ id: string }>('select id from purchase_documents where administration_id = $1 and is_imported and total_cents = 154045', [T.administrationId])).rows;
    const ing = (await listBankAccounts(T.ctx)).items.find((a) => a.iban === 'NL69TEST0000000001')!;
    const csv = ingCsv(ing.iban, [{ date: '2026-01-12', amountCents: -154045, name: 'Relatie 11', iban: 'NL02XBNK0000000011', description: 'Camera' }]);
    const imp = await importBankFile(T.ctx, { filename: 'ing-2026.csv', bytes: csv });
    expect(imp.insertedCount).toBe(1);
    // The bank file of an imported IBAN lands on the bank account the import made, on its imported balance (B54).
    expect(imp.bankAccountId).toBe(ing.id);
    const t = (await listBankTransactions(T.ctx, { status: 'all', limit: 10 })).items[0]!;
    const view = await getBankTransaction(T.ctx, t.id);
    expect(view.suggestions.flatMap((s) => s.items.map((i) => i.id))).toContain(camera!.id);
    await bookBankTransaction(T.ctx, { id: t.id, booking: { type: 'match', items: [{ kind: 'purchase_document', id: camera!.id }] } });
    const open = await asOwner<{ open: string }>(
      `select coalesce(sum(l.amount_cents), 0)::text as open from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
        where l.administration_id = $1 and l.purchase_document_id = $2 and a.system_role = 'creditors'`,
      [T.administrationId, camera!.id],
    );
    expect(Number(open.rows[0]!.open)).toBe(0);
  });
});

describe('result of an earlier year and a year that was already closed (B79)', () => {
  const sale = { date: '2025-03-01', lines: [['1300', 50000, 'A'], ['8000', -50000]] as [string, number, string?][] };

  it('result in the opening balance is result of earlier years, not of the imported year', async () => {
    const T = await createTenant('XAF oude winst');
    const { result } = await importAuditfile(T.ctx, miniXaf({ opening: [['1300', 80000], ['8000', -100000], ['4000', 20000]], txs: [sale] }));
    expect(result.warnings.join(' ')).not.toMatch(/al afgesloten|verkeerde winst/);
    expect((await getProfitAndLoss(T.ctx, { year: 2025 })).resultCents).toBe(50000);
    expect(await getBalanceSheet(T.ctx, { date: '2025-12-31' })).toMatchObject({ currentYearResultCents: 50000, priorYearsResultCents: 80000, balanced: true });

    // Closing the imported year in Daelder brings both to equity, and names them apart.
    const closing = await closeFiscalYear(T.ctx, { year: 2025 });
    expect(closing).toMatchObject({ resultCents: 50000, priorYearsResultCents: 80000, privateCents: 0 });
    expect((await listFiscalYearClosings(T.ctx)).items).toEqual([closing]);
    expect((await getProfitAndLoss(T.ctx, { year: 2025 })).resultCents).toBe(50000);
    expect(await getBalanceSheet(T.ctx, { date: '2025-12-31' })).toMatchObject({ equityCents: 130000, currentYearResultCents: 0, priorYearsResultCents: 0, balanced: true });
  });

  it('warns before and after the import when the previous package already closed the year', async () => {
    const T = await createTenant('XAF al afgesloten');
    const closing = { date: '2025-12-31', lines: [['8000', 50000], ['0500', -50000]] as [string, number][] };
    const { preview, result } = await importAuditfile(T.ctx, miniXaf({ txs: [sale, closing] }));
    for (const w of [preview.warnings, result.warnings]) expect(w.join(' ')).toMatch(/boekjaar 2025 al afgesloten/);
    expect((await getProfitAndLoss(T.ctx, { year: 2025 })).resultCents).toBe(0);
  });

  it('warns that the profit may be wrong when the file itself moves result of an earlier year to equity (#33)', async () => {
    const opening: [string, number][] = [['1300', 100000], ['8000', -100000]];
    const cases = [
      { name: 'boeking', tx: { date: '2025-05-20', lines: [['8000', 100000], ['0500', -100000]] as [string, number][] }, shown: -50000 },
      { name: 'afsluiting', tx: { date: '2025-12-31', lines: [['8000', 150000], ['0500', -150000]] as [string, number][] }, shown: -100000 },
    ];
    for (const { name, tx, shown } of cases) {
      const T = await createTenant(`XAF oud resultaat ${name}`);
      const { preview, result } = await importAuditfile(T.ctx, miniXaf({ opening, txs: [sale, tx] }));
      for (const w of [preview.warnings, result.warnings]) {
        expect(w.filter((x) => /winst-en-verliesrekening van 2025 kan .* een verkeerde winst tonen/.test(x))).toHaveLength(1);
        expect(w.join(' ')).not.toMatch(/EUR 0/);
      }
      // No entry is changed: the profit is the movements in the file, and the balance sheet is right.
      expect((await getProfitAndLoss(T.ctx, { year: 2025 })).resultCents).toBe(shown);
      expect(await getBalanceSheet(T.ctx, { date: '2025-12-31' })).toMatchObject({ assetsCents: 150000, balanced: true });
    }
  });
});

describe('XAF 3.2 import', () => {
  it('gives the same books as 4.0', async () => {
    const A = await createTenant('XAF 3.2');
    const B = await createTenant('XAF 4.0');
    await importAuditfile(A.ctx, XAF_32, 'auditfile-3.2.xaf');
    await importAuditfile(B.ctx, XAF_40, 'auditfile-4.0.xaf');
    const byCode = async (adm: string) => Object.fromEntries([...group(await journal(adm), (l) => `${l.code}|${l.source}|${l.rubric}|${l.component}|${l.vatCode}`)].sort());
    expect(await byCode(A.administrationId)).toEqual(await byCode(B.administrationId));
  });
});

describe('the import refuses and books nothing', () => {
  const booked = async (adm: string) => (await asOwner<{ n: number }>('select count(*)::int as n from journal_entries where administration_id = $1', [adm])).rows[0]!.n;

  it('a broken file is refused and not stored', async () => {
    const T = await createTenant('XAF kapot');
    const broken = Buffer.from(XAF_40.toString('utf8').replace(/(<transactions>\s*<linesCount>)285/, '$1286'));
    const e = await uploadLedgerFile(T.ctx, { filename: 'kapot.xaf', bytes: broken }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    expect((e as ServiceError).message).toMatch(/linesCount/);
    const docs = await asOwner<{ n: number }>("select count(*)::int as n from documents where administration_id = $1 and kind = 'ledger_file'", [T.administrationId]);
    expect(docs.rows[0]!.n).toBe(0);
  });

  it('when there are bookings in or before the year', async () => {
    const T = await createTenant('XAF met boekingen');
    await postJournalEntry(T.ctx, { date: '2025-03-01', description: 'Eerder geboekt', lines: [{ ledgerAccountId: await accountId(T.administrationId, '1190'), amountCents: 500 }, { ledgerAccountId: await accountId(T.administrationId, '0500'), amountCents: -500 }] });
    const preview = await uploadLedgerFile(T.ctx, { filename: 'a.xaf', bytes: XAF_40 });
    expect(preview.blockers.join(' ')).toMatch(/al boekingen/);
    const e = await confirmLedgerImport(T.ctx, { documentId: preview.documentId, ...suggestedMapping(preview) }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    expect(await booked(T.administrationId)).toBe(1);
  });

  it('with an incomplete or inconsistent mapping', async () => {
    const T = await createTenant('XAF koppeling');
    const preview = await uploadLedgerFile(T.ctx, { filename: 'a.xaf', bytes: XAF_40 });
    const { accountMapping, vatCodeMapping } = suggestedMapping(preview);
    const { ['46150']: _software, ...missing } = accountMapping;
    const e1 = await confirmLedgerImport(T.ctx, { documentId: preview.documentId, accountMapping: missing, vatCodeMapping }).catch((x: unknown) => x);
    expect(code(e1)).toBe('validation');
    expect((e1 as ServiceError).message).toMatch(/46150 is niet gekoppeld/);
    // VAT receivable mapped to an ordinary account: the 5b lines would not land on Te vorderen btw.
    const wrong = { ...accountMapping, '16221.04': { kind: 'existing' as const, ledgerAccountId: await accountId(T.administrationId, '1190') } };
    const e2 = await confirmLedgerImport(T.ctx, { documentId: preview.documentId, accountMapping: wrong, vatCodeMapping }).catch((x: unknown) => x);
    expect(code(e2)).toBe('validation');
    expect((e2 as ServiceError).message).toMatch(/Te vorderen btw/);
    const taken = { ...accountMapping, '10201.02': { kind: 'new' as const, code: '1100', name: 'Bezet', type: 'asset' as const } };
    const e3 = await confirmLedgerImport(T.ctx, { documentId: preview.documentId, accountMapping: taken, vatCodeMapping }).catch((x: unknown) => x);
    expect((e3 as ServiceError).message).toMatch(/1100 .*bestaat al/);
    expect(await booked(T.administrationId)).toBe(0);
    const accounts = await asOwner<{ n: number }>("select count(*)::int as n from ledger_accounts where administration_id = $1 and code in ('1010', '1020')", [T.administrationId]);
    expect(accounts.rows[0]!.n).toBe(0);
    // The preview still works afterwards and nothing is imported.
    expect((await previewLedgerImport(T.ctx, { documentId: preview.documentId })).blockers).toEqual([]);
  });
});

describe('an auditfile without an opening balance (B248)', () => {
  const txs = [{ date: '2025-03-01', lines: [['1300', 50000, 'A'], ['8000', -50000]] as [string, number, string?][] }];

  it('warns first, is refused without the tick, and is imported with it', async () => {
    for (const [name, opening] of [['zonder', undefined], ['op nul', [['1300', 0], ['0500', 0]] as [string, number][]]] as const) {
      const T = await createTenant(`XAF beginbalans ${name}`);
      const preview = await uploadLedgerFile(T.ctx, { filename: 'a.xaf', bytes: miniXaf({ opening: opening && [...opening], txs }) });
      expect(preview.warnings[0], name).toMatch(/beginbalans.*alle saldi op de balans op nul.*alleen als er aan het begin van boekjaar 2025 niets op de balans stond.*exporteer de auditfile dan opnieuw/);
      expect(preview.missingOpeningBalance?.warning).toBe(preview.warnings[0]);
      expect(preview.blockers).toEqual([]);

      const { startsAtZero, ...mapping } = suggestedMapping(preview);
      expect(startsAtZero).toBe(true);
      for (const tick of [{}, { startsAtZero: false }]) {
        const e = await confirmLedgerImport(T.ctx, { documentId: preview.documentId, ...mapping, ...tick }).catch((x: unknown) => x);
        expect(code(e)).toBe('validation');
        expect((e as ServiceError).message).toContain(`Vink eerst aan: "${preview.missingOpeningBalance!.confirmation}"`);
      }
      expect((await listLedgerImports(T.ctx)).items).toEqual([]);
      expect(await journal(T.administrationId)).toEqual([]);

      const result = await confirmLedgerImport(T.ctx, { documentId: preview.documentId, ...mapping, startsAtZero: true });
      expect(result).toMatchObject({ openingEntryId: null, entryCount: 1 });
      expect(result.warnings[0]).toMatch(/beginbalans.*dan zijn alle saldi op de balans op nul begonnen.*niet ongedaan te maken/);
      const audit = await asOwner<{ summary: Record<string, unknown> }>("select summary from audit_log where administration_id = $1 and action = 'ledger_import.confirm'", [T.administrationId]);
      expect(audit.rows).toMatchObject([{ summary: { startsAtZero: true } }]);
    }
  });

  it('asks nothing for a file that has one', async () => {
    const T = await createTenant('XAF met beginbalans');
    const { preview, mapping, result } = await importAuditfile(T.ctx, miniXaf({ opening: [['1300', 2000], ['0500', -2000], ['1600', 0]], txs }));
    expect(preview.missingOpeningBalance).toBeNull();
    expect(mapping).not.toHaveProperty('startsAtZero');
    expect(result.openingEntryId).not.toBeNull();
    for (const w of [preview.warnings, result.warnings]) expect(w.join(' ')).not.toContain('op nul');
    const audit = await asOwner<{ summary: Record<string, unknown> }>("select summary from audit_log where administration_id = $1 and action = 'ledger_import.confirm'", [T.administrationId]);
    expect(audit.rows[0]!.summary).not.toHaveProperty('startsAtZero');
  });
});

describe('an auditfile with its opening balance in an entry (B248)', () => {
  it.each([
    ['a journal of type O', { journalType: 'O' }],
    ['period 0', { period: 0 }],
  ])('in %s asks nothing and has the right balances', async (_, where) => {
    const T = await createTenant('XAF beginbalans als boeking');
    const bytes = miniXaf({ txs: [{ date: '2025-01-01', lines: [['1300', 2000], ['0500', -2000]], ...where }, { date: '2025-03-01', lines: [['1300', 50000, 'A'], ['8000', -50000]] }] });
    const preview = await uploadLedgerFile(T.ctx, { filename: 'a.xaf', bytes });
    expect(preview.missingOpeningBalance).toBeNull();
    expect(preview.warnings.join(' ')).not.toContain('op nul');
    const { accountMapping, vatCodeMapping } = suggestedMapping(preview);
    const result = await confirmLedgerImport(T.ctx, { documentId: preview.documentId, accountMapping, vatCodeMapping });
    expect(result).toMatchObject({ entryCount: 2 });
    expect(result.warnings.join(' ')).not.toContain('op nul');
    expect(await getBalanceSheet(T.ctx, { date: '2025-12-31' })).toMatchObject({ assetsCents: 52000, equityCents: 2000, balanced: true });
    const audit = await asOwner<{ summary: Record<string, unknown> }>("select summary from audit_log where administration_id = $1 and action = 'ledger_import.confirm'", [T.administrationId]);
    expect(audit.rows[0]!.summary).not.toHaveProperty('startsAtZero');
  });
});

// B76: the imported period is read-only for good, so an auditfile of a year that is still running would
// refuse every booking of the rest of that year.
describe('an auditfile of a period that is not over yet', () => {
  const day = (offset: number) => todayInNetherlands(new Date(Date.now() + offset * 86_400_000));
  const upTo = (endDate: string) => {
    const year = Number(endDate.slice(0, 4));
    return miniXaf({ year, endDate, txs: [{ date: `${year}-01-01`, lines: [['4000', 2000], ['0500', -2000]] }] });
  };

  it('is refused in the preview and at confirm, and books nothing', async () => {
    const T = await createTenant('XAF lopend jaar');
    for (const endDate of [day(0), `${day(0).slice(0, 4)}-12-31`]) {
      const bytes = upTo(endDate);
      const preview = await uploadLedgerFile(T.ctx, { filename: 'lopend.xaf', bytes });
      expect(preview.blockers.join(' ')).toMatch(/nog niet voorbij/);
      await expect(importAuditfile(T.ctx, bytes)).rejects.toThrow(/nog niet voorbij/);
    }
    expect((await listLedgerImports(T.ctx)).items).toEqual([]);
    expect(await journal(T.administrationId)).toEqual([]);
  });

  it('is accepted up to yesterday, and today can be booked', async () => {
    const T = await createTenant('XAF tot gisteren');
    const { result } = await importAuditfile(T.ctx, upTo(day(-1)));
    expect(result).toMatchObject({ periodEnd: day(-1), bookkeepingStartDate: day(0) });
    const lines = [
      { ledgerAccountId: await accountId(T.administrationId, '4900'), amountCents: 100 },
      { ledgerAccountId: await accountId(T.administrationId, '0520'), amountCents: -100 },
    ];
    const draft = await createManualEntryDraft(T.ctx, { date: day(0), description: 'Eerste eigen boeking', lines });
    expect((await postManualEntry(T.ctx, { id: draft.id })).status).toBe('posted');
  });
});
