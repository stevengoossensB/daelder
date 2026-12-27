import { randomUUID } from 'node:crypto';
import { type Client } from '@modelcontextprotocol/client';
import { ownerDb } from '../../src/db/admin';
import { createAdministration } from '../../src/db/seed';
import { completeOnboarding } from '../../src/services/administration';
import { createBankAccount } from '../../src/services/bank';
import { type Ctx } from '../../src/services/context';
import { postManualEntry } from '../../src/services/manual-entries';
import { type PurchaseDocument } from '../../src/services/purchases';
import { finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { ingCsv } from './bank';
import { accountId, createUser, ownerUrl, vatCodeId } from './db';
import { answer, extractorAnswers, pdfBytes } from './purchases';
import { callTool } from './without-vat';

/**
 * The fixed test administrations of phase 15: a stichting without VAT returns and a vereniging with them, two fiscal
 * years each. Invented; the outcomes are worked out by hand in tests/fixtures/verwacht/stichting-zonder-btw.json and
 * vereniging-met-btw.json. Everything goes through the MCP client, except what only the app can do.
 */

type Booking = 'vat' | { account: string } | { repay: string } | { sale: string } | { purchase: string };
/** An amount on the account for advances names the person. */
type Line = [account: string, cents: number, person?: string];

interface YearSpec {
  /** Net amounts and VAT. `advancedBy`: who paid it in advance. */
  purchases?: { ref: string; date: string; account: string; net: number; vat: number; advancedBy?: string }[];
  sales?: { ref: string; date: string; account: string; net: number }[];
  /** Every date once: that is how a transaction is found again. */
  bank: { date: string; cents: number; booking: Booking }[];
  manual?: { date: string; description: string; lines: Line[] }[];
}

export interface FoundationSpec {
  name: string;
  vatPeriod: 'quarter' | 'none';
  people: string[];
  years: Record<2024 | 2025, YearSpec>;
}

const IBAN = 'NL13TEST0123456789';

export const STICHTING: FoundationSpec = {
  name: 'Test Stichting',
  vatPeriod: 'none',
  people: ['Hanna Bestuur', 'Ivo Vrijwilliger'],
  years: {
    2024: {
      purchases: [
        { ref: 'K1', date: '2024-02-10', account: '4750', net: 10000, vat: 2100, advancedBy: 'Hanna Bestuur' },
        { ref: 'K2', date: '2024-03-05', account: '4200', net: 3000, vat: 630, advancedBy: 'Ivo Vrijwilliger' },
        { ref: 'K3', date: '2024-04-01', account: '4750', net: 50000, vat: 10500 },
      ],
      bank: [
        { date: '2024-01-05', cents: 500000, booking: { account: '8210' } },
        { date: '2024-02-01', cents: 200000, booking: { account: '8220' } },
        { date: '2024-03-01', cents: -12100, booking: { repay: 'Hanna Bestuur' } },
        { date: '2024-04-10', cents: -60500, booking: { purchase: 'K3' } },
        { date: '2024-05-01', cents: -2000, booking: { repay: 'Ivo Vrijwilliger' } },
        { date: '2024-06-01', cents: 75000, booking: { account: '8230' } },
        { date: '2024-12-31', cents: -1250, booking: { account: '4520' } },
      ],
      manual: [{ date: '2024-12-31', description: 'Bestuursbesluit reserve en fonds', lines: [['0800', 150000], ['0810', -100000], ['0820', -50000]] }],
    },
    2025: {
      purchases: [
        { ref: 'K4', date: '2025-02-01', account: '4750', net: 400000, vat: 84000 },
        { ref: 'K5', date: '2025-03-01', account: '4220', net: 2000, vat: 420, advancedBy: 'Ivo Vrijwilliger' },
      ],
      bank: [
        { date: '2025-01-10', cents: 100000, booking: { account: '8210' } },
        { date: '2025-02-15', cents: -484000, booking: { purchase: 'K4' } },
        { date: '2025-04-01', cents: -4050, booking: { repay: 'Ivo Vrijwilliger' } },
        { date: '2025-06-01', cents: 25000, booking: { account: '8230' } },
        { date: '2025-12-31', cents: -1250, booking: { account: '4520' } },
      ],
      manual: [{ date: '2025-12-31', description: 'Besteed uit fonds', lines: [['0820', 30000], ['0800', -30000]] }],
    },
  },
};

export const VERENIGING: FoundationSpec = {
  name: 'Test Vereniging',
  vatPeriod: 'quarter',
  people: ['Joke Penning', 'Kees Lid'],
  years: {
    2024: {
      purchases: [
        { ref: 'K1', date: '2024-02-01', account: '4750', net: 20000, vat: 4200, advancedBy: 'Joke Penning' },
        { ref: 'K2', date: '2024-03-01', account: '0100', net: 90000, vat: 18900 },
      ],
      sales: [{ ref: 'S1', date: '2024-04-01', account: '8200', net: 1000000 }, { ref: 'S2', date: '2024-07-01', account: '8230', net: 50000 }],
      bank: [
        { date: '2024-01-05', cents: 300000, booking: { account: '8210' } },
        { date: '2024-03-10', cents: -108900, booking: { purchase: 'K2' } },
        { date: '2024-03-15', cents: -24200, booking: { repay: 'Joke Penning' } },
        { date: '2024-04-20', cents: 1210000, booking: { sale: 'S1' } },
        { date: '2024-05-10', cents: 23100, booking: 'vat' },
        { date: '2024-07-20', cents: 60500, booking: { sale: 'S2' } },
        { date: '2024-07-30', cents: -210000, booking: 'vat' },
        { date: '2024-10-30', cents: -10500, booking: 'vat' },
        { date: '2024-12-31', cents: -3553, booking: { account: '4520' } },
      ],
      manual: [
        { date: '2024-10-01', description: 'Naar bestemmingsreserve', lines: [['0800', 400000], ['0810', -400000]] },
        { date: '2024-12-31', description: 'Afschrijving', lines: [['4800', 18000], ['0110', -18000]] },
      ],
    },
    2025: {
      purchases: [
        { ref: 'K3', date: '2025-03-01', account: '4750', net: 600000, vat: 126000 },
        { ref: 'K4', date: '2025-05-01', account: '4200', net: 10040, vat: 2108, advancedBy: 'Kees Lid' },
      ],
      sales: [{ ref: 'S3', date: '2025-02-01', account: '8200', net: 400000 }],
      bank: [
        { date: '2025-02-20', cents: 484000, booking: { sale: 'S3' } },
        { date: '2025-03-15', cents: -726000, booking: { purchase: 'K3' } },
        { date: '2025-04-20', cents: 42000, booking: 'vat' },
        { date: '2025-07-20', cents: 2200, booking: 'vat' },
        { date: '2025-09-01', cents: -5000, booking: { repay: 'Kees Lid' } },
        { date: '2025-12-31', cents: -3553, booking: { account: '4520' } },
      ],
      manual: [
        { date: '2025-12-31', description: 'Uit bestemmingsreserve', lines: [['0810', 150000], ['0800', -150000]] },
        { date: '2025-12-31', description: 'Afschrijving', lines: [['4800', 18000], ['0110', -18000]] },
      ],
    },
  },
};

let key = 0;
const write = (args: Record<string, unknown>) => ({ ...args, idempotency_key: `stichting-${++key}` });
const euros = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

/** A new stichting or vereniging after the onboarding, as `create-user --administration` and the setup make it. */
export async function createFoundation(spec: Pick<FoundationSpec, 'name' | 'vatPeriod'>): Promise<Ctx> {
  const userId = await createUser(spec.name);
  const { db, close } = ownerDb(ownerUrl());
  let administrationId: string;
  try {
    administrationId = await db.transaction((tx) => createAdministration(tx, { name: 'Nieuw', ownerUserId: userId, legalForm: null }));
  } finally {
    await close();
  }
  const ctx: Ctx = { userId, administrationId, source: 'ui', requestId: randomUUID() };
  await completeOnboarding(ctx, {
    legalForm: 'foundation_or_association', vatPeriod: spec.vatPeriod, name: spec.name, addressLine1: 'Kanaalweg 1', postalCode: '3526 KL', city: 'Utrecht', kvkNumber: '12345678',
    ...(spec.vatPeriod === 'quarter' ? { vatId: 'NL123456789B01' } : {}), iban: 'NL91ABNA0417164300', bookkeepingStartDate: '2024-01-01',
  });
  return ctx;
}

/** The contacts by name, through MCP. */
export async function contactIds(client: Client): Promise<Map<string, string>> {
  const { items } = await callTool<{ items: { id: string; companyName: string }[] }>(client, 'list_contacts', {});
  return new Map(items.map((c) => [c.companyName, c.id]));
}

export async function createPeople(client: Client, names: readonly string[]): Promise<void> {
  for (const name of names) await callTool(client, 'create_contact', write({ company_name: name, is_customer: false }));
}

/** A booked purchase document, not paid. */
export async function bookPurchase(ctx: Ctx, client: Client, p: { ref: string; date: string; account: string; net: number; vat: number }, withVat: boolean): Promise<string> {
  extractorAnswers(answer({
    supplier: { name: `Leverancier ${p.ref}`, vat_id: null, kvk_number: null, country_code: 'NL', iban: null }, invoice_number: p.ref, invoice_date: p.date, due_date: null, description: p.ref,
    total_amount: euros(p.net + p.vat), vat_lines: [{ rate_percent: '21', base_amount: euros(p.net), vat_amount: euros(p.vat) }],
  }));
  const d = await callTool<PurchaseDocument>(client, 'upload_purchase_document', write({ filename: `${p.ref}.pdf`, content_base64: Buffer.from(pdfBytes()).toString('base64') }));
  await callTool(client, 'update_purchase_document_draft', write({
    id: d.id,
    new_supplier: { company_name: `Leverancier ${p.ref}`, country_code: 'NL' },
    lines: [{ description: p.ref, ledger_account_id: await accountId(ctx.administrationId, p.account), amount_cents: withVat ? p.net : p.net + p.vat, ...(withVat ? { vat_code_id: await vatCodeId(ctx.administrationId, 'I21') } : {}) }],
  }));
  await callTool(client, 'book_purchase_document', write({ id: d.id }));
  return d.id;
}

/** Books one fiscal year, up to its closing. */
export async function bookFoundationYear(ctx: Ctx, client: Client, spec: FoundationSpec, year: 2024 | 2025): Promise<void> {
  const account = (code: string) => accountId(ctx.administrationId, code);
  if (year === 2024) await createPeople(client, spec.people);
  const people = await contactIds(client);
  const y = spec.years[year];
  const documents = new Map<string, string>();
  for (const p of y.purchases ?? []) {
    const id = await bookPurchase(ctx, client, p, spec.vatPeriod === 'quarter');
    if (p.advancedBy) await callTool(client, 'register_private_payment', write({ id, date: p.date, contact_id: people.get(p.advancedBy) }));
    documents.set(p.ref, id);
  }
  for (const s of y.sales ?? []) {
    const customer = await callTool<{ id: string }>(client, 'create_contact', write({ company_name: `Lid ${s.ref}`, address_line1: 'Marktplein 2', postal_code: '2801 AA', city: 'Gouda', country_code: 'NL' }));
    const draft = await callTool<{ id: string }>(client, 'create_sales_invoice_draft', write({
      contact_id: customer.id, invoice_date: s.date,
      lines: [{ description: 'Bijdrage', unit_price_cents: s.net, revenue_account_id: await account(s.account), vat_code_id: await vatCodeId(ctx.administrationId, 'V21') }],
    }));
    await finalizeSalesInvoice(ctx, { id: draft.id });
    documents.set(s.ref, draft.id);
  }
  const booking = async (b: Booking) => {
    if (b === 'vat') return { type: 'vat_payment' };
    if ('repay' in b) return { type: 'repay_advance', contact_id: people.get(b.repay) };
    if ('account' in b) return { type: 'direct', ledger_account_id: await account(b.account) };
    return 'sale' in b
      ? { type: 'match', items: [{ kind: 'sales_invoice', id: documents.get(b.sale) }] }
      : { type: 'match', items: [{ kind: 'purchase_document', id: documents.get(b.purchase) }] };
  };
  if (year === 2024) await createBankAccount(ctx, { iban: IBAN, name: 'Betaalrekening', ledgerAccountId: await account('1000') });
  const csv = ingCsv(IBAN, y.bank.map((b) => ({ date: b.date, amountCents: b.cents, name: 'Tegenpartij' })), 0);
  await callTool(client, 'import_bank_file', write({ filename: `bank-${year}.csv`, content_base64: Buffer.from(csv).toString('base64') }));
  const { items } = await callTool<{ items: { id: string; bookingDate: string }[] }>(client, 'list_bank_transactions', { status: 'unprocessed' });
  for (const b of y.bank) await callTool(client, 'book_bank_transaction', write({ id: items.find((i) => i.bookingDate === b.date)!.id, booking: await booking(b.booking) }));
  for (const m of y.manual ?? []) await postLines(ctx, client, m.date, m.description, m.lines);
}

/** A memoriaal: the draft through MCP, posted as in the app. */
export async function postLines(ctx: Ctx, client: Client, date: string, description: string, spec: readonly Line[]): Promise<string> {
  const people = await contactIds(client);
  const lines = [];
  for (const [code, cents, person] of spec) lines.push({ ledger_account_id: await accountId(ctx.administrationId, code), amount_cents: cents, ...(person ? { contact_id: people.get(person) } : {}) });
  const draft = await callTool<{ id: string }>(client, 'create_manual_entry_draft', write({ date, description, lines }));
  await postManualEntry(ctx, { id: draft.id });
  return draft.id;
}
