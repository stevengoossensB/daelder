import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DEFAULT_FEE_ACCOUNTS, FEE_BOXES, FEE_CHOICES, FEE_KINDS, type FeeDecision, feeSlip, isNationalNumber, paidFee } from '@/core/belgium/fee-slips';
import { isValidEnterpriseNumber } from '@/core/belgium/identifiers';
import { EU_COUNTRIES } from '@/core/eu';
import { contacts, feeBeneficiaries } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { requireCountry } from '../country';
import { type Ctx, ServiceError, notFound } from '../context';
import { mutate, parseInput, read } from '../run';
import { loadEarlierYearInput, loadYearInput, saveYearInput } from './year-inputs';

/**
 * Fees paid in a calendar year per person, and who needs a slip 281.50 (docs/beslissingen-belgie.md BE37). Amounts come from
 * the payments, without VAT and less refunds. A national number never leaves this file except to the owner in the app.
 */

const ONLY = 'De fiche 281.50';
const KIND = 'fee_slips';
/** Countries whose invoices take a payment off the slip: the EU with Norway, Iceland and Liechtenstein. */
const EEA = new Set<string>([...EU_COUNTRIES, 'NO', 'IS', 'LI']);

interface Saved {
  accounts: string[];
  decisions: Record<string, FeeDecision>;
}

const cents = z.number().int();
const identitySchema = z.object({
  kind: z.enum(FEE_KINDS),
  name: z.string(),
  firstName: z.string(),
  street: z.string(),
  number: z.string(),
  box: z.string(),
  postalCode: z.string(),
  city: z.string(),
  country: z.string(),
  enterpriseNumber: z.string().nullable(),
  /** The number itself is only in the app, for the owner. */
  hasNationalNumber: z.boolean(),
});
export const feeYearSchema = z.object({
  year: z.number().int(),
  accounts: z.array(z.string()),
  items: z.array(
    z.object({
      contactId: z.uuid(),
      name: z.string(),
      invoicedCents: cents.describe('Betaald op facturen van een btw-plichtige in de EER: geen fiche nodig.'),
      otherCents: cents.describe('Betaald zonder zo’n factuur.'),
      decision: z.object({ slip: z.enum(FEE_CHOICES), box: z.enum(FEE_BOXES), benefitCents: cents, expenseCents: cents, reason: z.string() }).nullable(),
      identity: identitySchema.nullable(),
      slip: z.object({ amountCents: cents, needed: z.boolean(), commissionCents: cents, feeCents: cents, benefitCents: cents, expenseCents: cents, totalCents: cents, missing: z.array(z.string()), ready: z.boolean() }),
    }),
  ),
  /** Payments on a fee account whose payee is no contact yet. */
  unlinked: z.array(z.object({ transactionId: z.uuid(), date: z.string(), name: z.string().nullable(), amountCents: cents })),
  /** Everything that needs a slip is confirmed and complete. */
  ready: z.boolean(),
  totalCents: cents,
  warnings: z.array(z.string()),
});
export type FeeYear = z.infer<typeof feeYearSchema>;

const saved = async (tx: Tx, ctx: Ctx, year: number): Promise<Saved> => {
  const own = await loadYearInput<Saved>(tx, ctx, KIND, year);
  if (own) return own;
  // The accounts stay the same from year to year; the decisions do not.
  return { accounts: (await loadEarlierYearInput<Saved>(tx, ctx, KIND, year))?.accounts ?? [...DEFAULT_FEE_ACCOUNTS], decisions: {} };
};

