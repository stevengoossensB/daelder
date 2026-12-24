import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { GRIDS } from '@/core/vat-report';
import { type Ctx, ServiceError } from '@/services/context';
import { EXPORT_KINDS, exportResultSchema, requestExport } from '@/services/export';
import {
  SOURCE_TYPES,
  balanceSheetSchema,
  clientListingSchema,
  dashboardSchema,
  getBalanceSheet,
  getClientListing,
  getDashboard,
  getIntraListing,
  getLedgerAccountStatement,
  getPeriodStatus,
  getProfitAndLoss,
  getTrialBalance,
  getVatReport,
  intraListingSchema,
  journalEntryViewSchema,
  ledgerStatementSchema,
  listOpenItems,
  openItemsSchema,
  periodStatusSchema,
  profitAndLossSchema,
  searchJournalEntries,
  trialBalanceSchema,
  vatReportSchema,
} from '@/services/reports';
import { page, readOnly, run } from './server';

/**
 * Phase 6 read tools (PLAN.md 8): reports, journal, dashboard, period status and export. Amounts are
 * integer euro cents. Closing a VAT period or a year is not available through MCP.
 */

const date = z.iso.date();
const periodArgs = {
  from: date.optional().describe('Eerste dag (JJJJ-MM-DD), samen met to. Of gebruik year met quarter of month.'),
  to: date.optional().describe('Laatste dag (JJJJ-MM-DD), inclusief.'),
  year: z.number().int().min(1900).max(9999).optional().describe('Boekjaar; zonder quarter of month het hele jaar.'),
  quarter: z.number().int().min(1).max(4).optional().describe('Kwartaal 1-4, samen met year.'),
  month: z.number().int().min(1).max(12).optional().describe('Maand 1-12, samen met year; niet samen met quarter.'),
};
const limit = (max = 100, def = 100) => z.number().int().min(1).max(max).default(def).describe(`Maximaal aantal resultaten (1-${max}).`);
const cursor = z.string().max(100).optional().describe('nextCursor van de vorige pagina.');

/**
 * Stores the export as a document and writes an audit row: a write tool (review finding 12), with an
 * idempotency key so a retry does not store a second export.
 */
const exportAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function requireWrite(ctx: Ctx) {
  if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
}

