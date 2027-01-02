import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type BalanceSheet,
  LEDGER_VIEWS,
  type Period,
  type PeriodStatus,
  type ProfitAndLoss,
  type ReportAccount,
  type ReportLine,
  type TrialBalance,
  type VatReport,
  RUBRIC_LABELS,
  ReportError,
  UNSUPPORTED_RUBRICS,
  balanceSheet,
  daysOverdue,
  drillDown,
  ledgerStatement,
  openItems,
  periodStatus,
  profitAndLoss,
  resultAllocation,
  quarterOf,
  quarterPeriod,
  resolvePeriod,
  trialBalance,
  vatCounting,
  vatReport,
  vatReturnDueDate,
  yearPeriod,
} from '@/core/reports';
import { previousVatPeriod, belgianVatReturnDueDate, vatPeriodLabel, type VatPeriod } from '@/core/belgium/periods';
import { belgianOutsideReturn } from '@/core/belgium/split-period';
import { type VatPeriodStatus, belgianVatReport, vatPeriodStatus } from '@/core/belgium/vat-report';
import { isAppropriation } from '@/core/belgium/appropriation';
import { type Grid } from '@/core/belgium/grids';
import { type AnnualAccountsDates, type CompanyNotice, annualAccountsDates, annualAccountsNotice, excessiveLoan, foundationAccountsDates, longDate, unappropriatedYears } from '@/core/company-notices';
import { type ResultWords, appropriatesResult } from '@/core/legal-form-profiles';
import { formatEuro } from '@/core/money';
import { compareAccounts, dayYearBefore, periodYearBefore } from '@/core/report-comparison';
import { QUARTER_STATES, type QuarterBooks, type QuarterState, isPartlyImportedYear } from '@/core/quarter-state';
import { type AccountType } from '@/core/seed-data';
import { type OutsideReturn, outsideReturn } from '@/core/split-quarter';
import { RUBRICS, type VatComponent, type VatTag } from '@/core/vat';
import { type IcpReturnLine, icpReturn } from '@/core/vat-correction';
import { type RubricTotals } from '@/core/vat-report';
import { today } from '@/core/today';
import {
  administrations,
  bankAccounts,
  bankTransactions,
  contacts,
  fiscalYearClosings,
  journalEntries,
  journalLines,
  ledgerAccounts,
  periodLocks,
  purchaseDocuments,
  salesInvoices,
  vatCodes,
  vatCorrections,
  vatReturns,
} from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { loadVatPeriods, vatPeriodOn } from './belgium/periods';
import { type AdvancesView, advancesSchema, loadAdvances } from './advances';
import { bookkeepingStart } from './closing';
import { type PeriodBankBalance, loadPeriodBankBalances, periodBankBalanceSchema } from './bank-balance';
import { type ClearingBalance, clearingBalanceSchema, loadClearingBalances } from './clearing-balance';
import { loadOwnVat, loadQuarterBooks, outsideReturnSchema } from './closing';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf, requireCountry } from './country';
import { loadProfile } from './legal-form';
import { type PartnerCapitalView, loadPartnerCapital } from './partners';
import { parseInput, read } from './run';
import { type LateDraftSalesInvoices, lateDraftSalesInvoicesSchema, loadLateDrafts } from './sales-invoices';
import { userNames } from './user-names';
import {
  type OpenCorrectionSummary,
  type PeriodOpenCorrections,
  correctionGroupSchema,
  loadCorrectionsOf,
  loadOpenCorrections,
  loadOpenCorrectionsIn,
  openCorrectionSummarySchema,
  periodOpenCorrectionsSchema,
  quarterSchema,
  summarizeOpen,
} from './vat-corrections';
import { getVatPeriod, loadVatPeriod, requireVatReturns } from './vat-period';
import { type SupplementLine, loadSupplementLines, supplementLineSchema } from './vat-supplement';

export { RUBRIC_LABELS, UNSUPPORTED_RUBRICS };

/**
 * Reports (SPEC.md 8, 10): the use-cases behind the report screens and the MCP read tools. Every
 * report loads journal lines in the tenant transaction and hands them to the pure functions in
 * src/core/reports.ts. Amounts are integer cents.
 */

// ===== Shared input =====

const isoDate = z.iso.date();

/** A period as from/to, as year and quarter or month, or as a whole year. */
export const periodInput = z
  .object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    year: z.number().int().min(1900).max(9999).optional(),
    quarter: z.number().int().min(1).max(4).optional(),
    month: z.number().int().min(1).max(12).optional(),
  })
  .strict();
export type PeriodInput = z.input<typeof periodInput>;

export const periodSchema = z.object({ from: z.string(), to: z.string() });

export function period(input: z.infer<typeof periodInput>): Period {
  try {
    return resolvePeriod(input);
  } catch (e) {
    if (e instanceof ReportError) throw new ServiceError('validation', 'Ongeldige periode: geef van en tot, of een jaar (en kwartaal).', e.message);
    throw e;
  }
}

export const offsetCursor = z.string().regex(/^\d{1,9}$/);

export function pageOf<T>(all: readonly T[], limit: number, cursor: string | undefined): { items: T[]; nextCursor: string | null } {
  const start = cursor ? Number(cursor) : 0;
  const items = all.slice(start, start + limit);
  return { items, nextCursor: start + limit < all.length ? String(start + limit) : null };
}

/** Today in the Netherlands (YYYY-MM-DD). */
export const todayInNetherlands = today;

// ===== Loading =====

interface Books {
  accounts: ReportAccount[];
  byId: Map<string, ReportAccount>;
  vatCodeById: Map<string, string>;
}

export async function loadBooks(tx: Tx, administrationId: string): Promise<Books> {
  const rows = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, type: ledgerAccounts.type, systemRole: ledgerAccounts.systemRole })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.administrationId, administrationId))
    .orderBy(asc(ledgerAccounts.code));
  const belgian = (await countryOf(tx, administrationId)) === 'BE';
  const accounts = rows.map((r) => ({ ...r, type: r.type as AccountType, ...(belgian && isAppropriation(r.code) ? { appropriation: true } : {}) }));
  const codes = await tx.select({ id: vatCodes.id, code: vatCodes.code }).from(vatCodes).where(eq(vatCodes.administrationId, administrationId));
  return { accounts, byId: new Map(accounts.map((a) => [a.id, a])), vatCodeById: new Map(codes.map((c) => [c.id, c.code])) };
}

interface LineFilter {
  dateFrom?: string;
  dateTo?: string;
  /** Everything that can count in the VAT of this period (B256); `vatReport` picks what does. */
  vatPeriod?: Period;
  accountIds?: string[];
  withRubric?: boolean;
}

/** Journal lines with their entry, filtered in SQL. */
export async function loadLines(tx: Tx, administrationId: string, f: LineFilter = {}): Promise<ReportLine[]> {
  if (f.accountIds && f.accountIds.length === 0) return [];
  const rows = await tx
    .select({
      entryId: journalLines.entryId,
      entryNo: journalEntries.entryNo,
      date: journalEntries.date,
      vatDate: journalEntries.vatDate,
      sourceType: journalEntries.sourceType,
      imported: sql<boolean>`${journalEntries.ledgerImportId} is not null`,
      fiscalYearClosingId: journalEntries.fiscalYearClosingId,
      sourceId: sql<string | null>`coalesce(${journalEntries.salesInvoiceId}, ${journalEntries.purchaseDocumentId}, ${journalEntries.bankTransactionId}, ${journalEntries.manualEntryId}, ${journalEntries.vatReturnId}, ${journalEntries.fiscalYearClosingId}, ${journalEntries.ledgerImportId})`,
      entryDescription: journalEntries.description,
      lineNo: journalLines.lineNo,
      accountId: journalLines.ledgerAccountId,
      amountCents: journalLines.amountCents,
      description: journalLines.description,
      vatCodeId: journalLines.vatCodeId,
      vatRubric: journalLines.vatRubric,
      vatComponent: journalLines.vatComponent,
      contactId: journalLines.contactId,
      salesInvoiceId: journalLines.salesInvoiceId,
      purchaseDocumentId: journalLines.purchaseDocumentId,
      corrects: vatCorrections.periodStart,
      declaredKind: vatReturns.kind,
      declaredFrom: vatReturns.periodStart,
      declaredTo: vatReturns.periodEnd,
    })
    .from(journalLines)
    .innerJoin(journalEntries, and(eq(journalEntries.administrationId, journalLines.administrationId), eq(journalEntries.id, journalLines.entryId)))
    .leftJoin(vatCorrections, and(eq(vatCorrections.administrationId, journalLines.administrationId), eq(vatCorrections.entryId, journalLines.entryId)))
    .leftJoin(vatReturns, and(eq(vatReturns.administrationId, vatCorrections.administrationId), eq(vatReturns.id, vatCorrections.declaredInVatReturnId)))
    .where(
      and(
        eq(journalLines.administrationId, administrationId),
        f.dateFrom ? gte(journalEntries.date, f.dateFrom) : undefined,
        f.dateTo ? lte(journalEntries.date, f.dateTo) : undefined,
        f.vatPeriod
          ? or(
              and(gte(journalEntries.vatDate, f.vatPeriod.from), lte(journalEntries.vatDate, f.vatPeriod.to)),
              and(eq(vatReturns.kind, 'return'), lte(vatReturns.periodStart, f.vatPeriod.to), gte(vatReturns.periodEnd, f.vatPeriod.from)),
            )
          : undefined,
        f.accountIds ? inArray(journalLines.ledgerAccountId, f.accountIds) : undefined,
        f.withRubric ? isNotNull(journalLines.vatRubric) : undefined,
      ),
    )
    .orderBy(asc(journalEntries.entryNo), asc(journalLines.lineNo));
  return rows.map(({ corrects, declaredKind, declaredFrom, declaredTo, ...r }) => ({
    ...r,
    vatRubric: r.vatRubric as VatTag | null,
    vatComponent: r.vatComponent as VatComponent | null,
    vatCounting: vatCounting(r.vatDate, corrects ? { periodStart: corrects, declaredIn: declaredKind ? { kind: declaredKind as 'return' | 'supplement', periodStart: declaredFrom!, periodEnd: declaredTo! } : null } : null),
  }));
}

/** The Belgian grids depend on the account class, so the lines need the account code. */
export const withAccountCodes = (lines: readonly ReportLine[], books: Books): ReportLine[] => lines.map((l) => ({ ...l, accountCode: books.byId.get(l.accountId)?.code }));

const accountIdsWithRole = (books: Books, roles: string[]) => books.accounts.filter((a) => a.systemRole && roles.includes(a.systemRole)).map((a) => a.id);

// ===== Profit and loss =====

export type ProfitAndLossReport = z.infer<typeof profitAndLossSchema>;
export type BalanceSheetReport = z.infer<typeof balanceSheetSchema>;

