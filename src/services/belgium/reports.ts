import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { GRIDS, negativeGrids } from '@/core/belgium/grids';
import { type ClientListing, type IntraListing, type ListingLine, clientListing, intraListing } from '@/core/belgium/listings';
import { GRID_LABELS, UNSUPPORTED_GRIDS, belgianVatReport, gridDrillDown } from '@/core/belgium/vat-report';
import { type Period, yearPeriod } from '@/core/reports';
import { VAT_TAGS, type VatComponent, type VatTag } from '@/core/vat';
import { type Tx } from '@/db/types';
import { type Ctx } from '../context';
import { requireCountry } from '../country';
import { type PeriodInput, includesYearEnd, loadBooks, loadLines, offsetCursor, pageOf, period, periodInput, periodSchema, withAccountCodes } from '../reports';
import { parseInput, read } from '../run';

export { GRID_LABELS, UNSUPPORTED_GRIDS };

/**
 * The Belgian VAT report and listings (docs/beslissingen-belgie.md BE2, BE10, BE11): what ../reports.ts does
 * with rubrics and the ICP list for the Netherlands. The other reports are the same for both countries.
 */

const ONLY = 'Het btw-overzicht met roosters';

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

export const gridDrillLineSchema = z.object({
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
  vatRubric: z.enum(VAT_TAGS),
  vatComponent: componentEnum,
  amountCents: z.number().int().describe('Bedrag in het journaal, debet positief.'),
  reportedCents: z.number().int().describe('Bijdrage aan het rooster met het teken van de aangifte.'),
  description: z.string().nullable(),
  contactId: z.uuid().nullable(),
  salesInvoiceId: z.uuid().nullable(),
  purchaseDocumentId: z.uuid().nullable(),
});
export const belgianVatReportSchema = z.object({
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
      items: z.array(gridDrillLineSchema),
      nextCursor: z.string().nullable(),
    })
    .nullable(),
});
export type BelgianVatReportView = z.infer<typeof belgianVatReportSchema>;

export const belgianVatReportInput = periodInput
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
           case when s.id is not null then s.buyer_snapshot->>'vatId' else coalesce(l.customer_vat_id, lc.vat_id) end as vat_id,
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
    vatRubric: r.vat_rubric as VatTag,
    vatComponent: r.vat_component as VatComponent,
    codeBaseRubric: r.code_base_rubric as VatTag | null,
    customer: r.contact_id || r.vat_id || r.name ? { contactId: r.contact_id, name: r.name, vatId: r.vat_id, countryCode: r.country_code } : null,
  }));
}

/**
 * Btw-overzicht per period by VAT date, exact per grid, with the intra-Community listing and
 * optionally the drill-down of one grid (paged).
 */
export async function getBelgianVatReport(ctx: Ctx, input: z.input<typeof belgianVatReportInput>): Promise<BelgianVatReportView> {
  const q = parseInput(belgianVatReportInput, input);
  const p = period(q);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const books = await loadBooks(tx, ctx.administrationId);
    const report = belgianVatReport(withAccountCodes(await loadLines(tx, ctx.administrationId, { vatPeriod: p, withRubric: true }), books), p);
    const intra = intraListing(await loadListingLines(tx, ctx.administrationId, p), p);
    const notices: { code: string; message: string }[] = [];
    if (includesYearEnd(p)) {
      notices.push({ code: 'year_end_corrections', message: 'Privégebruik en de jaarlijkse btw-herzieningen berekent de app niet. Controleer ze bij de laatste aangifte van het jaar; een herziening boek je met een btw-regularisatie in rooster 61 of 62.' });
    }
    if (intra.missingVatIdCents !== 0) {
      notices.push({ code: 'intra_missing_vat_id', message: 'Bij een deel van de roosters 44 en 46 is geen geldig buitenlands btw-nummer van de klant bekend. Vul het aan voor de intracommunautaire opgave.' });
    }
    const negative = negativeGrids(report);
    if (negative.length > 0) {
      notices.push({ code: 'negative_grid', message: `Rooster ${negative.join(', ')} is negatief. Op de aangifte kan dat niet: kijk de boekingen na.` });
    }
    let dd: BelgianVatReportView['drillDown'] = null;
    if (q.drillDown) {
      const lines = gridDrillDown(report, q.drillDown.grid);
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
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', 'De intracommunautaire opgave');
    return intraListing(await loadListingLines(tx, ctx.administrationId, p), p);
  });
}

export const clientListingInput = z.object({ year: z.number().int().min(FIRST_ENTRY_YEAR).max(2999) }).strict();

/** The annual listing of Belgian VAT-registered customers (BE11). */
export async function getClientListing(ctx: Ctx, input: z.input<typeof clientListingInput>): Promise<ClientListing> {
  const { year } = parseInput(clientListingInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', 'De klantenlisting');
    return clientListing(await loadListingLines(tx, ctx.administrationId, yearPeriod(year)), year);
  });
}
