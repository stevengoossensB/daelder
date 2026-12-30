import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isAppropriation } from '@/core/belgium/appropriation';
import { type AnnualAccountsInput, COMPANY_FORMS, COMPANY_FORM_CODES, type CompanyForm } from '@/core/belgium/annual-accounts';
import {
  DIVIDEND_ACCOUNTS,
  DIVIDEND_KINDS,
  DividendError,
  type DividendErrorCode,
  RATES_CHECKED_ON,
  appropriation,
  dividendTests,
  legalReserveProposal,
  netAssets,
  returnDeadline,
  roomByTest,
  withholding,
} from '@/core/belgium/dividend';
import { dividendDocuments } from '@/core/belgium/dividend-documents';
import type { AccountBalance } from '@/core/belgium/nbb-rubrics';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { type administrations, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { isLocked } from '../closing';
import { type Ctx, ServiceError, notFound } from '../context';
import { insertManualEntryDraft } from '../manual-entries';
import { mutate, parseInput, read } from '../run';
import { requireBelgianCompany } from './company';
import { loadEarlierYearInput, loadYearInput, saveYearInput } from './year-inputs';

/**
 * The distribution of a Belgian company (docs/beslissingen-belgie.md BE95): the net asset test, a draft that divides the
 * result, later a draft for the withholding tax, and first texts for the report and the minutes. The management body
 * judges the liquidity test; the app only keeps what they state. Everything of one year is one row of year_inputs.
 */

const ONLY = 'Een dividend voorbereiden';
const KIND = 'dividend';
const cents = z.number().int();
const amount = z.number().int().min(0).max(1e13);
const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);
const idempotencyKey = z.string().min(1).max(200).optional();

const MESSAGES: Record<DividendErrorCode, string> = {
  nothing: 'Vul een dividend in, of een bedrag van of naar een reserve.',
  invalid_amount: 'Een van de bedragen is ongeldig.',
  not_enough_profit: 'Dit is meer dan het resultaat en de overgedragen winst samen. Neem een lager bedrag, of haal het verschil uit een reserve.',
  rate_unknown: 'De app kent de tarieven van de roerende voorheffing alleen vanaf 1 januari 2026.',
  reserve_year: 'Vul bij de liquidatiereserve het boekjaar in waarover ze is aangelegd. Dat jaar moet voorbij zijn.',
  parts_total: 'De delen van het dividend zijn samen niet gelijk aan het dividend.',
};
function checked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof DividendError) throw new ServiceError('validation', MESSAGES[e.code], { code: e.code });
    throw e;
  }
}

const moveSchema = z.object({ ledgerAccountId: z.uuid(), label: z.string(), amountCents: cents.describe('Positief: naar de reserve. Negatief: uit de reserve.') });
const grantSchema = z.object({
  grantedOn: z.string(),
  parts: z.array(z.object({ kind: z.enum(DIVIDEND_KINDS), cents, reserveYear: z.number().int().nullable(), rateBps: z.number().int(), withheldCents: cents })),
  withheldCents: cents,
  netCents: cents,
  returnBefore: z.string().describe('Uiterste dag voor de aangifte 273A en de betaling: 15 dagen na de toekenning.'),
  statement: z.object({ name: z.string(), on: z.string(), text: z.string() }).nullable().describe('Wat het bestuursorgaan over de liquiditeitstest vaststelde.'),
  manualEntryId: z.uuid().nullable(),
  status: z.enum(['draft', 'posted']).nullable().describe('null: er is niets ingehouden, dus niets te boeken.'),
});
export const dividendItemSchema = z.object({
  id: z.uuid(),
  date: z.string(),
  legalForm: z.enum(COMPANY_FORM_CODES as [CompanyForm, ...CompanyForm[]]),
  dividendCents: cents,
  reserves: z.array(moveSchema),
  netAssetsCents: cents,
  unavailableCents: cents,
  manualEntryId: z.uuid(),
  status: z.enum(['draft', 'posted']),
  grant: grantSchema.nullable(),
  report: z.string().nullable().describe('Ontwerp van het verslag van het bestuursorgaan; null bij een vorm zonder liquiditeitstest.'),
  minutes: z.string().describe('Ontwerp van de notulen van de algemene vergadering.'),
});
export type DividendItem = z.infer<typeof dividendItemSchema>;