const accountAmountSchema = z.object({ accountId: z.uuid(), code: z.string(), name: z.string(), amountCents: z.number().int() });

const comparedSchema = accountAmountSchema.extend({ previousCents: z.number().int().describe('Een jaar eerder.'), differenceCents: z.number().int().describe('Dit jaar min het jaar ervoor.') });
const completeSchema = z.boolean().describe('false: de boekhouding begon pas tijdens die periode.');

export const profitAndLossSchema = z.object({
  period: periodSchema,
  revenue: z.array(accountAmountSchema).describe('Omzet per rekening, positief.'),
  expenses: z.array(accountAmountSchema).describe('Kosten per rekening, positief.'),
  revenueTotalCents: z.number().int(),
  expenseTotalCents: z.number().int(),
  resultCents: z.number().int().describe('Omzet min kosten (bij een bv na vennootschapsbelasting); positief is winst.'),
  resultBeforeTaxCents: z.number().int().optional().describe('Alleen bij een bv: resultaat voor belasting.'),
  corporateIncomeTaxCents: z.number().int().optional().describe('Alleen bij een bv: vennootschapsbelasting, zoals zelf geboekt; negatief is een bate. Zit niet in expenses.'),
  allocation: z
    .object({
      accounts: z.array(accountAmountSchema).describe('Per rekening van het vermogen de toevoeging; negatief is een onttrekking.'),
      pendingCents: z.number().int().describe('Saldo dat nog niet is bestemd, omdat het jaar niet is afgesloten.'),
      earlierYearsCents: z.number().int().describe('Saldo van eerdere jaren dat met deze afsluiting is meegenomen. De rekeningen samen, plus pendingCents, min dit bedrag is resultCents.'),
      directCents: z.number().int().describe('Rechtstreeks op het vermogen geboekt, dus niet in deze staat. Een uitgave uit een reserve of fonds hoort eerst als last in de staat.'),
    })
    .optional()
    .describe('Alleen bij een stichting of vereniging en een heel kalenderjaar dat niet is geïmporteerd: de bestemming van het saldo.'),
  comparison: z
    .object({
      period: periodSchema,
      complete: completeSchema,
      revenue: z.array(comparedSchema),
      expenses: z.array(comparedSchema),
      revenueTotalCents: z.number().int(),
      expenseTotalCents: z.number().int(),
      resultCents: z.number().int(),
      resultBeforeTaxCents: z.number().int().optional(),
      corporateIncomeTaxCents: z.number().int().optional(),
    })
    .nullable()
    .optional()
    .describe('Een jaar eerder, als erom gevraagd is; de totalen zijn die van toen. null: er is geen boekhouding van een jaar eerder.'),
});
export const profitAndLossInput = periodInput.extend({ compare: z.boolean().optional().describe('true: ook dezelfde periode of dag een jaar eerder, met het verschil.') }).strict();

/** Winst-en-verliesrekening over a period, by entry date (the year-end closing entry left out). */
export async function getProfitAndLoss(ctx: Ctx, input: z.input<typeof profitAndLossInput>): Promise<ProfitAndLossReport> {
  const { compare, ...asked } = parseInput(profitAndLossInput, input);
  const p = period(asked);
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const year = Number(p.from.slice(0, 4));
    const ids = books.accounts.filter((a) => a.type === 'revenue' || a.type === 'expense').map((a) => a.id);
    const over = async (q: Period) => profitAndLoss(books.accounts, await loadLines(tx, ctx.administrationId, { dateFrom: q.from, dateTo: q.to, accountIds: ids }), q);
    /** Only when there was a bookkeeping a year earlier; without the question the report is as it always was. */
    const withComparison = async (now: ProfitAndLoss): Promise<ProfitAndLossReport> => {
      if (!compare) return now;
      const before = periodYearBefore(p);
      const start = await bookkeepingStart(tx, ctx);
      if (start === null || start > before.to) return { ...now, comparison: null };
      const { period: _, ...then } = await over(before);
      return { ...now, comparison: { ...then, period: before, complete: start <= before.from, revenue: compareAccounts(now.revenue, then.revenue), expenses: compareAccounts(now.expenses, then.expenses) } };
    };
    if (p.from === `${year}-01-01` && p.to === `${year}-12-31` && (await loadProfile(tx, ctx.administrationId)).showsAllocation) {
      const lines = await loadLines(tx, ctx.administrationId, { dateFrom: p.from, dateTo: p.to });
      const allocation = resultAllocation(books.accounts, lines, year);
      return withComparison({ ...profitAndLoss(books.accounts, lines, p), ...(allocation ? { allocation } : {}) });
    }
    return withComparison(await over(p));
  });
}

// ===== Balance sheet =====

export const balanceSheetInput = z.object({ date: isoDate, compare: z.boolean().optional().describe('true: ook dezelfde periode of dag een jaar eerder, met het verschil.') }).strict();

export const balanceSheetSchema = z.object({
  date: z.string(),
  assets: z.array(accountAmountSchema).describe('Activa, debet positief.'),
  liabilities: z.array(accountAmountSchema).describe('Schulden, credit positief.'),
  equity: z.array(accountAmountSchema).describe('Rekeningen van het eigen vermogen, credit positief.'),
  balances: z.record(z.string(), z.number().int()).describe('Saldo per rekeningcode, debet positief.'),
  assetsCents: z.number().int(),
  liabilitiesCents: z.number().int(),
  equityCents: z.number().int(),
  resultCents: z.number().int().describe('Resultaat dat nog niet naar het eigen vermogen is afgesloten.'),
  currentYearResultCents: z.number().int().describe('Resultaat lopend boekjaar.'),
  priorYearsResultCents: z.number().int().describe('Resultaat van eerdere jaren die nog niet zijn afgesloten.'),
  liabilitiesAndEquityCents: z.number().int(),
  balanced: z.boolean(),
  beforeAppropriation: z.boolean().optional().describe('Alleen bij een bv: of deze balans van voor de resultaatbestemming is. Dan staat er nog resultaat van een afgelopen boekjaar op.'),
  comparison: z
    .object({
      date: z.string(),
      assets: z.array(comparedSchema),
      liabilities: z.array(comparedSchema),
      equity: z.array(comparedSchema),
      assetsCents: z.number().int(),
      liabilitiesCents: z.number().int(),
      equityCents: z.number().int(),
      resultCents: z.number().int(),
      currentYearResultCents: z.number().int(),
      priorYearsResultCents: z.number().int(),
      liabilitiesAndEquityCents: z.number().int(),
    })
    .nullable()
    .optional()
    .describe('Een jaar eerder, als erom gevraagd is; de totalen zijn die van toen. null: er is geen boekhouding van een jaar eerder.'),
});

/** Balans per date (inclusive), with "Resultaat lopend boekjaar" computed from revenue and expenses not yet closed. */
export async function getBalanceSheet(ctx: Ctx, input: z.input<typeof balanceSheetInput>): Promise<BalanceSheetReport> {
  const { date, compare } = parseInput(balanceSheetInput, input);
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const lines = await loadLines(tx, ctx.administrationId, { dateTo: date });
    const now = balanceSheet(books.accounts, lines, date);
    if (!compare) return now;
    const before = dayYearBefore(date);
    const start = await bookkeepingStart(tx, ctx);
    if (start === null || start > before) return { ...now, comparison: null };
    const { balances: _, balanced: __, beforeAppropriation: ___, ...then } = balanceSheet(books.accounts, lines.filter((l) => l.date <= before), before);
    return { ...now, comparison: { ...then, assets: compareAccounts(now.assets, then.assets), liabilities: compareAccounts(now.liabilities, then.liabilities), equity: compareAccounts(now.equity, then.equity) } };
  });
}

// ===== VAT report =====

const rubricEnum = z.enum(RUBRICS);
const componentEnum = z.enum(['base', 'vat']);
const amounts = z.object({ baseCents: z.number().int(), vatCents: z.number().int() });

const icpRowSchema = z.object({
  vatId: z.string().nullable(),
  countryCode: z.string().nullable(),
  name: z.string().nullable(),
  contactId: z.uuid().nullable(),
  servicesCents: z.number().int(),
});
export const icpListSchema = z.object({
  period: periodSchema,
  items: z.array(icpRowSchema),
  totalCents: z.number().int().describe('Gelijk aan rubriek 3b (omzet).'),
  missingVatIdCents: z.number().int().describe('3b zonder btw-id van de klant.'),
  corrections: z
    .array(icpRowSchema.extend({ ...quarterSchema.shape, periodStart: z.string() }))
    .describe('Voor rubriek 2a van de opgaaf ICP: per verbeterd kwartaal (year en quarter) en btw-id het bedrag met een plus of een min. Van correcties die vanaf een dag in deze periode tellen (countsFrom). Niet in items en totalCents, en niet in rubriek 3b van de btw-aangifte.'),
  importedNotice: z.string().nullable().describe('Gevuld als de lijst ook geïmporteerde 3b-regels bevat: een aangifte die in Daelder is gemaakt, bevat die niet. Dezelfde tekst als de melding icp_imported in notices.'),
});
export type IcpListView = z.infer<typeof icpListSchema>;

export const vatDrillLineSchema = z.object({
  entryId: z.uuid(),
  entryNo: z.number().int(),
  date: z.string(),
  vatDate: z.string(),
  countsOn: z.string().describe('De dag waarop de regel in dit overzicht telt: de btw-datum, of bij een meegenomen correctie een dag in het kwartaal van die aangifte.'),
  correctsQuarter: quarterSchema.nullable().describe('Het eerdere kwartaal dat deze meegenomen correctie verbetert; null bij een gewone boeking.'),
  sourceType: z.string(),
  sourceId: z.uuid().nullable().describe('Het stuk waaruit de post komt (factuur, bon, banktransactie, ...).'),
  entryDescription: z.string(),
  lineNo: z.number().int(),
  ledgerAccountId: z.uuid(),
  ledgerAccountCode: z.string(),
  ledgerAccountName: z.string(),
  vatCodeId: z.uuid().nullable(),
  vatCode: z.string().nullable(),
  vatRubric: rubricEnum,
  vatComponent: componentEnum,
  amountCents: z.number().int().describe('Bedrag in het journaal, debet positief.'),
  reportedCents: z.number().int().describe('Bijdrage aan de rubriek met het teken van de aangifte.'),
  description: z.string().nullable(),
  contactId: z.uuid().nullable(),
  salesInvoiceId: z.uuid().nullable(),
  purchaseDocumentId: z.uuid().nullable(),
});
export type VatDrillLineView = z.infer<typeof vatDrillLineSchema>;

