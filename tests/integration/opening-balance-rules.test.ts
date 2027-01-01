import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { createAdministration } from '../../src/db/seed';
import { updateAdministration } from '../../src/services/administration';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { createContact, getContact, updateContact } from '../../src/services/contacts';
import { type Ctx, ServiceError } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { requestExport } from '../../src/services/export';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { MAX_OPENING_INVOICES, type OpeningBalanceInput, confirmOpeningBalance, getOpeningBalanceSetup, previewOpeningBalance } from '../../src/services/opening-balance';
import { setRecordNumbering } from '../../src/services/record-numbers';
import { reopenPeriod } from '../../src/services/reopen';
import { getBalanceSheet, getProfitAndLoss, getTrialBalance, getVatReport, listOpenItems, todayInNetherlands } from '../../src/services/reports';
import { createResultAppropriationDraft } from '../../src/services/result-appropriation';
import { createCreditNoteDraft, finalizeSalesInvoice, setInvoiceNumbering, updateSalesInvoiceDraft } from '../../src/services/sales-invoices';
import { exportAuditfile, expectSameBooks } from '../helpers/auditfile-round-trip';
import { accountId, asOwner, createTenant, ownerUrl } from '../helpers/db';
import { createFoundation } from '../helpers/foundation';
import { importAuditfile } from '../helpers/ledger-import';
import { balancesOf, startWith, typedInvoice } from '../helpers/opening-balance';
import { createPartnership } from '../helpers/partnership';
import { createPrivateLimited } from '../helpers/private-limited';
import { switchReadOnly } from '../helpers/read-only';
import { completeSeller, draft, dutchCustomer, finalInvoice, germanCustomer } from '../helpers/sales';
import { parseCsv, readZip } from '../helpers/zip';

// Issue #36: what is refused and why, the start of every legal form, and closing, reopening, exporting and read-only after it.

type Tenant = Awaited<ReturnType<typeof createTenant>>;

async function refusal(p: Promise<unknown>): Promise<string> {
  const e: unknown = await p.catch((x: unknown) => x);
  if (!(e instanceof ServiceError)) throw new Error(`not refused: ${String(e)}`);
  return [e.message, ...(Array.isArray(e.details) ? (e.details as { message: string }[]) : []).map((d) => d.message)].join(' ');
}
const balances = async (ctx: Ctx, date: string) => (await getBalanceSheet(ctx, { date })).balances;
const problemsOf = async (ctx: Ctx, input: OpeningBalanceInput) => (await previewOpeningBalance(ctx, input)).problems;