export const dividendSchema = z.object({
  year: z.number().int(),
  date: z.string().describe('De dag van de cijfers en van de boeking.'),
  yearClosed: z.boolean(),
  legalForm: z.enum(COMPANY_FORM_CODES as [CompanyForm, ...CompanyForm[]]),
  tests: z.object({ netAssets: z.boolean(), liquidity: z.boolean() }).describe('Welke uitkeringstesten voor deze vorm gelden.'),
  resultCents: cents.describe('Resultaat van het jaar tot en met date, voor de verwerking.'),
  availableCents: cents.describe('Wat zonder reserves verdeeld kan worden: overgedragen winst, en op 31 december ook het resultaat van het jaar.'),
  netAssets: z.object({ equityCents: cents, formationCents: cents, researchCents: cents, netCents: cents, unavailableCents: cents, cashCents: cents, receivablesCents: cents, shortDebtCents: cents }),
  roomCents: cents.describe('Het hoogste dividend volgens de nettoactieftest. Negatief of 0: er mag niets uitgekeerd worden.'),
  legalReserveProposalCents: cents.describe('Alleen bij een nv of se: wat er minstens naar de wettelijke reserve gaat.'),
  reserves: z.array(z.object({ id: z.uuid(), label: z.string(), balanceCents: cents })),
  ratesCheckedOn: z.string(),
  notices: z.array(z.string()),
  items: z.array(dividendItemSchema),
});
export type DividendView = z.infer<typeof dividendSchema>;

type SavedItem = Omit<DividendItem, 'status' | 'grant'> & { grant: Omit<NonNullable<DividendItem['grant']>, 'status'> | null };
type Administration = typeof administrations.$inferSelect;

