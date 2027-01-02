import '../helpers/storage';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { insertJournalEntry } from '../../src/db/journal-store';
import { setExtractor } from '../../src/lib/extraction';
import { updateAdministration } from '../../src/services/administration';
import { closeVatQuarter } from '../../src/services/closing';
import { createContact, updateContact } from '../../src/services/contacts';
import { type ManualEntryLineInput, createManualEntryDraft, getManualEntry, postManualEntry, reverseManualEntry, updateManualEntryDraft } from '../../src/services/manual-entries';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { getIcpList, getVatReport } from '../../src/services/reports';
import { accountId, asOwner, createTenant, ownerUrl, vatCodeId } from '../helpers/db';
import { createFoundation } from '../helpers/foundation';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, dutchCustomer, finalInvoice, germanCustomer } from '../helpers/sales';
import { attempt } from '../helpers/vat-corrections';

// A memoriaal line with a VAT code that asks for the VAT id of the customer names that customer, and the ICP list
// shows the VAT id as it was when the entry was posted.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type Line = { account: string; cents: number; code?: string; contactId?: string; purchaseDocumentId?: string; salesInvoiceId?: string };
afterEach(() => setExtractor(null));

const [Q1, Q2] = [{ year: 2026, quarter: 1 }, { year: 2026, quarter: 2 }];

const toInput = (t: Pick<Tenant, 'administrationId'>, lines: Line[]): Promise<ManualEntryLineInput[]> =>
  Promise.all(
    lines.map(async ({ account, cents, code, ...refs }) => ({ ledgerAccountId: await accountId(t.administrationId, account), amountCents: cents, ...(code ? { vatCodeId: await vatCodeId(t.administrationId, code) } : {}), ...refs })),
  );
const draft = async (t: Pick<Tenant, 'administrationId' | 'ctx'>, lines: Line[], { date = '2026-05-10', corrects }: { date?: string; corrects?: typeof Q1 } = {}) =>
  createManualEntryDraft(t.ctx, { date, description: 'Dienst naar het buitenland', correctsQuarter: corrects, lines: await toInput(t, lines) });
const post = async (...args: Parameters<typeof draft>) => postManualEntry(args[0].ctx, { id: (await draft(...args)).id });
const service = (cents: number, contactId?: string, code = 'VEUD'): Line[] => [{ account: '0510', cents }, { account: '8000', cents: -cents, code, contactId }];

const french = (t: Tenant) => createContact(t.ctx, { companyName: 'Client SARL', addressLine1: '1 rue de Rivoli', postalCode: '75001', city: 'Paris', countryCode: 'FR', vatId: 'FR12345678901' });
const icp = async (t: Tenant, q = Q2) => (await getIcpList(t.ctx, q)).items.map((i) => [i.vatId, i.name, i.servicesCents]);
const corrections = async (t: Tenant, q = Q2) => (await getIcpList(t.ctx, q)).corrections.map((c) => [c.quarter, c.vatId, c.servicesCents]);
const kept = async (t: Tenant, entryId: string | null) =>
  (await asOwner<{ vat_id: string | null }>('select customer_vat_id as vat_id from journal_lines where administration_id = $1 and entry_id = $2 order by line_no', [t.administrationId, entryId])).rows.map((r) => r.vat_id);

/** An entry as it was posted before the VAT id was kept with the line; `corrects` is the first day of the quarter. */
async function postedBefore(t: Tenant, lines: Line[], { date = '2026-05-10', corrects }: { date?: string; corrects?: string } = {}) {
  const input = await toInput(t, lines);
  const { db, close } = ownerDb(ownerUrl());
  try {
    return await db.transaction(async (tx) => {
      const { id } = await insertJournalEntry(tx, t.administrationId, {
        date, description: 'Van eerder', sourceType: 'manual', createdVia: 'system',
        lines: input.map((l, i) => ({ ...l, ...(lines[i]!.code === 'VEUD' ? { vatRubric: '3b' as const, vatComponent: 'base' as const } : {}) })),
      });
      if (corrects) await tx.execute(sql`insert into vat_corrections (administration_id, entry_id, period_start, rubric_3b_period_start) values (${t.administrationId}, ${id}, ${corrects}, ${corrects})`);
      return id;
    });
  } finally {
    await close();
  }
}

