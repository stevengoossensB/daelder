import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { reserveCode } from '@/core/belgium/corporate-tax';
import { type InterestLine, currentAccountInterest, interestEntry, marketRateBps, referenceRateBps, withholdingCents } from '@/core/belgium/current-account-interest';
import { formatEuro } from '@/core/money';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { today } from '@/core/today';
import { ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { isLocked } from '../closing';
import { type Ctx, ServiceError, notFound } from '../context';
import { requireCountry } from '../country';
import { insertManualEntryDraft } from '../manual-entries';
import { mutate, parseInput, read } from '../run';
import { loadYearInput, saveYearInput } from './year-inputs';

/**
 * Interest over the year between a company and its director, from the balance of every day (docs/beslissingen-belgie.md
 * BE93). The rates come from the user; a published rate is only shown next to it. Books nothing but a draft.
 */

const ONLY = 'De rente op de rekening-courant';
const KIND = 'current_account_interest';
const WITHHOLDING_ACCOUNT = { code: '453100', name: 'Ingehouden roerende voorheffing' };

interface Saved {
  debitRateBps: number | null;
  creditRateBps: number | null;
  limitCents: number | null;
  debitInterestCents: number;
  creditInterestCents: number;
  manualEntryId: string;
}

const cents = z.number().int();
const bps = z.number().int().min(0).max(5000);
export const currentAccountInterestSchema = z.object({
  year: z.number().int(),
  available: z.boolean().describe('false: deze administratie heeft geen rekening-courant van een bestuurder.'),
  notices: z.array(z.string()),
  until: z.string().describe('Laatste dag die meetelt: 31 december, of vandaag in een lopend jaar.'),
  referenceRateBps: z.number().int().nullable().describe('Officiële referentierentevoet voor een debetstand, in honderdsten van een procent; null: nog niet gepubliceerd of niet bekend in de app.'),
  marketRateBps: z.number().int().nullable().describe('Hoogste marktrente voor een creditstand, in honderdsten van een procent; null: niet bekend in de app.'),
  debitRateBps: z.number().int().nullable(),
  creditRateBps: z.number().int().nullable(),
  openingCents: cents.describe('Debet positief: de bestuurder is de vennootschap iets schuldig.'),
  endCents: cents,
  debitDays: z.number().int(),
  creditDays: z.number().int(),
  periods: z.array(z.object({ from: z.string(), to: z.string(), days: z.number().int(), balanceCents: cents })),
  debitInterestCents: cents.nullable().describe('null: er is geen rentevoet gekozen.'),
  creditInterestCents: cents.nullable().describe('Bruto; null: er is geen rentevoet gekozen.'),
  withholdingCents: cents.nullable().describe('Roerende voorheffing op de creditrente.'),
  benefitCents: cents.nullable().describe('Voordeel van alle aard: de rente volgens de referentierentevoet per maand, min de aangerekende debetrente.'),
  dividendPartCents: cents.nullable().describe('Het deel van de creditrente dat als dividend kan gelden en dan niet aftrekbaar is.'),
  limitCents: cents.describe('Belaste reserves bij het begin plus gestort kapitaal aan het einde van het jaar.'),
  limitFromBooksCents: cents,
  entry: z.object({ manualEntryId: z.uuid(), status: z.enum(['draft', 'posted']), debitInterestCents: cents, creditInterestCents: cents, outdated: z.boolean().describe('De stand is veranderd sinds de boeking.') }).nullable(),
});
export type CurrentAccountInterestView = z.infer<typeof currentAccountInterestSchema>;

const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);
const choices = { debitRateBps: bps.nullable().optional(), creditRateBps: bps.nullable().optional(), limitCents: z.number().int().min(0).max(1e13).nullable().optional() };
export const currentAccountInterestInput = z.object({ year, ...choices }).strict();
type Query = z.infer<typeof currentAccountInterestInput>;