describe('checking the invoices', () => {
  it('refuses doubles, dates, amounts and missing names, each at its own row', async () => {
    const t = await createTenant('Facturen controles');
    const problems = await problemsOf(t.ctx, {
      startYear: 2025, balances: await balancesOf(t.ctx, { '1000': 100, '0500': -100 }),
      sales: [
        typedInvoice('V-1', 12100),
        typedInvoice(' v-1 ', 12100, { contactName: 'Iemand anders', openCents: 12101 }),
        typedInvoice('V-2', 12100, { invoiceDate: '2025-01-01', openCents: 0 }),
        typedInvoice('V-3', 0),
        typedInvoice('V-4', 12100, { vatCents: 12101, dueDate: '2024-12-01' }),
      ],
      purchases: [
        typedInvoice('I-1', 5000, { contactName: 'Drukkerij Letter' }),
        typedInvoice('i-1', 5000, { contactName: ' DRUKKERIJ letter ' }),
        // The same number at another supplier is another invoice (B71).
        typedInvoice('I-1', 5000, { contactName: 'Pand en Co' }),
        typedInvoice('', 1, { contactName: '' }),
      ],
    });
    const of = (key: string) => problems.filter((p) => p.key === key).map((p) => p.message).join(' ');
    expect(of('sales:0')).toBe('');
    expect(of('sales:1')).toMatch(/hoogstens EUR 121,00.*twee keer/);
    expect(of('sales:2')).toMatch(/is van 01-01-2025.*meer dan EUR 0,00/);
    expect(of('sales:3')).toMatch(/Het totaal van factuur V-3 is meer dan EUR 0,00/);
    expect(of('sales:4')).toMatch(/vervaldatum van factuur V-4 ligt voor de factuurdatum.*btw van factuur V-4 is hoogstens/);
    expect(of('purchases:0') + of('purchases:2')).toBe('');
    expect(of('purchases:1')).toMatch(/Factuur i-1 van DRUKKERIJ letter komt twee keer voor/);
    expect(of('purchases:3')).toMatch(/Vul de leverancier en het factuurnummer in/);
    const many = Array.from({ length: MAX_OPENING_INVOICES + 1 }, (_, n) => typedInvoice(`V-${n}`, 100));
    await expect(previewOpeningBalance(t.ctx, { startYear: 2025, balances: [], sales: many })).rejects.toThrow(ServiceError);
  });

  it('refuses an invoice number that is in Daelder already; bookings of after the start are no problem', async () => {
    const t = await createTenant('Factuur al bekend');
    await completeSeller(t.ctx);
    const customer = await dutchCustomer(t.ctx);
    expect((await finalInvoice(t.ctx, customer.id, { invoiceDate: '2025-02-10', amountCents: 10000 })).number).toBe('2025-0001');
    const input = { startYear: 2025, balances: await balancesOf(t.ctx, { '1100': 12100, '0500': -12100 }), sales: [typedInvoice('2025-0001', 12100)] };
    expect((await problemsOf(t.ctx, input)).map((p) => p.message)).toEqual(['Factuur 2025-0001 staat al in Daelder.']);
    expect(await refusal(confirmOpeningBalance(t.ctx, input))).toMatch(/staat al in Daelder/);
    // The start can come later than the first invoice.
    await startWith(t.ctx, 2025, { '1000': 50000, '0500': -50000 });
    expect(await balances(t.ctx, '2025-12-31')).toMatchObject({ '1000': 50000, '1100': 12100 });
  });

  it('warns when our own numbering would come to a number of an old invoice, and that is right (B204)', async () => {
    const t = await createTenant('Nummering botst');
    await completeSeller(t.ctx);
    await setInvoiceNumbering(t.ctx, { format: '{nnnn}' });
    const start = async (...numbers: string[]) => ({ startYear: 2025, balances: await balancesOf(t.ctx, { '1100': 12100 * numbers.length, '0500': -12100 * numbers.length }), sales: numbers.map((n) => typedInvoice(n, 12100)) });
    const about = async (...numbers: string[]) => (await previewOpeningBalance(t.ctx, await start(...numbers))).warnings.filter((w) => /nummering/.test(w));
    expect(await about('F2024-1', 'A0002')).toEqual([]);
    expect(await about('0001', '0002')).toEqual([expect.stringMatching(/^Factuurnummer 0002 past in je nummering in Daelder, die nu verdergaat met 0001. Zet bij Instellingen het eerstvolgende nummer op 3 of hoger/)]);
    await setInvoiceNumbering(t.ctx, { format: '{jjjj}{nnnn}' });
    // Numbers of the year before are never given again.
    expect(await about('20240012')).toEqual([]);
    expect(await about('20250003')).toEqual([expect.stringMatching(/verdergaat met 20250001.*op 4 of hoger/)]);

    await setInvoiceNumbering(t.ctx, { format: '{nnnn}' });
    const result = await confirmOpeningBalance(t.ctx, await start('0001', '0002'));
    expect(result.warnings.join(' ')).toMatch(/op 3 of hoger/);
    const customer = await dutchCustomer(t.ctx);
    const own = await draft(t.ctx, customer.id, { invoiceDate: '2025-02-01' });
    expect(await refusal(finalizeSalesInvoice(t.ctx, { id: own.id }))).toMatch(/Dit factuurnummer bestaat al/);
    // The imported invoices do not fix the counter, so the advice can be followed.
    await setInvoiceNumbering(t.ctx, { nextValue: 3 });
    expect((await finalizeSalesInvoice(t.ctx, { id: own.id })).number).toBe('0003');
  });

  it('says to choose another format once the series has invoices of its own', async () => {
    const t = await createTenant('Nummering loopt');
    await completeSeller(t.ctx);
    await setInvoiceNumbering(t.ctx, { format: '{nnnn}' });
    await finalInvoice(t.ctx, (await dutchCustomer(t.ctx)).id, { invoiceDate: '2025-02-01' });
    const input = { startYear: 2025, balances: await balancesOf(t.ctx, { '1100': 12100, '0500': -12100 }), sales: [typedInvoice('0009', 12100)] };
    expect((await previewOpeningBalance(t.ctx, input)).warnings[0]).toMatch(/verdergaat met 0002. Kies bij Instellingen een ander nummerformaat/);
  });
});