export const vatReportSchema = z.object({
  period: periodSchema,
  rubrics: z.record(rubricEnum, amounts).describe('Exacte bedragen per rubriek in centen, positief zoals op de aangifte. Met de btw uit een auditfile erbij: zie imported.'),
  due5aCents: z.number().int(),
  input5bCents: z.number().int(),
  totalCents: z.number().int().describe('5a min 5b: positief is te betalen, negatief terug te vragen.'),
  labels: z.record(z.string(), z.string()),
  unsupportedRubrics: z.array(rubricEnum).describe('Rubrieken die de app in v1 niet vult (B1).'),
  notices: z.array(z.object({ code: z.string(), message: z.string() })),
  parts: z
    .record(rubricEnum, z.object({ quarter: amounts, corrections: amounts, imported: amounts }))
    .describe('Exact per rubriek, samen rubrics: de eigen boekingen van de periode (quarter), de meegenomen correcties op eerdere kwartalen (corrections) en wat uit een geïmporteerde auditfile komt (imported). Een aangifte in Daelder is quarter plus corrections.'),
  imported: z
    .object({ due5aCents: z.number().int(), input5bCents: z.number().int(), totalCents: z.number().int(), message: z.string() })
    .nullable()
    .describe('Wat van de totalen uit een geïmporteerde auditfile komt en dus in geen aangifte in Daelder zit; null als dat er niet is. Geef message door.'),
  includedCorrections: z
    .array(correctionGroupSchema)
    .describe('De correcties op eerdere, afgesloten kwartalen die in een aangifte van deze periode zijn meegenomen, per verbeterd kwartaal. Ze zitten in rubrics, behalve hun rubriek 3b: die hoort bij het verbeterde kwartaal.'),
  openCorrections: z
    .array(periodOpenCorrectionsSchema)
    .describe('Correcties die vanaf een dag in deze periode tellen en nog in geen aangifte of suppletie staan, per verbeterd kwartaal. Ze zitten niet in rubrics. Geef onQuarter.message door.'),
  supplements: z.array(supplementLineSchema).describe('De afgesloten suppleties over de kwartalen van deze periode. Ze zitten niet in rubrics: die tonen de aangifte zelf.'),
  icp: icpListSchema.describe('Rubriek 3b per klant, voor de ICP-opgave (die buiten de app blijft).'),
  drillDown: z
    .object({
      rubric: rubricEnum,
      component: componentEnum.nullable(),
      totalReportedCents: z.number().int().describe('Som van alle regels van deze drill-down. Met een component gelijk aan dat rubriekbedrag; zonder component grondslag plus btw.'),
      baseCents: z.number().int().describe('Som van de grondslagregels: gelijk aan de grondslag van de rubriek.'),
      vatCents: z.number().int().describe('Som van de btw-regels: gelijk aan de btw van de rubriek.'),
      items: z.array(vatDrillLineSchema),
      nextCursor: z.string().nullable(),
    })
    .nullable(),
});
export type VatReportView = z.infer<typeof vatReportSchema>;

export const vatReportInput = periodInput
  .extend({
    drillDown: z
      .object({
        rubric: rubricEnum,
        component: componentEnum.optional(),
        limit: z.number().int().min(1).max(100).default(100),
        cursor: offsetCursor.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * 3b lines with the customer. Of a sales invoice that is its snapshot, and of a manual entry the contact of the line with
 * the VAT id it was posted with. An entry without that VAT id has the contact of the line itself, or else of a debtors
 * line, with the VAT id of today; a supplier or a person who paid in advance is never the customer. For a correction with
 * the quarter whose 3b it changes and the day it counts from, which decides on which list it is (B262).
 */
async function loadIcpLines(tx: Tx, administrationId: string, p: Period): Promise<(IcpReturnLine & { imported: boolean })[]> {
  const rows = await tx.execute<{ amount_cents: number; vat_date: string; counts_from: string | null; imported: boolean; contact_id: string | null; name: string | null; vat_id: string | null; country_code: string | null; corrects: string | null }>(sql`
    select l.amount_cents, e.vat_date, vc.rubric_3b_period_start::text as corrects, cf.counts_from::text as counts_from, e.ledger_import_id is not null as imported,
           coalesce(s.contact_id, lc.id) as contact_id,
           coalesce(s.buyer_snapshot->>'companyName', lc.company_name) as name,
           case when s.id is not null then s.buyer_snapshot->>'vatId' else coalesce(l.customer_vat_id, lc.vat_id) end as vat_id,
           coalesce(s.buyer_snapshot->>'countryCode', lc.country_code) as country_code
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      left join vat_corrections vc on vc.administration_id = e.administration_id and vc.entry_id = e.id
      left join lateral (select case when vc.entry_id is not null then app.vat_correction_counts_from(vc.administration_id, vc.entry_id) end as counts_from) cf on true
      left join sales_invoices s on s.administration_id = e.administration_id and s.id = e.sales_invoice_id
      left join lateral (
        select c.id, c.company_name, c.vat_id, c.country_code
          from journal_lines l2
          join contacts c on c.administration_id = l2.administration_id and c.id = l2.contact_id
          join ledger_accounts a on a.administration_id = l2.administration_id and a.id = l2.ledger_account_id
         where l2.administration_id = l.administration_id and l2.entry_id = l.entry_id
           and (a.system_role = 'debtors' or (l2.id = l.id and a.system_role is distinct from 'creditors' and a.system_role is distinct from 'advances_payable'))
         order by (l2.id = l.id) desc, l2.line_no
         limit 1) lc on true
     where l.administration_id = ${administrationId} and l.vat_rubric = '3b' and l.vat_component = 'base'
       and coalesce(cf.counts_from, e.vat_date) between ${p.from} and ${p.to}`);
  return rows.rows.map((r) => ({
    amountCents: Number(r.amount_cents),
    vatDate: r.vat_date,
    vatRubric: '3b',
    vatComponent: 'base',
    corrects: r.corrects && r.counts_from ? { periodStart: r.corrects, countsFrom: r.counts_from } : null,
    imported: r.imported,
    customer: r.contact_id || r.vat_id || r.name ? { contactId: r.contact_id, name: r.name, vatId: r.vat_id, countryCode: r.country_code } : null,
  }));
}

const IMPORTED_ICP = 'Op de ICP-lijst staan ook de regels uit de auditfile. Een btw-aangifte die je in Daelder maakt, bevat die niet.';

/** The ICP list of a period, and whether it holds lines of an auditfile: no return made here has those. */
async function loadIcp(tx: Tx, administrationId: string, p: Period): Promise<IcpListView> {
  const lines = await loadIcpLines(tx, administrationId, p);
  return { ...icpReturn(lines, p), importedNotice: lines.some((l) => l.imported) ? IMPORTED_ICP : null };
}

const IMPORTED_VAT = 'Wat uit de auditfile komt, zit niet in een aangifte die je in Daelder maakt. De aangifte over die dagen heb je met je vorige pakket gedaan, of doe je met de cijfers daaruit.';

/** Whether a part of the VAT report has an amount in any rubric, also when its VAT adds up to zero. */
const hasAmounts = ({ rubrics }: RubricTotals): boolean => RUBRICS.some((r) => rubrics[r].baseCents !== 0 || rubrics[r].vatCents !== 0);

export function includesYearEnd(p: Period): boolean {
  for (let y = Number(p.from.slice(0, 4)); y <= Number(p.to.slice(0, 4)); y++) if (p.from <= `${y}-12-31` && p.to >= `${y}-10-01`) return true;
  return false;
}

/**
 * Btw-overzicht per period, exact per rubric, with the ICP list and optionally the drill-down of one rubric (paged).
 * An entry counts on its VAT date and a correction on a closed quarter in the return it went along in (B256): over a
 * closed quarter this is its return, over an open one what closing would declare without the corrections that wait for
 * a choice. What comes from an auditfile is in the totals too, as a part of its own: no return here holds it.
 * Whole-euro rounding (B9) is done by the VAT closing, not here.
 */
export async function getVatReport(ctx: Ctx, input: z.input<typeof vatReportInput>): Promise<VatReportView> {
  const q = parseInput(vatReportInput, input);
  const p = period(q);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'NL', 'Het btw-overzicht met rubrieken');
    await requireVatReturns(tx, ctx.administrationId);
    const books = await loadBooks(tx, ctx.administrationId);
    const report = vatReport(await loadLines(tx, ctx.administrationId, { vatPeriod: p, withRubric: true }), p);
    const icp = await loadIcp(tx, ctx.administrationId, p);
    const notices: { code: string; message: string }[] = [];
    if (includesYearEnd(p)) {
      notices.push({ code: 'year_end_corrections', message: 'Privégebruik (1d) en de jaarlijkse correcties zitten niet in de app (O7). Controleer ze bij de aangifte over het laatste tijdvak van het jaar.' });
    }
    if (icp.missingVatIdCents !== 0 || icp.corrections.some((c) => !c.vatId)) {
      notices.push({ code: 'icp_missing_vat_id', message: 'Bij een deel van rubriek 3b is geen btw-id van de klant bekend. Vul het aan bij het contact voor de ICP-opgave. Staat het bedrag in een memoriaalboeking zonder klant, boek die dan tegen en opnieuw met de klant.' });
    }
    if (icp.importedNotice) notices.push({ code: 'icp_imported', message: icp.importedNotice });
    const { due5aCents, input5bCents, totalCents } = report.imported;
    const hasImported = hasAmounts(report.imported);
    let dd: VatReportView['drillDown'] = null;
    if (q.drillDown) {
      const lines = drillDown(report, q.drillDown.rubric, q.drillDown.component);
      const pageLines = pageOf(lines, q.drillDown.limit, q.drillDown.cursor);
      dd = {
        rubric: q.drillDown.rubric,
        component: q.drillDown.component ?? null,
        totalReportedCents: lines.reduce((a, l) => a + l.reportedCents, 0),
        baseCents: lines.reduce((a, l) => (l.vatComponent === 'base' ? a + l.reportedCents : a), 0),
        vatCents: lines.reduce((a, l) => (l.vatComponent === 'vat' ? a + l.reportedCents : a), 0),
        items: pageLines.items.map((l) => {
          const acc = books.byId.get(l.accountId);
          return {
            entryId: l.entryId,
            entryNo: l.entryNo,
            date: l.date,
            vatDate: l.vatDate,
            countsOn: l.countsOn,
            correctsQuarter: l.vatCounting?.as === 'along' ? quarterOf(l.vatCounting.corrects) : null,
            sourceType: l.sourceType,
            sourceId: l.sourceId ?? null,
            entryDescription: l.entryDescription,
            lineNo: l.lineNo,
            ledgerAccountId: l.accountId,
            ledgerAccountCode: acc?.code ?? '',
            ledgerAccountName: acc?.name ?? '',
            vatCodeId: l.vatCodeId ?? null,
            vatCode: l.vatCodeId ? (books.vatCodeById.get(l.vatCodeId) ?? null) : null,
            vatRubric: l.vatRubric,
            vatComponent: l.vatComponent,
            amountCents: l.amountCents,
            reportedCents: l.reportedCents,
            description: l.description ?? null,
            contactId: l.contactId ?? null,
            salesInvoiceId: l.salesInvoiceId ?? null,
            purchaseDocumentId: l.purchaseDocumentId ?? null,
          };
        }),
        nextCursor: pageLines.nextCursor,
      };
    }
    return {
      period: p,
      rubrics: report.rubrics,
      due5aCents: report.due5aCents,
      input5bCents: report.input5bCents,
      totalCents: report.totalCents,
      labels: RUBRIC_LABELS,
      unsupportedRubrics: [...UNSUPPORTED_RUBRICS],
      notices,
      parts: Object.fromEntries(RUBRICS.map((r) => [r, { quarter: report.own.rubrics[r], corrections: report.corrections.rubrics[r], imported: report.imported.rubrics[r] }])) as VatReportView['parts'],
      imported: hasImported ? { due5aCents, input5bCents, totalCents, message: IMPORTED_VAT } : null,
      includedCorrections: await loadCorrectionsOf(tx, ctx.administrationId, report.correctionEntryIds),
      openCorrections: await loadOpenCorrectionsIn(tx, ctx.administrationId, p),
      supplements: await loadSupplementLines(tx, ctx.administrationId, p),
      icp,
      drillDown: dd,
    };
  });
}

/** ICP list on its own (rubric 3b per customer VAT id), with the corrections for its rubric 2a (B253). */
export async function getIcpList(ctx: Ctx, input: PeriodInput): Promise<IcpListView> {
  const p = period(parseInput(periodInput, input));
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'NL', 'De ICP-opgave');
    await requireVatReturns(tx, ctx.administrationId);
    return loadIcp(tx, ctx.administrationId, p);
  });
}