const lock = (tx: Tx, ctx: Ctx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`current-account-interest:${ctx.administrationId}`}, 0))`);

const directorAccount = async (tx: Tx, ctx: Ctx) =>
  (await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.systemRole, 'shareholder_current_account'))))[0]?.id ?? null;

/** The entry of this page, unless its draft is deleted or it is reversed. */
async function liveEntry(tx: Tx, ctx: Ctx, s: Saved | null): Promise<'draft' | 'posted' | null> {
  if (!s) return null;
  const r = await tx.execute<{ status: 'draft' | 'posted' }>(sql`
    select m.status from manual_entries m
     where m.administration_id = ${ctx.administrationId} and m.id = ${s.manualEntryId}::uuid
       and not exists (select 1 from journal_entries o join journal_entries v on v.administration_id = o.administration_id and v.reverses_entry_id = o.id where o.administration_id = m.administration_id and o.manual_entry_id = m.id)`);
  return r.rows[0]?.status ?? null;
}

/** The balance on 1 January and the movements after it, without the entry of this page itself. */
async function movements(tx: Tx, ctx: Ctx, accountId: string, y: number, ownEntryId: string | null) {
  const r = await tx.execute<{ date: string | null; cents: string }>(sql`
    select case when e.date < ${`${y}-01-01`}::date or (e.source_type = 'opening_balance' and e.date = ${`${y}-01-01`}::date) then null else e.date::text end as date, sum(l.amount_cents)::text as cents
      from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
     where l.administration_id = ${ctx.administrationId} and l.ledger_account_id = ${accountId} and e.date <= ${`${y}-12-31`}::date
       and e.manual_entry_id is distinct from ${ownEntryId}::uuid
     group by 1 order by 1 nulls first`);
  return { openingCents: Number(r.rows.find((x) => x.date === null)?.cents ?? 0), movements: r.rows.flatMap((x) => (x.date === null ? [] : [{ date: x.date, cents: Number(x.cents) }])) };
}

/** Taxed reserves at the start of the year and paid-up capital at the end of it, as the books have them. */
async function limitFromBooks(tx: Tx, ctx: Ctx, y: number): Promise<number> {
  const r = await tx.execute<{ code: string; start: string; end: string }>(sql`
    select a.code, coalesce(sum(l.amount_cents) filter (where e.date < ${`${y}-01-01`}::date or (e.source_type = 'opening_balance' and e.date = ${`${y}-01-01`}::date)), 0)::text as start, sum(l.amount_cents)::text as end
      from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where l.administration_id = ${ctx.administrationId} and a.type = 'equity' and e.date <= ${`${y}-12-31`}::date group by a.code`);
  return r.rows.reduce((n, a) => n - (/^1[01]/.test(a.code) ? Number(a.end) : reserveCode(a.code) ? Number(a.start) : 0), 0);
}

async function load(tx: Tx, ctx: Ctx, q: Query): Promise<CurrentAccountInterestView> {
  const accountId = await directorAccount(tx, ctx);
  const saved = await loadYearInput<Saved>(tx, ctx, KIND, q.year);
  const status = await liveEntry(tx, ctx, saved);
  const last = `${q.year}-12-31`;
  const until = today() < last ? today() : last;
  const started = today() >= `${q.year}-01-01`;
  const [reference, market] = [referenceRateBps(q.year), marketRateBps(q.year)];
  // What the user asks for goes first, then the rates of the entry. A published rate is a proposal for the debit side only.
  const debitRateBps = q.debitRateBps !== undefined ? q.debitRateBps : saved ? saved.debitRateBps : reference;
  const creditRateBps = q.creditRateBps !== undefined ? q.creditRateBps : (saved?.creditRateBps ?? null);
  const limitFromBooksCents = accountId ? await limitFromBooks(tx, ctx, q.year) : 0;
  const limitCents = (q.limitCents !== undefined ? q.limitCents : saved?.limitCents) ?? limitFromBooksCents;
  const books = accountId && started ? await movements(tx, ctx, accountId, q.year, status ? saved!.manualEntryId : null) : { openingCents: 0, movements: [] };
  const calculate = (debit: number | null, credit: number | null) => currentAccountInterest({ year: q.year, until, ...books, debitRateBps: debit, creditRateBps: credit, limitCents });
  const { periods, ...r } = calculate(debitRateBps, creditRateBps);

  const notices: string[] = [];
  if (!accountId) notices.push('Deze administratie heeft geen rekening-courant van een bestuurder. Alleen een vennootschap heeft er een.');
  else {
    if (until < last) notices.push(`${q.year} is nog niet voorbij: de rente loopt tot en met vandaag. De boeking kan vanaf 31 december.`);
    if (r.debitDays > 0 && reference === null) notices.push(`De officiële referentierentevoet voor ${q.year} is niet bekend in de app. Ze verschijnt meestal begin ${q.year + 1} in het Belgisch Staatsblad. Vul zelf een rentevoet in; het voordeel van alle aard wordt niet berekend.`);
    if (r.creditDays > 0 && market === null) notices.push(`De hoogste marktrente voor ${q.year} is niet bekend in de app. Of een deel van de creditrente als dividend geldt, wordt daarom niet berekend.`);
    if (r.creditInterestCents) notices.push('Doe de aangifte van de roerende voorheffing (formulier 273) en betaal ze binnen 15 dagen nadat de rente is toegekend of betaalbaar gesteld.');
    if (r.benefitCents) notices.push(`Het voordeel van alle aard van ${formatEuro(r.benefitCents)} hoort op de fiche 281.20 van de bestuurder.`);
  }
  let entry: CurrentAccountInterestView['entry'] = null;
  if (saved && status) {
    const now = calculate(saved.debitRateBps, saved.creditRateBps);
    entry = {
      manualEntryId: saved.manualEntryId,
      status,
      debitInterestCents: saved.debitInterestCents,
      creditInterestCents: saved.creditInterestCents,
      outdated: (now.debitInterestCents ?? 0) !== saved.debitInterestCents || (now.creditInterestCents ?? 0) !== saved.creditInterestCents,
    };
    if (entry.outdated) notices.push(`De stand van de rekening-courant is veranderd sinds de boeking. ${status === 'draft' ? 'Verwijder het concept' : 'Boek ze tegen'} bij Memoriaal en maak een nieuw concept.`);
  }
  return {
    year: q.year,
    available: accountId !== null,
    notices,
    until,
    referenceRateBps: reference,
    marketRateBps: market,
    debitRateBps,
    creditRateBps,
    openingCents: books.openingCents,
    ...r,
    periods: accountId && started ? periods : [],
    withholdingCents: r.creditInterestCents === null ? null : withholdingCents(r.creditInterestCents),
    limitCents,
    limitFromBooksCents,
    entry,
  };
}

export async function getCurrentAccountInterest(ctx: Ctx, input: z.input<typeof currentAccountInterestInput>): Promise<CurrentAccountInterestView> {
  const q = parseInput(currentAccountInterestInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    return load(tx, ctx, q);
  });
}

/**
 * For the yearly check: how long and how deep the director was in debt in a year without an interest entry of this
 * page. Null when there is nothing to say, also for a year from another program: its interest is among its bookings.
 */
export async function debitWithoutInterest(tx: Tx, ctx: Ctx, y: number): Promise<{ days: number; highestCents: number } | null> {
  const accountId = await directorAccount(tx, ctx);
  if (!accountId) return null;
  const imported = await tx.execute(sql`select 1 from journal_entries where administration_id = ${ctx.administrationId} and source_type = 'ledger_import' and date between ${`${y}-01-01`}::date and ${`${y}-12-31`}::date limit 1`);
  if (imported.rows.length > 0) return null;
  const saved = await loadYearInput<Saved>(tx, ctx, KIND, y);
  if (saved && saved.debitInterestCents > 0 && (await liveEntry(tx, ctx, saved))) return null;
  const r = currentAccountInterest({ year: y, ...(await movements(tx, ctx, accountId, y, null)), debitRateBps: null, creditRateBps: null, limitCents: null });
  return r.debitDays > 0 ? { days: r.debitDays, highestCents: Math.max(...r.periods.map((p) => p.balanceCents)) } : null;
}

async function accountIds(tx: Tx, ctx: Ctx, current: string, withTax: boolean): Promise<Record<InterestLine['account'], string>> {
  const accounts = await tx.select({ id: ledgerAccounts.id, code: ledgerAccounts.code, type: ledgerAccounts.type }).from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId));
  const find = (code: string) => {
    const a = accounts.find((x) => x.code === code);
    if (!a) throw notFound(`Grootboekrekening ${code}`);
    return a.id;
  };
  // Apart from the payroll tax on 453000, which the wages page compares with the documents (BE38).
  const existing = accounts.find((a) => a.code === WITHHOLDING_ACCOUNT.code);
  if (existing && existing.type !== 'liability') throw new ServiceError('validation', `Rekening ${WITHHOLDING_ACCOUNT.code} moet een schuld zijn.`);
  let withholding = existing?.id ?? '';
  if (!existing && withTax) {
    const [row] = await tx.insert(ledgerAccounts).values({ administrationId: ctx.administrationId, ...WITHHOLDING_ACCOUNT, type: 'liability', closesAtYearEnd: false }).returning({ id: ledgerAccounts.id });
    withholding = row!.id;
  }
  return { current, income: find('750000'), cost: find('650000'), withholding };
}

export const createInterestDraftInput = z.object({ year, ...choices, idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** Prepares the entry of 31 December. The rates are always given: the user chooses them, not the app. */
export async function createInterestDraft(ctx: Ctx, input: z.input<typeof createInterestDraftInput>): Promise<CurrentAccountInterestView> {
  const { idempotencyKey: key, ...q } = parseInput(createInterestDraftInput, input);
  const chosen = { year: q.year, debitRateBps: q.debitRateBps ?? null, creditRateBps: q.creditRateBps ?? null, limitCents: q.limitCents ?? null };
  return mutate(ctx, { action: 'current_account.interest_draft', entityType: 'manual_entry', input: chosen, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const current = await directorAccount(tx, ctx);
    if (!current) throw new ServiceError('validation', 'Alleen een vennootschap heeft een rekening-courant van een bestuurder.');
    const date = `${q.year}-12-31`;
    if (today() < date) throw new ServiceError('validation', `De rente van ${q.year} kan vanaf 31 december geboekt worden.`);
    if (await isLocked(tx, ctx, date, ['full'])) throw new ServiceError('validation', `Boekjaar ${q.year} is afgesloten.`);
    const v = await load(tx, ctx, chosen);
    if (v.entry) throw new ServiceError('conflict', 'Voor dit jaar is er al een renteboeking. Verwijder het concept bij Memoriaal, of boek de definitieve boeking tegen, en maak dan een nieuw concept.');
    if (v.debitDays > 0 && chosen.debitRateBps === null) throw new ServiceError('validation', 'Vul de rentevoet voor de debetstand in. Reken je geen rente aan, vul dan 0 in.');
    const [debit, credit] = [v.debitInterestCents ?? 0, v.creditInterestCents ?? 0];
    const lines = interestEntry(debit, credit);
    if (lines.length === 0) throw new ServiceError('validation', 'Met deze rentevoeten is er geen rente te boeken.');
    const ids = await accountIds(tx, ctx, current, credit > 0);
    const draft = await insertManualEntryDraft(tx, ctx, {
      date,
      description: `Rente rekening-courant ${q.year}`,
      lines: lines.map((l) => ({ ledgerAccountId: ids[l.account], amountCents: l.cents, description: l.description, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null })),
    });
    const saved: Saved = { debitRateBps: chosen.debitRateBps, creditRateBps: chosen.creditRateBps, limitCents: chosen.limitCents, debitInterestCents: debit, creditInterestCents: credit, manualEntryId: draft.id };
    await saveYearInput(tx, ctx, KIND, q.year, saved);
    return { result: await load(tx, ctx, { year: q.year }), entityId: draft.id, summary: { year: q.year, debitInterestCents: debit, creditInterestCents: credit } };
  });
}