describe('the contact of an invoice (B203)', () => {
  const input = async (t: Tenant, over: Partial<OpeningBalanceInput>) => ({ startYear: 2025, balances: await balancesOf(t.ctx, { '1000': 100, '0500': -100 }), ...over });

  it('prefers the same name over one that only looks like it, and an active contact over an archived one', async () => {
    const t = await createTenant('Contacten gelijkend');
    for (const companyName of ['Jansen', 'Jansen BV', 'De Vries']) await createContact(t.ctx, { companyName });
    const archived = await createContact(t.ctx, { companyName: 'de vries' });
    await updateContact(t.ctx, { id: archived.id, archived: true });
    const names = (await previewOpeningBalance(t.ctx, await input(t, { sales: ['jansen', 'JANSEN BV', 'De Vries B.V.', 'Pietersen'].map((contactName, n) => typedInvoice(`V-${n}`, 100, { contactName })) })));
    expect(names.sales.map((s) => s.existingContactName)).toEqual(['Jansen', 'Jansen BV', 'De Vries', null]);
    expect(names.problems).toEqual([]);
    // Written in a third way it can be either of them, and nothing says which.
    const [problem] = await problemsOf(t.ctx, await input(t, { sales: [typedInvoice('V-1', 100, { contactName: 'Jansen B.V.' })] }));
    expect(problem).toMatchObject({ step: 'sales', key: 'sales:0', message: expect.stringMatching(/Er zijn 2 contacten met de naam Jansen/) });
  });

  it('makes one new contact of the same name in other capitals, and two of names that are only alike, with a warning', async () => {
    const t = await createTenant('Contacten nieuw');
    const names = ['Jansen', 'Jansen BV', ' jansen ', 'Pietersen'];
    const opening = { startYear: 2025, balances: await balancesOf(t.ctx, { '1100': 400, '1600': -100, '0500': -300 }), sales: names.map((contactName, n) => typedInvoice(`V-${n}`, 100, { contactName })), purchases: [typedInvoice('I-1', 100, { contactName: 'JANSEN bv' })] };
    const about = /^Deze namen lijken op elkaar, maar worden aparte nieuwe contacten: Jansen, Jansen BV\. Is het hetzelfde bedrijf, schrijf de naam dan overal hetzelfde\.$/;
    expect((await previewOpeningBalance(t.ctx, opening)).warnings.filter((w) => /lijken op elkaar/.test(w))).toEqual([expect.stringMatching(about)]);
    expect(await confirmOpeningBalance(t.ctx, opening)).toMatchObject({ contactsCreated: 3, contactsMatched: 0 });
    const made = await asOwner<{ company_name: string; numbers: string }>(
      `select c.company_name, string_agg(d.number, ',' order by d.number) as numbers from contacts c
         join (select contact_id, number from sales_invoices union all select contact_id, invoice_number from purchase_documents) d on d.contact_id = c.id
        where c.administration_id = $1 group by c.id order by c.company_name`, [t.administrationId]);
    expect(made.rows.map((r) => [r.company_name, r.numbers])).toEqual([['Jansen', 'V-0,V-2'], ['Jansen BV', 'I-1,V-1'], ['Pietersen', 'V-3']]);
  });

  it('gives no customer number by itself, to a new customer nor to a supplier who becomes one', async () => {
    const t = await createTenant('Contacten nummers');
    await setRecordNumbering(t.ctx, { kind: 'customer', enabled: true, prefix: 'K', start: '001' });
    const supplier = await createContact(t.ctx, { companyName: 'Zowel als', isCustomer: false, isSupplier: true });
    const customer = await createContact(t.ctx, { companyName: 'Alleen klant' });
    await startWith(t.ctx, 2025, { '1100': 200, '1600': -100, '0500': -100 }, { sales: [typedInvoice('V-1', 100, { contactName: 'Zowel als' }), typedInvoice('V-2', 100, { contactName: 'Nieuw' })], purchases: [typedInvoice('I-1', 100, { contactName: 'Alleen klant' })] });
    expect(await getContact(t.ctx, supplier.id)).toMatchObject({ isCustomer: true, isSupplier: true, customerNumber: null });
    expect(await getContact(t.ctx, customer.id)).toMatchObject({ isCustomer: true, isSupplier: true, customerNumber: 'K001' });
    const made = await asOwner<{ customer_number: string | null }>(`select customer_number from contacts where administration_id = $1 and company_name = 'Nieuw'`, [t.administrationId]);
    expect(made.rows).toEqual([{ customer_number: null }]);
  });

  it('is one of this administration only, and so are the accounts', async () => {
    const [A, B] = [await createTenant('Begin isolatie A'), await createTenant('Begin isolatie B')];
    await createContact(A.ctx, { companyName: 'Alleen bij A' });
    const sales = [typedInvoice('V-1', 100, { contactName: 'Alleen bij A' })];
    expect((await previewOpeningBalance(B.ctx, await input(B, { sales }))).sales[0]!.existingContactName).toBeNull();
    expect((await getOpeningBalanceSetup(B.ctx)).contactNames).toEqual([]);
    const foreign = await accountId(A.administrationId, '1000');
    expect(await refusal(confirmOpeningBalance(B.ctx, { startYear: 2025, balances: [{ ledgerAccountId: foreign, amountCents: 1 }, { ledgerAccountId: await accountId(B.administrationId, '0500'), amountCents: -1 }] }))).toMatch(/bestaat niet in deze administratie/);
    await startWith(A.ctx, 2025, { '1100': 100, '0500': -100 }, { sales });
    expect((await getOpeningBalanceSetup(B.ctx)).blocker).toBeNull();
    await startWith(B.ctx, 2025, { '1100': 100, '0500': -100 }, { sales });
    const seen = async (t: Tenant) => (await listOpenItems(t.ctx)).items.map((i) => i.documentId);
    expect(await seen(A)).toHaveLength(1);
    expect(await seen(A)).not.toEqual(await seen(B));
  });
});