// ===== Open items =====

export const listOpenItemsInput = z
  .object({
    date: isoDate.optional().describe('Peildatum; standaard alles tot nu.'),
    kind: z.enum(['receivable', 'payable', 'all']).default('all'),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: offsetCursor.optional(),
  })
  .strict();

export const openItemSchema = z.object({
  kind: z.enum(['sales_invoice', 'purchase_document']),
  documentId: z.uuid(),
  number: z.string().nullable(),
  contactId: z.uuid().nullable(),
  contactName: z.string().nullable(),
  documentDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  documentTotalCents: z.number().int().nullable().describe('Totaal van het stuk; een creditfactuur is negatief.'),
  openCents: z.number().int().describe('Debiteur: nog te ontvangen. Crediteur: nog te betalen. Negatief is andersom.'),
  daysOverdue: z.number().int(),
});
export type OpenItemView = z.infer<typeof openItemSchema>;

const openSideSchema = z.object({ count: z.number().int(), totalCents: z.number().int(), unallocatedCents: z.number().int().describe('Saldo zonder factuur of bon (memoriaal, historie).') });

export const openItemsSchema = z.object({
  asOf: z.string().nullable(),
  receivables: openSideSchema,
  payables: openSideSchema,
  items: z.array(openItemSchema),
  nextCursor: z.string().nullable(),
});
/** With what is still to be paid back per person: only in a stichting or vereniging (B147). */
export const openItemsWithAdvancesSchema = openItemsSchema.extend({ advances: advancesSchema });
export type OpenItemsView = z.infer<typeof openItemsSchema> & { advances?: AdvancesView };

export async function openItemViews(tx: Tx, ctx: Ctx, books: Books, asOf: string | undefined) {
  const lines = await loadLines(tx, ctx.administrationId, { dateTo: asOf, accountIds: accountIdsWithRole(books, ['debtors', 'creditors']) });
  const open = openItems(books.accounts, lines, asOf);
  const salesIds = open.receivables.items.map((i) => i.documentId);
  const purchaseIds = open.payables.items.map((i) => i.documentId);
  const sales = salesIds.length
    ? await tx
        .select({ id: salesInvoices.id, number: salesInvoices.number, kind: salesInvoices.kind, contactId: salesInvoices.contactId, buyer: salesInvoices.buyerSnapshot, contactName: contacts.companyName, date: salesInvoices.invoiceDate, dueDate: salesInvoices.dueDate, totalCents: salesInvoices.totalCents })
        .from(salesInvoices)
        .innerJoin(contacts, and(eq(contacts.administrationId, salesInvoices.administrationId), eq(contacts.id, salesInvoices.contactId)))
        .where(and(eq(salesInvoices.administrationId, ctx.administrationId), inArray(salesInvoices.id, salesIds)))
    : [];
  const purchases = purchaseIds.length
    ? await tx
        .select({ id: purchaseDocuments.id, number: purchaseDocuments.invoiceNumber, contactId: purchaseDocuments.contactId, contactName: contacts.companyName, date: purchaseDocuments.invoiceDate, dueDate: purchaseDocuments.dueDate, totalCents: purchaseDocuments.totalCents })
        .from(purchaseDocuments)
        .leftJoin(contacts, and(eq(contacts.administrationId, purchaseDocuments.administrationId), eq(contacts.id, purchaseDocuments.contactId)))
        .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), inArray(purchaseDocuments.id, purchaseIds)))
    : [];
  const ref = asOf ?? todayInNetherlands();
  const views: OpenItemView[] = [
    ...open.receivables.items.map((i) => {
      const s = sales.find((x) => x.id === i.documentId);
      const total = s?.totalCents ?? null;
      return {
        kind: i.kind,
        documentId: i.documentId,
        number: s?.number ?? null,
        contactId: s?.contactId ?? i.contactId,
        contactName: (s?.buyer as { companyName?: string } | null)?.companyName ?? s?.contactName ?? null,
        documentDate: s?.date ?? i.firstDate,
        dueDate: s?.dueDate ?? null,
        documentTotalCents: total === null ? null : s?.kind === 'credit_note' ? -total : total,
        openCents: i.openCents,
        daysOverdue: i.openCents > 0 ? daysOverdue(s?.dueDate ?? null, ref) : 0,
      };
    }),
    ...open.payables.items.map((i) => {
      const d = purchases.find((x) => x.id === i.documentId);
      return {
        kind: i.kind,
        documentId: i.documentId,
        number: d?.number ?? null,
        contactId: d?.contactId ?? i.contactId,
        contactName: d?.contactName ?? null,
        documentDate: d?.date ?? i.firstDate,
        dueDate: d?.dueDate ?? null,
        documentTotalCents: d?.totalCents ?? null,
        openCents: i.openCents,
        daysOverdue: i.openCents > 0 ? daysOverdue(d?.dueDate ?? null, ref) : 0,
      };
    }),
  ];
  return { open, views };
}

/** Openstaande posten per factuur en bon as of a date, from the debtors and creditors lines. */
export async function listOpenItems(ctx: Ctx, input: z.input<typeof listOpenItemsInput> = {}): Promise<OpenItemsView> {
  const q = parseInput(listOpenItemsInput, input);
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const { open, views } = await openItemViews(tx, ctx, books, q.date);
    const selected = views.filter((v) => q.kind === 'all' || (q.kind === 'receivable' ? v.kind === 'sales_invoice' : v.kind === 'purchase_document'));
    const side = (s: typeof open.receivables) => ({ count: s.items.length, totalCents: s.totalCents, unallocatedCents: s.unallocatedCents });
    const { advancesAccount } = await loadProfile(tx, ctx.administrationId);
    const advances = advancesAccount ? { advances: await loadAdvances(tx, ctx.administrationId, q.date) } : {};
    return { asOf: open.asOf, receivables: side(open.receivables), payables: side(open.payables), ...pageOf(selected, q.limit, q.cursor), ...advances };
  });
}

// ===== Ledger account statement and trial balance =====

/** Before closing (the default) or as booked, which is what the auditfile contains (B133, B236). */
const ledgerView = z.enum(LEDGER_VIEWS);
const viewInput = ledgerView.default('before_closing');

const movementShape = {
  openingBalanceCents: z.number().int(),
  debitCents: z.number().int(),
  creditCents: z.number().int(),
  closingBalanceCents: z.number().int(),
};
const viewShape = {
  view: ledgerView.describe('before_closing: voor afsluiting. as_booked: zoals geboekt.'),
  closingEntries: z
    .array(z.object({ entryId: z.uuid(), entryNo: z.number().int(), date: z.string(), description: z.string() }))
    .describe('Alleen bij before_closing: de boekingen van een jaarafsluiting (en van een heropening) in de periode die niet zijn meegeteld.'),
};

export const ledgerStatementInput = periodInput
  .extend({
    ledgerAccountId: z.uuid(),
    view: viewInput,
    limit: z.number().int().min(1).max(100).default(100),
    cursor: offsetCursor.optional(),
  })
  .strict();

export const statementLineSchema = z.object({
  entryId: z.uuid(),
  entryNo: z.number().int(),
  date: z.string(),
  sourceType: z.string(),
  sourceId: z.uuid().nullable(),
  entryDescription: z.string(),
  lineNo: z.number().int(),
  amountCents: z.number().int().describe('Debet positief, credit negatief.'),
  balanceCents: z.number().int().describe('Saldo na deze regel, debet positief.'),
  description: z.string().nullable(),
  vatCode: z.string().nullable(),
  vatRubric: z.string().nullable(),
  vatComponent: z.string().nullable(),
  contactId: z.uuid().nullable(),
  salesInvoiceId: z.uuid().nullable(),
  purchaseDocumentId: z.uuid().nullable(),
});

export const ledgerStatementSchema = z.object({
  account: z.object({ id: z.uuid(), code: z.string(), name: z.string(), type: z.string() }),
  period: periodSchema,
  ...viewShape,
  earlierYearsResult: z
    .object(movementShape)
    .nullable()
    .describe('Alleen bij before_closing op een omzet- of kostenrekening: wat er van eerdere, niet afgesloten jaren op staat. Niet meegeteld; get_trial_balance heeft er een eigen regel voor.'),
  ...movementShape,
  lineCount: z.number().int(),
  items: z.array(statementLineSchema),
  nextCursor: z.string().nullable(),
});
export type LedgerStatementView = z.infer<typeof ledgerStatementSchema>;

