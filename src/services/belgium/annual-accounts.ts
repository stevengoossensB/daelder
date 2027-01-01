import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type AnnualAccounts, type AnnualAccountsInput, type AssetLine, COMPANY_FORMS, COMPANY_FORM_CODES, COURTS, DEFAULT_INPUT, type EntryLine, type Figures, LAST_KNOWN_YEAR, MODEL_SIZES, type YearBooks, assetNotes, taxonomyVersion, bookFigures, detailOf, filingWarnings, missingForFiling, shownRubrics, sizeLimitsExceeded, smallFromFull, splitAddress, withoutReversed,
} from '@/core/belgium/annual-accounts';
import {
  CONSOLIDATION_CODES, type FullEntryLine, type FullInput, type FullLine, type FullNotes, type NoteValues, bookNotes, completePrior, fullLineTables, fullNotes, fullNotesOf, isDerived, isFullRubric, isLineTable, isNoteCode, isTextNote, priorGaps,
} from '@/core/belgium/annual-accounts-full';
import { annualAccountsXbrl } from '@/core/belgium/annual-accounts-xbrl';
import { contactXbrl, vendorXbrl } from '@/core/belgium/filing-contact';
import { normalizeEnterpriseNumber } from '@/core/belgium/identifiers';
import { FULL_NOTE_SECTIONS, FULL_TEXTS } from '@/core/belgium/nbb-full';
import { type AccountBalance, SECTION_NAMES, balanceRubrics } from '@/core/belgium/nbb-rubrics';
import { fiscalYearClosings } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from '../context';
import { mutate, parseInput, read } from '../run';
import { requireBelgianCompany } from './company';
import { loadFiledFigures } from './filed-accounts';
import { loadFilingContact } from './filing-contact';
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
const signed = z.number().int().min(-1e13).max(1e13);
const noteCode = z.string().max(10).refine((c) => isNoteCode(c) && !isDerived(c), 'Deze code bestaat niet in de toelichting, of volgt uit andere codes.');
const priorCode = z.string().max(10).refine((c) => (isNoteCode(c) && !isDerived(c)) || isFullRubric(c), 'Deze code bestaat niet in het volledig model, of volgt uit andere codes.');
const tableId = z.string().max(10).refine(isLineTable, 'Deze tabel bestaat niet in het volledig model.');
const textId = z.string().max(12).refine(isTextNote, 'Deze tekst bestaat niet in het volledig model.');
const country = z.string().regex(/^[A-Z]{2}$/, 'Geef het land als code van twee letters, zoals BE.');
const fullShape = {
  participations: z
    .array(
      z
        .object({
          name: word(200), enterpriseNumber: word(20).refine((n) => n === '' || normalizeEnterpriseNumber(n) !== null, 'Dit is geen geldig ondernemingsnummer.'), ...address, country, kind: word(200),
          shares: z.number().int().min(0).max(99_999_999_999), directBps: z.number().int().min(0).max(10_000), subsidiariesBps: z.number().int().min(0).max(10_000),
          accountsOn: z.iso.date().nullable(), currency: z.string().regex(/^[A-Z]{3}$/, 'Geef de munt als code van drie letters, zoals EUR.'), equityCents: signed, resultCents: signed,
        })
        .strict(),
    )
    .max(200),
  consolidation: z.enum(CONSOLIDATION_CODES as ['none', ...typeof CONSOLIDATION_CODES]),
};
const line = { title: word(5_000), amountCents: signed, priorCents: signed, shares: signed };
/** The notes of the full model. Amounts are in cents, a number with one decimal in tenths, other numbers in units. */
const fullSchema = z.object({ values: z.record(noteCode, signed), priorValues: z.record(priorCode, signed), lines: z.record(tableId, z.array(z.object(line).strict()).max(200)), texts: z.record(textId, word(20_000)), ...fullShape }).strict();
/** To save: what is left out stays, and null takes a value away. */
const fullPatch = z
  .object({
    values: z.record(noteCode, signed.nullable()),
    priorValues: z.record(priorCode, signed.nullable()),
    lines: z.record(tableId, z.array(z.object({ ...line, priorCents: signed.default(0), shares: signed.default(0) }).strict()).max(200)),
    texts: z.record(textId, word(20_000)),
    ...fullShape,
  })
  .partial()
  .strict();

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
    directors: z.array(z.object({ firstName: word(100), lastName: word(100), function: word(100), ...address, country, mandateFrom: z.iso.date().nullable().optional(), mandateTo: z.iso.date().nullable().optional() }).strict()).max(50),
    valuationRules: word(50_000),
    otherInformation: word(50_000),
    full: fullSchema,
  })
  .strict();
