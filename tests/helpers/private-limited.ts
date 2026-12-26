import { randomUUID } from 'node:crypto';
import { type Client } from '@modelcontextprotocol/client';
import { ownerDb } from '../../src/db/admin';
import { createAdministration } from '../../src/db/seed';
import { completeOnboarding } from '../../src/services/administration';
import { createBankAccount } from '../../src/services/bank';
import { closeVatQuarter } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { postManualEntry } from '../../src/services/manual-entries';
import { type PurchaseDocument } from '../../src/services/purchases';
import { finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { ingCsv } from './bank';
import { accountId, createUser, ownerUrl, vatCodeId } from './db';
import { answer, extractorAnswers, pdfBytes } from './purchases';
import { callTool } from './without-vat';

/**
 * The fixed test administrations of phase 11: an operating company with VAT returns and its holding without,
 * two fiscal years each. Invented; the outcomes are worked out by hand in tests/fixtures/verwacht/bv-*.json.
 * Everything goes through the MCP client, except what only the app can do.
 */

type Booking = 'shareholder' | 'vat' | { account: string } | { sale: string } | { purchase: string };

interface YearSpec {
  /** Net amounts; the VAT follows from the code. `paidBy`: the shareholder paid it. */
  purchases?: { ref: string; date: string; account: string; net: number; vat: number; paidByShareholder?: boolean }[];
  sales?: { ref: string; date: string; net: number }[];
  /** Every date once: that is how a transaction is found again. */
  bank: { date: string; cents: number; booking: Booking }[];
  manual?: { date: string; description: string; lines: [account: string, cents: number][] }[];
}

export interface PrivateLimitedSpec {
  name: string;
  vatPeriod: 'quarter' | 'none';
  iban: string;
  years: Record<2024 | 2025, YearSpec>;
  /** The decisions of the shareholders, about 2024 and 2025. */
  decisions: Record<2024 | 2025, { date: string; withTax?: number; withoutTax?: number; reserves?: [account: string, cents: number][] }>;
}

export const OPERATING: PrivateLimitedSpec = {
  name: 'Test Werkmaatschappij',
  vatPeriod: 'quarter',
  iban: 'NL13TEST0123456789',
  years: {
    2024: {
      purchases: [
        { ref: 'K1', date: '2024-02-01', account: '4220', net: 10000, vat: 2100, paidByShareholder: true },
        { ref: 'K2', date: '2024-03-01', account: '0100', net: 100000, vat: 21000 },
      ],
      sales: [{ ref: 'S1', date: '2024-04-01', net: 2000000 }],
      bank: [
        { date: '2024-01-05', cents: 100000, booking: { account: '0600' } },
        { date: '2024-01-06', cents: 400000, booking: { account: '0610' } },
        { date: '2024-01-10', cents: 250000, booking: 'shareholder' },
        { date: '2024-03-10', cents: -121000, booking: { purchase: 'K2' } },
        { date: '2024-04-20', cents: 2420000, booking: { sale: 'S1' } },
        { date: '2024-05-10', cents: 23100, booking: 'vat' },
        { date: '2024-07-01', cents: -450000, booking: { account: '1720' } },
        { date: '2024-07-25', cents: -260000, booking: { account: '1710' } },
        { date: '2024-07-30', cents: -420000, booking: 'vat' },
        { date: '2024-08-01', cents: 1000000, booking: { account: '0700' } },
        { date: '2024-12-31', cents: -20000, booking: { account: '4530' } },
      ],
      manual: [
        { date: '2024-06-30', description: 'Loonjournaalpost', lines: [['4000', 600000], ['4010', 110000], ['1710', -260000], ['1720', -450000]] },
        { date: '2024-12-31', description: 'Afschrijving', lines: [['4800', 20000], ['0110', -20000]] },
        { date: '2024-12-31', description: 'Vennootschapsbelasting', lines: [['9000', 235600], ['1700', -235600]] },
      ],
    },
    2025: {
      purchases: [{ ref: 'K3', date: '2025-03-01', account: '4700', net: 800000, vat: 168000 }],
      sales: [{ ref: 'S2', date: '2025-02-01', net: 300000 }],
      bank: [
        { date: '2025-02-20', cents: 363000, booking: { sale: 'S2' } },
        { date: '2025-03-15', cents: -968000, booking: { purchase: 'K3' } },
        { date: '2025-04-20', cents: 105000, booking: 'vat' },
        { date: '2025-05-20', cents: -385000, booking: { account: '1730' } },
        { date: '2025-06-10', cents: -15000, booking: { account: '1740' } },
        { date: '2025-06-15', cents: -235600, booking: { account: '1700' } },
        { date: '2025-07-01', cents: -500000, booking: 'shareholder' },
        { date: '2025-08-01', cents: 200000, booking: { account: '1210' } },
        { date: '2025-12-01', cents: -100000, booking: { account: '0700' } },
        { date: '2025-12-31', cents: -20000, booking: { account: '4530' } },
      ],
      manual: [
        { date: '2025-12-31', description: 'Rente rekening-courant', lines: [['1200', 5000], ['8800', -5000]] },
        { date: '2025-12-31', description: 'Afschrijving', lines: [['4800', 20000], ['0110', -20000]] },
        { date: '2025-12-31', description: 'Vennootschapsbelasting terug', lines: [['1700', 101650], ['9000', -101650]] },
      ],
    },
  },
  decisions: {
    2024: { date: '2025-05-15', withTax: 100000, withoutTax: 300000, reserves: [['0640', 50000]] },
    2025: { date: '2026-05-20' },
  },
};

export const HOLDING: PrivateLimitedSpec = {
  name: 'Test Holding',
  vatPeriod: 'none',
  iban: 'NL13TEST0123456789',
  years: {
    2024: {
      purchases: [{ ref: 'H1', date: '2024-03-01', account: '4500', net: 50000, vat: 10500, paidByShareholder: true }],
      bank: [
        { date: '2024-01-02', cents: 10000, booking: { account: '0600' } },
        { date: '2024-01-03', cents: 500000, booking: 'shareholder' },
        { date: '2024-01-05', cents: -375000, booking: { account: '0300' } },
        { date: '2024-12-31', cents: -9500, booking: { account: '4520' } },
      ],
    },
    2025: {
      bank: [
        { date: '2025-05-20', cents: 300000, booking: { account: '8700' } },
        { date: '2025-08-01', cents: -200000, booking: { account: '1210' } },
        { date: '2025-09-01', cents: -100000, booking: 'shareholder' },
        { date: '2025-12-30', cents: 4000, booking: { account: '8800' } },
        { date: '2025-12-31', cents: -9500, booking: { account: '4520' } },
      ],
    },
  },
  decisions: { 2024: { date: '2025-05-15' }, 2025: { date: '2026-05-20', withTax: 100000 } },
};

let key = 0;
const write = (args: Record<string, unknown>) => ({ ...args, idempotency_key: `bv-${++key}` });
const euros = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

/** A new bv after the onboarding, as `create-user --administration` and the setup make it. */
export async function createPrivateLimited(spec: Pick<PrivateLimitedSpec, 'name' | 'vatPeriod'>): Promise<Ctx> {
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
    legalForm: 'private_limited', vatPeriod: spec.vatPeriod, name: spec.name, addressLine1: 'Kanaalweg 1', postalCode: '3526 KL', city: 'Utrecht', kvkNumber: '12345678',
    ...(spec.vatPeriod === 'quarter' ? { vatId: 'NL123456789B01' } : {}), iban: 'NL91ABNA0417164300', bookkeepingStartDate: '2024-01-01',
  });
  return ctx;
}

