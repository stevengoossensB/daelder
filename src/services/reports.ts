import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type ClientListing, type IntraListing, type ListingLine, clientListing, intraListing } from '@/core/listings';
import { type VatPeriod, previousVatPeriod, vatPeriodFromRange, vatPeriodLabel, vatPeriodOf, vatReturnDueDate } from '@/core/periods';
import {
  type BalanceSheet,
  GRID_LABELS,
  type LedgerStatement,
  type Period,
  type PeriodStatus,
  type ProfitAndLoss,
  type ReportAccount,
  type ReportLine,
  ReportError,
  UNSUPPORTED_GRIDS,
  balanceSheet,
  daysOverdue,
  drillDown,
  ledgerStatement,
  openItems,
  periodStatus,
  profitAndLoss,
  resolvePeriod,
  vatReport,
  yearPeriod,
} from '@/core/reports';
import { type AccountType } from '@/core/seed-data';
import { RUBRICS, type Rubric, type VatComponent } from '@/core/vat';
import { GRIDS, negativeGrids } from '@/core/vat-report';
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
  vatReturns,
} from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { loadVatPeriods } from './closing';
import { type Ctx, ServiceError, notFound } from './context';
import { parseInput, read } from './run';

export { GRID_LABELS, UNSUPPORTED_GRIDS };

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

function period(input: z.infer<typeof periodInput>): Period {
  try {
    return resolvePeriod(input);
  } catch (e) {
    if (e instanceof ReportError) throw new ServiceError('validation', 'Ongeldige periode: geef van en tot, of een jaar (met een kwartaal of een maand).', e.message);
    throw e;
  }
}

const offsetCursor = z.string().regex(/^\d{1,9}$/);

function pageOf<T>(all: readonly T[], limit: number, cursor: string | undefined): { items: T[]; nextCursor: string | null } {
  const start = cursor ? Number(cursor) : 0;
  const items = all.slice(start, start + limit);
  return { items, nextCursor: start + limit < all.length ? String(start + limit) : null };
}

/** Today in Belgium (YYYY-MM-DD). */
export function todayInBelgium(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// ===== Loading =====

interface Books {
  accounts: ReportAccount[];
  byId: Map<string, ReportAccount>;
  vatCodeById: Map<string, string>;
}

async function loadBooks(tx: Tx, administrationId: string): Promise<Books> {
  const rows = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, type: ledgerAccounts.type, systemRole: ledgerAccounts.systemRole })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.administrationId, administrationId))
    .orderBy(asc(ledgerAccounts.code));
  const accounts = rows.map((r) => ({ ...r, type: r.type as AccountType }));
  const codes = await tx.select({ id: vatCodes.id, code: vatCodes.code }).from(vatCodes).where(eq(vatCodes.administrationId, administrationId));
  return { accounts, byId: new Map(accounts.map((a) => [a.id, a])), vatCodeById: new Map(codes.map((c) => [c.id, c.code])) };
}

interface LineFilter {
  dateFrom?: string;
  dateTo?: string;
  vatDateFrom?: string;
  vatDateTo?: string;
  accountIds?: string[];
  withRubric?: boolean;
}