export const annualAccountsPatchSchema = annualAccountsInputSchema.extend({ full: fullPatch }).partial();

/** The notes of the full model, for the screen and for whoever fills them in. */
const fullViewSchema = z.object({
  /** With `form` every code that exists, otherwise only those with a value. */
  notes: z.array(
    z.object({
      section: z.string(),
      title: z.string(),
      code: z.string(),
      heading: z.string(),
      label: z.string(),
      /** am: an amount in cents; dec1: a number in tenths; int: a number. */
      type: z.string(),
      /** Null: the form has no such column. */
      current: z.number().int().nullable(),
      prior: z.number().int().nullable(),
      /** Follows from other codes, so it cannot be filled in. */
      derived: z.boolean(),
    }),
  ),
  lineTables: z.array(z.object({ id: z.string(), section: z.string(), label: z.string(), prior: z.boolean(), shares: z.boolean() })),
  texts: z.array(z.object({ id: z.string(), section: z.string(), label: z.string() })),
  /** Headings the filing of the year before did not have, to fill in with priorValues. */
  priorHeadings: z.array(z.object({ code: z.string(), label: z.string() })),
});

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
  /** Only with the full model. */
  full: fullViewSchema.nullable(),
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
  /** Balance sheet accounts at the start, and every line of the year: for the notes of the full model. */
  opening: AccountBalance[];
  lines: FullEntryLine[];
  hasEarlier: boolean;
}

/** The books of one year in the shape the calculation wants. A result that is not closed yet counts as carried forward. */
export async function loadBooks(tx: Tx, ctx: Ctx, year: number): Promise<BooksOfYear> {
  const rows = await linesOf(tx, ctx, year);
  const thisYear = rows.filter((r) => r.phase === 'year' && r.source_type !== 'year_close');
  const lines = (rs: Row[]): EntryLine[] => rs.map((r) => ({ entryId: r.entry_id, code: r.code, amountCents: Number(r.amount) }));
  const reversals = thisYear.flatMap((r) => (r.reverses ? [{ entryId: r.entry_id, reversesEntryId: r.reverses }] : []));
  const real = withoutReversed(thisYear.map((r) => ({ ...r, entryId: r.entry_id })), reversals);
  const purchase = (r: Row) => r.source_type === 'purchase_document' || r.source_type === 'bank_transaction';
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
    assetLines: real.filter((r) => /^2[1-8]/.test(r.code)).map((r) => ({ entryId: r.entryId, code: r.code, amountCents: Number(r.amount), purchase: purchase(r) })),
    opening: balances([...atStart.filter((r) => !isResult(r)), ...(openAtStart !== 0 ? [{ code: '140000', amount: String(openAtStart) } as Row] : [])]),
    lines: real.map((r) => ({ entryId: r.entryId, code: r.code, amountCents: Number(r.amount), purchase: purchase(r) })),
    hasEarlier: rows.some((r) => r.phase === 'before'),
  };
}

export async function isYearClosed(tx: Tx, ctx: Ctx, year: number): Promise<boolean> {
  const [row] = await tx.select({ id: fiscalYearClosings.id }).from(fiscalYearClosings).where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), eq(fiscalYearClosings.year, year), isNull(fiscalYearClosings.reopenedAt)));
  return !!row;
}

