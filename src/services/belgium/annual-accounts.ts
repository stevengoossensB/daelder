import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type AnnualAccounts, type AnnualAccountsInput, type AssetLine, COMPANY_FORMS, COMPANY_FORM_CODES, COURTS, DEFAULT_INPUT, type EntryLine, type Figures, LAST_KNOWN_YEAR, MODEL_SIZES, type YearBooks, assetNotes, bookFigures, filingWarnings, missingForFiling, shownRubrics, sizeLimitsExceeded, splitAddress, withoutReversed,
} from '@/core/belgium/annual-accounts';
import { annualAccountsXbrl } from '@/core/belgium/annual-accounts-xbrl';
import { type AccountBalance, SECTION_NAMES } from '@/core/belgium/nbb-rubrics';
import { fiscalYearClosings } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from '../context';
import { mutate, parseInput, read } from '../run';
import { requireBelgianCompany } from './company';
import { loadFiledFigures } from './filed-accounts';
import { debtOverFiveYears } from './loans';
import { loadEarlierYearInput, loadYearInput, saveYearInput } from './year-inputs';

/**
 * The annual accounts for the National Bank (docs/beslissingen-belgie.md BE34): the figures come from the journal entries,
 * the rest from what the user filled in. The file is refused until nothing is missing; the user files it.
 */

const ONLY = 'De jaarrekening voor de Nationale Bank';
const KIND = 'annual_accounts';

const word = (max: number) => z.string().trim().max(max);
const amount = z.number().int().min(0).max(1e13);
const address = { street: word(200), number: word(50), postalCode: word(20), city: word(100) };
export const annualAccountsInputSchema = z
  .object({
    modelSize: z.enum(MODEL_SIZES),
    legalForm: z.enum(COMPANY_FORM_CODES as ['bv', ...typeof COMPANY_FORM_CODES]),
    address: z.object(address).strict(),
    court: z.union([z.literal(''), z.enum(COURTS)]),
    lastDeedOn: z.iso.date().nullable(),
    approvedOn: z.iso.date().nullable(),
    firstYear: z.boolean(),
    priorIdentical: z.boolean(),
    discloseTurnover: z.boolean(),
    accountantVerified: z.boolean(),
    debtOverFiveYearsCents: amount.nullable(),
    employees: z.number().int().min(0).max(100_000).nullable(),
    toDirectorsCents: amount,
    toEmployeesCents: amount,
    toOthersCents: amount,
    directors: z.array(z.object({ firstName: word(100), lastName: word(100), function: word(100), ...address, country: z.string().regex(/^[A-Z]{2}$/, 'Geef het land als code van twee letters, zoals BE.') }).strict()).max(50),
    valuationRules: word(50_000),
    otherInformation: word(50_000),
  })
  .strict();

const rubric = z.object({ section: z.enum(SECTION_NAMES as ['assets', ...typeof SECTION_NAMES]), code: z.string(), label: z.string(), currentCents: z.number().int(), priorCents: z.number().int() });
export const annualAccountsViewSchema = z.object({
  year: z.number().int(),
  name: z.string(),
  enterpriseNumber: z.string().nullable(),
  /** The financial year is closed; before that the figures are provisional. */
  closed: z.boolean(),
  /** The user saved the details of this year at least once. */
  saved: z.boolean(),
  input: annualAccountsInputSchema,
  /** Where the comparatives come from. */
  loansOverFiveYearsCents: z.number().int().nullable().describe('Volgens het leningenregister: wat na meer dan vijf jaar vervalt. Een voorstel voor debtOverFiveYearsCents; null zonder leningen in het register.'),
  prior: z.enum(['filing', 'books']).nullable(),
  rubrics: z.array(rubric),
  notes: z.array(z.object({ title: z.string(), rubrics: z.array(z.object({ code: z.string(), label: z.string(), cents: z.number().int() })) })),
  /** What keeps the file from being made. */
  missing: z.array(z.string()),
  warnings: z.array(z.string()),
  /** Criteria above the limit of the chosen model; more than one means that model may not fit. */
  sizeLimitsExceeded: z.number().int(),
});
export type AnnualAccountsView = z.infer<typeof annualAccountsViewSchema>;

interface Row extends Record<string, unknown> {
  entry_id: string;
  code: string;
  type: string;
  amount: string;
  source_type: string;
  phase: 'before' | 'opening' | 'year';
  reverses: string | null;
}