/** Journal lines with their entry, filtered in SQL. */
async function loadLines(tx: Tx, administrationId: string, f: LineFilter = {}): Promise<ReportLine[]> {
  if (f.accountIds && f.accountIds.length === 0) return [];
  const rows = await tx
    .select({
      entryId: journalLines.entryId,
      entryNo: journalEntries.entryNo,
      date: journalEntries.date,
      vatDate: journalEntries.vatDate,
      sourceType: journalEntries.sourceType,
      fiscalYearClosingId: journalEntries.fiscalYearClosingId,
      sourceId: sql<string | null>`coalesce(${journalEntries.salesInvoiceId}, ${journalEntries.purchaseDocumentId}, ${journalEntries.bankTransactionId}, ${journalEntries.manualEntryId}, ${journalEntries.vatReturnId}, ${journalEntries.fiscalYearClosingId}, ${journalEntries.ledgerImportId})`,
      entryDescription: journalEntries.description,
      lineNo: journalLines.lineNo,
      accountId: journalLines.ledgerAccountId,
      accountCode: ledgerAccounts.code,
      amountCents: journalLines.amountCents,
      description: journalLines.description,
      vatCodeId: journalLines.vatCodeId,
      vatRubric: journalLines.vatRubric,
      vatComponent: journalLines.vatComponent,
      contactId: journalLines.contactId,
      salesInvoiceId: journalLines.salesInvoiceId,
      purchaseDocumentId: journalLines.purchaseDocumentId,
    })
    .from(journalLines)
    .innerJoin(journalEntries, and(eq(journalEntries.administrationId, journalLines.administrationId), eq(journalEntries.id, journalLines.entryId)))
    .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.administrationId, journalLines.administrationId), eq(ledgerAccounts.id, journalLines.ledgerAccountId)))
    .where(
      and(
        eq(journalLines.administrationId, administrationId),
        f.dateFrom ? gte(journalEntries.date, f.dateFrom) : undefined,
        f.dateTo ? lte(journalEntries.date, f.dateTo) : undefined,
        f.vatDateFrom ? gte(journalEntries.vatDate, f.vatDateFrom) : undefined,
        f.vatDateTo ? lte(journalEntries.vatDate, f.vatDateTo) : undefined,
        f.accountIds ? inArray(journalLines.ledgerAccountId, f.accountIds) : undefined,
        f.withRubric ? isNotNull(journalLines.vatRubric) : undefined,
      ),
    )
    .orderBy(asc(journalEntries.entryNo), asc(journalLines.lineNo));
  return rows.map((r) => ({ ...r, vatRubric: r.vatRubric as Rubric | null, vatComponent: r.vatComponent as VatComponent | null }));
}

const accountIdsWithRole = (books: Books, roles: string[]) => books.accounts.filter((a) => a.systemRole && roles.includes(a.systemRole)).map((a) => a.id);

// ===== Profit and loss =====

const accountAmountSchema = z.object({ accountId: z.uuid(), code: z.string(), name: z.string(), amountCents: z.number().int() });

export const profitAndLossSchema = z.object({
  period: periodSchema,
  revenue: z.array(accountAmountSchema).describe('Omzet per rekening, positief.'),
  expenses: z.array(accountAmountSchema).describe('Kosten per rekening, positief.'),
  revenueTotalCents: z.number().int(),
  expenseTotalCents: z.number().int(),
  resultCents: z.number().int().describe('Omzet min kosten; positief is winst.'),
});

/** Winst-en-verliesrekening over a period, by entry date (the year-end closing entry left out). */
export async function getProfitAndLoss(ctx: Ctx, input: PeriodInput): Promise<ProfitAndLoss> {
  const p = period(parseInput(periodInput, input));
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const ids = books.accounts.filter((a) => a.type === 'revenue' || a.type === 'expense').map((a) => a.id);
    return profitAndLoss(books.accounts, await loadLines(tx, ctx.administrationId, { dateFrom: p.from, dateTo: p.to, accountIds: ids }), p);
  });
}

// ===== Balance sheet =====

export const balanceSheetInput = z.object({ date: isoDate }).strict();

export const balanceSheetSchema = z.object({
  date: z.string(),
  assets: z.array(accountAmountSchema).describe('Activa, debet positief.'),
  liabilities: z.array(accountAmountSchema).describe('Schulden, credit positief.'),
  equity: z.array(accountAmountSchema).describe('Eigen vermogen en privérekeningen, credit positief.'),
  balances: z.record(z.string(), z.number().int()).describe('Saldo per rekeningcode, debet positief.'),
  assetsCents: z.number().int(),
  liabilitiesCents: z.number().int(),
  equityCents: z.number().int(),
  resultCents: z.number().int().describe('Resultaat dat nog niet naar het eigen vermogen is afgesloten.'),
  currentYearResultCents: z.number().int().describe('Resultaat lopend boekjaar.'),
  priorYearsResultCents: z.number().int().describe('Resultaat van eerdere jaren die nog niet zijn afgesloten.'),
  liabilitiesAndEquityCents: z.number().int(),
  balanced: z.boolean(),
});