const SHARE_COUNTS = ['8702', '8703', '8761', '8762'];
const SHARE_TABLES = ['6.7.1-2', '6.7.1-4'];
/** What of the notes still holds a year later: the shares, the texts and the participations. */
function nextYear(f: FullInput): FullInput {
  return { ...f, values: Object.fromEntries(Object.entries(f.values).filter(([code]) => SHARE_COUNTS.includes(code))), priorValues: {}, lines: Object.fromEntries(Object.entries(f.lines).filter(([id]) => SHARE_TABLES.includes(id))) };
}

/** What was saved for this year, or a start from the year before and from Settings. */
async function inputOf(tx: Tx, ctx: Ctx, year: number, administration: Awaited<ReturnType<typeof requireBelgianCompany>>): Promise<{ input: AnnualAccountsInput; saved: boolean }> {
  const own = await loadYearInput<AnnualAccountsInput>(tx, ctx, KIND, year);
  if (own) return { input: { ...DEFAULT_INPUT, ...own, full: { ...DEFAULT_INPUT.full, ...own.full } }, saved: true };
  const earlier = await loadEarlierYearInput<AnnualAccountsInput>(tx, ctx, KIND, year);
  const fresh = { approvedOn: null, firstYear: false, priorIdentical: true, debtOverFiveYearsCents: null, employees: null, toDirectorsCents: 0, toEmployeesCents: 0, toOthersCents: 0 };
  if (earlier) return { input: { ...DEFAULT_INPUT, ...earlier, ...fresh, full: nextYear({ ...DEFAULT_INPUT.full, ...earlier.full }) }, saved: false };
  return { input: { ...DEFAULT_INPUT, address: { ...splitAddress(administration.addressLine1), postalCode: administration.postalCode ?? '', city: administration.city ?? '' } }, saved: false };
}

/**
 * The notes of the full model at the end of a year, for the year after it: from its filing, or else from the books. That
 * goes back year by year, because the purchase value in a filing is not in an opening balance.
 */
async function notesOf(tx: Tx, ctx: Ctx, year: number, administration: Awaited<ReturnType<typeof requireBelgianCompany>>): Promise<NoteValues | null> {
  const filed = await loadFiledFigures(tx, ctx, year);
  if (filed) return filed.notes ? filed.notes.current : null;
  const books = await loadBooks(tx, ctx, year);
  if (books.opening.length === 0 && books.lines.length === 0) return null;
  const { input } = await inputOf(tx, ctx, year, administration);
  const { capital } = COMPANY_FORMS[input.legalForm];
  const before = await notesOf(tx, ctx, year - 1, administration);
  const { figures } = bookFigures(books, capital, input, 'full');
  return notesFor(books, before, { input, capital, current: figures, prior: null }).current;
}

const notesFor = (books: BooksOfYear, before: NoteValues | null, a: { input: AnnualAccountsInput; capital: 'capital' | 'no_capital'; current: Figures; prior: Figures | null }): FullNotes =>
  fullNotesOf({ capital: a.capital, current: a.current, prior: a.prior, input: a.input.full, books: bookNotes({ opening: books.opening, closing: books.balance, result: books.result, lines: books.lines }, before), before, debtOverFiveYearsCents: a.input.debtOverFiveYearsCents, employees: a.input.employees });