async function load(tx: Tx, ctx: Ctx, year: number): Promise<FeeYear> {
  const { accounts, decisions } = await saved(tx, ctx, year);
  const [from, to] = [`${year}-01-01`, `${year}-12-31`];
  const codes = accounts.length > 0 ? sql`a.code in (${sql.join(accounts.map((c) => sql`${c}`), sql`, `)})` : sql`false`;
  // What was paid on each document in the year: every movement of the creditor line except the booking of the document itself.
  const documents = await tx.execute<{ contact: string; name: string; country: string; vat_id: string | null; enterprise: string | null; invoice: string | null; total: string; fee: string; paid: string }>(sql`
    select d.contact_id as contact, c.company_name as name, c.country_code as country, c.vat_id, c.enterprise_number as enterprise, d.invoice_number as invoice, d.total_cents::text as total, f.fee::text as fee, p.paid::text as paid
      from purchase_documents d
      join contacts c on c.administration_id = d.administration_id and c.id = d.contact_id
      join (select l.purchase_document_id as id, sum(l.amount_cents) as fee from purchase_document_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
             where l.administration_id = ${ctx.administrationId} and ${codes} group by 1) f on f.id = d.id
      join (select l.purchase_document_id as id, sum(l.amount_cents) as paid from journal_lines l
              join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
              join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
             where l.administration_id = ${ctx.administrationId} and a.system_role = 'creditors' and l.purchase_document_id is not null and e.source_type <> 'purchase_document' and e.date between ${from}::date and ${to}::date group by 1) p on p.id = d.id
     where d.administration_id = ${ctx.administrationId} and d.status = 'booked'`);
  // Payments booked straight on a fee account, with the contact the bank account number or the exact name points to.
  const direct = await tx.execute<{ id: string; date: string; name: string | null; amount: string; contact: string | null; contact_name: string | null }>(sql`
    select t.id, min(e.date)::text as date, t.counterparty_name as name, sum(l.amount_cents)::text as amount, c.id as contact, c.company_name as contact_name
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join bank_transactions t on t.administration_id = e.administration_id and t.id = e.bank_transaction_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      left join contacts c on c.administration_id = t.administration_id and c.id = coalesce(
        (select i.contact_id from contact_ibans i where i.administration_id = t.administration_id and i.iban = t.counterparty_iban),
        (select min(n.id::text)::uuid from contacts n where n.administration_id = t.administration_id and n.archived_at is null and lower(n.company_name) = lower(t.counterparty_name) having count(*) = 1))
     where l.administration_id = ${ctx.administrationId} and e.date between ${from}::date and ${to}::date and ${codes}
     group by t.id, t.counterparty_name, c.id, c.company_name having sum(l.amount_cents) <> 0`);
  const totals = new Map<string, { name: string; invoicedCents: number; otherCents: number }>();
  const add = (contact: string, name: string, invoiced: number, other: number) => {
    const t = totals.get(contact) ?? { name, invoicedCents: 0, otherCents: 0 };
    totals.set(contact, { name, invoicedCents: t.invoicedCents + invoiced, otherCents: t.otherCents + other });
  };
  for (const d of documents.rows) {
    const paid = paidFee({ paidCents: Number(d.paid), totalCents: Number(d.total), feeCents: Number(d.fee) });
    const invoiced = EEA.has(d.country) && !!d.invoice && (!!d.vat_id || (d.country === 'BE' && !!d.enterprise));
    add(d.contact, d.name, invoiced ? paid : 0, invoiced ? 0 : paid);
  }
  for (const t of direct.rows) if (t.contact) add(t.contact, t.contact_name!, 0, Number(t.amount));
  for (const id of Object.keys(decisions)) {
    if (totals.has(id)) continue;
    const [c] = await tx.select({ name: contacts.companyName }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, id)));
    if (c) add(id, c.name, 0, 0);
  }
  const identities = new Map((await tx.select().from(feeBeneficiaries).where(eq(feeBeneficiaries.administrationId, ctx.administrationId))).map((i) => [i.contactId, i]));
  const items = [...totals]
    .map(([contactId, t]) => {
      const identity = identities.get(contactId) ?? null;
      const decision = decisions[contactId] ?? null;
      return {
        contactId,
        ...t,
        decision,
        identity: identity && { kind: identity.kind, name: identity.name, firstName: identity.firstName, street: identity.street, number: identity.number, box: identity.box, postalCode: identity.postalCode, city: identity.city, country: identity.country, enterpriseNumber: identity.enterpriseNumber, hasNationalNumber: identity.nationalNumber !== null },
        slip: feeSlip({ invoicedCents: t.invoicedCents, otherCents: t.otherCents, decision, identity }),
      };
    })
    .sort((a, b) => Number(b.slip.needed) - Number(a.slip.needed) || b.slip.totalCents - a.slip.totalCents || a.name.localeCompare(b.name, 'nl'));
  const unlinked = direct.rows.filter((t) => !t.contact).map((t) => ({ transactionId: t.id, date: t.date, name: t.name, amountCents: Number(t.amount) }));
  const needed = items.filter((i) => i.slip.needed);
  const warnings: string[] = [];
  if (unlinked.length > 0) warnings.push(`Bij ${unlinked.length} ${unlinked.length === 1 ? 'betaling' : 'betalingen'} weet de app niet aan wie ze ging. Maak een relatie met dezelfde naam als op het bankafschrift, dan telt ze mee.`);
  if (year < 2026) warnings.push('Voor de inkomsten van 2025 en vroeger is de termijn om fiches in te dienen al voorbij.');
  return { year, accounts, items, unlinked, ready: unlinked.length === 0 && needed.every((i) => i.slip.ready), totalCents: needed.reduce((n, i) => n + i.slip.totalCents, 0), warnings };
}