/** Balans per date (inclusive), with "Resultaat lopend boekjaar" computed from revenue and expenses not yet closed. */
export async function getBalanceSheet(ctx: Ctx, input: z.input<typeof balanceSheetInput>): Promise<BalanceSheet> {
  const { date } = parseInput(balanceSheetInput, input);
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    return balanceSheet(books.accounts, await loadLines(tx, ctx.administrationId, { dateTo: date }), date);
  });
}

// ===== VAT report =====

const rubricEnum = z.enum(RUBRICS);
const gridEnum = z.enum(GRIDS);
const componentEnum = z.enum(['base', 'vat']);

export const intraListingSchema = z.object({
  period: periodSchema,
  items: z.array(
    z.object({
      vatId: z.string().nullable(),
      countryCode: z.string().nullable(),
      name: z.string().nullable(),
      contactId: z.uuid().nullable(),
      code: z.enum(['L', 'S']).describe('L: goederen. S: diensten.'),
      amountCents: z.number().int(),
    }),
  ),
  totalCents: z.number().int().describe('Gelijk aan rooster 44 plus 46 min 48.'),
  missingVatIdCents: z.number().int().describe('Het deel van klanten zonder geldig btw-nummer van een andere lidstaat.'),
});

export const clientListingSchema = z.object({
  year: z.number().int(),
  items: z.array(z.object({ vatId: z.string(), name: z.string().nullable(), contactId: z.uuid().nullable(), turnoverCents: z.number().int(), vatCents: z.number().int() })),
  turnoverCents: z.number().int(),
  vatCents: z.number().int(),
  belowThreshold: z.number().int().describe('Aantal Belgische btw-plichtige klanten met hoogstens 250 euro omzet; zij komen niet op de listing.'),
  invalidVatIds: z.array(z.object({ vatId: z.string(), name: z.string().nullable(), contactId: z.uuid().nullable() })),
});

export const vatDrillLineSchema = z.object({
  entryId: z.uuid(),
  entryNo: z.number().int(),
  date: z.string(),
  vatDate: z.string(),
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
  reportedCents: z.number().int().describe('Bijdrage aan het rooster met het teken van de aangifte.'),
  description: z.string().nullable(),
  contactId: z.uuid().nullable(),
  salesInvoiceId: z.uuid().nullable(),
  purchaseDocumentId: z.uuid().nullable(),
});
export type VatDrillLineView = z.infer<typeof vatDrillLineSchema>;