/** Every line up to the end of the year, with the opening balance (from an import or from filed accounts) set apart. The other entries of an imported year are entries of that year. */
async function linesOf(tx: Tx, ctx: Ctx, year: number): Promise<Row[]> {
  const r = await tx.execute<Row>(sql`
    select e.id as entry_id, a.code, a.type, l.amount_cents::text as amount, e.source_type, e.reverses_entry_id as reverses,
           case when e.date < ${`${year}-01-01`}::date then 'before'
                when e.source_type = 'opening_balance' or exists (select 1 from filed_accounts f where f.administration_id = e.administration_id and f.opening_entry_id = e.manual_entry_id) then 'opening'
                else 'year' end as phase
      from journal_entries e
      join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where e.administration_id = ${ctx.administrationId} and e.date <= ${`${year}-12-31`}::date
     order by e.entry_no, l.line_no`);
  return r.rows;
}

const isResult = (r: Row) => r.type === 'revenue' || r.type === 'expense';
function balances(rows: readonly Row[]): AccountBalance[] {
  const sums = new Map<string, number>();
  for (const r of rows) sums.set(r.code, (sums.get(r.code) ?? 0) + Number(r.amount));
  return [...sums].map(([code, balanceCents]) => ({ code, balanceCents })).sort((a, b) => a.code.localeCompare(b.code));
}

export interface BooksOfYear extends YearBooks {
  assetsAtStart: AccountBalance[];
  /** 13 and 14 at the start; an earlier result that was not closed counts on 14. */
  equityAtStart: AccountBalance[];
  assetLines: AssetLine[];
  hasEarlier: boolean;
}

/** The books of one year in the shape the calculation wants. A result that is not closed yet counts as carried forward. */
export async function loadBooks(tx: Tx, ctx: Ctx, year: number): Promise<BooksOfYear> {
  const rows = await linesOf(tx, ctx, year);
  const thisYear = rows.filter((r) => r.phase === 'year' && r.source_type !== 'year_close');
  const lines = (rs: Row[]): EntryLine[] => rs.map((r) => ({ entryId: r.entry_id, code: r.code, amountCents: Number(r.amount) }));
  const reversals = thisYear.flatMap((r) => (r.reverses ? [{ entryId: r.entry_id, reversesEntryId: r.reverses }] : []));
  const real = withoutReversed(thisYear.map((r) => ({ ...r, entryId: r.entry_id })), reversals);
  const touches14 = new Set(real.filter((r) => r.code.startsWith('14')).map((r) => r.entryId));
  const atStart = rows.filter((r) => r.phase !== 'year');
  const open = rows.filter(isResult).reduce((n, r) => n + Number(r.amount), 0);
  const openAtStart = atStart.filter(isResult).reduce((n, r) => n + Number(r.amount), 0);
  return {
    balance: balances([...rows.filter((r) => !isResult(r)), ...(open !== 0 ? [{ code: '140000', amount: String(open) } as Row] : [])]),
    result: balances(thisYear.filter(isResult)),
    carriedInCents: 0 - openAtStart - atStart.filter((r) => r.code.startsWith('14')).reduce((n, r) => n + Number(r.amount), 0),
    movements: lines(real.filter((r) => touches14.has(r.entryId))),
    assetsAtStart: balances(atStart.filter((r) => /^2[1-8]/.test(r.code))),
    equityAtStart: balances([...atStart.filter((r) => /^1[34]/.test(r.code)), ...(openAtStart !== 0 ? [{ code: '140000', amount: String(openAtStart) } as Row] : [])]),
    assetLines: real.filter((r) => /^2[1-8]/.test(r.code)).map((r) => ({ entryId: r.entryId, code: r.code, amountCents: Number(r.amount), purchase: r.source_type === 'purchase_document' || r.source_type === 'bank_transaction' })),
    hasEarlier: rows.some((r) => r.phase === 'before'),
  };
}

export async function isYearClosed(tx: Tx, ctx: Ctx, year: number): Promise<boolean> {
  const [row] = await tx.select({ id: fiscalYearClosings.id }).from(fiscalYearClosings).where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), eq(fiscalYearClosings.year, year), isNull(fiscalYearClosings.reopenedAt)));
  return !!row;
}

/** What was saved for this year, or a start from the year before and from Settings. */
async function inputOf(tx: Tx, ctx: Ctx, year: number, administration: Awaited<ReturnType<typeof requireBelgianCompany>>): Promise<{ input: AnnualAccountsInput; saved: boolean }> {
  const own = await loadYearInput<AnnualAccountsInput>(tx, ctx, KIND, year);
  if (own) return { input: { ...DEFAULT_INPUT, ...own }, saved: true };
  const earlier = await loadEarlierYearInput<AnnualAccountsInput>(tx, ctx, KIND, year);
  const fresh = { approvedOn: null, firstYear: false, priorIdentical: true, debtOverFiveYearsCents: null, employees: null, toDirectorsCents: 0, toEmployeesCents: 0, toOthersCents: 0 };
  if (earlier) return { input: { ...DEFAULT_INPUT, ...earlier, ...fresh }, saved: false };
  return { input: { ...DEFAULT_INPUT, address: { ...splitAddress(administration.addressLine1), postalCode: administration.postalCode ?? '', city: administration.city ?? '' } }, saved: false };
}