/** A booked receipt of EUR 121 of a supplier with a VAT id in the EU. */
async function receipt(t: Tenant) {
  extractorAnswers(answer({ invoice_date: '2026-05-02', due_date: '2026-05-02' }));
  const doc = await uploadPurchaseDocument(t.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
  const supplier = await createContact(t.ctx, { companyName: 'Leverancier AG', countryCode: 'AT', vatId: 'ATU12345678', isCustomer: false, isSupplier: true });
  await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, contactId: supplier.id });
  return bookPurchaseDocument(t.ctx, { id: doc.id });
}

describe('posting', () => {
  it('asks for the customer of a service to another EU country, and a draft can wait for it', async () => {
    const t = await createTenant('Memoriaal zonder klant');
    const d = await draft(t, service(50000));
    await expect(postManualEntry(t.ctx, { id: d.id })).rejects.toMatchObject({ code: 'validation', message: 'Regel 2: Btw-code VEUD vraagt het btw-id van de klant. Kies bij deze regel de klant.', details: { code: 'customer_missing', line: 1 } });
    const german = await germanCustomer(t.ctx);
    await updateContact(t.ctx, { id: german.id, vatId: null });
    await updateManualEntryDraft(t.ctx, { id: d.id, lines: await toInput(t, service(50000, german.id)) });
    await expect(postManualEntry(t.ctx, { id: d.id })).rejects.toMatchObject({ code: 'validation', message: 'Regel 2: Btw-code VEUD vraagt het btw-id van de klant, en bij Kunde GmbH staat er geen. Vul het in bij het contact.' });
    expect((await getManualEntry(t.ctx, d.id)).status).toBe('draft');
    await updateContact(t.ctx, { id: german.id, vatId: 'DE123456789' });
    const posted = await postManualEntry(t.ctx, { id: d.id });
    expect(posted.lines[1]).toMatchObject({ contactId: german.id });
    expect(await kept(t, posted.journalEntryId)).toEqual([null, 'DE123456789']);
    expect(await icp(t)).toEqual([['DE123456789', 'Kunde GmbH', 50000]]);
    expect((await getVatReport(t.ctx, Q2)).notices.map((n) => n.code)).toEqual([]);
  });

  it('asks it for domestic reverse charge too, and refuses a customer on any other line', async () => {
    const t = await createTenant('Memoriaal verlegd');
    const german = await germanCustomer(t.ctx);
    const dutch = await dutchCustomer(t.ctx, { vatId: 'NL123456789B01' });
    await expect(post(t, service(50000, undefined, 'VVERL'))).rejects.toThrow('Regel 2: Btw-code VVERL vraagt het btw-id van de klant.');
    await expect(post(t, service(50000, german.id, 'VVERL'))).rejects.toThrow('Regel 2: Btw verlegd binnen Nederland kan alleen als het btw-id van de klant met NL begint.');
    await expect(post(t, service(50000, dutch.id))).rejects.toThrow('Regel 2: Diensten met btw verlegd naar de EU vereisen een klant in een ander EU-land.');
    expect(await kept(t, (await post(t, service(50000, dutch.id, 'VVERL'))).journalEntryId)).toEqual([null, 'NL123456789B01']);
    for (const code of ['V0', undefined]) await expect(draft(t, [{ account: '0510', cents: 100 }, { account: '8000', cents: -100, code, contactId: dutch.id }])).rejects.toThrow('Regel 2: Alleen een regel met een btw-code die het btw-id van de klant vraagt, noemt een klant');
    expect(await icp(t)).toEqual([]);
  });

  it('does not know the customer of another administration', async () => {
    const [t, other] = [await createTenant('Memoriaal klant A'), await createTenant('Memoriaal klant B')];
    const { id } = await germanCustomer(other.ctx);
    await expect(draft(t, service(50000, id))).rejects.toMatchObject({ code: 'validation', message: 'Een contact van de memoriaalboeking bestaat niet in deze administratie.' });
  });

  it('in a foundation a line names a person for an advance, and a customer with such a code', async () => {
    const ctx = await createFoundation({ name: 'Stichting met diensten', vatPeriod: 'quarter' });
    const t = { ctx, administrationId: ctx.administrationId };
    const hanna = (await createContact(ctx, { companyName: 'Hanna', isCustomer: false })).id;
    const german = (await germanCustomer(ctx)).id;
    const lines: Line[] = [{ account: '4750', cents: 2500 }, { account: '1650', cents: -2500, contactId: hanna }, { account: '1100', cents: 100 }, { account: '8210', cents: -100, code: 'VEUD', contactId: german }];
    await expect(post(t, lines.map((l) => (l.account === '4750' ? { ...l, contactId: hanna } : l)).filter((l) => l.account !== '1100' && l.account !== '8210'))).rejects.toThrow('Regel 1: Alleen een regel op de rekening voor voorgeschoten bedragen');
    await expect(post(t, lines.map((l) => (l.account === '1100' ? { ...l, account: '4750' } : l.account === '8210' ? { ...l, contactId: undefined } : l)))).rejects.toThrow('Regel 4: Btw-code VEUD vraagt');
    const posted = await post(t, lines.map((l) => (l.account === '1100' ? { ...l, account: '4750' } : l)));
    expect(posted.lines.map((l) => l.contactId ?? null)).toEqual([null, hanna, null, german]);
    expect(await kept({ ...t } as Tenant, posted.journalEntryId)).toEqual([null, null, null, 'DE123456789']);
  });
});