describe('when a start is possible', () => {
  it('refuses a year that has not begun, too early a year, and earlier bookings', async () => {
    const t = await createTenant('Start jaar');
    const next = Number(todayInNetherlands().slice(0, 4)) + 1;
    const bal = await balancesOf(t.ctx, { '1000': 100, '0500': -100 });
    expect(await refusal(confirmOpeningBalance(t.ctx, { startYear: next, balances: bal }))).toMatch(new RegExp(`Beginnen op 1 januari ${next} kan vanaf die dag`));
    expect(await refusal(confirmOpeningBalance(t.ctx, { startYear: 1990, balances: bal }))).toMatch(/Beginnen kan vanaf/);
    const draft = await createManualEntryDraft(t.ctx, { date: '2024-12-31', description: 'Eerder', lines: [{ ledgerAccountId: bal[0]!.ledgerAccountId, amountCents: 100 }, { ledgerAccountId: bal[1]!.ledgerAccountId, amountCents: -100 }] });
    await postManualEntry(t.ctx, { id: draft.id });
    expect(await refusal(confirmOpeningBalance(t.ctx, { startYear: 2025, balances: bal }))).toMatch(/al boekingen van vóór 1 januari 2025/);
  });

  it('refuses a closed first quarter, and an administration that began with an auditfile', async () => {
    const t = await createTenant('Start afgesloten');
    await updateAdministration(t.ctx, { bookkeepingStartDate: '2025-01-01' });
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 1 });
    const bal = await balancesOf(t.ctx, { '1000': 100, '0500': -100 });
    expect(await refusal(confirmOpeningBalance(t.ctx, { startYear: 2025, balances: bal }))).toMatch(/01-01-2025 t\/m 31-03-2025 is al afgesloten/);
    const x = await createTenant('Start na auditfile');
    await importAuditfile(x.ctx);
    expect((await getOpeningBalanceSetup(x.ctx)).blocker).toMatch(/al een beginbalans uit de auditfile van 2025/);
    expect(await refusal(startWith(x.ctx, 2026, { '1000': 100, '0500': -100 }))).toMatch(/al een beginbalans uit de auditfile van 2025/);
  });

  it('refuses a balance that does not balance and accounts that do not belong on it', async () => {
    const t = await createTenant('Start balans');
    expect(await refusal(startWith(t.ctx, 2025, { '1000': 10000, '0500': -9999 }))).toMatch(/niet in evenwicht: debet is EUR 100,00 en credit EUR 99,99, een verschil van EUR 0,01/);
    expect(await refusal(startWith(t.ctx, 2025, {}))).toMatch(/Vul de beginbalans in/);
    const text = await refusal(startWith(t.ctx, 2025, { '1000': 400, '8000': -100, '0510': -100, '1500': -100, '1400': -100 }));
    expect(text).toMatch(/8000 .* begint elk jaar op 0/);
    expect(text).toMatch(/0510 .* begint elk jaar op 0. Tel het bedrag van eerdere jaren op bij 0500 Eigen vermogen/);
    expect(text).toMatch(/Btw-afdracht en niet op 1500/);
    expect(text).toMatch(/Btw-afdracht en niet op 1400/);
    const setup = await getOpeningBalanceSetup(t.ctx);
    expect(setup.accounts.map((a) => a.code)).toEqual(expect.arrayContaining(['0500', '1000', '1100', '1550', '1600']));
    expect(setup.accounts.filter((a) => ['0510', '0520', '1400', '1500', '8000'].includes(a.code))).toEqual([]);
  });

  it('refuses in the check what would fail while booking: an account twice without an amount, and sums that are too large', async () => {
    const t = await createTenant('Start randgevallen');
    const twice = [...(await balancesOf(t.ctx, { '1000': 100, '0500': -100 })), ...(await balancesOf(t.ctx, { '1000': 0 }))];
    expect((await problemsOf(t.ctx, { startYear: 2025, balances: twice })).map((p) => p.message)).toEqual([expect.stringMatching(/^1000 .* staat twee keer in de beginbalans\.$/)]);
    expect(await refusal(confirmOpeningBalance(t.ctx, { startYear: 2025, balances: twice }))).toMatch(/staat twee keer in de beginbalans/);
    // Every amount is allowed, and together they are more than an integer can hold exactly.
    const sales = Array.from({ length: 500 }, (_, n) => typedInvoice(`V-${n}`, 1e13));
    const purchases = sales.map((s) => ({ ...s, contactName: 'Drukkerij Letter' }));
    const equal = await balancesOf(t.ctx, { '1000': 100, '0500': -100 });
    expect((await previewOpeningBalance(t.ctx, { startYear: 2025, balances: equal, sales, purchases })).problems).toEqual([]);
    const many = Array.from({ length: 1000 }, (_, n) => ({ ledgerAccountId: equal[n % 2]!.ledgerAccountId, amountCents: 1e13 }));
    for (const f of [previewOpeningBalance, confirmOpeningBalance]) expect(await refusal(f(t.ctx, { startYear: 2025, balances: many }))).toBe('De bedragen zijn bij elkaar opgeteld te groot.');
  });

  it('refuses a start in an administration that is read-only, and shows it unchanged when it becomes so', async () => {
    const [closed, started] = [await createTenant('Start alleen-lezen'), await createTenant('Gestart alleen-lezen')];
    await switchReadOnly(closed.administrationId, true);
    expect(await refusal(startWith(closed.ctx, 2025, { '1000': 100, '0500': -100 }))).toMatch(/alleen-lezen/);
    await switchReadOnly(closed.administrationId, false);
    await startWith(closed.ctx, 2025, { '1000': 100, '0500': -100 });

    await startWith(started.ctx, 2025, { '1100': 12100, '0500': -12100 }, { sales: [typedInvoice('V-1', 12100)] });
    await switchReadOnly(started.administrationId, true);
    expect(await balances(started.ctx, '2025-12-31')).toEqual({ '1100': 12100, '0500': -12100 });
    expect((await listOpenItems(started.ctx)).items).toHaveLength(1);
    expect((await exportAuditfile(started.ctx, 2025)).xml).toContain('Klant Zonnebloem B.V.');
  });

  it('two starts at the same moment: one wins', async () => {
    const t = await createTenant('Start tegelijk');
    const r = await Promise.allSettled([1, 2].map((n) => startWith(t.ctx, 2025, { '1000': n * 100, '0500': -n * 100 })));
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await asOwner('select 1 from journal_entries where administration_id = $1', [t.administrationId])).rowCount).toBe(1);
  });
});

