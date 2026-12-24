import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { completeOnboarding, getAdministration, updateAdministration } from '../../src/services/administration';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { closeFiscalYear, closeVatPeriod, getVatPeriod } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { requestExport } from '../../src/services/export';
import { listLedgerAccounts } from '../../src/services/ledger-accounts';
import { getClientListing, getPeriodStatus, getVatReport } from '../../src/services/reports';
import { createCreditNoteDraft, finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { belgianCustomer, completeSeller, finalInvoice, germanCustomer } from '../helpers/sales';

// What is specific to the Belgian version: a company, monthly returns, the listings and the files for
// Intervat (docs/beslissingen.md BE5, BE7, BE10-BE12).

type Tenant = Awaited<ReturnType<typeof createTenant>>;

async function balance(t: Tenant, code: string): Promise<number> {
  const r = await asOwner<{ s: string }>('select coalesce(sum(amount_cents), 0)::text as s from journal_lines where administration_id = $1 and ledger_account_id = $2', [t.administrationId, await accountId(t.administrationId, code)]);
  return Number(r.rows[0]!.s);
}

async function xmlOf(ctx: Ctx, input: Parameters<typeof requestExport>[1]) {
  const exp = await requestExport(ctx, input);
  return { filename: exp.originalFilename, mimeType: exp.mimeType, xml: Buffer.from((await readDocument(ctx, exp.id)).bytes).toString('utf8') };
}

describe('a company (BE7)', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Vennootschap BV', 'owner', { legalForm: 'company' });
    await completeSeller(T.ctx);
    await finalInvoice(T.ctx, (await belgianCustomer(T.ctx)).id, { invoiceDate: '2025-02-10', amountCents: 10000 });
  });

  it('has reserves and a current account of the director instead of private accounts', async () => {
    const codes = (await listLedgerAccounts(T.ctx)).items.map((a) => a.code);
    expect(codes).toEqual(expect.arrayContaining(['100000', '140000', '489100']));
    expect(codes).not.toContain('100100');
    expect(codes).not.toContain('100200');
  });

  it('a private bank transaction goes to the current account of the director', async () => {
    const imp = await importBankFile(T.ctx, { filename: 'b.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2025-03-01', amountCents: -2500, name: 'Privé' }, { date: '2025-03-02', amountCents: 1000, name: 'Terug' }]) });
    for (const tx of (await listBankTransactions(T.ctx, { bankAccountId: imp.bankAccountId })).items) await bookBankTransaction(T.ctx, { id: tx.id, booking: { type: 'private' } });
    expect(await balance(T, '489100')).toBe(1500);
  });

  it('the year closing brings the result to 140000 and leaves capital and the current account alone', async () => {
    for (const quarter of [1, 2, 3, 4]) await closeVatPeriod(T.ctx, { year: 2025, quarter });
    expect(await closeFiscalYear(T.ctx, { year: 2025 })).toMatchObject({ resultCents: 10000, privateCents: 0 });
    expect(await balance(T, '140000')).toBe(-10000);
    expect(await balance(T, '100000')).toBe(0);
    expect(await balance(T, '489100')).toBe(1500);
  });

  it('the legal form is fixed once there are entries (database)', async () => {
    await expect(asOwner(`update administrations set legal_form = 'sole_proprietorship' where id = $1`, [T.administrationId])).rejects.toThrow(/legal form cannot change/);
  });

  it('the choice at the start decides which accounts are in use', async () => {
    const S = await createTenant('Kiest zelf', 'owner', { legalForm: 'company' });
    await completeOnboarding(S.ctx, { legalForm: 'sole_proprietorship', name: 'Zelfstandige', vatPeriod: 'month' });
    const codes = (await listLedgerAccounts(S.ctx)).items.map((a) => a.code);
    expect(codes).toContain('100100');
    expect(codes).not.toContain('140000');
    expect((await getAdministration(S.ctx)).vatPeriod).toBe('month');
  });
});

