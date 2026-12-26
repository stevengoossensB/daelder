import { randomUUID } from 'node:crypto';
import { type Client } from '@modelcontextprotocol/client';
import { ownerDb } from '../../src/db/admin';
import { createAdministration } from '../../src/db/seed';
import { completeOnboarding } from '../../src/services/administration';
import { createBankAccount } from '../../src/services/bank';
import { closeVatQuarter } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { postManualEntry } from '../../src/services/manual-entries';
import { type Partner } from '../../src/services/partners';
import { type PurchaseDocument } from '../../src/services/purchases';
import { reopenPeriod } from '../../src/services/reopen';
import { finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { ingCsv } from './bank';
import { accountId, createUser, ownerUrl, vatCodeId } from './db';
import { answer, extractorAnswers, pdfBytes } from './purchases';
import { callTool } from './without-vat';

/**
 * The fixed test administrations of phase 14: a vof with two partners, one with three, and a maatschap without VAT
 * returns, two fiscal years each. Invented; the outcomes are worked out by hand in tests/fixtures/verwacht/vof-*.json
 * and maatschap-zonder-btw.json. Everything goes through the MCP client, except what only the app can do.
 */

type Booking = 'vat' | { partner: string } | { account: string } | { sale: string } | { purchase: string };

interface YearSpec {
  /** Net amounts and VAT. `paidBy`: the partner who paid it. */
  purchases?: { ref: string; date: string; account: string; net: number; vat: number; paidBy?: string }[];
  sales?: { ref: string; date: string; net: number }[];
  /** Every date once: that is how a transaction is found again. */
  bank: { date: string; cents: number; booking: Booking }[];
  manual?: { date: string; description: string; lines: [account: string, cents: number][] }[];
}

export interface PartnershipSpec {
  name: string;
  vatPeriod: 'quarter' | 'none';
  partners: { name: string; profitSharePpm: number }[];
  years: Record<2024 | 2025, YearSpec>;
}

const IBAN = 'NL13TEST0123456789';

export const TWO_PARTNERS: PartnershipSpec = {
  name: 'Test Vof Twee',
  vatPeriod: 'quarter',
  partners: [{ name: 'Anna Voorbeeld', profitSharePpm: 600000 }, { name: 'Bram Voorbeeld', profitSharePpm: 400000 }],
  years: {
    2024: {
      purchases: [
        { ref: 'K1', date: '2024-02-01', account: '4220', net: 10000, vat: 2100, paidBy: 'Bram Voorbeeld' },
        { ref: 'K2', date: '2024-03-01', account: '0100', net: 100000, vat: 21000 },
      ],
      sales: [{ ref: 'S1', date: '2024-04-01', net: 2000000 }],
      bank: [
        { date: '2024-01-05', cents: 500000, booking: { partner: 'Anna Voorbeeld' } },
        { date: '2024-01-06', cents: 300000, booking: { partner: 'Bram Voorbeeld' } },
        { date: '2024-03-10', cents: -121000, booking: { purchase: 'K2' } },
        { date: '2024-04-20', cents: 2420000, booking: { sale: 'S1' } },
        { date: '2024-05-10', cents: 23100, booking: 'vat' },
        { date: '2024-06-01', cents: -150000, booking: { partner: 'Anna Voorbeeld' } },
        { date: '2024-06-15', cents: -200001, booking: { partner: 'Bram Voorbeeld' } },
        { date: '2024-07-30', cents: -420000, booking: 'vat' },
        { date: '2024-09-01', cents: -80000, booking: { account: '0913' } },
        { date: '2024-12-31', cents: -3553, booking: { account: '4520' } },
      ],
      manual: [
        { date: '2024-10-01', description: 'Inbreng kast', lines: [['0120', 40000], ['0920', -40000]] },
        { date: '2024-12-31', description: 'Afschrijving', lines: [['4800', 20000], ['0110', -20000]] },
      ],
    },
    2025: {
      purchases: [{ ref: 'K3', date: '2025-03-01', account: '4700', net: 800000, vat: 168000 }],
      sales: [{ ref: 'S2', date: '2025-02-01', net: 300000 }],
      bank: [
        { date: '2025-02-20', cents: 363000, booking: { sale: 'S2' } },
        { date: '2025-03-15', cents: -968000, booking: { purchase: 'K3' } },
        { date: '2025-04-20', cents: 105000, booking: 'vat' },
        { date: '2025-06-01', cents: -240000, booking: { partner: 'Anna Voorbeeld' } },
        { date: '2025-06-02', cents: -60000, booking: { account: '0923' } },
        { date: '2025-12-31', cents: -3553, booking: { account: '4520' } },
      ],
      manual: [{ date: '2025-12-31', description: 'Afschrijving', lines: [['4800', 20000], ['0110', -20000]] }],
    },
  },
};

export const THREE_PARTNERS: PartnershipSpec = {
  name: 'Test Vof Drie',
  vatPeriod: 'quarter',
  partners: [{ name: 'Carla Proef', profitSharePpm: 333333 }, { name: 'Dirk Proef', profitSharePpm: 333333 }, { name: 'Els Proef', profitSharePpm: 333334 }],
  years: {
    2024: {
      purchases: [{ ref: 'K1', date: '2024-05-01', account: '4500', net: 90000, vat: 18900, paidBy: 'Els Proef' }],
      sales: [{ ref: 'S1', date: '2024-04-01', net: 500000 }],
      bank: [
        { date: '2024-01-05', cents: 10000, booking: { partner: 'Carla Proef' } },
        { date: '2024-01-06', cents: 20000, booking: { partner: 'Dirk Proef' } },
        { date: '2024-04-20', cents: 605000, booking: { sale: 'S1' } },
        { date: '2024-07-30', cents: -86100, booking: 'vat' },
        { date: '2024-08-01', cents: -70000, booking: { partner: 'Dirk Proef' } },
        { date: '2024-08-02', cents: -5000, booking: { account: '0933' } },
      ],
    },
    2025: {
      purchases: [{ ref: 'K2', date: '2025-02-01', account: '4500', net: 10001, vat: 2100 }],
      bank: [
        { date: '2025-02-10', cents: -12101, booking: { purchase: 'K2' } },
        { date: '2025-04-20', cents: 2100, booking: 'vat' },
      ],
    },
  },
};

export const MAATSCHAP: PartnershipSpec = {
  name: 'Test Maatschap',
  vatPeriod: 'none',
  partners: [{ name: 'Fien Maat', profitSharePpm: 500000 }, { name: 'Gijs Maat', profitSharePpm: 500000 }],
  years: {
    2024: {
      purchases: [{ ref: 'K1', date: '2024-03-01', account: '4500', net: 5000, vat: 1050, paidBy: 'Gijs Maat' }],
      bank: [
        { date: '2024-01-02', cents: 100000, booking: { partner: 'Fien Maat' } },
        { date: '2024-01-03', cents: 50000, booking: { partner: 'Gijs Maat' } },
        { date: '2024-06-01', cents: 300000, booking: { account: '8000' } },
        { date: '2024-07-01', cents: -10001, booking: { account: '4500' } },
        { date: '2024-08-01', cents: -60000, booking: { partner: 'Fien Maat' } },
      ],
    },
    2025: {
      bank: [
        { date: '2025-05-01', cents: 20000, booking: { account: '8000' } },
        { date: '2025-06-01', cents: -25000, booking: { account: '4500' } },
        { date: '2025-06-02', cents: -30000, booking: { partner: 'Gijs Maat' } },
      ],
    },
  },
};

let key = 0;
const write = (args: Record<string, unknown>) => ({ ...args, idempotency_key: `vof-${++key}` });
const euros = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

/** A new vof or maatschap after the onboarding, as `create-user --administration` and the setup make it. */
export async function createPartnership(spec: Pick<PartnershipSpec, 'name' | 'vatPeriod' | 'partners'>): Promise<Ctx> {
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
    legalForm: 'partnership', partners: spec.partners, vatPeriod: spec.vatPeriod, name: spec.name, addressLine1: 'Kanaalweg 1', postalCode: '3526 KL', city: 'Utrecht', kvkNumber: '12345678',
    ...(spec.vatPeriod === 'quarter' ? { vatId: 'NL123456789B01' } : {}), iban: 'NL91ABNA0417164300', bookkeepingStartDate: '2024-01-01',
  });
  return ctx;
}