describe('every legal form', () => {
  it('bv: share capital and result still to be appropriated; the decision about the year before the start works', async () => {
    const ctx = await createPrivateLimited({ name: 'Beginbalans bv', vatPeriod: 'quarter' });
    expect((await getOpeningBalanceSetup(ctx)).suggestedStartYear).toBe(2024);
    await startWith(ctx, 2025, { '1000': 1000000, '0600': -100000, '0650': -400000, '0660': -300000, '1700': -200000 });
    const draft = await createResultAppropriationDraft(ctx, { year: 2024, date: '2025-05-01', dividendWithTaxCents: 100000 });
    await postManualEntry(ctx, { id: draft.id });
    // 3000 result: 850 dividend, 150 dividend tax, 2000 to the reserves.
    expect(await balances(ctx, '2025-05-01')).toEqual({ '1000': 1000000, '0600': -100000, '0650': -600000, '1700': -200000, '1730': -85000, '1740': -15000 });
  });

  it('vof: the capital per partner, and no private accounts', async () => {
    const ctx = await createPartnership({ name: 'Beginbalans vof', vatPeriod: 'quarter', partners: [{ name: 'Anna Voorbeeld', profitSharePpm: 600000 }, { name: 'Bram Voorbeeld', profitSharePpm: 400000 }] });
    const { rows } = await asOwner<{ code: string; partner_role: string }>(`select code, partner_role from ledger_accounts where administration_id = $1 and partner_role is not null order by code`, [ctx.administrationId]);
    const capital = rows.filter((r) => r.partner_role === 'capital').map((r) => r.code);
    expect(capital).toHaveLength(2);
    const setup = await getOpeningBalanceSetup(ctx);
    expect(setup.accounts.map((a) => a.code)).toEqual(expect.arrayContaining(capital));
    expect(setup.accounts.filter((a) => rows.some((r) => r.partner_role !== 'capital' && r.code === a.code))).toEqual([]);
    expect(setup.refusedAccounts.join(' ')).toMatch(/begint elk jaar op 0.*kapitaal van de vennoten/);
    await startWith(ctx, 2025, { '1000': 500000, [capital[0]!]: -300000, [capital[1]!]: -200000 });
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(ctx, { year: 2025, quarter });
    const partners = await asOwner<{ id: string }>('select id from partners where administration_id = $1', [ctx.administrationId]);
    await closeFiscalYear(ctx, { year: 2025, distribution: partners.rows.map((p) => ({ partnerId: p.id, amountCents: 0 })) });
    expect(await balances(ctx, '2026-01-01')).toEqual({ '1000': 500000, [capital[0]!]: -300000, [capital[1]!]: -200000 });
  });

  it('stichting without VAT returns: no VAT accounts; advances need a person afterwards', async () => {
    const ctx = await createFoundation({ name: 'Beginbalans stichting', vatPeriod: 'none' });
    const setup = await getOpeningBalanceSetup(ctx);
    expect(setup.withVat).toBe(false);
    expect(setup.accounts.filter((a) => ['1400', '1500', '1550'].includes(a.code))).toEqual([]);
    expect(await refusal(startWith(ctx, 2025, { '1000': 100, '1550': -100 }))).toMatch(/doet geen btw-aangifte/);
    const bal = await balancesOf(ctx, { '1000': 50000, '1100': 10000, '1600': -12100, '1650': -5000, '0800': -42900 });
    const sale = typedInvoice('V-1', 10000);
    const result = await confirmOpeningBalance(ctx, { startYear: 2025, balances: bal, sales: [sale], purchases: [typedInvoice('I-1', 12100, { contactName: 'Drukkerij Letter', vatCents: 2100 })] });
    expect(result.warnings).toEqual([expect.stringMatching(/voorgeschoten bedragen staat EUR 50,00 zonder persoon/)]);
    // Without VAT returns the VAT on the bill is part of the cost.
    expect((await asOwner<{ vat: number; subtotal: number }>('select vat_cents::int as vat, subtotal_cents::int as subtotal from purchase_documents where administration_id = $1', [ctx.administrationId])).rows).toEqual([{ vat: 0, subtotal: 12100 }]);
    await closeFiscalYear(ctx, { year: 2025 });
    expect((await balances(ctx, '2026-01-01'))['0800']).toBe(-42900);
  });

  it('without VAT returns: an invoice of before that time keeps its VAT, and a credit note on it has none (B199)', async () => {
    const ctx = await createFoundation({ name: 'Beginbalans zonder aangifte', vatPeriod: 'none' });
    // 100,00 + 21,00 VAT, sent while there still were returns; half of it is open.
    const start = { startYear: 2025, balances: await balancesOf(ctx, { '1100': 6050, '0800': -6050 }), sales: [typedInvoice('V-1', 12100, { vatCents: 2100, openCents: 6050 })] };
    const about = expect.stringMatching(/ongeveer EUR 10,50 btw\. Die hoort bij een aangifte over de tijd voor de start\..*kasstelsel.*regel je de teruggaaf van die btw zelf met de Belastingdienst.*een creditfactuur gaat hier helemaal van de omzet af/);
    expect((await previewOpeningBalance(ctx, start)).problems).toEqual([]);
    expect((await confirmOpeningBalance(ctx, start)).warnings).toEqual([about]);
    const stored = await asOwner<{ id: string; subtotal: number; vat: number; total: number }>('select id, subtotal_cents::int as subtotal, vat_cents::int as vat, total_cents::int as total from sales_invoices where administration_id = $1', [ctx.administrationId]);
    expect(stored.rows).toEqual([{ id: expect.any(String), subtotal: 10000, vat: 2100, total: 12100 }]);

    await completeSeller(ctx);
    const contact = await asOwner<{ id: string }>('select id from contacts where administration_id = $1', [ctx.administrationId]);
    await updateContact(ctx, { id: contact.rows[0]!.id, addressLine1: 'Zonnelaan 3', postalCode: '3512 BB', city: 'Utrecht' });
    const credit = await createCreditNoteDraft(ctx, { invoiceId: stored.rows[0]!.id, invoiceDate: '2025-02-01' });
    const revenue = await asOwner<{ id: string }>(`select id from ledger_accounts where administration_id = $1 and type = 'revenue' order by code limit 1`, [ctx.administrationId]);
    await updateSalesInvoiceDraft(ctx, { id: credit.id, lines: [{ description: 'Niet geleverd', unitPriceCents: 6050, revenueAccountId: revenue.rows[0]!.id }] });
    expect(await finalizeSalesInvoice(ctx, { id: credit.id })).toMatchObject({ creditedInvoiceNumber: 'V-1', vatCents: 0, totalCents: 6050 });
    expect((await listOpenItems(ctx)).items).toEqual([]);
    expect((await getProfitAndLoss(ctx, { from: '2025-01-01', to: '2025-12-31' })).resultCents).toBe(-6050);
  });

  it('nothing before the legal form is chosen', async () => {
    const { db, close } = ownerDb(ownerUrl());
    const { userId } = await createTenant('Zonder rechtsvorm');
    try {
      const administrationId = await db.transaction((tx) => createAdministration(tx, { name: 'Nieuw', ownerUserId: userId, legalForm: null }));
      const ctx: Ctx = { userId, administrationId, source: 'ui', requestId: randomUUID() };
      expect(await refusal(getOpeningBalanceSetup(ctx))).toMatch(/rechtsvorm/);
      expect(await refusal(confirmOpeningBalance(ctx, { startYear: 2025, balances: [] }))).toMatch(/rechtsvorm/);
    } finally {
      await close();
    }
  });
});