const lock = (tx: Tx, ctx: Ctx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`dividend:${ctx.administrationId}`}, 0))`);
const accountsOf = (tx: Tx, ctx: Ctx) => tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId));

/** The entries that still count: a draft that was deleted and an entry that was reversed are gone. */
async function liveEntries(tx: Tx, ctx: Ctx, ids: string[]): Promise<Map<string, 'draft' | 'posted'>> {
  if (ids.length === 0) return new Map();
  const r = await tx.execute<{ id: string; status: 'draft' | 'posted' }>(sql`
    select m.id, m.status from manual_entries m
     where m.administration_id = ${ctx.administrationId} and m.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
       and not exists (select 1 from journal_entries o join journal_entries v on v.administration_id = o.administration_id and v.reverses_entry_id = o.id where o.administration_id = m.administration_id and o.manual_entry_id = m.id)`);
  return new Map(r.rows.map((m) => [m.id, m.status]));
}

async function loadItems(tx: Tx, ctx: Ctx, y: number): Promise<DividendItem[]> {
  const saved = (await loadYearInput<{ items: SavedItem[] }>(tx, ctx, KIND, y))?.items ?? [];
  const live = await liveEntries(tx, ctx, saved.flatMap((i) => [i.manualEntryId, ...(i.grant?.manualEntryId ? [i.grant.manualEntryId] : [])]));
  return saved.flatMap(({ grant, ...i }) => {
    const status = live.get(i.manualEntryId);
    if (!status) return [];
    const booked = grant && (grant.manualEntryId === null || live.has(grant.manualEntryId));
    return [{ ...i, status, grant: booked ? { ...grant, status: grant.manualEntryId ? live.get(grant.manualEntryId)! : null } : null }];
  });
}

const saveItems = (tx: Tx, ctx: Ctx, y: number, items: DividendItem[]) =>
  saveYearInput(tx, ctx, KIND, y, { items: items.map(({ status: _, grant, ...i }) => ({ ...i, grant: grant ? (({ status: __, ...g }) => g)(grant) : null })) });

interface Books {
  /** Debit positive, with every result that is not closed yet on 14. */
  balances: AccountBalance[];
  resultCents: number;
  availableCents: number;
}

async function booksOn(tx: Tx, ctx: Ctx, date: string): Promise<Books> {
  const r = await tx.execute<{ code: string; result: boolean; cents: string; own: string }>(sql`
    select a.code, a.type in ('revenue', 'expense') as result, sum(l.amount_cents)::text as cents,
           coalesce(sum(l.amount_cents) filter (where e.date >= ${`${date.slice(0, 4)}-01-01`}::date and e.source_type <> 'year_close'), 0)::text as own
      from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where l.administration_id = ${ctx.administrationId} and e.date <= ${date}::date group by a.code, a.type`);
  const open = r.rows.filter((a) => a.result);
  const sum = (rows: typeof open, of: 'cents' | 'own') => rows.reduce((n, a) => n + Number(a[of]), 0);
  const balances = [...r.rows.filter((a) => !a.result).map((a) => ({ code: a.code, balanceCents: Number(a.cents) })), { code: '140000', balanceCents: sum(open, 'cents') }];
  const resultCents = 0 - sum(open.filter((a) => !isAppropriation(a.code)), 'own');
  const carried = 0 - balances.filter((a) => a.code.startsWith('14')).reduce((n, a) => n + a.balanceCents, 0);
  // During the year its own profit is not there yet; a loss so far does count.
  const closed = open.every((a) => a.cents === '0');
  return { balances, resultCents, availableCents: date.endsWith('-12-31') || closed ? carried : carried - Math.max(0, resultCents) };
}

/** The legal form of the annual accounts (BE34): of the year itself, or the last one before it. */
async function legalFormOf(tx: Tx, ctx: Ctx, y: number): Promise<CompanyForm> {
  const saved = (await loadYearInput<AnnualAccountsInput>(tx, ctx, 'annual_accounts', y)) ?? (await loadEarlierYearInput<AnnualAccountsInput>(tx, ctx, 'annual_accounts', y));
  return saved?.legalForm ?? 'bv';
}

const isReserve = (a: { code: string; type: string }) => a.type === 'equity' && /^13/.test(a.code);

interface Query {
  year: number;
  date?: string;
  legalForm?: CompanyForm;
  unavailableCents?: number | null;
}

async function load(tx: Tx, ctx: Ctx, q: Query): Promise<DividendView & { books: Books }> {
  const end = `${q.year}-12-31`;
  const now = today();
  const date = q.date ?? (now < end && now >= `${q.year}-01-01` ? now : end);
  if (!date.startsWith(`${q.year}-`)) throw new ServiceError('validation', `De datum ligt niet in ${q.year}.`);
  const legalForm = q.legalForm ?? (await legalFormOf(tx, ctx, q.year));
  const tests = dividendTests(legalForm);
  const books = await booksOn(tx, ctx, date);
  const fromBooks = netAssets(books.balances);
  const net = { ...fromBooks, unavailableCents: q.unavailableCents ?? fromBooks.unavailableCents };
  const accounts = await accountsOf(tx, ctx);
  const balance = (code: string) => 0 - books.balances.filter((b) => b.code === code).reduce((n, b) => n + b.balanceCents, 0);
  const capital = 0 - books.balances.filter((b) => b.code.startsWith('10')).reduce((n, b) => n + b.balanceCents, 0);
  const legalReserve = 0 - books.balances.filter((b) => b.code.startsWith('130')).reduce((n, b) => n + b.balanceCents, 0);
  const yearClosed = await isLocked(tx, ctx, date, ['full']);
  const items = await loadItems(tx, ctx, q.year);
  const roomCents = roomByTest(net.netCents, net.unavailableCents);

  const notices: string[] = [];
  if (yearClosed) notices.push(`Boekjaar ${q.year} is afgesloten. Beslis je nu over een uitkering uit de winst en reserves van ${q.year}, kies dan hierboven het jaar van de beslissing en vul die datum in.`);
  else if (date !== end) notices.push(`Dit is een uitkering tijdens het jaar, uit de overgedragen winst en de reserves. De winst van ${q.year} telt nog niet mee; een interimdividend uit die winst boekt de app niet.`);
  else notices.push(`Doe dit na alle andere boekingen van ${q.year}, ook die van de belasting, en voor je het boekjaar afsluit.`);
  if (tests.netAssets && roomCents <= 0) notices.push(`De nettoactieftest slaagt niet: het nettoactief is ${formatEuro(net.netCents)}, en ${formatEuro(Math.max(0, net.unavailableCents))} mag niet uitgekeerd worden. Er is geen dividend mogelijk.`);
  if (tests.netAssets && net.netCents < 0) notices.push('Het nettoactief is negatief. Ga met je accountant na of de alarmbelprocedure geldt.');
  if (!tests.netAssets) notices.push('Voor een vof of commv vraagt de wet geen nettoactieftest en geen liquiditeitstest. De app toont de cijfers wel.');
  return {
    year: q.year,
    date,
    yearClosed,
    legalForm,
    tests,
    resultCents: books.resultCents,
    availableCents: books.availableCents,
    netAssets: net,
    roomCents,
    legalReserveProposalCents: date === end ? legalReserveProposal(legalForm, books.resultCents, capital, legalReserve) : 0,
    reserves: accounts.filter((a) => isReserve(a) && !a.archivedAt).sort((a, b) => (a.code < b.code ? -1 : 1)).map((a) => ({ id: a.id, label: `${a.code} ${a.name}`, balanceCents: balance(a.code) })),
    ratesCheckedOn: RATES_CHECKED_ON,
    notices,
    items,
    books,
  };
}
const publicView = ({ books: _, ...v }: DividendView & { books: Books }): DividendView => v;

const choices = {
  date: z.iso.date().optional(),
  legalForm: z.enum(COMPANY_FORM_CODES as [CompanyForm, ...CompanyForm[]]).optional(),
  /** Equity that may not be paid out; left out: what the books say. */
  unavailableCents: amount.nullable().optional(),
};
export const dividendInput = z.object({ year, ...choices }).strict();

export async function getDividend(ctx: Ctx, input: z.input<typeof dividendInput>): Promise<DividendView> {
  const q = parseInput(dividendInput, input);
  return read(ctx, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    return publicView(await load(tx, ctx, q));
  });
}

/** The accounts of the page by code; a missing one is made. */
async function accountIds(tx: Tx, ctx: Ctx, codes: string[]): Promise<Map<string, string>> {
  const have = await accountsOf(tx, ctx);
  const out = new Map<string, string>();
  for (const code of new Set(codes)) {
    const { name, type } = DIVIDEND_ACCOUNTS[code as keyof typeof DIVIDEND_ACCOUNTS];
    const a = have.find((x) => x.code === code);
    if (a && a.type !== type) throw new ServiceError('validation', `Rekening ${code} heeft een ander type dan de app verwacht (${name}). Pas je rekeningen aan bij Grootboek.`);
    if (a?.archivedAt) throw new ServiceError('validation', `Rekening ${code} is gearchiveerd. Haal ze eerst terug bij Grootboek.`);
    if (a) out.set(code, a.id);
    else {
      const [row] = await tx.insert(ledgerAccounts).values({ administrationId: ctx.administrationId, code, name, type, closesAtYearEnd: type !== 'liability' }).returning({ id: ledgerAccounts.id });
      out.set(code, row!.id);
    }
  }
  return out;
}

const draftLine = (ledgerAccountId: string, amountCents: number, description: string) => ({ ledgerAccountId, amountCents, description, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null });
const seatOf = (a: Administration) => [a.addressLine1, [a.postalCode, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

export const createDividendDraftInput = dividendInput
  .extend({
    date: z.iso.date(),
    dividendCents: amount.default(0),
    /** Positive goes into the reserve, negative comes out of it. */
    reserves: z.array(z.object({ ledgerAccountId: z.uuid(), amountCents: z.number().int().min(-1e13).max(1e13) }).strict()).max(20).default([]),
    idempotencyKey,
  })
  .strict();

/** Prepares the entry of the decision, after the net asset test. */
export async function createDividendDraft(ctx: Ctx, input: z.input<typeof createDividendDraftInput>): Promise<DividendView> {
  const { idempotencyKey: key, ...q } = parseInput(createDividendDraftInput, input);
  return mutate(ctx, { action: 'dividend.create_draft', entityType: 'manual_entry', input: q, idempotencyKey: key }, async (tx) => {
    const administration = await requireBelgianCompany(tx, ctx, ONLY);
    await lock(tx, ctx);
    if (q.date > today()) throw new ServiceError('validation', 'Deze dag moet nog komen.');
    const v = await load(tx, ctx, q);
    if (v.yearClosed) throw new ServiceError('validation', `Boekjaar ${q.year} is afgesloten.`);
    if (v.items.some((i) => i.status === 'draft')) throw new ServiceError('conflict', 'Er staat al een concept klaar bij Memoriaal. Maak het definitief of verwijder het eerst.');
    const accounts = await accountsOf(tx, ctx);
    const moves = q.reserves.filter((m) => m.amountCents !== 0).map((m) => {
      const a = accounts.find((x) => x.id === m.ledgerAccountId);
      if (!a || !isReserve(a) || a.archivedAt) throw new ServiceError('validation', 'Kies een reserverekening die met 13 begint.');
      const balanceCents = v.reserves.find((r) => r.id === a.id)!.balanceCents;
      if (balanceCents + m.amountCents < 0) throw new ServiceError('validation', `Op ${a.code} ${a.name} staat maar ${formatEuro(balanceCents)}.`);
      return { accountId: a.id, code: a.code, cents: m.amountCents, label: `${a.code} ${a.name}` };
    });
    if (new Set(moves.map((m) => m.accountId)).size !== moves.length) throw new ServiceError('validation', 'Elke reserve staat er een keer in.');
    const lines = checked(() => appropriation({ availableCents: v.availableCents, dividendCents: q.dividendCents, moves }));
    // A reserve that is not free changes with this same entry. An amount of the user is already the amount after it.
    const unavailableCents = q.unavailableCents ?? netAssets(v.books.balances, moves).unavailableCents;
    const room = roomByTest(v.netAssets.netCents, unavailableCents);
    if (v.tests.netAssets && q.dividendCents > 0 && q.dividendCents > room) {
      throw new ServiceError('validation', `De nettoactieftest slaagt niet: ${room > 0 ? `er mag hoogstens ${formatEuro(room)} uitgekeerd worden` : 'er mag niets uitgekeerd worden'}. Het nettoactief is ${formatEuro(v.netAssets.netCents)} en daarvan mag ${formatEuro(Math.max(0, unavailableCents))} niet uitgekeerd worden.`);
    }
    const ids = await accountIds(tx, ctx, lines.flatMap((l) => ('code' in l.account ? [l.account.code] : [])));
    const description = q.date.endsWith('-12-31') ? `Resultaatverwerking ${q.year}` : `Uitkering van ${formatDateNl(q.date)}`;
    const draft = await insertManualEntryDraft(tx, ctx, { date: q.date, description, lines: lines.map((l) => draftLine('code' in l.account ? ids.get(l.account.code)! : l.account.id, l.cents, description)) });
    const carriedCents = v.availableCents - q.dividendCents - moves.reduce((n, m) => n + m.cents, 0);
    const documents = dividendDocuments({ name: administration.name, form: v.legalForm, formLabel: COMPANY_FORMS[v.legalForm].label, enterpriseNumber: administration.enterpriseNumber ?? '', seat: seatOf(administration), date: q.date, dividendCents: q.dividendCents, moves, carriedCents, ...v.netAssets, unavailableCents });
    const item: DividendItem = {
      id: randomUUID(),
      date: q.date,
      legalForm: v.legalForm,
      dividendCents: q.dividendCents,
      reserves: moves.map((m) => ({ ledgerAccountId: m.accountId, label: m.label, amountCents: m.cents })),
      netAssetsCents: v.netAssets.netCents,
      unavailableCents,
      manualEntryId: draft.id,
      status: 'draft',
      grant: null,
      report: q.dividendCents > 0 ? documents.report : null,
      minutes: documents.minutes,
    };
    await saveItems(tx, ctx, q.year, [...v.items, item]);
    return { result: publicView(await load(tx, ctx, q)), entityId: draft.id, summary: { date: q.date, dividendCents: q.dividendCents } };
  });
}

const which = { year, id: z.uuid() };
async function itemOf(tx: Tx, ctx: Ctx, q: { year: number; id: string }): Promise<{ items: DividendItem[]; item: DividendItem }> {
  const items = await loadItems(tx, ctx, q.year);
  const item = items.find((i) => i.id === q.id);
  if (!item) throw notFound('Deze uitkering');
  return { items, item };
}

export const createDividendGrantDraftInput = z
  .object({
    ...which,
    /** The day the dividend is granted or made payable; the rate and the 15 days follow from it. */
    grantedOn: z.iso.date(),
    parts: z.array(z.object({ kind: z.enum(DIVIDEND_KINDS), cents: z.number().int().min(1).max(1e13), reserveYear: z.number().int().min(2012).max(2999).nullable().optional() }).strict()).min(1).max(20),
    /** What the management body found about the liquidity test; required for a bv and a cv. */
    statement: z.object({ name: z.string().trim().min(2).max(200), on: z.iso.date(), text: z.string().trim().min(10).max(5000) }).strict().nullable().optional(),
    idempotencyKey,
  })
  .strict();

/** Prepares the entry of the withholding tax on the day the dividend is granted, with the figures for return 273A. */
export async function createDividendGrantDraft(ctx: Ctx, input: z.input<typeof createDividendGrantDraftInput>): Promise<DividendItem> {
  const { idempotencyKey: key, ...q } = parseInput(createDividendGrantDraftInput, input);
  return mutate(ctx, { action: 'dividend.create_grant_draft', entityType: 'manual_entry', input: q, idempotencyKey: key }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    await lock(tx, ctx);
    const { items, item } = await itemOf(tx, ctx, q);
    if (item.dividendCents === 0) throw new ServiceError('validation', 'Hier is geen dividend om toe te kennen.');
    if (item.status !== 'posted') throw new ServiceError('validation', 'Maak eerst de boeking van de resultaatverwerking definitief.');
    if (item.grant?.manualEntryId) throw new ServiceError('conflict', 'De roerende voorheffing van dit dividend staat al klaar of is al geboekt.');
    if (q.grantedOn < item.date) throw new ServiceError('validation', `De toekenning kan niet voor ${formatDateNl(item.date)}.`);
    if (q.grantedOn > today()) throw new ServiceError('validation', 'Deze dag moet nog komen. De tarieven kunnen dan veranderd zijn.');
    if (dividendTests(item.legalForm).liquidity && !q.statement) throw new ServiceError('validation', 'Voor een bv of cv moet het bestuursorgaan eerst vaststellen dat de liquiditeitstest slaagt. Vul in wie dat vaststelde, wanneer en waarom.');
    if (q.statement && q.statement.on > q.grantedOn) throw new ServiceError('validation', 'De vaststelling van de liquiditeitstest komt voor de toekenning.');
    if (await isLocked(tx, ctx, q.grantedOn, ['full'])) throw new ServiceError('validation', `Boekjaar ${q.grantedOn.slice(0, 4)} is afgesloten.`);
    const parts = q.parts.map((p) => ({ kind: p.kind, cents: p.cents, reserveYear: p.kind === 'liquidation_reserve' ? (p.reserveYear ?? null) : null }));
    const tax = checked(() => withholding(parts, item.dividendCents, q.grantedOn));
    let manualEntryId: string | null = null;
    if (tax.withheldCents > 0) {
      const ids = await accountIds(tx, ctx, ['471000', '453100']);
      const description = 'Roerende voorheffing op het dividend';
      manualEntryId = (await insertManualEntryDraft(tx, ctx, { date: q.grantedOn, description, lines: [draftLine(ids.get('471000')!, tax.withheldCents, description), draftLine(ids.get('453100')!, 0 - tax.withheldCents, description)] })).id;
    }
    const grant = { grantedOn: q.grantedOn, ...tax, returnBefore: returnDeadline(q.grantedOn), statement: q.statement ?? null, manualEntryId, status: manualEntryId ? ('draft' as const) : null };
    const result = { ...item, grant };
    await saveItems(tx, ctx, q.year, items.map((i) => (i.id === item.id ? result : i)));
    return { result, entityId: manualEntryId ?? item.manualEntryId, summary: { grantedOn: q.grantedOn, withheldCents: tax.withheldCents } };
  });
}

export const saveDividendDocumentsInput = z.object({ ...which, report: z.string().max(50_000).optional(), minutes: z.string().max(50_000).optional(), idempotencyKey }).strict();

/** Keeps the texts as the user changed them. */
export async function saveDividendDocuments(ctx: Ctx, input: z.input<typeof saveDividendDocumentsInput>): Promise<DividendItem> {
  const { idempotencyKey: key, ...q } = parseInput(saveDividendDocumentsInput, input);
  return mutate(ctx, { action: 'dividend.save_documents', entityType: 'manual_entry', input: q, idempotencyKey: key }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    await lock(tx, ctx);
    const { items, item } = await itemOf(tx, ctx, q);
    if (q.report !== undefined && item.report === null) throw new ServiceError('validation', 'Voor deze uitkering is er geen verslag over de liquiditeitstest.');
    const result = { ...item, report: q.report ?? item.report, minutes: q.minutes ?? item.minutes };
    await saveItems(tx, ctx, q.year, items.map((i) => (i.id === item.id ? result : i)));
    // The audit log says that the texts changed, not what is in them.
    return { result, entityId: item.manualEntryId, summary: { fields: Object.keys(q).filter((k) => k === 'report' || k === 'minutes') } };
  });
}