async function load(tx: Tx, ctx: Ctx, year: number, form = false): Promise<{ view: AnnualAccountsView; accounts: AnnualAccounts }> {
  const administration = await requireBelgianCompany(tx, ctx, ONLY);
  const { input, saved } = await inputOf(tx, ctx, year, administration);
  const { capital } = COMPANY_FORMS[input.legalForm];
  const detail = detailOf(input.modelSize);
  const books = await loadBooks(tx, ctx, year);
  const { figures, unmapped } = bookFigures(books, capital, input, detail);
  const closed = await isYearClosed(tx, ctx, year);

  let prior: Figures | null = null;
  let priorSource: AnnualAccountsView['prior'] = null;
  /** Of a smaller filing, before the user added anything. */
  let gaps: { code: string; label: string }[] = [];
  if (!input.firstYear) {
    const filed = await loadFiledFigures(tx, ctx, year - 1);
    if (filed) {
      priorSource = 'filing';
      prior = filed.current;
      if (detail === 'full') {
        const opening = balanceRubrics(books.opening, capital, 'full');
        const known = completePrior(prior, {}, capital, opening);
        gaps = [...new Map(priorGaps(known, capital).flatMap((g) => g.parts.map((p) => [p.code, p] as const))).values()];
        prior = completePrior(prior, input.full.priorValues, capital, opening);
      } else if (filed.modelSize === 'full') prior = smallFromFull(prior);
    } else if (books.hasEarlier) {
      const before = await inputOf(tx, ctx, year - 1, administration);
      [prior, priorSource] = [bookFigures(await loadBooks(tx, ctx, year - 1), capital, before.input, detail).figures, 'books'];
    }
  }
  const full = detail === 'full' ? notesFor(books, input.firstYear ? null : await notesOf(tx, ctx, year - 1, administration), { input, capital, current: figures, prior }) : null;
  const accounts: AnnualAccounts = {
    year,
    enterpriseNumber: administration.enterpriseNumber ?? '',
    name: administration.legalName ?? administration.name,
    input,
    capital,
    current: figures,
    prior,
    notes: assetNotes(books.assetsAtStart, books.assetLines),
    full,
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
      notes: full ? [] : accounts.notes.filter((n) => n.rubrics.some((r) => r.cents !== 0)).map((n) => ({ title: n.title, rubrics: n.rubrics.map(({ code, label, cents }) => ({ code, label, cents })) })),
      full: full && fullView(full, capital, gaps, form),
      missing,
      warnings: filingWarnings(accounts, { priorFromFiling: priorSource === 'filing', newerTaxonomy: year > LAST_KNOWN_YEAR }),
      sizeLimitsExceeded: sizeLimitsExceeded(input.modelSize, year, { turnoverCents: figures.income['70'] ?? 0, totalCents: figures.assets['20/58'] ?? 0, employees: input.employees ?? 0 }),
    },
  };
}

function fullView(full: FullNotes, capital: 'capital' | 'no_capital', gaps: { code: string; label: string }[], form: boolean): z.infer<typeof fullViewSchema> {
  const place = new Map(FULL_NOTE_SECTIONS.flatMap((s) => s.notes.map((d) => [d, s] as const)));
  return {
    notes: fullNotes(capital).flatMap((d) => {
      const start = d.code.endsWith('P');
      const current = start || d.columns.includes('c') ? (full.current[d.code] ?? 0) : null;
      const prior = !start && d.columns.includes('p') ? (full.prior[d.code] ?? 0) : null;
      if (!form && !current && !prior) return [];
      const { id, title } = place.get(d)!;
      return [{ section: id, title, code: d.code, heading: d.heading, label: d.label, type: d.type, current, prior, derived: isDerived(d.code) }];
    }),
    lineTables: form ? fullLineTables(capital).map((t) => ({ id: t.id, section: t.section, label: t.label, prior: t.prior !== undefined, shares: t.shares !== undefined })) : [],
    texts: form ? FULL_TEXTS.map(({ id, section, label }) => ({ id, section, label })) : [],
    priorHeadings: gaps,
  };
}

const yearInput = z.object({ year: z.number().int().min(2022, 'De huidige modellen bestaan sinds 2022.').max(2999) }).strict();

/** With `form` the full model lists every note that exists, not only the ones with a value. */
export const getAnnualAccountsInput = yearInput.extend({ form: z.boolean().default(false) }).strict();

export async function getAnnualAccounts(ctx: Ctx, input: z.input<typeof getAnnualAccountsInput>): Promise<AnnualAccountsView> {
  const { year, form } = parseInput(getAnnualAccountsInput, input);
  return read(ctx, async (tx) => (await load(tx, ctx, year, form)).view);
}