describe('a year with a result after the start', () => {
  /** Sums worked out by hand: debit positive, in cents. */
  const book = async (ctx: Ctx, date: string, lines: Record<string, number>) => {
    const draft = await createManualEntryDraft(ctx, { date, description: 'Boeking', lines: await Promise.all(Object.entries(lines).map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(ctx.administrationId, code), amountCents }))) });
    await postManualEntry(ctx, { id: draft.id });
  };
  const closeQuarters = async (ctx: Ctx) => {
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(ctx, { year: 2025, quarter });
  };

  it('vof: the result and the private accounts go to the capital that came in with the opening balance', async () => {
    const ctx = await createPartnership({ name: 'Resultaat vof', vatPeriod: 'quarter', partners: [{ name: 'Anna Voorbeeld', profitSharePpm: 600000 }, { name: 'Bram Voorbeeld', profitSharePpm: 400000 }] });
    const { rows } = await asOwner<{ code: string; partner_role: string; name: string; partner_id: string }>(
      'select a.code, a.partner_role, p.name, p.id as partner_id from ledger_accounts a join partners p on p.id = a.partner_id where a.administration_id = $1', [ctx.administrationId]);
    const of = (name: string, role: string) => rows.find((r) => r.name === name && r.partner_role === role)!;
    const [anna, bram] = [of('Anna Voorbeeld', 'capital'), of('Bram Voorbeeld', 'capital')];
    await startWith(ctx, 2025, { '1000': 500000, [anna.code]: -300000, [bram.code]: -200000 });
    await book(ctx, '2025-03-01', { '1000': 100101, '8000': -100101 });
    await book(ctx, '2025-04-01', { '4500': 30000, '1000': -30000 });
    await book(ctx, '2025-05-01', { [of('Anna Voorbeeld', 'withdrawals').code]: 10000, '1000': -10000 });
    await closeQuarters(ctx);
    // Result 1001,01 - 300 = 701,01: 60% is 420,61 and 40% is 280,40.
    const closing = await closeFiscalYear(ctx, { year: 2025, distribution: [{ partnerId: anna.partner_id, amountCents: 42061 }, { partnerId: bram.partner_id, amountCents: 28040 }] });
    expect(closing).toMatchObject({ resultCents: 70101, priorYearsResultCents: 0 });
    // Bank 5000 + 1001,01 - 300 - 100. Anna 3000 + 420,61 - 100, Bram 2000 + 280,40.
    expect(await balances(ctx, '2026-01-01')).toEqual({ '1000': 560101, [anna.code]: -332061, [bram.code]: -228040 });
  });

  it('bv: the result waits on its own account, next to the reserves of before the start', async () => {
    const ctx = await createPrivateLimited({ name: 'Resultaat bv', vatPeriod: 'quarter' });
    await startWith(ctx, 2025, { '1000': 879000, '1100': 121000, '0600': -100000, '0650': -600000, '1700': -300000 }, { sales: [typedInvoice('V-1', 121000, { vatCents: 21000 })] });
    await book(ctx, '2025-03-01', { '1000': 200000, '8000': -200000 });
    await book(ctx, '2025-04-01', { '4500': 50000, '1000': -50000 });
    await book(ctx, '2025-12-31', { '9000': 28500, '1700': -28500 });
    await closeQuarters(ctx);
    // 2000 - 500 - 285 tax = 1215. The old invoice of 1000 + 210 is in no result and no return.
    expect(await closeFiscalYear(ctx, { year: 2025 })).toMatchObject({ resultCents: 121500, priorYearsResultCents: 0 });
    expect((await getVatReport(ctx, { year: 2025 })).totalCents).toBe(0);
    // Bank 8790 + 2000 - 500, tax 3000 + 285.
    expect(await balances(ctx, '2026-01-01')).toEqual({ '1000': 1029000, '1100': 121000, '0600': -100000, '0650': -600000, '0660': -121500, '1700': -328500 });
    const draft = await createResultAppropriationDraft(ctx, { year: 2025, date: '2026-05-01' });
    await postManualEntry(ctx, { id: draft.id });
    expect(await balances(ctx, '2026-05-01')).toMatchObject({ '0650': -721500 });
  });
});

