import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Mirror, type MirrorItem, mirrorItems, mirrorReferences, mirrorWithin } from '@/core/belgium/own-companies';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { addDays } from '@/core/sales-invoice';
import { administrations, bankAccounts, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { listMyAdministrations } from '../administration';
import { requireCountry } from '../country';
import { type Ctx, ServiceError, notFound } from '../context';
import { parseInput, read } from '../run';

/**
 * Two administrations of the same user side by side (docs/beslissingen-belgie.md BE42). Each side is read in its own tenant
 * transaction, where the membership is checked and row-level security holds. Nothing is booked or stored. UI only: an MCP
 * token belongs to one administration.
 */

const ONLY = 'De vergelijking tussen eigen ondernemingen';
/** A transfer between two banks arrives within a few days; an invoice may be booked much later. */
const PAYMENT_DAYS = 5;
const MARGIN_DAYS = 62;

export interface OwnAccount {
  id: string;
  label: string;
  /** Balance on 31 December, or now when that is earlier. */
  balanceCents: number;
}
export interface OwnCompaniesComparison {
  year: number;
  ours: { name: string; account: OwnAccount | null };
  theirs: { id: string; name: string; account: OwnAccount | null };
  /** Our sales beside their purchases, and the other way around. */
  sales: Mirror;
  purchases: Mirror;
  payments: Mirror;
  /** Only when an account is chosen on both sides. */
  accounts: { mirror: Mirror; differenceCents: number } | null;
  warnings: string[];
}

const compareInput = z.object({ year: z.number().int().min(FIRST_ENTRY_YEAR).max(2099), otherId: z.uuid(), accountId: z.uuid().optional(), otherAccountId: z.uuid().optional() }).strict();

const forbidMcp = (ctx: Ctx) => {
  if (ctx.source === 'mcp') throw new ServiceError('forbidden', `${ONLY} is er alleen in de app.`);
};
/** The same user in the other administration; the membership is checked when its transaction opens. */
const otherCtx = (ctx: Ctx, administrationId: string): Ctx => ({ ...ctx, administrationId });

/** The other Belgian administrations of this user. */
export async function listOwnCompanies(ctx: Ctx): Promise<{ id: string; name: string }[]> {
  forbidMcp(ctx);
  const out: { id: string; name: string }[] = [];
  for (const a of await listMyAdministrations(ctx.userId)) {
    if (a.id === ctx.administrationId) continue;
    const [row] = await read(otherCtx(ctx, a.id), (tx) => tx.select({ country: administrations.bookkeepingCountry }).from(administrations).where(eq(administrations.id, a.id)));
    if (row?.country === 'BE') out.push(a);
  }
  return out;
}

/** Accounts to compare: not those the app books itself for invoices and VAT. */
export async function listComparableAccounts(ctx: Ctx, administrationId: string): Promise<{ id: string; label: string }[]> {
  forbidMcp(ctx);
  return read(otherCtx(ctx, administrationId), async (tx) =>
    (
      await tx
        .select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name })
        .from(ledgerAccounts)
        .where(and(eq(ledgerAccounts.administrationId, administrationId), ne(sql`coalesce(${ledgerAccounts.systemRole}, '')`, 'vat_payable'), ne(sql`coalesce(${ledgerAccounts.systemRole}, '')`, 'vat_receivable')))
        .orderBy(ledgerAccounts.code)
    ).map((a) => ({ id: a.id, label: `${a.code} ${a.name}` })),
  );
}

interface Identity {
  name: string;
  number: string | null;
  ibans: string[];
}

async function identity(tx: Tx, ctx: Ctx): Promise<Identity> {
  await requireCountry(tx, ctx, 'BE', ONLY);
  const [a] = await tx.select({ name: administrations.name, enterpriseNumber: administrations.enterpriseNumber, vatId: administrations.vatId }).from(administrations).where(eq(administrations.id, ctx.administrationId));
  const banks = await tx.select({ iban: bankAccounts.iban }).from(bankAccounts).where(eq(bankAccounts.administrationId, ctx.administrationId));
  return { name: a!.name, number: a!.enterpriseNumber ?? (a!.vatId?.startsWith('BE') ? a!.vatId.slice(2) : null), ibans: banks.map((b) => b.iban) };
}

type Row = { id: string; date: string; amount: string; reference: string | null; description: string | null };
const items = (rows: Row[]): MirrorItem[] => rows.map((r) => ({ id: r.id, date: r.date, amountCents: Number(r.amount), reference: r.reference, description: r.description }));