/** Grootboekkaart: opening balance, the lines of the period with a running balance, closing balance. Equal to the row of the account in getTrialBalance. */
export async function getLedgerAccountStatement(ctx: Ctx, input: z.input<typeof ledgerStatementInput>): Promise<LedgerStatementView> {
  const q = parseInput(ledgerStatementInput, input);
  const p = period({ from: q.from, to: q.to, year: q.year, quarter: q.quarter, month: q.month });
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const account = books.byId.get(q.ledgerAccountId);
    if (!account) throw notFound('Grootboekrekening');
    const s = ledgerStatement(account, await loadLines(tx, ctx.administrationId, { dateTo: p.to, accountIds: [account.id] }), p, q.view);
    const page = pageOf(s.lines, q.limit, q.cursor);
    return {
      account: { id: account.id, code: account.code, name: account.name, type: account.type },
      period: p,
      view: s.view,
      closingEntries: s.closingEntries,
      earlierYearsResult: s.earlierYearsResult,
      openingBalanceCents: s.openingBalanceCents,
      debitCents: s.debitCents,
      creditCents: s.creditCents,
      closingBalanceCents: s.closingBalanceCents,
      lineCount: s.lines.length,
      items: page.items.map((l) => ({
        entryId: l.entryId,
        entryNo: l.entryNo,
        date: l.date,
        sourceType: l.sourceType,
        sourceId: l.sourceId ?? null,
        entryDescription: l.entryDescription,
        lineNo: l.lineNo,
        amountCents: l.amountCents,
        balanceCents: l.balanceCents,
        description: l.description ?? null,
        vatCode: l.vatCodeId ? (books.vatCodeById.get(l.vatCodeId) ?? null) : null,
        vatRubric: l.vatRubric ?? null,
        vatComponent: l.vatComponent ?? null,
        contactId: l.contactId ?? null,
        salesInvoiceId: l.salesInvoiceId ?? null,
        purchaseDocumentId: l.purchaseDocumentId ?? null,
      })),
      nextCursor: page.nextCursor,
    };
  });
}

export const trialBalanceInput = periodInput.extend({ view: viewInput }).strict();

export const trialBalanceSchema = z.object({
  period: periodSchema,
  ...viewShape,
  items: z.array(z.object({ accountId: z.uuid(), code: z.string(), name: z.string(), type: z.string(), ...movementShape })).describe('Saldi zijn debet positief. De som over alle rekeningen, met earlierYearsResult erbij, is 0.'),
  earlierYearsResult: z
    .object(movementShape)
    .nullable()
    .describe('Alleen bij before_closing: het resultaat van eerdere jaren die nog niet zijn afgesloten, debet positief (winst is negatief). Het zit in geen enkele rekening van items. Null als het er niet is.'),
});

/** Kolommenbalans: opening balance, debit, credit and closing balance per ledger account over a period. */
export async function getTrialBalance(ctx: Ctx, input: z.input<typeof trialBalanceInput>): Promise<TrialBalance> {
  const { view, ...q } = parseInput(trialBalanceInput, input);
  const p = period(q);
  return read(ctx, async (tx) => {
    const { accounts } = await loadBooks(tx, ctx.administrationId);
    return trialBalance(accounts, await loadLines(tx, ctx.administrationId, { dateTo: p.to }), p, view);
  });
}

// ===== Journal =====

export const SOURCE_TYPES = ['sales_invoice', 'purchase_document', 'bank_transaction', 'private_payment', 'manual', 'vat_return', 'year_close', 'opening_balance', 'ledger_import'] as const;

export const searchJournalEntriesInput = z
  .object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    sourceType: z.enum(SOURCE_TYPES).optional(),
    ledgerAccountId: z.uuid().optional(),
    search: z.string().trim().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^\d{1,15}$/).optional(),
  })
  .strict();

export const journalEntryViewSchema = z.object({
  id: z.uuid(),
  entryNo: z.number().int(),
  date: z.string(),
  vatDate: z.string(),
  description: z.string(),
  sourceType: z.string(),
  reversesEntryId: z.uuid().nullable(),
  reversedByEntryId: z.uuid().nullable(),
  salesInvoiceId: z.uuid().nullable(),
  purchaseDocumentId: z.uuid().nullable(),
  bankTransactionId: z.uuid().nullable(),
  manualEntryId: z.uuid().nullable(),
  vatReturnId: z.uuid().nullable(),
  fiscalYearClosingId: z.uuid().nullable(),
  ledgerImportId: z.uuid().nullable(),
  createdVia: z.string(),
  /** Who booked it; null for a booking without a user, such as one of a script. */
  createdByName: z.string().nullable().optional(),
  createdAt: z.string(),
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      ledgerAccountId: z.uuid(),
      ledgerAccountCode: z.string(),
      ledgerAccountName: z.string(),
      amountCents: z.number().int().describe('Debet positief, credit negatief.'),
      description: z.string().nullable(),
      vatCodeId: z.uuid().nullable(),
      vatCode: z.string().nullable(),
      vatRubric: z.string().nullable(),
      vatComponent: z.string().nullable(),
      contactId: z.uuid().nullable(),
      salesInvoiceId: z.uuid().nullable(),
      purchaseDocumentId: z.uuid().nullable(),
    }),
  ),
});
export type JournalEntryView = z.infer<typeof journalEntryViewSchema>;

/** Journaalposten newest first, filtered by date, source, ledger account and text; `cursor` is the entry number of the last item. */
export async function searchJournalEntries(ctx: Ctx, input: z.input<typeof searchJournalEntriesInput> = {}): Promise<{ items: JournalEntryView[]; nextCursor: string | null }> {
  const q = parseInput(searchJournalEntriesInput, input);
  if (q.from && q.to && q.from > q.to) throw new ServiceError('validation', 'De begindatum ligt na de einddatum.');
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const pattern = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
    const entries = await tx
      .select()
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.administrationId, ctx.administrationId),
          q.from ? gte(journalEntries.date, q.from) : undefined,
          q.to ? lte(journalEntries.date, q.to) : undefined,
          q.sourceType ? eq(journalEntries.sourceType, q.sourceType) : undefined,
          q.cursor ? lt(journalEntries.entryNo, Number(q.cursor)) : undefined,
          q.ledgerAccountId
            ? sql`exists (select 1 from journal_lines x where x.administration_id = ${journalEntries.administrationId} and x.entry_id = ${journalEntries.id} and x.ledger_account_id = ${q.ledgerAccountId})`
            : undefined,
          pattern
            ? sql`(${journalEntries.description} ilike ${pattern} or exists (select 1 from journal_lines x where x.administration_id = ${journalEntries.administrationId} and x.entry_id = ${journalEntries.id} and x.description ilike ${pattern}))`
            : undefined,
        ),
      )
      .orderBy(desc(journalEntries.entryNo))
      .limit(q.limit + 1);
    const page = entries.slice(0, q.limit);
    const ids = page.map((e) => e.id);
    const lines = ids.length
      ? await tx.select().from(journalLines).where(and(eq(journalLines.administrationId, ctx.administrationId), inArray(journalLines.entryId, ids))).orderBy(asc(journalLines.lineNo))
      : [];
    const reversals = ids.length
      ? await tx
          .select({ id: journalEntries.id, reverses: journalEntries.reversesEntryId })
          .from(journalEntries)
          .where(and(eq(journalEntries.administrationId, ctx.administrationId), inArray(journalEntries.reversesEntryId, ids)))
      : [];
    const names = await userNames(tx, page.map((e) => e.createdByUserId));
    const items = page.map((e) => ({
      id: e.id,
      entryNo: e.entryNo,
      date: e.date,
      vatDate: e.vatDate,
      description: e.description,
      sourceType: e.sourceType,
      reversesEntryId: e.reversesEntryId,
      reversedByEntryId: reversals.find((r) => r.reverses === e.id)?.id ?? null,
      salesInvoiceId: e.salesInvoiceId,
      purchaseDocumentId: e.purchaseDocumentId,
      bankTransactionId: e.bankTransactionId,
      manualEntryId: e.manualEntryId,
      vatReturnId: e.vatReturnId,
      fiscalYearClosingId: e.fiscalYearClosingId,
      ledgerImportId: e.ledgerImportId,
      createdVia: e.createdVia,
      createdByName: e.createdByUserId ? (names.get(e.createdByUserId) ?? null) : null,
      createdAt: e.createdAt.toISOString(),
      lines: lines
        .filter((l) => l.entryId === e.id)
        .map((l) => ({
          lineNo: l.lineNo,
          ledgerAccountId: l.ledgerAccountId,
          ledgerAccountCode: books.byId.get(l.ledgerAccountId)?.code ?? '',
          ledgerAccountName: books.byId.get(l.ledgerAccountId)?.name ?? '',
          amountCents: l.amountCents,
          description: l.description,
          vatCodeId: l.vatCodeId,
          vatCode: l.vatCodeId ? (books.vatCodeById.get(l.vatCodeId) ?? null) : null,
          vatRubric: l.vatRubric,
          vatComponent: l.vatComponent,
          contactId: l.contactId,
          salesInvoiceId: l.salesInvoiceId,
          purchaseDocumentId: l.purchaseDocumentId,
        })),
    }));
    return { items, nextCursor: entries.length > q.limit ? String(page.at(-1)?.entryNo) : null };
  });
}

// ===== Period status =====

export const periodStatusInput = z.object({ year: z.number().int().min(1900).max(9999) }).strict();