describe('after the start', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Na de start');
    await completeSeller(T.ctx);
    await startWith(T.ctx, 2025, { '1000': 500000, '1100': 12100, '1550': -20000, '1600': -12100, '0500': -480000 }, { sales: [typedInvoice('V-1', 12100)], purchases: [typedInvoice('I-1', 12100, { contactName: 'Drukkerij Letter' })] });
  });

  it('a service delivered before the start and invoiced after it is refused with what to do (B205)', async () => {
    const own = await draft(T.ctx, (await germanCustomer(T.ctx)).id, { code: 'VEUD', invoiceDate: '2025-01-05', deliveryDate: '2024-12-20' });
    expect(await refusal(finalizeSalesInvoice(T.ctx, { id: own.id }))).toMatch(/telt de leverdatum, en die ligt voor de beginbalans.*verwerk hem in je vorige pakket/);
    await updateSalesInvoiceDraft(T.ctx, { id: own.id, deliveryDate: '2025-01-02' });
    await finalizeSalesInvoice(T.ctx, { id: own.id });
  });

  it('closes, reopens and closes the start year again; the opening balance stays as it was', async () => {
    const before = await getTrialBalance(T.ctx, { year: 2025, view: 'as_booked' });
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(T.ctx, { year: 2025, quarter });
    await closeFiscalYear(T.ctx, { year: 2025 });
    const { db, close } = ownerDb(ownerUrl());
    try {
      await reopenPeriod(db, { administrationId: T.administrationId, email: `${T.userId}@example.test`, reason: 'Vergeten bon', target: { kind: 'year', year: 2025 } }, { confirm: true });
    } finally {
      await close();
    }
    expect((await getTrialBalance(T.ctx, { year: 2025, view: 'as_booked' })).items.map((i) => i.closingBalanceCents)).toEqual(before.items.map((i) => i.closingBalanceCents));
    await closeFiscalYear(T.ctx, { year: 2025 });
    // The service of 100 is in the result, so in the capital.
    expect(await balances(T.ctx, '2026-01-01')).toEqual({ '1000': 500000, '1100': 22100, '1550': -20000, '1600': -12100, '0500': -490000 });
  });

  it('goes out as an auditfile with the same balances and open items', async () => {
    const f = await exportAuditfile(T.ctx, 2025);
    const into = await expectSameBooks(T.ctx, 2025, f.xml, 'sole');
    const open = async (c: Ctx) => {
      const r = await listOpenItems(c, { date: '2025-12-31' });
      return [r.receivables.totalCents, r.payables.totalCents];
    };
    expect(await open(into)).toEqual(await open(T.ctx));
  });

  it('is in the export of the tables', async () => {
    const tables = readZip((await readDocument(T.ctx, (await requestExport(T.ctx, { kind: 'tables_csv' })).id)).bytes);
    const start = parseCsv(tables.get('ledger_imports.csv')!.toString('utf8'));
    expect(start.rows).toHaveLength(1);
    expect(start.rows[0]![start.header.indexOf('format')]).toBe('opening_balance');
    expect(parseCsv(tables.get('sales_invoices.csv')!.toString('utf8')).rows).toHaveLength(2);
  });
});