/** What one side has about the other company. A sale is positive, a purchase negative. */
async function sideOf(ctx: Ctx, other: Identity, p: { from: string; to: string; end: string; accountId?: string }) {
  return read(ctx, async (tx) => {
    const adm = ctx.administrationId;
    const number = other.number;
    const known = sql`c.administration_id = ${adm} and (c.enterprise_number = ${number} or c.vat_id = ${number === null ? null : `BE${number}`})`;
    const contact = await tx.execute<{ n: number }>(sql`select count(*)::int as n from contacts c where ${known}`);
    const sales = await tx.execute<Row>(sql`
      select i.id, i.invoice_date::text as date, (case when i.kind = 'credit_note' then -i.total_cents else i.total_cents end)::text as amount, regexp_replace(i.number, ' \\(Expert/M\\)$', '') as reference, null as description
        from sales_invoices i join contacts c on c.id = i.contact_id and ${known}
       where i.administration_id = ${adm} and i.status = 'final' and i.invoice_date between ${p.from}::date and ${p.to}::date`);
    const purchases = await tx.execute<Row>(sql`
      select d.id, d.invoice_date::text as date, (-d.total_cents)::text as amount, d.invoice_number as reference, d.description
        from purchase_documents d join contacts c on c.id = d.contact_id and ${known}
       where d.administration_id = ${adm} and d.status = 'booked' and d.invoice_date between ${p.from}::date and ${p.to}::date`);
    const payments = other.ibans.length
      ? await tx.execute<Row>(sql`
          select t.id, t.booking_date::text as date, t.amount_cents::text as amount, null as reference, coalesce(t.description, t.counterparty_name) as description
            from bank_transactions t
           where t.administration_id = ${adm} and t.booking_date between ${p.from}::date and ${p.to}::date
             and t.counterparty_iban in (${sql.join(other.ibans.map((i) => sql`${i}`), sql`, `)})`)
      : { rows: [] };
    let account: OwnAccount | null = null;
    let lines: MirrorItem[] = [];
    if (p.accountId) {
      const [a] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, adm), eq(ledgerAccounts.id, p.accountId)));
      if (!a) throw notFound('Grootboekrekening');
      const total = await tx.execute<{ total: string }>(sql`
        select coalesce(sum(l.amount_cents), 0)::text as total from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
         where l.administration_id = ${adm} and l.ledger_account_id = ${a.id} and e.date <= ${p.end}::date`);
      account = { id: a.id, label: `${a.code} ${a.name}`, balanceCents: Number(total.rows[0]!.total) };
      const rows = await tx.execute<Row>(sql`
        select e.id, e.date::text as date, sum(l.amount_cents)::text as amount, null as reference, e.description
          from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
         where l.administration_id = ${adm} and l.ledger_account_id = ${a.id} and e.date between ${p.from}::date and ${p.to}::date
         group by e.id, e.date, e.description having sum(l.amount_cents) <> 0`);
      lines = items(rows.rows);
    }
    return { knowsContact: contact.rows[0]!.n > 0, sales: items(sales.rows), purchases: items(purchases.rows), payments: items(payments.rows), account, lines };
  });
}

export async function compareOwnCompanies(ctx: Ctx, input: z.input<typeof compareInput>): Promise<OwnCompaniesComparison> {
  forbidMcp(ctx);
  const { year, otherId, accountId, otherAccountId } = parseInput(compareInput, input);
  if (otherId === ctx.administrationId) throw new ServiceError('validation', 'Kies een andere administratie dan deze.');
  const them = otherCtx(ctx, otherId);
  const us = await read(ctx, (tx) => identity(tx, ctx));
  const other = await read(them, (tx) => identity(tx, them));
  const [start, end] = [`${year}-01-01`, `${year}-12-31`];
  const period = { from: addDays(start, -MARGIN_DAYS), to: addDays(end, MARGIN_DAYS), end };
  const both = accountId !== undefined && otherAccountId !== undefined;
  const ours = await sideOf(ctx, other, { ...period, accountId: both ? accountId : undefined });
  const theirs = await sideOf(them, us, { ...period, accountId: both ? otherAccountId : undefined });

  const warnings: string[] = [];
  for (const [side, viewer, knows] of [[us, other, theirs.knowsContact], [other, us, ours.knowsContact]] as const) {
    if (!side.number) warnings.push(`${side.name} heeft geen ondernemingsnummer in Instellingen. Daardoor vindt de app haar facturen niet.`);
    else if (!knows) warnings.push(`${viewer.name} heeft geen contact met het ondernemingsnummer van ${side.name}.`);
    if (side.ibans.length === 0) warnings.push(`${side.name} heeft geen bankrekening in de app. Betalingen naar haar worden niet gevonden.`);
  }
  const within = (m: Mirror) => mirrorWithin(m, start, end);
  return {
    year,
    ours: { name: us.name, account: ours.account },
    theirs: { id: otherId, name: other.name, account: theirs.account },
    sales: within(mirrorReferences(ours.sales, theirs.purchases)),
    purchases: within(mirrorReferences(ours.purchases, theirs.sales)),
    payments: within(mirrorItems(ours.payments, theirs.payments, PAYMENT_DAYS)),
    accounts: ours.account && theirs.account ? { mirror: within(mirrorItems(ours.lines, theirs.lines, MARGIN_DAYS)), differenceCents: ours.account.balanceCents + theirs.account.balanceCents } : null,
    warnings,
  };
}