export const periodStatusSchema = z.object({
  year: z.number().int(),
  yearClosed: z.object({ closedAt: z.string() }).nullable(),
  quartersToClose: z.array(z.number().int()).describe('De btw-kwartalen die nog moeten worden afgesloten voordat het boekjaar kan worden afgesloten. Geïmporteerde kwartalen en kwartalen voor de start van de boekhouding horen daar niet bij.'),
  quarters: z.array(
    z.object({
      quarter: z.number().int(),
      from: z.string(),
      to: z.string(),
      vatLocked: z.boolean().describe('Btw-slot: boekingen met btw in dit kwartaal worden geweigerd. Een geïmporteerd kwartaal heeft geen slot in Daelder en is toch alleen-lezen; zie state.'),
      state: z
        .enum(QUARTER_STATES)
        .describe('open: nog af te sluiten in Daelder; get_vat_quarter zegt wat dat tegenhoudt. closed: afgesloten in Daelder. imported: de laatste dag van het kwartaal komt uit de geïmporteerde auditfile, dus de aangifte is met het vorige pakket gedaan en het kwartaal is hier niet af te sluiten. before_start: het kwartaal ligt voor de start van de boekhouding.'),
      fullLocked: z.boolean().describe('Volledig slot: elke boeking in dit kwartaal wordt geweigerd.'),
      vatReturn: z.object({ id: z.uuid(), periodStart: z.string(), periodEnd: z.string(), payableCents: z.number().int(), filedOn: z.string().nullable() }).nullable(),
      returnDueDate: z.string().describe('Uiterste datum voor de aangifte en voor de bijschrijving van de betaling: de laatste dag van de maand na het kwartaal, ook in een weekend. Geldt niet bij state imported.'),
      bankBalances: z.array(periodBankBalanceSchema).describe('Per bankrekening het saldo in het grootboek en bij de bank op de laatste dag van het kwartaal. Een verschil houdt het afsluiten niet tegen. Leeg als het kwartaal niet voorbij is of voor de start van de boekhouding ligt.'),
      clearingBalances: z.array(clearingBalanceSchema).describe('Wat er op de laatste dag van het kwartaal nog op Kruisposten en Vraagposten staat. Leeg als dat niets is. Het kan kloppen en houdt het afsluiten niet tegen; message zegt wat je nakijkt.'),
      lateDraftSalesInvoices: lateDraftSalesInvoicesSchema.describe('Conceptfacturen met een factuurdatum na dit kwartaal waarvan de btw in dit kwartaal hoort, omdat de factuur te laat is of de btw op de leverdatum telt. Ze houden het afsluiten niet tegen. Geef advice door. Leeg als het kwartaal is afgesloten.'),
      openCorrections: openCorrectionSummarySchema.nullable().describe('De correcties op dit afgesloten kwartaal die nog in geen aangifte of suppletie staan; null als die er niet zijn. get_vat_quarter toont de boekingen.'),
      supplementCount: z.number().int().describe('Aantal afgesloten suppleties over dit kwartaal, zonder heropende.'),
    }),
  ).describe('Leeg in een administratie zonder btw-aangifte.'),
  vatPeriods: z
    .array(
      z.object({
        kind: z.enum(['month', 'quarter']),
        year: z.number().int(),
        number: z.number().int(),
        start: z.string(),
        end: z.string(),
        vatLocked: z.boolean().describe('Btw-slot: boekingen met btw in deze periode worden geweigerd.'),
        fullLocked: z.boolean().describe('Volledig slot: elke boeking in deze periode wordt geweigerd.'),
        vatReturn: z.object({ id: z.uuid(), periodStart: z.string(), periodEnd: z.string(), payableCents: z.number().int(), filedOn: z.string().nullable() }).nullable(),
        returnDueDate: z.string().describe('Uiterste datum voor de btw-aangifte en de intracommunautaire opgave.'),
        state: z.enum(QUARTER_STATES).describe('open: nog af te sluiten in Daelder. closed: afgesloten in Daelder. imported: de laatste dag van de periode is geïmporteerd, dus de aangifte is met het vorige programma gedaan. before_start: de periode ligt voor de start van de boekhouding.'),
      }),
    )
    .optional()
    .describe('Alleen bij een Belgische administratie, in plaats van quarters: de aangifteperioden, per kwartaal of per maand.'),
  bankBalances: z.array(periodBankBalanceSchema).describe('Hetzelfde op 31 december, voor het afsluiten van het boekjaar.'),
  clearingBalances: z.array(clearingBalanceSchema).describe('Kruisposten en Vraagposten op 31 december, voor het afsluiten van het boekjaar.'),
  warnings: z
    .array(z.string())
    .describe('Wat de gebruiker moet weten over een boekjaar met geïmporteerde boekingen: dat een deels geïmporteerd jaar na het afsluiten niet meer kan worden heropend, en per kwartaal dat eigen btw in geen aangifte zit (ownVatNotDeclared in get_vat_quarter). Houdt niets tegen. Geef dit door.'),
  reopenings: z
    .array(
      z.object({
        kind: z.enum(['year', 'quarter', 'month', 'supplement']),
        quarter: z.number().int().nullable(),
        month: z.number().int().optional().describe('Alleen bij een Belgische maandaangifte.'),
        supplementNo: z.number().int().nullable().describe('Het nummer van de heropende suppletie; null bij een jaar of kwartaal.'),
        closedAt: z.string(),
        reopenedAt: z.string(),
        reopenedBy: z.string().nullable(),
        reason: z.string(),
      }),
    )
    .describe('Eerdere afsluitingen van dit jaar die zijn heropend, oudste eerst. Ze blijven zichtbaar nadat de periode opnieuw is afgesloten.'),
  annualAccounts: z
    .object({
      prepareBy: z.string().describe('Jaarrekening opmaken, zonder uitstel.'),
      adoptBy: z.string().describe('Vaststellen door de aandeelhouders, zonder uitstel.'),
      fileBy: z.string().describe('Deponeren bij KVK bij vaststelling op de laatste dag: acht dagen na de vaststelling.'),
      fileByAllDirectorsWithoutExtension: z.string().describe('Uiterlijk deponeren als alle aandeelhouders ook bestuurder zijn, zonder uitstel: acht dagen na het opmaken, omdat ondertekenen door alle bestuurders dan meestal ook vaststellen is.'),
      fileByAllDirectors: z.string().describe('Uiterlijk deponeren als alle aandeelhouders ook bestuurder zijn, met het langste uitstel.'),
      latestFileBy: z.string().describe('Uiterlijk deponeren, met het langste uitstel.'),
    })
    .optional()
    .describe('Alleen bij een bv: de wettelijke termijnen voor de jaarrekening van dit boekjaar. De statuten kunnen anders bepalen.'),
});

/** Only in a stichting or vereniging. */
export const periodStatusWithDocumentsSchema = periodStatusSchema.omit({ annualAccounts: true }).extend({
  annualDocuments: z
    .object({ prepareBy: z.string().describe('Balans en staat van baten en lasten opmaken: zes maanden na het boekjaar. Bij een vereniging ook voorleggen aan de algemene vergadering, die deze termijn kan verlengen.') })
    .describe('De wettelijke termijn voor de jaarstukken van dit boekjaar. De statuten kunnen anders bepalen.'),
});

export interface Reopening {
  kind: 'year' | 'quarter' | 'month' | 'supplement';
  quarter: number | null;
  /** Belgian monthly return only. */
  month?: number;
  supplementNo: number | null;
  closedAt: string;
  reopenedAt: string;
  reopenedBy: string | null;
  reason: string;
}

export interface PeriodStatusView extends PeriodStatus {
  /** Belgian administration only, instead of `quarters` (then empty). */
  vatPeriods?: VatPeriodStatus[];
  reopenings: Reopening[];
  annualAccounts?: AnnualAccountsDates;
  annualDocuments?: { prepareBy: string };
}

/**
 * With what to look at before closing: the balance of the bank against the ledger at the end of every period (B230),
 * what stays on Kruisposten and Vraagposten (B247), and the later drafts whose VAT belongs in the quarter (B240).
 * Warnings, not blockers. A closed quarter has the corrections that are open on it and its supplements (B256).
 */
export interface PeriodStatusWithWarnings extends PeriodStatusView {
  quarters: (PeriodStatusView['quarters'][number] & { bankBalances: PeriodBankBalance[]; clearingBalances: ClearingBalance[]; lateDraftSalesInvoices: LateDraftSalesInvoices; openCorrections: OpenCorrectionSummary | null; supplementCount: number })[];
  bankBalances: PeriodBankBalance[];
  clearingBalances: ClearingBalance[];
  /** About a year with imported entries: that it cannot be reopened once it is closed, and VAT of its own that is in no return (B258). */
  warnings: string[];
}

/** Closings of the year that were reopened (reopen.ts), oldest first. */
async function loadReopenings(tx: Tx, ctx: Ctx, year: number): Promise<Reopening[]> {
  const r = await tx.execute<{ kind: Reopening['kind']; quarter: number | null; month: number | null; supplement_no: number | null; closed_at: string; reopened_at: string; name: string | null; reason: string }>(sql`
    select x.kind, x.quarter, x.month, x.supplement_no, to_json(x.closed_at) #>> '{}' as closed_at, to_json(x.reopened_at) #>> '{}' as reopened_at, u.name, x.reason
      from (select 'year' as kind, null::int as quarter, null::int as month, null::int as supplement_no, closed_at, reopened_at, reopened_by_user_id as user_id, reopen_reason as reason
              from fiscal_year_closings
             where administration_id = ${ctx.administrationId} and year = ${year} and reopened_at is not null
            union all
            select case when kind = 'supplement' then 'supplement' when monthly then 'month' else 'quarter' end, case when not monthly then extract(quarter from period_start)::int end,
                   case when monthly then extract(month from period_start)::int end, supplement_no, created_at, reopened_at, reopened_by_user_id, reopen_reason
              from (select *, extract(month from period_start) = extract(month from period_end) as monthly from vat_returns) r
             where administration_id = ${ctx.administrationId} and extract(year from period_start) = ${year} and reopened_at is not null) x
      left join auth.users u on u.id = x.user_id
     order by x.reopened_at`);
  return r.rows.map((x) => ({
    kind: x.kind,
    quarter: x.quarter,
    ...(x.month !== null ? { month: x.month } : {}),
    supplementNo: x.supplement_no,
    closedAt: new Date(x.closed_at).toISOString(),
    reopenedAt: new Date(x.reopened_at).toISOString(),
    reopenedBy: x.name,
    reason: x.reason,
  }));
}

async function loadPeriodStatus(tx: Tx, ctx: Ctx, year: number): Promise<PeriodStatusView> {
  const y = yearPeriod(year);
  const locks = await tx
    .select({ kind: periodLocks.kind, startDate: periodLocks.startDate, endDate: periodLocks.endDate })
    .from(periodLocks)
    .where(and(eq(periodLocks.administrationId, ctx.administrationId), isNull(periodLocks.releasedAt), lte(periodLocks.startDate, y.to), gte(periodLocks.endDate, y.from)));
  const returns = await tx
    .select({ id: vatReturns.id, periodStart: vatReturns.periodStart, periodEnd: vatReturns.periodEnd, payableCents: vatReturns.payableCents, filedOn: vatReturns.filedOn })
    .from(vatReturns)
    .where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.kind, 'return'), isNull(vatReturns.reopenedAt), gte(vatReturns.periodStart, y.from), lte(vatReturns.periodStart, y.to)));
  const closings = await tx
    .select({ year: fiscalYearClosings.year, closedAt: fiscalYearClosings.closedAt })
    .from(fiscalYearClosings)
    .where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), eq(fiscalYearClosings.year, year), isNull(fiscalYearClosings.reopenedAt)));
  const lockInput = locks.map((l) => ({ ...l, kind: l.kind as 'vat' | 'full' }));
  const status = periodStatus(
    year,
    lockInput,
    returns,
    closings.map((c) => ({ year: c.year, closedAt: c.closedAt.toISOString() })),
    await loadQuarterBooks(tx, ctx),
  );
  const reopenings = await loadReopenings(tx, ctx, year);
  if ((await countryOf(tx, ctx.administrationId)) === 'BE') {
    return { ...status, quarters: [], quartersToClose: [], vatPeriods: vatPeriodStatus(await loadVatPeriods(tx, ctx, year), lockInput, returns, await loadQuarterBooks(tx, ctx)), reopenings };
  }
  const withoutQuarters = (await loadVatPeriod(tx, ctx.administrationId)) === 'none';
  const profile = await loadProfile(tx, ctx.administrationId);
  const annualAccounts = appropriatesResult(profile) ? { annualAccounts: annualAccountsDates(year) } : profile.advancesAccount ? { annualDocuments: foundationAccountsDates(year) } : {};
  return { ...status, ...(withoutQuarters ? { quarters: [], quartersToClose: [] } : {}), reopenings, ...annualAccounts };
}