describe('the ICP list', () => {
  it('keeps the VAT id of the day of posting, also for the reversal, when the contact changes', async () => {
    const t = await createTenant('ICP bewaard btw-id');
    const { id } = await germanCustomer(t.ctx);
    const first = await post(t, service(50000, id));
    const second = await post(t, service(20000, id));
    await updateContact(t.ctx, { id, vatId: 'DE987654321' });
    expect(await icp(t)).toEqual([['DE123456789', 'Kunde GmbH', 70000]]);
    await updateContact(t.ctx, { id, vatId: null });
    const reversed = await reverseManualEntry(t.ctx, { id: second.id, date: '2026-05-11' });
    expect(await kept(t, reversed.reversalEntryId)).toEqual([null, 'DE123456789']);
    expect(await icp(t)).toEqual([['DE123456789', 'Kunde GmbH', 50000]]);
    await reverseManualEntry(t.ctx, { id: first.id, date: '2026-05-11' });
    expect(await icp(t)).toEqual([['DE123456789', 'Kunde GmbH', 0]]);
  });

  it('a correction that moves an amount to another customer gives a line for each', async () => {
    const t = await createTenant('ICP verplaatst');
    const [german, other] = [(await germanCustomer(t.ctx)).id, (await french(t)).id];
    await closeVatQuarter(t.ctx, Q1);
    const move: Line[] = [{ account: '8000', cents: 10000, code: 'VEUD', contactId: german }, { account: '8000', cents: -10000, code: 'VEUD', contactId: other }];
    const m = await post(t, move, { corrects: Q1 });
    expect(await corrections(t)).toEqual([[1, 'DE123456789', -10000], [1, 'FR12345678901', 10000]]);
    expect((await getIcpList(t.ctx, Q2)).items).toEqual([]);
    await updateContact(t.ctx, { id: other, vatId: 'FR99999999999' });
    await reverseManualEntry(t.ctx, { id: m.id, date: '2026-05-11', vatCorrection: true });
    expect(await corrections(t)).toEqual([]);
  });

  it('shows the customer, not the supplier of another line', async () => {
    const t = await createTenant('ICP met inkoopstuk');
    const doc = await receipt(t);
    const german = (await germanCustomer(t.ctx)).id;
    await post(t, [{ account: '1600', cents: 12100, purchaseDocumentId: doc.id }, { account: '8000', cents: -12100, code: 'VEUD', contactId: german }]);
    expect(await icp(t)).toEqual([['DE123456789', 'Kunde GmbH', 12100]]);
  });
});