async function load(tx: Tx, ctx: Ctx, year: number): Promise<{ view: AnnualAccountsView; accounts: AnnualAccounts }> {
  const administration = await requireBelgianCompany(tx, ctx, ONLY);
  const { input, saved } = await inputOf(tx, ctx, year, administration);
  const { capital } = COMPANY_FORMS[input.legalForm];
  const books = await loadBooks(tx, ctx, year);
  const { figures, unmapped } = bookFigures(books, capital, input);
  const closed = await isYearClosed(tx, ctx, year);

  let prior: Figures | null = null;
  let priorSource: AnnualAccountsView['prior'] = null;
  if (!input.firstYear) {
    const filed = await loadFiledFigures(tx, ctx, year - 1);
    if (filed) [prior, priorSource] = [filed.current, 'filing'];
    else if (books.hasEarlier) {
      const before = await inputOf(tx, ctx, year - 1, administration);
      [prior, priorSource] = [bookFigures(await loadBooks(tx, ctx, year - 1), capital, before.input).figures, 'books'];
    }
  }
  const accounts: AnnualAccounts = {
    year,
    enterpriseNumber: administration.enterpriseNumber ?? '',
    name: administration.legalName ?? administration.name,
    input,
    capital,
    current: figures,
    prior,
    notes: assetNotes(books.assetsAtStart, books.assetLines),
  };
  const missing = missingForFiling(accounts, unmapped);
  if (!closed) missing.unshift(`Sluit eerst boekjaar ${year} af bij Periodes. De cijfers hieronder zijn voorlopig.`);
  return {
    accounts,
    view: {
      year,
      name: accounts.name,
      enterpriseNumber: administration.enterpriseNumber,
      closed,
      saved,
      input,
      loansOverFiveYearsCents: await debtOverFiveYears(tx, ctx, year),
      prior: priorSource,
      rubrics: SECTION_NAMES.flatMap((section) => shownRubrics(accounts, section).map((r) => ({ section, code: r.code, label: r.label, currentCents: r.currentCents, priorCents: r.priorCents }))),
      notes: accounts.notes.filter((n) => n.rubrics.some((r) => r.cents !== 0)).map((n) => ({ title: n.title, rubrics: n.rubrics.map(({ code, label, cents }) => ({ code, label, cents })) })),
      missing,
      warnings: filingWarnings(accounts, { priorFromFiling: priorSource === 'filing', newerTaxonomy: year > LAST_KNOWN_YEAR }),
      sizeLimitsExceeded: sizeLimitsExceeded(input.modelSize, year, { turnoverCents: figures.income['70'] ?? 0, totalCents: figures.assets['20/58'] ?? 0, employees: input.employees ?? 0 }),
    },
  };
}

const yearInput = z.object({ year: z.number().int().min(2022, 'De huidige modellen bestaan sinds 2022.').max(2999) }).strict();

export async function getAnnualAccounts(ctx: Ctx, input: z.input<typeof yearInput>): Promise<AnnualAccountsView> {
  const { year } = parseInput(yearInput, input);
  return read(ctx, async (tx) => (await load(tx, ctx, year)).view);
}

export const saveAnnualAccountsInput = yearInput.extend({ details: annualAccountsInputSchema.partial(), idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** Saves what the user filled in; a field that is left out keeps its value. */
export async function saveAnnualAccounts(ctx: Ctx, input: z.input<typeof saveAnnualAccountsInput>): Promise<AnnualAccountsView> {
  const { year, details, idempotencyKey } = parseInput(saveAnnualAccountsInput, input);
  return mutate(ctx, { action: 'annual_accounts.save', entityType: 'year_inputs', input: { year, details }, idempotencyKey }, async (tx) => {
    const administration = await requireBelgianCompany(tx, ctx, ONLY);
    const { input: now } = await inputOf(tx, ctx, year, administration);
    const id = await saveYearInput(tx, ctx, KIND, year, { ...now, ...details });
    // The audit log says which fields changed, not the addresses in them.
    return { result: (await load(tx, ctx, year)).view, entityId: id, summary: { year, fields: Object.keys(details) } };
  });
}

/** The file for the filing application of the National Bank. */
export async function annualAccountsFile(ctx: Ctx, year: number): Promise<{ filename: string; xml: string }> {
  parseInput(yearInput, { year });
  const { view, accounts } = await read(ctx, (tx) => load(tx, ctx, year));
  if (view.missing.length > 0) throw new ServiceError('validation', `De jaarrekening is nog niet volledig: ${view.missing.join(' ')}`);
  return { filename: `jaarrekening-${accounts.enterpriseNumber}-${year}.xbrl`, xml: annualAccountsXbrl(accounts) };
}