export async function partnerIds(client: Client): Promise<Map<string, string>> {
  const { items } = await callTool<{ items: Partner[] }>(client, 'list_partners', {});
  return new Map(items.map((p) => [p.name, p.id]));
}

/** Books one fiscal year, up to its closing. */
export async function bookPartnershipYear(ctx: Ctx, client: Client, spec: PartnershipSpec, year: 2024 | 2025): Promise<void> {
  const account = (code: string) => accountId(ctx.administrationId, code);
  const partners = await partnerIds(client);
  const y = spec.years[year];
  const withVat = spec.vatPeriod === 'quarter';
  const documents = new Map<string, string>();
  for (const p of y.purchases ?? []) {
    extractorAnswers(answer({
      supplier: { name: `Leverancier ${p.ref}`, vat_id: null, kvk_number: null, country_code: 'NL', iban: null }, invoice_number: p.ref, invoice_date: p.date, due_date: null, description: p.ref,
      total_amount: euros(p.net + p.vat), vat_lines: [{ rate_percent: '21', base_amount: euros(p.net), vat_amount: euros(p.vat) }],
    }));
    const d = await callTool<PurchaseDocument>(client, 'upload_purchase_document', write({ filename: `${p.ref}.pdf`, content_base64: Buffer.from(pdfBytes()).toString('base64') }));
    await callTool(client, 'update_purchase_document_draft', write({
      id: d.id,
      new_supplier: { company_name: `Leverancier ${p.ref}`, country_code: 'NL' },
      lines: [{ description: p.ref, ledger_account_id: await account(p.account), amount_cents: withVat ? p.net : p.net + p.vat, ...(withVat ? { vat_code_id: await vatCodeId(ctx.administrationId, 'I21') } : {}) }],
    }));
    await callTool(client, 'book_purchase_document', write({ id: d.id }));
    if (p.paidBy) await callTool(client, 'register_private_payment', write({ id: d.id, date: p.date, partner_id: partners.get(p.paidBy) }));
    documents.set(p.ref, d.id);
  }
  for (const s of y.sales ?? []) {
    const customer = await callTool<{ id: string }>(client, 'create_contact', write({ company_name: `Klant ${s.ref}`, address_line1: 'Marktplein 2', postal_code: '2801 AA', city: 'Gouda', country_code: 'NL' }));
    const draft = await callTool<{ id: string }>(client, 'create_sales_invoice_draft', write({
      contact_id: customer.id, invoice_date: s.date,
      lines: [{ description: 'Opdracht', unit_price_cents: s.net, revenue_account_id: await account('8000'), vat_code_id: await vatCodeId(ctx.administrationId, 'V21') }],
    }));
    await finalizeSalesInvoice(ctx, { id: draft.id });
    documents.set(s.ref, draft.id);
  }
  const booking = async (b: Booking) => {
    if (b === 'vat') return { type: 'vat_payment' };
    if ('partner' in b) return { type: 'private', partner_id: partners.get(b.partner) };
    if ('account' in b) return { type: 'direct', ledger_account_id: await account(b.account) };
    return 'sale' in b
      ? { type: 'match', items: [{ kind: 'sales_invoice', id: documents.get(b.sale) }] }
      : { type: 'match', items: [{ kind: 'purchase_document', id: documents.get(b.purchase) }] };
  };
  if (year === 2024) await createBankAccount(ctx, { iban: IBAN, name: 'Zakelijke rekening', ledgerAccountId: await account('1000') });
  const csv = ingCsv(IBAN, y.bank.map((b) => ({ date: b.date, amountCents: b.cents, name: 'Tegenpartij' })), 0);
  await callTool(client, 'import_bank_file', write({ filename: `bank-${year}.csv`, content_base64: Buffer.from(csv).toString('base64') }));
  const { items } = await callTool<{ items: { id: string; bookingDate: string }[] }>(client, 'list_bank_transactions', { status: 'unprocessed' });
  for (const b of y.bank) await callTool(client, 'book_bank_transaction', write({ id: items.find((i) => i.bookingDate === b.date)!.id, booking: await booking(b.booking) }));
  for (const m of y.manual ?? []) {
    const lines = [];
    for (const [code, cents] of m.lines) lines.push({ ledger_account_id: await account(code), amount_cents: cents });
    const draft = await callTool<{ id: string }>(client, 'create_manual_entry_draft', write({ date: m.date, description: m.description, lines }));
    await postManualEntry(ctx, { id: draft.id });
  }
}

export async function closeQuartersOf(ctx: Ctx, spec: Pick<PartnershipSpec, 'vatPeriod'>, year: number): Promise<void> {
  if (spec.vatPeriod === 'quarter') for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(ctx, { year, quarter });
}

/** As scripts/reopen.ts does. */
export async function reopenYear(ctx: Ctx, year: number) {
  const { db, close } = ownerDb(ownerUrl());
  try {
    return await reopenPeriod(db, { administrationId: ctx.administrationId, email: `${ctx.userId}@example.test`, reason: 'Andere verdeling', target: { kind: 'year', year } }, { confirm: true });
  } finally {
    await close();
  }
}