const year = z.number().int().min(2020).max(2999);
const idempotencyKey = z.string().min(1).max(200).optional();
const yearInput = z.object({ year }).strict();

export async function listFeeSlips(ctx: Ctx, input: z.input<typeof yearInput>): Promise<FeeYear> {
  const q = parseInput(yearInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    return load(tx, ctx, q.year);
  });
}

/** The national numbers per contact, for the owner in the app; null for who may only read. There is no MCP tool for it. */
export async function getNationalNumbers(ctx: Ctx): Promise<Record<string, string> | null> {
  if (ctx.source !== 'ui') throw new ServiceError('forbidden', 'Een rijksregisternummer is er alleen in de app zelf.');
  return read(ctx, async (tx, { role }) => {
    if (role !== 'owner') return null;
    await requireCountry(tx, ctx, 'BE', ONLY);
    const rows = await tx.select({ contactId: feeBeneficiaries.contactId, number: feeBeneficiaries.nationalNumber }).from(feeBeneficiaries).where(eq(feeBeneficiaries.administrationId, ctx.administrationId));
    return Object.fromEntries(rows.flatMap((r) => (r.number ? [[r.contactId, r.number]] : [])));
  });
}

export const saveFeeDecisionInput = z
  .object({ year, contactId: z.uuid(), slip: z.enum(FEE_CHOICES), box: z.enum(FEE_BOXES).default('fee'), benefitCents: z.number().int().min(0).max(1e11).default(0), expenseCents: z.number().int().min(0).max(1e11).default(0), reason: z.string().trim().max(1000).default(''), idempotencyKey })
  .strict();

export async function saveFeeDecision(ctx: Ctx, input: z.input<typeof saveFeeDecisionInput>): Promise<FeeYear> {
  const { idempotencyKey: key, ...data } = parseInput(saveFeeDecisionInput, input);
  if (data.slip !== 'auto' && data.reason.length < 3) throw new ServiceError('validation', 'Zeg waarom alles of niets op de fiche moet.');
  return mutate(ctx, { action: 'fee_slips.decide', entityType: 'contact', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    // The lock keeps two decisions for the same year apart: they are one record.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`fee-slips:${ctx.administrationId}`}, 0))`);
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, data.contactId)));
    if (!contact) throw notFound('Relatie');
    const now = await saved(tx, ctx, data.year);
    const { year: y, contactId, ...decision } = data;
    await saveYearInput(tx, ctx, KIND, y, { ...now, decisions: { ...now.decisions, [contactId]: decision } });
    return { result: await load(tx, ctx, y), entityId: contactId, summary: { year: y, slip: data.slip, box: data.box } };
  });
}

export const setFeeAccountsInput = z.object({ year, accounts: z.array(z.string().regex(/^6\d{5}$/)).min(1).max(20), idempotencyKey }).strict();