/** Per quarter of a year (Belgium: per VAT period): VAT lock, full lock, the VAT return, the bank balances, what stays on Kruisposten and Vraagposten and the late drafts, the open corrections and the supplements; and whether the year is closed. */
export async function getPeriodStatus(ctx: Ctx, input: z.input<typeof periodStatusInput>): Promise<PeriodStatusWithWarnings> {
  const { year } = parseInput(periodStatusInput, input);
  return read(ctx, async (tx) => {
    const status = await loadPeriodStatus(tx, ctx, year);
    const balancesOn = await loadPeriodBankBalances(tx, ctx);
    const clearingOn = await loadClearingBalances(tx, ctx);
    const lateDraftsOf = await loadLateDrafts(tx, ctx, quarterPeriod(year, 1).to);
    const open = (await loadOpenCorrections(tx, ctx.administrationId)).map((c) => summarizeOpen(c.group));
    const supplements = await loadSupplementLines(tx, ctx.administrationId, yearPeriod(year));
    const yearEnd = yearPeriod(year).to;
    return {
      ...status,
      quarters: status.quarters.map((q) => ({
        ...q,
        bankBalances: balancesOn(q.to),
        clearingBalances: clearingOn(q.to),
        lateDraftSalesInvoices: lateDraftsOf({ year, quarter: q.quarter }),
        openCorrections: open.find((c) => c.year === year && c.quarter === q.quarter) ?? null,
        supplementCount: supplements.filter((s) => s.quarter === q.quarter).length,
      })),
      bankBalances: balancesOn(yearEnd),
      clearingBalances: clearingOn(yearEnd),
      warnings: await importWarnings(tx, ctx, status),
    };
  });
}

async function importWarnings(tx: Tx, ctx: Ctx, status: PeriodStatusView): Promise<string[]> {
  const out: string[] = [];
  const books = await loadQuarterBooks(tx, ctx);
  if (!status.yearClosed && isPartlyImportedYear(status.year, books)) {
    out.push(`Een deel van dit boekjaar ${status.vatPeriods ? 'is geïmporteerd' : 'komt uit de auditfile'}. Na het afsluiten kan dit boekjaar niet meer worden heropend.`);
  }
  for (const q of status.quarters.filter((x) => x.state === 'imported')) {
    const own = await loadOwnVat(tx, ctx.administrationId, { start: q.from, end: q.to });
    if (own) out.push(`Kwartaal ${q.quarter}: ${own.message}`);
  }
  return out;
}

/**
 * The amounts of a quarter on the dashboard, where it is one figure: what Daelder declares, with what comes from an auditfile apart. Of a
 * quarter that was imported as a whole, the figures of the file are its amounts.
 */
function quarterAmounts(r: VatReport, state: QuarterState, books: QuarterBooks): { totals: RubricTotals; importedTotalCents: number; outsideReturn: OutsideReturn | null } {
  if (state === 'imported') return { totals: r, importedTotalCents: 0, outsideReturn: null };
  return { totals: r.declared, importedTotalCents: r.imported.totalCents, outsideReturn: outsideReturn({ start: r.period.from, end: r.period.to }, books) };
}

// ===== Dashboard =====

export const dashboardInput = z.object({ date: isoDate.optional().describe('Peildatum; standaard vandaag.') }).strict();

const quarterVatSchema = z.object({
  year: z.number().int(),
  quarter: z.number().int(),
  month: z.number().int().optional().describe('Alleen bij een Belgische maandaangifte: de maand waarover from, to en de bedragen gaan.'),
  from: z.string(),
  to: z.string(),
  returnDueDate: z.string(),
  vatLocked: z.boolean(),
  state: z.enum(QUARTER_STATES).describe('open: nog af te sluiten in Daelder. closed: afgesloten. imported: het kwartaal komt uit de auditfile, dus de aangifte hoort bij het vorige pakket en hier is niets af te sluiten; de bedragen komen dan uit dat bestand. before_start: het kwartaal ligt voor de start van de boekhouding.'),
  due5aCents: z.number().int().describe('Verschuldigde btw: rubriek 5a, bij een Belgische administratie het totaal XX.'),
  input5bCents: z.number().int().describe('Aftrekbare btw: rubriek 5b, bij een Belgische administratie het totaal YY.'),
  totalCents: z.number().int().describe('Positief: te betalen. Negatief: terug te vragen.'),
  importedTotalCents: z.number().int().describe('Wat daarnaast uit de auditfile komt en niet in totalCents zit, bij een kwartaal waarvan alleen het eerste deel is geïmporteerd. Positief: te betalen. Anders 0.'),
  outsideReturn: outsideReturnSchema.nullable().describe('Als het eerste deel van het kwartaal niet in deze bedragen zit, omdat het uit de auditfile komt of voor de start van de boekhouding ligt. Geef message door.'),
});

export const dashboardSchema = z.object({
  date: z.string(),
  vat: quarterVatSchema.describe('Btw van dit kwartaal, of van deze maand bij een Belgische maandaangifte (exact, zonder open correcties op eerdere kwartalen).'),
  previousQuarterVat: quarterVatSchema.describe('Btw van het vorige kwartaal (of de vorige maand), met of het al is afgesloten.'),
  vatCorrections: z
    .array(openCorrectionSummarySchema)
    .describe('Per afgesloten kwartaal waarop correcties open staan: er wacht een keuze bij het afsluiten (verdict may_join) of er is een suppletie nodig (verdict supplement, uiterlijk supplementDueDate). Ze zitten niet in vat. Geef message door.'),
  bank: z.object({ unprocessedCount: z.number().int(), unprocessedOnArchivedAccounts: z.number().int() }),
  purchases: z.object({
    draftCount: z.number().int().describe('Conceptbonnen die nog geboekt moeten worden.'),
    unpaidCount: z.number().int().describe('Geboekte bonnen die nog (deels) openstaan: zonder betaling.'),
    unpaidCents: z.number().int(),
  }),
  sales: z.object({
    openCount: z.number().int(),
    openCents: z.number().int(),
    overdueCount: z.number().int(),
    overdueCents: z.number().int(),
  }),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

/** The dashboard as the screen and get_dashboard show it: no VAT part without VAT returns. */
export const dashboardViewSchema = dashboardSchema.extend({
  vat: quarterVatSchema.nullable().describe('Btw van dit kwartaal (exact, zonder open correcties op eerdere kwartalen); null in een administratie zonder btw-aangifte.'),
  previousQuarterVat: quarterVatSchema.nullable().describe('Btw van het vorige kwartaal, met of het al is afgesloten; null in een administratie zonder btw-aangifte.'),
  notices: z.array(z.object({ code: z.string(), message: z.string() })).optional().describe('Alleen bij een bv: signalen over de jaarrekening en de schuld van de aandeelhouder. Geen advies.'),
});
export type DashboardView = z.infer<typeof dashboardViewSchema>;

export interface WorkCounts {
  unprocessedCount: number;
  unprocessedOnArchivedAccounts: number;
  purchaseDraftCount: number;
}

async function loadWorkCounts(tx: Tx, ctx: Ctx): Promise<WorkCounts> {
  const [unprocessed] = await tx
    .select({
      all: sql<number>`count(*)::int`,
      archived: sql<number>`count(*) filter (where ${bankAccounts.archivedAt} is not null)::int`,
    })
    .from(bankTransactions)
    .innerJoin(bankAccounts, and(eq(bankAccounts.administrationId, bankTransactions.administrationId), eq(bankAccounts.id, bankTransactions.bankAccountId)))
    .where(and(eq(bankTransactions.administrationId, ctx.administrationId), isNull(bankTransactions.journalEntryId), isNull(bankTransactions.duplicateOfId)));
  const [drafts] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(purchaseDocuments)
    .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), eq(purchaseDocuments.status, 'draft')));
  return { unprocessedCount: Number(unprocessed?.all ?? 0), unprocessedOnArchivedAccounts: Number(unprocessed?.archived ?? 0), purchaseDraftCount: Number(drafts?.n ?? 0) };
}

/** What still has to be processed, for the counts in the menu. MCP clients read the same numbers from get_dashboard. */
export async function getWorkCounts(ctx: Ctx): Promise<WorkCounts> {
  return read(ctx, (tx) => loadWorkCounts(tx, ctx));
}

/** VAT of the running and the previous Belgian VAT period, in the shape of the Dutch quarters. */
async function belgianDashboardVat(tx: Tx, ctx: Ctx, books: Books, date: string): Promise<Pick<Dashboard, 'vat' | 'previousQuarterVat'>> {
  const current = await vatPeriodOn(tx, ctx, date);
  const previous = await vatPeriodOn(tx, ctx, previousVatPeriod(current).end);
  const lines = withAccountCodes(await loadLines(tx, ctx.administrationId, { vatPeriod: { from: previous.start, to: current.end }, withRubric: true }), books);
  const quarterBooks = await loadQuarterBooks(tx, ctx);
  const vatOf = async (v: VatPeriod) => {
    const r = belgianVatReport(lines, { from: v.start, to: v.end });
    const status = (await loadPeriodStatus(tx, ctx, v.year)).vatPeriods?.find((p) => p.start === v.start);
    return {
      year: v.year,
      quarter: quarterOf(v.start).quarter,
      ...(v.kind === 'month' ? { month: v.number } : {}),
      from: v.start,
      to: v.end,
      returnDueDate: belgianVatReturnDueDate(v),
      vatLocked: status?.vatLocked ?? false,
      due5aCents: r.dueCents,
      input5bCents: r.deductibleCents,
      totalCents: r.totalCents,
      state: status?.state ?? 'open',
      // Imported Belgian entries have no grid, so there is no amount to name.
      importedTotalCents: 0,
      outsideReturn: belgianOutsideReturn(v, quarterBooks),
    };
  };
  return { vat: await vatOf(current), previousQuarterVat: await vatOf(previous) };
}