export const saveAnnualAccountsInput = yearInput.extend({ details: annualAccountsPatchSchema, idempotencyKey: z.string().min(1).max(200).optional() }).strict();

const without = (now: NoteValues, patch: Record<string, number | null> = {}): NoteValues => Object.fromEntries(Object.entries({ ...now, ...patch }).filter((e): e is [string, number] => e[1] !== null));
const mergeFull = (now: FullInput, { values, priorValues, lines, texts, participations, ...rest }: z.output<typeof fullPatch>): FullInput => ({
  ...now,
  ...(rest as Partial<FullInput>),
  // The number is written one way, whatever way it was typed; an MCP schema cannot do that.
  participations: participations?.map((p) => ({ ...p, enterpriseNumber: normalizeEnterpriseNumber(p.enterpriseNumber) ?? '' })) ?? now.participations,
  values: without(now.values, values),
  priorValues: without(now.priorValues, priorValues),
  lines: Object.fromEntries(Object.entries({ ...now.lines, ...lines }).filter(([, l]) => l.length > 0)) as Record<string, FullLine[]>,
  texts: Object.fromEntries(Object.entries({ ...now.texts, ...texts }).filter(([, t]) => t !== '')),
});

/** Saves what the user filled in; a field that is left out keeps its value. */
export async function saveAnnualAccounts(ctx: Ctx, input: z.input<typeof saveAnnualAccountsInput>): Promise<AnnualAccountsView> {
  const { year, details, idempotencyKey } = parseInput(saveAnnualAccountsInput, input);
  return mutate(ctx, { action: 'annual_accounts.save', entityType: 'year_inputs', input: { year, details }, idempotencyKey }, async (tx) => {
    const administration = await requireBelgianCompany(tx, ctx, ONLY);
    const { input: now } = await inputOf(tx, ctx, year, administration);
    const id = await saveYearInput(tx, ctx, KIND, year, { ...now, ...details, full: mergeFull(now.full, details.full ?? {}) } satisfies AnnualAccountsInput);
    // The audit log says which fields changed, not the addresses in them.
    return { result: (await load(tx, ctx, year)).view, entityId: id, summary: { year, fields: Object.keys(details) } };
  });
}

/** What the National Bank accepts in a file name: letters without accents, digits, spaces, dots, dashes and underscores. */
const plainName = (s: string) => s.normalize('NFD').replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'jaarrekening';

/**
 * The accounts, the contact person if there is one, and the program that made them: three files the filing application
 * of the National Bank takes together in one zip (BE120).
 */
export async function annualAccountsPackage(ctx: Ctx, year: number): Promise<{ filename: string; files: { name: string; data: Uint8Array }[] }> {
  const { xml, accounts } = await annualAccountsFile(ctx, year);
  const contact = await read(ctx, (tx) => loadFilingContact(tx, ctx));
  const of = { enterpriseNumber: accounts.enterpriseNumber, year, version: taxonomyVersion(year) };
  const name = plainName(accounts.name);
  const file = (part: string, text: string) => ({ name: `${name}-${part}.xbrl`, data: Buffer.from(text, 'utf8') });
  return {
    filename: `jaarrekening-${accounts.enterpriseNumber}-${year}.zip`,
    files: [file('data', xml), ...(contact ? [file('contact', contactXbrl(contact, of))] : []), file('vendor', vendorXbrl(of))],
  };
}

/** The file for the filing application of the National Bank. */
export async function annualAccountsFile(ctx: Ctx, year: number): Promise<{ filename: string; xml: string; accounts: AnnualAccounts }> {
  parseInput(yearInput, { year });
  const { view, accounts } = await read(ctx, (tx) => load(tx, ctx, year));
  if (view.missing.length > 0) throw new ServiceError('validation', `De jaarrekening is nog niet volledig: ${view.missing.join(' ')}`);
  return { filename: `jaarrekening-${accounts.enterpriseNumber}-${year}.xbrl`, xml: annualAccountsXbrl(accounts), accounts };
}