describe('an entry from before the VAT id was kept', () => {
  it('takes the contact of the line, then that of a debtors line, with the VAT id of today', async () => {
    const t = await createTenant('ICP van eerder');
    await completeSeller(t.ctx);
    const german = (await germanCustomer(t.ctx)).id;
    const other = (await french(t)).id;
    const invoice = await finalInvoice(t.ctx, other, { amountCents: 30000, invoiceDate: '2026-05-01' });
    const debtors = { account: '1100', cents: 5000, salesInvoiceId: invoice.id, contactId: other };
    await postedBefore(t, [debtors, { account: '8000', cents: -5000, code: 'VEUD' }]);
    expect(await icp(t)).toEqual([['FR12345678901', 'Client SARL', 5000]]);
    await postedBefore(t, [debtors, { account: '8000', cents: -5000, code: 'VEUD', contactId: german }]);
    expect(await icp(t)).toEqual([['DE123456789', 'Kunde GmbH', 5000], ['FR12345678901', 'Client SARL', 5000]]);
    await updateContact(t.ctx, { id: other, vatId: 'FR99999999999' });
    expect(await icp(t)).toEqual([['DE123456789', 'Kunde GmbH', 5000], ['FR99999999999', 'Client SARL', 5000]]);
  });

  it('never takes a supplier or a person who paid in advance, and the report asks for the VAT id', async () => {
    const t = await createTenant('ICP zonder leverancier');
    await updateAdministration(t.ctx, { bookkeepingStartDate: '2026-01-01' });
    const doc = await receipt(t);
    await closeVatQuarter(t.ctx, Q1);
    const creditors = { account: '1600', cents: 7000, purchaseDocumentId: doc.id, contactId: doc.contactId! };
    await postedBefore(t, [creditors, { account: '8000', cents: -7000, code: 'VEUD' }]);
    expect(await icp(t)).toEqual([[null, null, 7000]]);
    await postedBefore(t, [{ ...creditors, cents: -1500 }, { account: '8000', cents: 1500, code: 'VEUD' }], { corrects: '2026-01-01' });
    expect(await corrections(t)).toEqual([[1, null, -1500]]);
    expect((await getVatReport(t.ctx, Q2)).notices.map((n) => n.code)).toEqual(['icp_missing_vat_id']);

    const ctx = await createFoundation({ name: 'ICP zonder persoon', vatPeriod: 'quarter' });
    const f = { ctx, administrationId: ctx.administrationId } as Tenant;
    const hanna = (await createContact(ctx, { companyName: 'Hanna', countryCode: 'DE', vatId: 'DE123456789', isCustomer: false })).id;
    await postedBefore(f, [{ account: '1650', cents: 4000, contactId: hanna }, { account: '8210', cents: -4000, code: 'VEUD' }]);
    expect(await icp(f)).toEqual([[null, null, 4000]]);
  });
});

it('the database keeps a VAT id only on a line with a VAT code and a contact', async () => {
  const t = await createTenant('Database btw-id klant');
  const { id } = await germanCustomer(t.ctx);
  const [deposits, revenue, code] = [await accountId(t.administrationId, '0510'), await accountId(t.administrationId, '8000'), await vatCodeId(t.administrationId, 'VEUD')];
  const insert = (contactId: string | null, vatCode: string | null) =>
    attempt(t, async (c) => {
      const { rows } = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 9001, '2026-05-01', '2026-05-01', 'x', 'manual', 'ui') returning id`, [t.administrationId]);
      await c.query(
        `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_code_id, vat_rubric, vat_component, contact_id, customer_vat_id)
         values ($1, $2, 1, $3, 100, null, null, null, null, null), ($1, $2, 2, $4, -100, $5, $6, $7, $8, 'DE123456789')`,
        [t.administrationId, rows[0]!.id, deposits, revenue, vatCode, vatCode && '3b', vatCode && 'base', contactId],
      );
    });
  expect(await insert(id, code)).toBe('allowed');
  expect(await insert(null, code)).toMatch(/journal_lines_customer_vat_id_check/);
  expect(await insert(id, null)).toMatch(/journal_lines_customer_vat_id_check/);
});