/** Dashboard (SPEC.md 10): VAT this quarter, the open corrections on closed quarters (B256), unprocessed transactions, unpaid purchase documents, open sales invoices. */
export async function getDashboard(ctx: Ctx, input: z.input<typeof dashboardInput> = {}): Promise<Dashboard> {
  const q = parseInput(dashboardInput, input);
  const date = q.date ?? todayInNetherlands();
  const current = quarterOf(date);
  const previous = current.quarter === 1 ? { year: current.year - 1, quarter: 4 as const } : { year: current.year, quarter: (current.quarter - 1) as 1 | 2 | 3 };
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const vatLines = await loadLines(tx, ctx.administrationId, { vatPeriod: { from: quarterPeriod(previous.year, previous.quarter).from, to: quarterPeriod(current.year, current.quarter).to }, withRubric: true });
    const quarterBooks = await loadQuarterBooks(tx, ctx);
    const quarterVat = async (y: number, quarter: number) => {
      const p = quarterPeriod(y, quarter);
      const status = (await loadPeriodStatus(tx, ctx, y)).quarters[quarter - 1];
      const state = status?.state ?? 'open';
      const { totals, ...rest } = quarterAmounts(vatReport(vatLines, p), state, quarterBooks);
      return {
        year: y,
        quarter,
        from: p.from,
        to: p.to,
        returnDueDate: vatReturnDueDate(y, quarter),
        vatLocked: status?.vatLocked ?? false,
        state,
        due5aCents: totals.due5aCents,
        input5bCents: totals.input5bCents,
        totalCents: totals.totalCents,
        ...rest,
      };
    };
    const work = await loadWorkCounts(tx, ctx);
    const { views } = await openItemViews(tx, ctx, books, undefined);
    const unpaid = views.filter((v) => v.kind === 'purchase_document');
    const open = views.filter((v) => v.kind === 'sales_invoice');
    const overdue = open.filter((v) => v.openCents > 0 && v.dueDate !== null && v.dueDate < date);
    const total = (vs: OpenItemView[]) => vs.reduce((a, v) => a + v.openCents, 0);
    return {
      date,
      ...((await countryOf(tx, ctx.administrationId)) === 'BE'
        ? await belgianDashboardVat(tx, ctx, books, date)
        : { vat: await quarterVat(current.year, current.quarter), previousQuarterVat: await quarterVat(previous.year, previous.quarter) }),
      vatCorrections: (await loadOpenCorrections(tx, ctx.administrationId)).map((c) => summarizeOpen(c.group)).filter((c) => c.verdict !== 'nothing_to_declare'),
      bank: { unprocessedCount: work.unprocessedCount, unprocessedOnArchivedAccounts: work.unprocessedOnArchivedAccounts },
      purchases: { draftCount: work.purchaseDraftCount, unpaidCount: unpaid.length, unpaidCents: total(unpaid) },
      sales: { openCount: open.length, openCents: total(open), overdueCount: overdue.length, overdueCents: total(overdue) },
    };
  });
}

/** getDashboard without the VAT part for an administration without VAT returns. */
export async function getDashboardView(ctx: Ctx, input: z.input<typeof dashboardInput> = {}): Promise<DashboardView> {
  const dashboard = await getDashboard(ctx, input);
  const notices = await getCompanyNotices(ctx, dashboard.date);
  return { ...dashboard, ...((await getVatPeriod(ctx)) === 'none' ? { vat: null, previousQuarterVat: null } : {}), ...(notices ? { notices } : {}) };
}

/** Signals for a bv (B87, B119, B120, B249) and for a stichting or vereniging (B149), no advice; null for a legal form that has none. */
async function getCompanyNotices(ctx: Ctx, date: string): Promise<CompanyNotice[] | null> {
  return read(ctx, async (tx) => {
    const profile = await loadProfile(tx, ctx.administrationId);
    if (profile.advancesAccount) return annualDocumentsNotice(tx, ctx, Number(date.slice(0, 4)) - 1);
    if (!appropriatesResult(profile)) return null;
    const books = await loadBooks(tx, ctx.administrationId);
    const lines = await loadLines(tx, ctx.administrationId, { dateTo: date });
    const sheet = balanceSheet(books.accounts, lines, date);
    // The appropriation stands for the adoption: after it, only filing is left (B119).
    const accounts = annualAccountsNotice(unappropriatedYears(books.accounts, lines, date), date);
    const notices: CompanyNotice[] = accounts ? [accounts] : [];
    const current = books.accounts.find((a) => a.systemRole === 'shareholder_current_account');
    const loan = current ? excessiveLoan(date, sheet.balances[current.code] ?? 0) : null;
    if (loan) {
      notices.push({
        code: 'excessive_loan',
        message: `De aandeelhouder is de bv ${formatEuro(loan.debtCents)} schuldig. ${loan.above ? 'Dat is boven' : 'Dat komt in de buurt van'} de grens voor excessief lenen op 31 december ${loan.year}: ${formatEuro(loan.limitCents)}. Schulden van een partner en andere leningen van de eigen bv tellen ook mee; een eigenwoningschuld meestal niet. Overleg met je boekhouder.`,
      });
    }
    return notices;
  });
}

/** Closing the year stands for the documents being ready; about the oldest year with bookings that is still open. */
async function annualDocumentsNotice(tx: Tx, ctx: Ctx, lastYear: number): Promise<{ code: string; message: string }[]> {
  const r = await tx.execute<{ year: number | null }>(sql`
    select min(extract(year from e.date))::int as year from journal_entries e
     where e.administration_id = ${ctx.administrationId} and e.date <= make_date(${lastYear}::int, 12, 31) and e.ledger_import_id is null
       and not exists (select 1 from fiscal_year_closings c where c.administration_id = e.administration_id and c.year = extract(year from e.date)::int and c.reopened_at is null)`);
  const year = r.rows[0]!.year;
  if (year === null) return [];
  return [{
    code: 'annual_documents',
    message: `Boekjaar ${year} is nog niet afgesloten. Het bestuur maakt uiterlijk ${longDate(foundationAccountsDates(year).prepareBy)} een balans en een staat van baten en lasten. Bij een vereniging legt het bestuur die ook voor aan de algemene vergadering, die de termijn kan verlengen. Je statuten kunnen anders bepalen. Drijft je organisatie een onderneming, dan kan vennootschapsbelasting spelen; Daelder rekent dat niet uit.`,
  }];
}

// ===== Year overview (for the PDF) =====

export interface YearOverview {
  year: number;
  /** What the report of income and costs is called here. */
  result: ResultWords;
  administrationName: string;
  profitAndLoss: ProfitAndLoss;
  balanceSheet: BalanceSheet;
  /**
   * Per quarter what the VAT report over it has (B256, B260): its own entries, the corrections that went along and what comes from
   * an auditfile. Of the last two also the net VAT, and whether they have an amount in any rubric. `outsideReturn` says
   * which days of a partly imported quarter are not in its return. Empty without VAT returns.
   */
  vatQuarters: { quarter: number; period: Period; rubrics: VatReportView['rubrics']; due5aCents: number; input5bCents: number; totalCents: number; correctionsTotalCents: number; hasCorrections: boolean; importedTotalCents: number; hasImported: boolean; outsideReturn: OutsideReturn | null }[];
  /** Belgian administration only, instead of `vatQuarters` (then empty). */
  vatPeriods?: { label: string; period: Period; grids: Record<Grid, number>; dueCents: number; deductibleCents: number; totalCents: number }[];
  /** The supplements over the quarters of the year; not in `vatQuarters`. */
  supplements: SupplementLine[];
  /** The corrections that count from a day in the year and are in no return or supplement yet; not in `vatQuarters`. */
  openCorrections: PeriodOpenCorrections[];
  /** The other open corrections on the quarters of the year: with a VAT date after it. Information only: they count in no amount here. */
  laterCorrections: PeriodOpenCorrections[];
  periodStatus: PeriodStatusView;
  /** Only in a vof or maatschap. */
  partnerCapital?: PartnerCapitalView;
}

/** Profit and loss, balance sheet per 31-12, and the VAT return per quarter of a year with the supplements over it. */
export async function getYearOverview(ctx: Ctx, input: { year: number }): Promise<YearOverview> {
  const { year } = parseInput(periodStatusInput, input);
  const y = yearPeriod(year);
  return read(ctx, async (tx) => {
    const [adm] = await tx.select({ name: administrations.name, country: administrations.bookkeepingCountry }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    const books = await loadBooks(tx, ctx.administrationId);
    const lines = await loadLines(tx, ctx.administrationId, { dateTo: y.to });
    const belgian = adm?.country === 'BE';
    const quarters = !belgian && (await loadVatPeriod(tx, ctx.administrationId)) !== 'none' ? [1, 2, 3, 4] : [];
    const vatLines = await loadLines(tx, ctx.administrationId, { vatPeriod: y, withRubric: true });
    const belgianLines = belgian ? withAccountCodes(vatLines, books) : [];
    const status = await loadPeriodStatus(tx, ctx, year);
    const quarterBooks = await loadQuarterBooks(tx, ctx);
    const partnerCapital = await loadPartnerCapital(tx, ctx.administrationId, year);
    const profile = await loadProfile(tx, ctx.administrationId);
    const allocation = profile.showsAllocation ? resultAllocation(books.accounts, lines, year) : undefined;
    return {
      year,
      result: profile.words.result,
      administrationName: adm?.name ?? '',
      profitAndLoss: { ...profitAndLoss(books.accounts, lines, y), ...(allocation ? { allocation } : {}) },
      balanceSheet: balanceSheet(books.accounts, lines, y.to),
      vatQuarters: quarters.map((quarter) => {
        const r = vatReport(vatLines, quarterPeriod(year, quarter));
        return {
          quarter,
          period: r.period,
          rubrics: r.rubrics,
          due5aCents: r.due5aCents,
          input5bCents: r.input5bCents,
          totalCents: r.totalCents,
          correctionsTotalCents: r.corrections.totalCents,
          hasCorrections: hasAmounts(r.corrections),
          importedTotalCents: r.imported.totalCents,
          hasImported: hasAmounts(r.imported),
          outsideReturn: outsideReturn({ start: r.period.from, end: r.period.to }, quarterBooks),
        };
      }),
      ...(belgian
        ? {
            vatPeriods: (await loadVatPeriods(tx, ctx, year)).map((v) => {
              const r = belgianVatReport(belgianLines, { from: v.start, to: v.end });
              return { label: vatPeriodLabel(v), period: r.period, grids: r.grids, dueCents: r.dueCents, deductibleCents: r.deductibleCents, totalCents: r.totalCents };
            }),
          }
        : {}),
      supplements: await loadSupplementLines(tx, ctx.administrationId, y),
      openCorrections: await loadOpenCorrectionsIn(tx, ctx.administrationId, y),
      laterCorrections: (await loadOpenCorrectionsIn(tx, ctx.administrationId, { from: `${year + 1}-01-01`, to: '9999-12-31' })).filter((c) => c.year === year),
      periodStatus: status,
      ...(partnerCapital.partners.length > 0 ? { partnerCapital } : {}),
    };
  });
}