export function registerReportTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    'get_vat_report',
    {
      title: 'Btw-overzicht',
      description:
        'Btw-overzicht per periode op btw-datum: bedragen per rooster van de Belgische btw-aangifte, de verschuldigde btw (XX), de aftrekbare btw (YY) en het saldo (positief is te betalen, rooster 71; negatief is terug te krijgen, rooster 72), plus de intracommunautaire handelingen per klant. Met drill_down_grid de onderliggende journaalregels van een rooster; hun reportedCents tellen op tot het bedrag in dat rooster.',
      inputSchema: z
        .object({
          ...periodArgs,
          drill_down_grid: z.enum(GRIDS).optional().describe('Toon de journaalregels van dit rooster.'),
          limit: limit(),
          cursor,
        })
        .strict(),
      outputSchema: vatReportSchema,
      annotations: readOnly,
    },
    (a) =>
      run(() =>
        getVatReport(ctx, {
          from: a.from,
          to: a.to,
          year: a.year,
          quarter: a.quarter,
          month: a.month,
          drillDown: a.drill_down_grid ? { grid: a.drill_down_grid, limit: a.limit, cursor: a.cursor } : undefined,
        }),
      ),
  );

  server.registerTool(
    'get_intra_listing',
    {
      title: 'Intracommunautaire opgave',
      description: 'Leveringen van goederen (L) en diensten (S) aan btw-plichtige klanten in andere lidstaten over een periode, per btw-nummer. Creditnota\'s zijn afgetrokken. Hoort bij de roosters 44, 46 en 48.',
      inputSchema: z.object(periodArgs).strict(),
      outputSchema: intraListingSchema,
      annotations: readOnly,
    },
    (a) => run(() => getIntraListing(ctx, a)),
  );

  server.registerTool(
    'get_client_listing',
    {
      title: 'Klantenlisting',
      description: 'Jaarlijkse listing van Belgische btw-plichtige klanten met meer dan 250 euro omzet exclusief btw in het kalenderjaar: omzet en btw per klant.',
      inputSchema: z.object({ year: z.number().int().min(2000).max(2999) }).strict(),
      outputSchema: clientListingSchema,
      annotations: readOnly,
    },
    (a) => run(() => getClientListing(ctx, a)),
  );

  server.registerTool(
    'get_profit_and_loss',
    {
      title: 'Winst-en-verliesrekening',
      description: 'Omzet en kosten per grootboekrekening over een periode (op boekdatum), met totalen en resultaat. Omzet en kosten zijn positief.',
      inputSchema: z.object(periodArgs).strict(),
      outputSchema: profitAndLossSchema,
      annotations: readOnly,
    },
    (a) => run(() => getProfitAndLoss(ctx, a)),
  );

  server.registerTool(
    'get_balance_sheet',
    {
      title: 'Balans',
      description:
        'Balans per datum (inclusief): activa (debet positief), schulden en eigen vermogen (credit positief) en het resultaat dat nog niet is afgesloten ("Resultaat lopend boekjaar"). balances geeft het saldo per rekeningcode, debet positief.',
      inputSchema: z.object({ date: date.describe('Peildatum (JJJJ-MM-DD).') }).strict(),
      outputSchema: balanceSheetSchema,
      annotations: readOnly,
    },
    (a) => run(() => getBalanceSheet(ctx, a)),
  );

  server.registerTool(
    'list_open_items',
    {
      title: 'Openstaande posten',
      description:
        'Openstaande posten per verkoopfactuur (debiteuren, nog te ontvangen) en per inkoopstuk (crediteuren, nog te betalen) op een peildatum, met dagen over de vervaldatum. De totalen omvatten ook saldo zonder stuk (unallocatedCents).',
      inputSchema: z
        .object({
          date: date.optional().describe('Peildatum; standaard alles tot nu.'),
          kind: z.enum(['receivable', 'payable', 'all']).default('all'),
          limit: limit(100, 50),
          cursor,
        })
        .strict(),
      outputSchema: openItemsSchema,
      annotations: readOnly,
    },
    (a) => run(() => listOpenItems(ctx, a)),
  );

  server.registerTool(
    'get_ledger_account_statement',
    {
      title: 'Grootboekkaart',
      description: 'Grootboekkaart van een rekening over een periode: beginsaldo, de regels in boekvolgorde met lopend saldo (debet positief), totalen en eindsaldo.',
      inputSchema: z
        .object({ ledger_account_id: z.uuid().describe('Rekening uit list_ledger_accounts.'), ...periodArgs, limit: limit(), cursor })
        .strict(),
      outputSchema: ledgerStatementSchema,
      annotations: readOnly,
    },
    (a) => run(() => getLedgerAccountStatement(ctx, { ledgerAccountId: a.ledger_account_id, from: a.from, to: a.to, year: a.year, quarter: a.quarter, month: a.month, limit: a.limit, cursor: a.cursor })),
  );

  server.registerTool(
    'list_journal_entries',
    {
      title: 'Journaalposten',
      description: 'Journaalposten, nieuwste eerst, met hun regels (debet positief). Filters: periode op boekdatum, bron, grootboekrekening en tekst in de omschrijving.',
      inputSchema: z
        .object({
          from: date.optional(),
          to: date.optional(),
          source_type: z.enum(SOURCE_TYPES).optional(),
          ledger_account_id: z.uuid().optional().describe('Alleen posten met een regel op deze rekening.'),
          search: z.string().min(1).max(100).optional().describe('Zoekt in de omschrijving van post en regels.'),
          limit: limit(100, 50),
          cursor,
        })
        .strict(),
      outputSchema: page(journalEntryViewSchema),
      annotations: readOnly,
    },
    (a) => run(() => searchJournalEntries(ctx, { from: a.from, to: a.to, sourceType: a.source_type, ledgerAccountId: a.ledger_account_id, search: a.search, limit: a.limit, cursor: a.cursor })),
  );

  server.registerTool(
    'get_dashboard',
    {
      title: 'Dashboard',
      description: 'Btw van de lopende en de vorige aangifteperiode (positief is te betalen), onverwerkte banktransacties, conceptbonnen, geboekte bonnen die nog openstaan en openstaande verkoopfacturen.',
      inputSchema: z.object({ date: date.optional().describe('Peildatum; standaard vandaag.') }).strict(),
      outputSchema: dashboardSchema,
      annotations: readOnly,
    },
    (a) => run(() => getDashboard(ctx, a)),
  );

  server.registerTool(
    'get_period_status',
    {
      title: 'Periodestatus',
      description: 'Per aangifteperiode (kwartaal of maand) van een jaar: btw-slot, volledig slot, de vastgelegde btw-aangifte en de uiterste aangiftedatum; of het boekjaar is afgesloten; en welke afsluitingen zijn heropend. Afsluiten kan alleen in de app, heropenen alleen met een script.',
      inputSchema: z.object({ year: z.number().int().min(1900).max(9999) }).strict(),
      outputSchema: periodStatusSchema,
      annotations: readOnly,
    },
    (a) => run(() => getPeriodStatus(ctx, a)),
  );

  server.registerTool(
    'get_trial_balance',
    {
      title: 'Kolommenbalans',
      description: 'Per grootboekrekening het beginsaldo, debet, credit en eindsaldo over een periode (op boekdatum). Debet positief; de som van de eindsaldi is 0.',
      inputSchema: z.object(periodArgs).strict(),
      outputSchema: trialBalanceSchema,
      annotations: readOnly,
    },
    (a) => run(() => getTrialBalance(ctx, a)),
  );

  server.registerTool(
    'request_export',
    {
      title: 'Export aanvragen',
      description:
        'Maakt een export en geeft een download-URL die vijf minuten geldig is. tables_csv: elke tabel van de administratie als CSV in een zip (tabellen.csv legt het formaat uit). documents_zip: alle documenten (bonnen, facturen, bankbestanden) in een zip. year_overview_pdf: jaaroverzicht (winst-en-verlies, balans, btw per aangifteperiode) voor year. intervat_vat_return en intervat_intra_listing: XML-bestand voor Intervat over een afgesloten periode (year met quarter of month). intervat_client_listing: XML-bestand met de klantenlisting van year. De gebruiker dient de bestanden zelf in. Wijzigt geen boekhoudgegevens, maar bewaart de export als document; daarom de scope write.',
      inputSchema: z
        .object({
          kind: z.enum(EXPORT_KINDS),
          year: z.number().int().min(1900).max(9999).optional().describe('Verplicht bij year_overview_pdf en de bestanden voor Intervat.'),
          quarter: periodArgs.quarter,
          month: periodArgs.month,
          ask_refund: z.boolean().optional().describe('Alleen intervat_vat_return: vraag de teruggaaf van het tegoed.'),
          no_client_listing: z.boolean().optional().describe('Alleen de laatste aangifte van het jaar: er zijn geen klanten voor de klantenlisting.'),
          idempotency_key: z.string().min(1).max(200).describe('Unieke sleutel per bedoelde export; dezelfde sleutel geeft dezelfde export.'),
        })
        .strict(),
      outputSchema: exportResultSchema,
      annotations: exportAnnotations,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return requestExport(ctx, { kind: a.kind, year: a.year, quarter: a.quarter, month: a.month, askRefund: a.ask_refund, noClientListing: a.no_client_listing, idempotencyKey: a.idempotency_key });
      }),
  );
}