export const vatReportSchema = z.object({
  period: periodSchema,
  grids: z.record(gridEnum, z.number().int()).describe('Exacte bedragen per rooster in centen, positief zoals op de aangifte.'),
  dueCents: z.number().int().describe('Totaal XX: verschuldigde btw.'),
  deductibleCents: z.number().int().describe('Totaal YY: aftrekbare btw.'),
  totalCents: z.number().int().describe('XX min YY. Positief: te betalen (rooster 71). Negatief: terug te krijgen (rooster 72).'),
  labels: z.record(z.string(), z.string()),
  unsupportedGrids: z.array(gridEnum).describe('Roosters die de app niet zelf vult.'),
  notices: z.array(z.object({ code: z.string(), message: z.string() })),
  intraListing: intraListingSchema.describe('Roosters 44, 46 en 48 per klant, voor de intracommunautaire opgave.'),
  drillDown: z
    .object({
      grid: gridEnum,
      totalReportedCents: z.number().int().describe('Som van alle regels: gelijk aan het rooster.'),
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
        grid: gridEnum,
        limit: z.number().int().min(1).max(100).default(100),
        cursor: offsetCursor.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Tagged sales lines with the customer: from the sales invoice snapshot, else from a contact on the entry. */
async function loadListingLines(tx: Tx, administrationId: string, p: Period): Promise<ListingLine[]> {
  const rows = await tx.execute<{
    amount_cents: number;
    vat_date: string;
    vat_rubric: string;
    vat_component: string;
    code_base_rubric: string | null;
    contact_id: string | null;
    name: string | null;
    vat_id: string | null;
    country_code: string | null;
  }>(sql`
    select l.amount_cents, e.vat_date, l.vat_rubric, l.vat_component, vc.base_rubric as code_base_rubric,
           coalesce(s.contact_id, lc.id) as contact_id,
           coalesce(s.buyer_snapshot->>'companyName', lc.company_name) as name,
           case when s.id is not null then s.buyer_snapshot->>'vatId' else lc.vat_id end as vat_id,
           coalesce(s.buyer_snapshot->>'countryCode', lc.country_code) as country_code
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join vat_codes vc on vc.administration_id = l.administration_id and vc.id = l.vat_code_id and vc.direction = 'sales'
      left join sales_invoices s on s.administration_id = e.administration_id and s.id = e.sales_invoice_id
      left join lateral (
        select c.id, c.company_name, c.vat_id, c.country_code
          from journal_lines l2 join contacts c on c.administration_id = l2.administration_id and c.id = l2.contact_id
         where l2.administration_id = l.administration_id and l2.entry_id = l.entry_id
         order by (l2.contact_id = l.contact_id) desc nulls last, l2.line_no
         limit 1) lc on true
     where l.administration_id = ${administrationId} and l.vat_rubric is not null
       and e.vat_date between ${p.from} and ${p.to}
     order by e.entry_no, l.line_no`);
  return rows.rows.map((r) => ({
    amountCents: Number(r.amount_cents),
    vatDate: r.vat_date,
    vatRubric: r.vat_rubric as Rubric,
    vatComponent: r.vat_component as VatComponent,
    codeBaseRubric: r.code_base_rubric as Rubric | null,
    customer: r.contact_id || r.vat_id || r.name ? { contactId: r.contact_id, name: r.name, vatId: r.vat_id, countryCode: r.country_code } : null,
  }));
}

function includesYearEnd(p: Period): boolean {
  for (let y = Number(p.from.slice(0, 4)); y <= Number(p.to.slice(0, 4)); y++) if (p.from <= `${y}-12-31` && p.to >= `${y}-10-01`) return true;
  return false;
}

/**
 * Btw-overzicht per period by VAT date, exact per grid, with the intra-Community listing and
 * optionally the drill-down of one grid (paged).
 */
export async function getVatReport(ctx: Ctx, input: z.input<typeof vatReportInput>): Promise<VatReportView> {
  const q = parseInput(vatReportInput, input);
  const p = period(q);
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const report = vatReport(await loadLines(tx, ctx.administrationId, { vatDateFrom: p.from, vatDateTo: p.to, withRubric: true }), p);
    const intra = intraListing(await loadListingLines(tx, ctx.administrationId, p), p);
    const notices: { code: string; message: string }[] = [];
    if (includesYearEnd(p)) {
      notices.push({ code: 'year_end_corrections', message: 'Privégebruik en de jaarlijkse btw-herzieningen zitten niet in de app. Controleer ze bij de laatste aangifte van het jaar.' });
    }
    if (intra.missingVatIdCents !== 0) {
      notices.push({ code: 'intra_missing_vat_id', message: 'Bij een deel van de roosters 44 en 46 is geen geldig buitenlands btw-nummer van de klant bekend. Vul het aan voor de intracommunautaire opgave.' });
    }
    const negative = negativeGrids(report);
    if (negative.length > 0) {
      notices.push({ code: 'negative_grid', message: `Rooster ${negative.join(', ')} is negatief. Op de aangifte kan dat niet: kijk de boekingen na.` });
    }
    let dd: VatReportView['drillDown'] = null;
    if (q.drillDown) {
      const lines = drillDown(report, q.drillDown.grid);
      const pageLines = pageOf(lines, q.drillDown.limit, q.drillDown.cursor);
      dd = {
        grid: q.drillDown.grid,
        totalReportedCents: lines.reduce((a, l) => a + l.reportedCents, 0),
        items: pageLines.items.map((l) => {
          const acc = books.byId.get(l.accountId);
          return {
            entryId: l.entryId,
            entryNo: l.entryNo,
            date: l.date,
            vatDate: l.vatDate,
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
      grids: report.grids,
      dueCents: report.dueCents,
      deductibleCents: report.deductibleCents,
      totalCents: report.totalCents,
      labels: GRID_LABELS,
      unsupportedGrids: [...UNSUPPORTED_GRIDS],
      notices,
      intraListing: intra,
      drillDown: dd,
    };
  });
}

/** The intra-Community listing of a period (BE10): 44, 46 and 48 per customer. */
export async function getIntraListing(ctx: Ctx, input: PeriodInput): Promise<IntraListing> {
  const p = period(parseInput(periodInput, input));
  return read(ctx, async (tx) => intraListing(await loadListingLines(tx, ctx.administrationId, p), p));
}

export const clientListingInput = z.object({ year: z.number().int().min(2000).max(2999) }).strict();

/** The annual listing of Belgian VAT-registered customers (BE11). */
export async function getClientListing(ctx: Ctx, input: z.input<typeof clientListingInput>): Promise<ClientListing> {
  const { year } = parseInput(clientListingInput, input);
  return read(ctx, async (tx) => clientListing(await loadListingLines(tx, ctx.administrationId, yearPeriod(year)), year));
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
  documentTotalCents: z.number().int().nullable().describe('Totaal van het stuk; een creditnota is negatief.'),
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
export type OpenItemsView = z.infer<typeof openItemsSchema>;

async function openItemViews(tx: Tx, ctx: Ctx, books: Books, asOf: string | undefined) {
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
  const ref = asOf ?? todayInBelgium();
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
    return { asOf: open.asOf, receivables: side(open.receivables), payables: side(open.payables), ...pageOf(selected, q.limit, q.cursor) };
  });
}

// ===== Ledger account statement =====

export const ledgerStatementInput = periodInput
  .extend({
    ledgerAccountId: z.uuid(),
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
  openingBalanceCents: z.number().int(),
  debitCents: z.number().int(),
  creditCents: z.number().int(),
  closingBalanceCents: z.number().int(),
  lineCount: z.number().int(),
  items: z.array(statementLineSchema),
  nextCursor: z.string().nullable(),
});
export type LedgerStatementView = z.infer<typeof ledgerStatementSchema>;

/** Grootboekkaart: opening balance, the lines of the period with a running balance, closing balance. */
export async function getLedgerAccountStatement(ctx: Ctx, input: z.input<typeof ledgerStatementInput>): Promise<LedgerStatementView> {
  const q = parseInput(ledgerStatementInput, input);
  const p = period({ from: q.from, to: q.to, year: q.year, quarter: q.quarter, month: q.month });
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const account = books.byId.get(q.ledgerAccountId);
    if (!account) throw notFound('Grootboekrekening');
    const s: LedgerStatement = ledgerStatement(account.id, await loadLines(tx, ctx.administrationId, { dateTo: p.to, accountIds: [account.id] }), p);
    const page = pageOf(s.lines, q.limit, q.cursor);
    return {
      account: { id: account.id, code: account.code, name: account.name, type: account.type },
      period: p,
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

export const trialBalanceSchema = z.object({
  period: periodSchema,
  items: z.array(
    z.object({
      accountId: z.uuid(),
      code: z.string(),
      name: z.string(),
      type: z.string(),
      openingBalanceCents: z.number().int(),
      debitCents: z.number().int(),
      creditCents: z.number().int(),
      closingBalanceCents: z.number().int().describe('Debet positief; de som over alle rekeningen is 0.'),
    }),
  ),
});
export type TrialBalance = z.infer<typeof trialBalanceSchema>;

/** Closing balance per ledger account over a period (the sum of all accounts is 0). */
export async function getTrialBalance(ctx: Ctx, input: PeriodInput): Promise<TrialBalance> {
  const p = period(parseInput(periodInput, input));
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const lines = await loadLines(tx, ctx.administrationId, { dateTo: p.to });
    const items = books.accounts
      .map((a) => {
        const s = ledgerStatement(a.id, lines, p);
        return { accountId: a.id, code: a.code, name: a.name, type: a.type, openingBalanceCents: s.openingBalanceCents, debitCents: s.debitCents, creditCents: s.creditCents, closingBalanceCents: s.closingBalanceCents };
      })
      .filter((r) => r.openingBalanceCents !== 0 || r.debitCents !== 0 || r.creditCents !== 0);
    return { period: p, items };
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
  periods: z.array(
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
    }),
  ),
  reopenings: z
    .array(
      z.object({
        kind: z.enum(['year', 'vat']),
        label: z.string(),
        closedAt: z.string(),
        reopenedAt: z.string(),
        reopenedBy: z.string().nullable(),
        reason: z.string(),
      }),
    )
    .describe('Eerdere afsluitingen van dit jaar die zijn heropend, oudste eerst. Ze blijven zichtbaar nadat de periode opnieuw is afgesloten.'),
});

export interface Reopening {
  kind: 'year' | 'vat';
  label: string;
  closedAt: string;
  reopenedAt: string;
  reopenedBy: string | null;
  reason: string;
}

export interface PeriodStatusView extends PeriodStatus {
  reopenings: Reopening[];
}

/** Closings of the year that were reopened (reopen.ts), oldest first. */
async function loadReopenings(tx: Tx, ctx: Ctx, year: number): Promise<Reopening[]> {
  const r = await tx.execute<{ kind: 'year' | 'vat'; period_start: string | null; period_end: string | null; closed_at: string; reopened_at: string; name: string | null; reason: string }>(sql`
    select x.kind, x.period_start::text as period_start, x.period_end::text as period_end, to_json(x.closed_at) #>> '{}' as closed_at, to_json(x.reopened_at) #>> '{}' as reopened_at, u.name, x.reason
      from (select 'year' as kind, null::date as period_start, null::date as period_end, closed_at, reopened_at, reopened_by_user_id as user_id, reopen_reason as reason
              from fiscal_year_closings
             where administration_id = ${ctx.administrationId} and year = ${year} and reopened_at is not null
            union all
            select 'vat', period_start, period_end, created_at, reopened_at, reopened_by_user_id, reopen_reason
              from vat_returns
             where administration_id = ${ctx.administrationId} and extract(year from period_start) = ${year} and reopened_at is not null) x
      left join auth.users u on u.id = x.user_id
     order by x.reopened_at`);
  const label = (start: string | null, end: string | null) => {
    const p = start && end ? vatPeriodFromRange(start, end) : null;
    return p ? vatPeriodLabel(p) : `boekjaar ${year}`;
  };
  return r.rows.map((x) => ({
    kind: x.kind,
    label: label(x.period_start, x.period_end),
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
    .where(and(eq(vatReturns.administrationId, ctx.administrationId), isNull(vatReturns.reopenedAt), gte(vatReturns.periodStart, y.from), lte(vatReturns.periodStart, y.to)));
  const closings = await tx
    .select({ year: fiscalYearClosings.year, closedAt: fiscalYearClosings.closedAt })
    .from(fiscalYearClosings)
    .where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), eq(fiscalYearClosings.year, year), isNull(fiscalYearClosings.reopenedAt)));
  const status = periodStatus(
    year,
    await loadVatPeriods(tx, ctx, year),
    locks.map((l) => ({ ...l, kind: l.kind as 'vat' | 'full' })),
    returns,
    closings.map((c) => ({ year: c.year, closedAt: c.closedAt.toISOString() })),
  );
  return { ...status, reopenings: await loadReopenings(tx, ctx, year) };
}

/** Per VAT period of a year: VAT lock, full lock and the VAT return; and whether the year is closed. */
export async function getPeriodStatus(ctx: Ctx, input: z.input<typeof periodStatusInput>): Promise<PeriodStatusView> {
  const { year } = parseInput(periodStatusInput, input);
  return read(ctx, (tx) => loadPeriodStatus(tx, ctx, year));
}

// ===== Dashboard =====

export const dashboardInput = z.object({ date: isoDate.optional().describe('Peildatum; standaard vandaag.') }).strict();

const periodVatSchema = z.object({
  kind: z.enum(['month', 'quarter']),
  year: z.number().int(),
  number: z.number().int(),
  label: z.string(),
  from: z.string(),
  to: z.string(),
  returnDueDate: z.string(),
  vatLocked: z.boolean(),
  dueCents: z.number().int(),
  deductibleCents: z.number().int(),
  totalCents: z.number().int().describe('Positief: te betalen. Negatief: terug te krijgen.'),
});

export const dashboardSchema = z.object({
  date: z.string(),
  vat: periodVatSchema.describe('Btw van de lopende aangifteperiode (op btw-datum).'),
  previousPeriodVat: periodVatSchema.describe('Btw van de vorige aangifteperiode, met of ze al is afgesloten.'),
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
    .where(and(eq(bankTransactions.administrationId, ctx.administrationId), isNull(bankTransactions.journalEntryId)));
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

/** The VAT period that holds `date`: as it was closed, else by the current setting. */
async function vatPeriodOn(tx: Tx, ctx: Ctx, date: string): Promise<VatPeriod> {
  return (await loadVatPeriods(tx, ctx, Number(date.slice(0, 4)))).find((p) => p.start <= date && date <= p.end) ?? vatPeriodOf(date, 'month');
}

/** Dashboard (SPEC.md 10): VAT this period, unprocessed transactions, unpaid purchase documents, open sales invoices. */
export async function getDashboard(ctx: Ctx, input: z.input<typeof dashboardInput> = {}): Promise<Dashboard> {
  const q = parseInput(dashboardInput, input);
  const date = q.date ?? todayInBelgium();
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx.administrationId);
    const current = await vatPeriodOn(tx, ctx, date);
    const previous = await vatPeriodOn(tx, ctx, previousVatPeriod(current).end);
    const vatLines = await loadLines(tx, ctx.administrationId, { vatDateFrom: previous.start, vatDateTo: current.end, withRubric: true });
    const periodVat = async (v: VatPeriod) => {
      const r = vatReport(vatLines, { from: v.start, to: v.end });
      const status = (await loadPeriodStatus(tx, ctx, v.year)).periods.find((p) => p.start === v.start);
      return {
        kind: v.kind,
        year: v.year,
        number: v.number,
        label: vatPeriodLabel(v),
        from: v.start,
        to: v.end,
        returnDueDate: vatReturnDueDate(v),
        vatLocked: status?.vatLocked ?? false,
        dueCents: r.dueCents,
        deductibleCents: r.deductibleCents,
        totalCents: r.totalCents,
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
      vat: await periodVat(current),
      previousPeriodVat: await periodVat(previous),
      bank: { unprocessedCount: work.unprocessedCount, unprocessedOnArchivedAccounts: work.unprocessedOnArchivedAccounts },
      purchases: { draftCount: work.purchaseDraftCount, unpaidCount: unpaid.length, unpaidCents: total(unpaid) },
      sales: { openCount: open.length, openCents: total(open), overdueCount: overdue.length, overdueCents: total(overdue) },
    };
  });
}

// ===== Year overview (for the PDF) =====

export interface YearOverview {
  year: number;
  administrationName: string;
  profitAndLoss: ProfitAndLoss;
  balanceSheet: BalanceSheet;
  vatPeriods: { label: string; period: Period; grids: VatReportView['grids']; dueCents: number; deductibleCents: number; totalCents: number }[];
  periodStatus: PeriodStatus;
}

/** Profit and loss, balance sheet per 31-12 and the VAT return per VAT period of a year. */
export async function getYearOverview(ctx: Ctx, input: { year: number }): Promise<YearOverview> {
  const { year } = parseInput(periodStatusInput, input);
  const y = yearPeriod(year);
  return read(ctx, async (tx) => {
    const [adm] = await tx.select({ name: administrations.name }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    const books = await loadBooks(tx, ctx.administrationId);
    const lines = await loadLines(tx, ctx.administrationId, { dateTo: y.to });
    const vatLines = await loadLines(tx, ctx.administrationId, { vatDateFrom: y.from, vatDateTo: y.to, withRubric: true });
    return {
      year,
      administrationName: adm?.name ?? '',
      profitAndLoss: profitAndLoss(books.accounts, lines, y),
      balanceSheet: balanceSheet(books.accounts, lines, y.to),
      vatPeriods: (await loadVatPeriods(tx, ctx, year)).map((v) => {
        const r = vatReport(vatLines, { from: v.start, to: v.end });
        return { label: vatPeriodLabel(v), period: r.period, grids: r.grids, dueCents: r.dueCents, deductibleCents: r.deductibleCents, totalCents: r.totalCents };
      }),
      periodStatus: await loadPeriodStatus(tx, ctx, year),
    };
  });
}
