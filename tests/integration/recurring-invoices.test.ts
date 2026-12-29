import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { nextPeriod } from '../../src/core/recurring';
import { today } from '../../src/core/today';
import { listAuditLog } from '../../src/services/audit-log';
import { updateContact } from '../../src/services/contacts';
import { createRecurringInvoice, getRecurringInvoice, listRecurringInvoices, prepareRecurringInvoices, recurringWaiting, updateRecurringInvoice } from '../../src/services/recurring-invoices';
import { runRecurringRound } from '../../src/services/recurring-round';
import { createCreditNoteDraft, createSalesInvoiceDraft, deleteSalesInvoiceDraft, finalizeSalesInvoice, getSalesInvoice, listSalesInvoices } from '../../src/services/sales-invoices';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../helpers/belgium';
import { asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { completeSeller, draft, dutchCustomer, finalInvoice } from '../helpers/sales';

// BE74: recurring invoices are prepared as drafts, once per period, also after the app was off.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const NOW = today();
/** So many months before today, on the first of the month. */
const monthsAgo = (n: number) => nextPeriod(`${NOW.slice(0, 7)}-01`, -n, 1);

let NL: Tenant;
let customer: string;
beforeAll(async () => {
  NL = await createTenant('Terugkerend NL');
  await completeSeller(NL.ctx);
  customer = (await dutchCustomer(NL.ctx)).id;
});

/** As if the app was off since that day. */
async function offSince(id: string, date: string) {
  await asOwner(`update recurring_invoices set next_date = $2, day = $3 where id = $1`, [id, date, Number(date.slice(8))]);
}

const hosting = async (t = NL, contactId = customer) =>
  createSalesInvoiceDraft(t.ctx, {
    contactId,
    invoiceDate: '2026-01-05',
    reference: 'PO 12',
    notes: 'Voor {maand}',
    lines: [{ description: 'Hosting {maand}', quantityMilli: 1500, unitPriceCents: 3333, vatCodeId: await vatCodeId(t.administrationId, 'V21') }],
  });

describe('making one', () => {
  it('copies the customer, texts and lines of an invoice, and prepares nothing before the date', async () => {
    const inv = await hosting();
    const r = await createRecurringInvoice(NL.ctx, { invoiceId: inv.id, intervalMonths: 1, nextDate: '2099-01-31' });
    expect(r).toMatchObject({ contactId: customer, status: 'active', ended: false, intervalMonths: 1, nextDate: '2099-01-31', endDate: null, reference: 'PO 12', notes: 'Voor {maand}', subtotalCents: 5000, periods: [], lines: [{ description: 'Hosting {maand}', quantityMilli: 1500, unitPriceCents: 3333 }] });
    expect(await prepareRecurringInvoices(NL.ctx)).toEqual({ drafts: 0, problems: 0 });
    await updateRecurringInvoice(NL.ctx, { id: r.id, status: 'stopped' });
  });

  it('refuses a date in the past, an end before the start, a credit note and an invoice without lines', async () => {
    const inv = await finalInvoice(NL.ctx, customer);
    const base = { invoiceId: inv.id, intervalMonths: 1, nextDate: NOW };
    await expect(createRecurringInvoice(NL.ctx, { ...base, nextDate: '2020-01-01' })).rejects.toThrow('verleden');
    await expect(createRecurringInvoice(NL.ctx, { ...base, nextDate: '2099-02-01', endDate: '2099-01-01' })).rejects.toThrow('einddatum');
    await expect(createRecurringInvoice(NL.ctx, { ...base, intervalMonths: 0 })).rejects.toMatchObject({ code: 'validation' });
    await expect(createRecurringInvoice(NL.ctx, { ...base, invoiceId: (await createCreditNoteDraft(NL.ctx, { invoiceId: inv.id })).id })).rejects.toThrow('creditfactuur');
    await expect(createRecurringInvoice(NL.ctx, { ...base, invoiceId: (await createSalesInvoiceDraft(NL.ctx, { contactId: customer })).id })).rejects.toThrow('geen regels');
  });
});

describe('preparing', () => {
  it('makes one draft per missed period, never a second one, and shows which are late', async () => {
    const r = await createRecurringInvoice(NL.ctx, { invoiceId: (await hosting()).id, intervalMonths: 1, nextDate: NOW });
    await offSince(r.id, monthsAgo(2));
    // Two at once, as when the clock and the user do it together.
    const both = await Promise.all([prepareRecurringInvoices(NL.ctx), prepareRecurringInvoices(NL.ctx)]);
    expect(both.reduce((n, x) => n + x.drafts, 0)).toBe(3);
    expect(await prepareRecurringInvoices(NL.ctx)).toEqual({ drafts: 0, problems: 0 });

    const after = await getRecurringInvoice(NL.ctx, r.id);
    expect(after.nextDate).toBe(monthsAgo(-1));
    expect(after.periods.map((p) => [p.date, p.preparedOn, p.status, p.number])).toEqual([0, 1, 2].map((n) => [monthsAgo(n), NOW, 'draft', null]));
    const first = await getSalesInvoice(NL.ctx, after.periods[2]!.salesInvoiceId!);
    expect(first).toMatchObject({ status: 'draft', number: null, journalEntryId: null, invoiceDate: monthsAgo(2), reference: 'PO 12', subtotalCents: 5000, vatCents: 1050, totalCents: 6050 });
    const waiting = await recurringWaiting(NL.ctx);
    expect(waiting.drafts[0]).toEqual({ salesInvoiceId: first.id, contactName: 'Klant BV', date: monthsAgo(2), late: true });

    // The user makes it final, with the month of that period in the text. It is then no longer waiting.
    const final = await finalizeSalesInvoice(NL.ctx, { id: first.id });
    expect(final.lines[0]!.description).not.toContain('{');
    expect((await recurringWaiting(NL.ctx)).drafts).toHaveLength(2);
    expect((await getRecurringInvoice(NL.ctx, r.id)).periods[2]).toMatchObject({ number: final.number, status: 'final' });

    // A draft that was deleted does not come back, and its period cannot be chosen again.
    await deleteSalesInvoiceDraft(NL.ctx, { id: after.periods[0]!.salesInvoiceId! });
    expect(await prepareRecurringInvoices(NL.ctx)).toEqual({ drafts: 0, problems: 0 });
    expect((await getRecurringInvoice(NL.ctx, r.id)).periods[0]).toMatchObject({ date: monthsAgo(0), salesInvoiceId: null, status: null });
    await asOwner(`update recurring_invoice_periods set period_date = $2 where recurring_invoice_id = $1 and period_date = $3`, [r.id, '2098-01-01', monthsAgo(0)]);
    await expect(updateRecurringInvoice(NL.ctx, { id: r.id, nextDate: '2098-01-01' })).rejects.toThrow('al een concept');
    await updateRecurringInvoice(NL.ctx, { id: r.id, status: 'stopped' });
  });

  it('stops at the end date, and does nothing while paused', async () => {
    const r = await createRecurringInvoice(NL.ctx, { invoiceId: (await hosting()).id, intervalMonths: 1, nextDate: NOW, endDate: '2099-01-01' });
    await updateRecurringInvoice(NL.ctx, { id: r.id, status: 'paused' });
    await offSince(r.id, monthsAgo(3));
    expect(await prepareRecurringInvoices(NL.ctx)).toEqual({ drafts: 0, problems: 0 });
    // What fell in the break is not invoiced afterwards.
    const resumed = await updateRecurringInvoice(NL.ctx, { id: r.id, status: 'active' });
    expect(resumed.nextDate >= NOW).toBe(true);
    expect(resumed.periods).toEqual([]);

    await offSince(r.id, monthsAgo(3));
    await asOwner(`update recurring_invoices set end_date = $2 where id = $1`, [r.id, monthsAgo(2)]);
    expect(await prepareRecurringInvoices(NL.ctx)).toEqual({ drafts: 2, problems: 0 });
    expect(await getRecurringInvoice(NL.ctx, r.id)).toMatchObject({ ended: true, status: 'active' });
    expect(await prepareRecurringInvoices(NL.ctx)).toEqual({ drafts: 0, problems: 0 });
    await updateRecurringInvoice(NL.ctx, { id: r.id, status: 'stopped' });
    await expect(updateRecurringInvoice(NL.ctx, { id: r.id, status: 'active' })).rejects.toThrow('gestopt');
  });

  it('uses changed lines from the next period on', async () => {
    const r = await createRecurringInvoice(NL.ctx, { invoiceId: (await hosting()).id, intervalMonths: 3, nextDate: NOW });
    await prepareRecurringInvoices(NL.ctx);
    await updateRecurringInvoice(NL.ctx, { id: r.id, lines: [{ ...r.lines[0]!, unitPriceCents: 4000 }] });
    await offSince(r.id, monthsAgo(0));
    await asOwner(`delete from recurring_invoice_periods where recurring_invoice_id = $1`, [r.id]);
    await prepareRecurringInvoices(NL.ctx);
    const [p] = (await getRecurringInvoice(NL.ctx, r.id)).periods;
    expect((await getSalesInvoice(NL.ctx, p!.salesInvoiceId!)).subtotalCents).toBe(6000);
    await expect(updateRecurringInvoice(NL.ctx, { id: r.id, lines: [] })).rejects.toMatchObject({ code: 'validation' });
    await updateRecurringInvoice(NL.ctx, { id: r.id, status: 'stopped' });
  });

  it('says why a draft could not be made, once, and goes on with the others', async () => {
    const t = await createBelgianTenant('Terugkerend BE');
    await completeBelgianSeller(t.ctx);
    const gone = await belgianCustomer(t.ctx, { companyName: 'Weg BV' });
    const good = await belgianCustomer(t.ctx);
    const a = await createRecurringInvoice(t.ctx, { invoiceId: (await draft(t.ctx, gone.id)).id, intervalMonths: 1, nextDate: NOW });
    const b = await createRecurringInvoice(t.ctx, { invoiceId: (await draft(t.ctx, good.id)).id, intervalMonths: 1, nextDate: NOW });
    await updateContact(t.ctx, { id: gone.id, archived: true });
    await runRecurringRound();
    await runRecurringRound();
    expect(await getRecurringInvoice(t.ctx, a.id)).toMatchObject({ nextDate: NOW, periods: [], problem: 'Dit contact is gearchiveerd.' });
    expect((await getRecurringInvoice(t.ctx, b.id)).periods).toMatchObject([{ date: NOW, status: 'draft' }]);
    expect(await recurringWaiting(t.ctx)).toMatchObject({ drafts: [{ late: false }], problems: [{ id: a.id }] });
    const log = (await listAuditLog(t.ctx, { limit: 100 })).items.filter((x) => x.action === 'recurring_invoice.prepare');
    expect(log).toHaveLength(2);
  });
});

describe('isolation', () => {
  it('one administration does not see, change or copy the invoices of another', async () => {
    const other = await createTenant('Terugkerend ander');
    const inv = await hosting();
    const r = await createRecurringInvoice(NL.ctx, { invoiceId: inv.id, intervalMonths: 1, nextDate: '2099-01-01' });
    expect(await listRecurringInvoices(other.ctx)).toEqual({ items: [] });
    await expect(getRecurringInvoice(other.ctx, r.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(updateRecurringInvoice(other.ctx, { id: r.id, status: 'stopped' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(createRecurringInvoice(other.ctx, { invoiceId: inv.id, intervalMonths: 1, nextDate: '2099-01-01' })).rejects.toMatchObject({ code: 'not_found' });
    expect((await listSalesInvoices(other.ctx)).items).toEqual([]);
    await inAppTransaction(other, async (c) => {
      for (const table of ['recurring_invoices', 'recurring_invoice_lines', 'recurring_invoice_periods']) expect((await c.query(`select id from ${table} where administration_id = $1`, [NL.administrationId])).rows).toEqual([]);
      await expect(c.query(`insert into recurring_invoices (administration_id, contact_id, interval_months, day, next_date, language) values ($1, $2, 1, 1, '2099-01-01', 'nl')`, [NL.administrationId, customer])).rejects.toThrow(/row-level security/);
    });
  });
});