export async function setFeeAccounts(ctx: Ctx, input: z.input<typeof setFeeAccountsInput>): Promise<FeeYear> {
  const { idempotencyKey: key, ...data } = parseInput(setFeeAccountsInput, input);
  return mutate(ctx, { action: 'fee_slips.accounts', entityType: 'year_inputs', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`fee-slips:${ctx.administrationId}`}, 0))`);
    const accounts = [...new Set(data.accounts)].sort();
    const known = await tx.execute<{ code: string }>(sql`select code from ledger_accounts where administration_id = ${ctx.administrationId} and type = 'expense' and code in (${sql.join(accounts.map((c) => sql`${c}`), sql`, `)})`);
    if (known.rows.length !== accounts.length) throw notFound('Kostenrekening');
    const id = await saveYearInput(tx, ctx, KIND, data.year, { ...(await saved(tx, ctx, data.year)), accounts });
    return { result: await load(tx, ctx, data.year), entityId: id, summary: { year: data.year, accounts } };
  });
}

const word = (max: number) => z.string().trim().max(max);
export const saveFeeIdentityInput = z
  .object({
    contactId: z.uuid(),
    kind: z.enum(FEE_KINDS),
    name: word(200).min(1),
    firstName: word(200).default(''),
    street: word(200).default(''),
    number: word(50).default(''),
    box: word(50).default(''),
    postalCode: word(20).default(''),
    city: word(100).default(''),
    country: z.string().regex(/^[A-Z]{2}$/).default('BE'),
    enterpriseNumber: z.string().nullable().default(null),
    /** Left out keeps the number that is stored; null removes it. */
    nationalNumber: z.string().nullable().optional(),
    idempotencyKey,
  })
  .strict();

export async function saveFeeIdentity(ctx: Ctx, input: z.input<typeof saveFeeIdentityInput>): Promise<{ contactId: string }> {
  const { idempotencyKey: key, nationalNumber: rawNational, enterpriseNumber: rawEnterprise, ...data } = parseInput(saveFeeIdentityInput, input);
  const national = rawNational?.replace(/\D/g, '') || (rawNational === undefined ? undefined : null);
  const enterprise = rawEnterprise?.replace(/\D/g, '') || null;
  if (rawNational !== undefined && ctx.source !== 'ui') throw new ServiceError('forbidden', 'Een rijksregisternummer vul je alleen in de app zelf in.');
  if (national && !isNationalNumber(national)) throw new ServiceError('validation', 'Dit rijksregisternummer klopt niet. Kijk de elf cijfers na.');
  if (national && data.kind === 'company') throw new ServiceError('validation', 'Een vennootschap heeft geen rijksregisternummer.');
  if (enterprise && !isValidEnterpriseNumber(enterprise)) throw new ServiceError('validation', 'Dit ondernemingsnummer klopt niet.');
  // The input that is kept as a fingerprint does not hold the number.
  return mutate(ctx, { action: 'fee_slips.identity', entityType: 'contact', input: { ...data, enterprise, national: national === undefined ? 'kept' : national ? 'set' : 'removed' }, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, data.contactId)));
    if (!contact) throw notFound('Relatie');
    const values = { ...data, enterpriseNumber: enterprise, updatedByUserId: ctx.userId, ...(data.kind === 'company' ? { nationalNumber: null } : national === undefined ? {} : { nationalNumber: national }) };
    await tx
      .insert(feeBeneficiaries)
      .values({ ...values, administrationId: ctx.administrationId })
      .onConflictDoUpdate({ target: [feeBeneficiaries.administrationId, feeBeneficiaries.contactId], set: { ...values, updatedAt: sql`now()` } });
    return { result: { contactId: contact.id }, entityId: contact.id, summary: { kind: data.kind } };
  });
}

/** Deletes the personal data of a payee; the contact and the decisions stay. */
export async function deleteFeeIdentity(ctx: Ctx, input: { contactId: string; idempotencyKey?: string }): Promise<{ contactId: string }> {
  const { idempotencyKey: key, contactId } = parseInput(z.object({ contactId: z.uuid(), idempotencyKey }).strict(), input);
  return mutate(ctx, { action: 'fee_slips.identity_delete', entityType: 'contact', input: { contactId }, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const [gone] = await tx.delete(feeBeneficiaries).where(and(eq(feeBeneficiaries.administrationId, ctx.administrationId), eq(feeBeneficiaries.contactId, contactId))).returning({ id: feeBeneficiaries.id });
    if (!gone) throw notFound('Begunstigde');
    return { result: { contactId }, entityId: contactId };
  });
}