describe('monthly returns (BE5)', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Maandaangever BV', 'owner', { legalForm: 'company', vatPeriod: 'month' });
    await completeSeller(T.ctx);
    const customer = await belgianCustomer(T.ctx, { vatId: 'BE0876543270' });
    await finalInvoice(T.ctx, customer.id, { invoiceDate: '2025-01-10', amountCents: 10000 });
    await finalInvoice(T.ctx, customer.id, { invoiceDate: '2025-02-10', amountCents: 20000 });
  });

  it('closes month by month, in order, and refuses a quarter', async () => {
    await expect(closeVatPeriod(T.ctx, { year: 2025, quarter: 1 })).rejects.toThrow(/maandelijks/);
    await expect(closeVatPeriod(T.ctx, { year: 2025, month: 2 })).rejects.toThrow(/januari/);
    expect(await closeVatPeriod(T.ctx, { year: 2025, month: 1 })).toMatchObject({ kind: 'month', number: 1, payableCents: 2100, periodEnd: '2025-01-31' });
    expect(await getVatPeriod(T.ctx, { year: 2025, month: 2 })).toMatchObject({ closed: false, canClose: true, payableCents: 4200 });
    const s = await getPeriodStatus(T.ctx, { year: 2025 });
    expect(s.periods).toHaveLength(12);
    expect(s.periods.filter((p) => p.vatLocked).map((p) => p.number)).toEqual([1]);
  });

  it('switching to quarters waits for the end of a quarter; after that the year has months and quarters', async () => {
    await expect(updateAdministration(T.ctx, { vatPeriod: 'quarter' })).rejects.toMatchObject({ code: 'validation' });
    for (const month of [2, 3]) await closeVatPeriod(T.ctx, { year: 2025, month });
    expect((await updateAdministration(T.ctx, { vatPeriod: 'quarter' })).vatPeriod).toBe('quarter');
    const s = await getPeriodStatus(T.ctx, { year: 2025 });
    expect(s.periods.map((p) => `${p.kind}${p.number}`)).toEqual(['month1', 'month2', 'month3', 'quarter2', 'quarter3', 'quarter4']);
    expect((await closeVatPeriod(T.ctx, { year: 2025, quarter: 2 })).closed).toBe(true);
  });

  it('the database refuses a return over an odd period or one that overlaps', async () => {
    const insert = (from: string, to: string) =>
      inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => {
        await c.query(`insert into vat_returns (administration_id, period_start, period_end, grids, payable_cents, created_via) values ($1, $2, $3, '{}'::jsonb, 0, 'ui')`, [T.administrationId, from, to]);
      });
    expect((await insert('2025-07-01', '2025-08-31'))?.message).toMatch(/vat_returns_period_check/);
    expect((await insert('2025-08-01', '2025-10-31'))?.message).toMatch(/vat_returns_period_check/);
    expect((await insert('2025-01-01', '2025-03-31'))?.message).toMatch(/overlaps/);
  });
});

describe('listings and files for Intervat (BE10-BE12)', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Intervat BV', 'owner', { legalForm: 'company' });
    await completeSeller(T.ctx, 'Intervat & Co');
    const klant = await belgianCustomer(T.ctx, { companyName: 'Grote Klant', vatId: 'BE0876543270' });
    const klein = await belgianCustomer(T.ctx, { companyName: 'Kleine Klant', vatId: 'BE0987654394' });
    await finalInvoice(T.ctx, klant.id, { invoiceDate: '2025-01-10', amountCents: 40000 });
    await finalInvoice(T.ctx, klein.id, { invoiceDate: '2025-01-11', amountCents: 25000 });
    const inv = await finalInvoice(T.ctx, (await germanCustomer(T.ctx)).id, { code: 'VEUD', invoiceDate: '2025-01-12', amountCents: 30000 });
    await finalizeSalesInvoice(T.ctx, { id: (await createCreditNoteDraft(T.ctx, { invoiceId: inv.id, invoiceDate: '2025-04-05' })).id });
  });

  it('a credit note in the next quarter lowers the listing of that quarter, not of the first', async () => {
    expect((await getVatReport(T.ctx, { year: 2025, quarter: 1 })).intraListing.totalCents).toBe(30000);
    const q2 = await getVatReport(T.ctx, { year: 2025, quarter: 2 });
    expect(q2.grids).toMatchObject({ '44': 0, '48': 30000 });
    expect(q2.intraListing.items).toMatchObject([{ vatId: 'DE123456789', code: 'S', amountCents: -30000 }]);
  });

  it('the files need a closed period', async () => {
    for (const kind of ['intervat_vat_return', 'intervat_intra_listing'] as const) {
      await expect(requestExport(T.ctx, { kind, year: 2025, quarter: 1 })).rejects.toThrow(/Sluit eerst kwartaal 1 2025 af/);
    }
    await expect(requestExport(T.ctx, { kind: 'intervat_client_listing', year: 2999 })).rejects.toThrow(/nog niet voorbij/);
  });

  it('the VAT return, the intra-Community listing and the customer listing', async () => {
    await closeVatPeriod(T.ctx, { year: 2025, quarter: 1 });
    const ret = await xmlOf(T.ctx, { kind: 'intervat_vat_return', year: 2025, quarter: 1 });
    expect(ret).toMatchObject({ filename: 'btw-aangifte-2025-Q1.xml', mimeType: 'application/xml' });
    for (const s of ['<VATNumber>0999999922</VATNumber>', 'GridNumber="3">650.00<', 'GridNumber="44">300.00<', 'GridNumber="54">136.50<', 'GridNumber="71">136.50<']) expect(ret.xml).toContain(s);

    const intra = await xmlOf(T.ctx, { kind: 'intervat_intra_listing', year: 2025, quarter: 1 });
    expect(intra.filename).toBe('ic-opgave-2025-Q1.xml');
    expect(intra.xml).toContain('issuedBy="DE">123456789<');

    const listing = await getClientListing(T.ctx, { year: 2025 });
    expect(listing).toMatchObject({ items: [{ vatId: 'BE0876543270', turnoverCents: 40000, vatCents: 8400 }], belowThreshold: 1 });
    const clients = await xmlOf(T.ctx, { kind: 'intervat_client_listing', year: 2025 });
    expect(clients.filename).toBe('klantenlisting-2025.xml');
    expect(clients.xml).toContain('ClientsNbr="1" TurnOverSum="400.00" VATAmountSum="84.00"');
  });

  it('states that there is no customer listing only in the last return of the year', async () => {
    await expect(requestExport(T.ctx, { kind: 'intervat_vat_return', year: 2025, quarter: 1, noClientListing: true })).rejects.toThrow(/laatste aangifte/);
  });
});