/** Books one fiscal year, up to its closing. */
export async function bookPrivateLimitedYear(ctx: Ctx, client: Client, spec: PrivateLimitedSpec, year: 2024 | 2025): Promise<void> {
  const account = (code: string) => accountId(ctx.administrationId, code);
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
    if (p.paidByShareholder) await callTool(client, 'register_private_payment', write({ id: d.id, date: p.date }));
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
    if (b === 'shareholder') return { type: 'private' };
    if (b === 'vat') return { type: 'vat_payment' };
    if ('account' in b) return { type: 'direct', ledger_account_id: await account(b.account) };
    return 'sale' in b
      ? { type: 'match', items: [{ kind: 'sales_invoice', id: documents.get(b.sale) }] }
      : { type: 'match', items: [{ kind: 'purchase_document', id: documents.get(b.purchase) }] };
  };
  if (year === 2024) await createBankAccount(ctx, { iban: spec.iban, name: 'Zakelijke rekening', ledgerAccountId: await account('1000') });
  const csv = ingCsv(spec.iban, y.bank.map((b) => ({ date: b.date, amountCents: b.cents, name: 'Tegenpartij' })), 0);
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

export async function closeQuarters(ctx: Ctx, spec: PrivateLimitedSpec, year: number): Promise<void> {
  if (spec.vatPeriod === 'quarter') for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(ctx, { year, quarter });
}

/** The arguments of create_result_appropriation_draft for the decision about a year. */
export async function decisionArgs(ctx: Ctx, spec: PrivateLimitedSpec, year: 2024 | 2025): Promise<Record<string, unknown>> {
  const d = spec.decisions[year];
  const reserves = [];
  for (const [code, cents] of d.reserves ?? []) reserves.push({ ledger_account_id: await accountId(ctx.administrationId, code), amount_cents: cents });
  return write({ year, date: d.date, ...(d.withTax ? { dividend_with_tax_cents: d.withTax } : {}), ...(d.withoutTax ? { dividend_without_tax_cents: d.withoutTax } : {}), ...(reserves.length ? { reserves } : {}) });
}
