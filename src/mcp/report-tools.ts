import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type LegalFormProfile } from '@/core/legal-form-profiles';
import { LEDGER_VIEWS } from '@/core/reports';
import { RUBRICS } from '@/core/vat';
import { type Ctx, ServiceError } from '@/services/context';
import { auditLogItemSchema, listAuditLog } from '@/services/audit-log';
import { budgetSchema, getBudget, saveBudget, startBudgetFromLastYear } from '@/services/budget';
import { DEFAULT_WEEKS, cashForecastSchema, getCashForecast, saveExpectedPayment } from '@/services/cash-forecast';
import { EXPORT_KINDS, exportResultSchema, requestExport } from '@/services/export';
import {
  SOURCE_TYPES,
  balanceSheetSchema,
  dashboardViewSchema,
  getBalanceSheet,
  getDashboardView,
  getLedgerAccountStatement,
  getPeriodStatus,
  getProfitAndLoss,
  getTrialBalance,
  getVatReport,
  journalEntryViewSchema,
  ledgerStatementSchema,
  listOpenItems,
  openItemsSchema,
  openItemsWithAdvancesSchema,
  periodStatusSchema,
  periodStatusWithDocumentsSchema,
  profitAndLossSchema,
  searchJournalEntries,
  trialBalanceSchema,
  vatReportSchema,
} from '@/services/reports';
import { page, readOnly, run } from './server';

/**
 * Phase 6 read tools (PLAN.md 8): reports, journal, dashboard, period status and export. Amounts are
 * integer euro cents. The VAT report gives exact amounts; rounding to whole euros (B9) and closing a
 * quarter are not available through MCP.
 */

const date = z.iso.date();
const periodArgs = {
  from: date.optional().describe('Eerste dag (JJJJ-MM-DD), samen met to. Of gebruik year en quarter.'),
  to: date.optional().describe('Laatste dag (JJJJ-MM-DD), inclusief.'),
  year: z.number().int().min(1900).max(9999).optional().describe('Boekjaar; zonder quarter het hele jaar.'),
  quarter: z.number().int().min(1).max(4).optional().describe('Kwartaal 1-4, samen met year.'),
  month: z.number().int().min(1).max(12).optional().describe('Maand 1-12, samen met year; niet samen met quarter.'),
};
const compare_with_last_year = z.boolean().optional().describe('true: geeft in comparison ook dezelfde periode of dag een jaar eerder, met het verschil per rekening.');
const view = z
  .enum(LEDGER_VIEWS)
  .default('before_closing')
  .describe('before_closing (standaard): zonder de boeking van een jaarafsluiting in de periode, en omzet en kosten beginnen op 1 januari op 0. as_booked: elke boeking telt, zoals in de auditfile.');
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

/** The same fields in the words of a stichting or vereniging. */
const { resultBeforeTaxCents: _before, corporateIncomeTaxCents: _tax, ...incomeAndCosts } = profitAndLossSchema.shape;
const incomeAndCostsSchema = z.object({
  ...incomeAndCosts,
  revenue: incomeAndCosts.revenue.describe('Baten per rekening, positief.'),
  expenses: incomeAndCosts.expenses.describe('Lasten per rekening, positief.'),
  resultCents: incomeAndCosts.resultCents.describe('Baten min lasten; positief is een overschot.'),
});

export function registerReportTools(server: McpServer, ctx: Ctx, { words, advancesAccount }: LegalFormProfile): void {
  server.registerTool(
    'get_vat_report',
    {
      title: 'Btw-overzicht',
      description:
        'Voor een Belgische administratie: get_belgian_vat_report. Btw-overzicht per periode op btw-datum: exacte bedragen per rubriek (1a t/m 5b), 5a, 5b en het totaal (positief is te betalen), plus de lijst per klant voor de ICP-opgave (rubriek 3b), met geïmporteerde regels erbij; een melding in notices zegt dat. Over een afgesloten kwartaal is dit de aangifte; geïmporteerde btw telt in de totalen mee maar zit in geen aangifte in Daelder en staat daarom ook apart (parts en imported). Een correctie op een afgesloten kwartaal telt in het kwartaal van de aangifte waarin ze is meegenomen (parts en includedCorrections); staat ze nog open of in een suppletie, dan telt ze niet mee en staat ze apart (openCorrections, supplements). Correcties op rubriek 3b staan in icp.corrections, voor rubriek 2a van de opgaaf ICP. Met drill_down_rubric de onderliggende journaalregels van een rubriek; hun reportedCents tellen op tot het rubriekbedrag. Niet in een administratie zonder btw-aangifte.',
      inputSchema: z
        .object({
          ...periodArgs,
          drill_down_rubric: z.enum(RUBRICS).optional().describe('Toon de journaalregels van deze rubriek.'),
          drill_down_component: z.enum(['base', 'vat']).optional().describe('Alleen omzet/grondslag (base) of alleen btw (vat).'),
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
          drillDown: a.drill_down_rubric ? { rubric: a.drill_down_rubric, component: a.drill_down_component, limit: a.limit, cursor: a.cursor } : undefined,
        }),
      ),
  );

  server.registerTool(
    'get_profit_and_loss',
    {
      title: words.result.statement,
      description: words.result.mcp,
      inputSchema: z.object({ ...periodArgs, compare_with_last_year }).strict(),
      outputSchema: advancesAccount ? incomeAndCostsSchema : profitAndLossSchema,
      annotations: readOnly,
    },
    ({ compare_with_last_year: compare, ...a }) => run(() => getProfitAndLoss(ctx, { ...a, compare })),
  );

  server.registerTool(
    'get_balance_sheet',
    {
      title: 'Balans',
      description:
        `Balans per datum (inclusief): activa (debet positief), schulden en ${words.equityInline} (credit positief) en het resultaat dat nog niet is afgesloten ("Resultaat lopend boekjaar"). balances geeft het saldo per rekeningcode, debet positief.`,
      inputSchema: z.object({ date: date.describe('Peildatum (JJJJ-MM-DD).'), compare_with_last_year }).strict(),
      outputSchema: balanceSheetSchema.extend({ equity: balanceSheetSchema.shape.equity.describe(words.mcp.equityAccounts) }),
      annotations: readOnly,
    },
    ({ date: on, compare_with_last_year: compare }) => run(() => getBalanceSheet(ctx, { date: on, compare })),
  );

  // ===== Budget (PLAN.md 8, row 0; BE97) =====

  const budgetYear = z.number().int().min(2000).max(2999).describe('Kalenderjaar.');
  const budgetCents = z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000);
  const budgetKey = z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.');

  server.registerTool(
    'get_budget',
    {
      title: 'Budget',
      description: 'Het budget van een jaar per rekening van omzet en kosten, naast wat er geboekt is en naast het jaar ervoor. Vergelijkt van januari tot en met through_month; standaard is dat in het lopende jaar de laatste volledige maand, anders het hele jaar. Een budget is een plan: het is geen boeking en telt in geen enkel ander rapport mee.',
      inputSchema: z.object({ year: budgetYear, through_month: z.number().int().min(1).max(12).optional().describe('Tot en met deze maand vergelijken.') }).strict(),
      outputSchema: budgetSchema,
      annotations: readOnly,
    },
    (a) => run(() => getBudget(ctx, { year: a.year, throughMonth: a.through_month })),
  );

  server.registerTool(
    'save_budget',
    {
      title: 'Budget invullen',
      description: 'Zet het budget van een of meer rekeningen van omzet of kosten voor een jaar; dat vervangt wat er voor die rekeningen stond, de andere blijven staan. Geef per rekening twaalf bedragen in month_cents, of een bedrag in year_cents dat de app over de maanden verdeelt. Omzet en kosten zijn allebei positief. Er wordt niets geboekt.',
      inputSchema: z
        .object({
          year: budgetYear,
          lines: z
            .array(
              z
                .object({
                  ledger_account_id: z.uuid(),
                  month_cents: z.array(budgetCents).length(12).optional().describe('Eurocent per maand, januari eerst.'),
                  year_cents: budgetCents.optional().describe('Eurocent voor het hele jaar, in plaats van month_cents.'),
                  spread: z.enum(['even', 'last_year']).optional().describe('Bij year_cents: gelijk over de maanden (standaard), of zoals de boekingen van het jaar ervoor.'),
                })
                .strict(),
            )
            .min(1)
            .max(200),
          idempotency_key: budgetKey,
        })
        .strict(),
      outputSchema: budgetSchema,
      annotations: exportAnnotations,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        const lines = a.lines.map((l) => {
          if ((l.month_cents === undefined) === (l.year_cents === undefined)) throw new ServiceError('validation', 'Geef per rekening month_cents of year_cents, een van beide.');
          if (l.month_cents) return { ledgerAccountId: l.ledger_account_id, monthCents: l.month_cents };
          return { ledgerAccountId: l.ledger_account_id, yearCents: l.year_cents!, spread: l.spread };
        });
        return saveBudget(ctx, { year: a.year, lines, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'start_budget_from_last_year',
    {
      title: 'Budget beginnen met vorig jaar',
      description: 'Vult het budget van een jaar met de omzet en kosten van het jaar ervoor, per maand, met een percentage meer of minder. Rekeningen die al een budget hebben, blijven staan. Er wordt niets geboekt.',
      inputSchema: z.object({ year: budgetYear, change_percentage: z.number().min(-100).max(1000).multipleOf(0.01).optional().describe('Bijvoorbeeld 5 of -10; standaard 0.'), idempotency_key: budgetKey }).strict(),
      outputSchema: budgetSchema,
      annotations: exportAnnotations,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return startBudgetFromLastYear(ctx, { year: a.year, changeBps: Math.round((a.change_percentage ?? 0) * 100), idempotencyKey: a.idempotency_key });
      }),
  );

  // ===== Cash forecast (PLAN.md 8, row 0; BE98) =====

  server.registerTool(
    'get_cash_forecast',
    {
      title: 'Kasprognose',
      description: 'Het verwachte saldo van de bankrekeningen per week, vanaf het saldo in de boeken: open facturen op hun vervaldatum, terugkerende facturen, te betalen btw, aflossingen van leningen (alleen België) en bedragen die de gebruiker toevoegde. items toont waaruit het is opgebouwd en unknown wat de prognose niet weet: noem dat laatste altijd bij je antwoord. Er wordt niets geboekt.',
      inputSchema: z.object({ weeks: z.number().int().min(1).max(52).optional().describe(`Aantal weken vanaf vandaag; standaard ${DEFAULT_WEEKS}.`) }).strict(),
      outputSchema: cashForecastSchema,
      annotations: readOnly,
    },
    (a) => run(() => getCashForecast(ctx, { weeks: a.weeks })),
  );

  server.registerTool(
    'save_expected_payment',
    {
      title: 'Verwacht bedrag bewaren',
      description: 'Voegt een bedrag toe dat de gebruiker op de bank verwacht en waar geen factuur van is, zoals lonen of huur, of vervangt het bedrag met dit id. Alleen voor de kasprognose: er wordt niets geboekt. Verwijderen kan alleen in de app; een bedrag dat terugkeert, stopt met end_on.',
      inputSchema: z
        .object({
          id: z.uuid().optional().describe('Zonder id komt er een nieuw bedrag bij.'),
          description: z.string().min(1).max(200),
          amount_cents: budgetCents.describe('Eurocent; positief komt binnen, negatief gaat eruit.'),
          first_on: date.describe('De eerste of enige dag.'),
          interval_months: z.number().int().min(1).max(60).nullable().optional().describe('Om de hoeveel maanden het terugkeert; weglaten voor een keer.'),
          end_on: date.nullable().optional().describe('De laatste dag waarop het nog kan terugkeren.'),
          idempotency_key: budgetKey,
        })
        .strict(),
      outputSchema: cashForecastSchema.shape.expected.element,
      annotations: exportAnnotations,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return saveExpectedPayment(ctx, { id: a.id, description: a.description, amountCents: a.amount_cents, firstOn: a.first_on, intervalMonths: a.interval_months, endOn: a.end_on, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'list_open_items',
    {
      title: 'Openstaande posten',
      description:
        'Openstaande posten per verkoopfactuur (debiteuren, nog te ontvangen) en per inkoopstuk (crediteuren, nog te betalen) op een peildatum, met dagen over de vervaldatum. De totalen omvatten ook saldo zonder stuk (unallocatedCents).' +
        (advancesAccount ? ' advances is per persoon wat bestuursleden en vrijwilligers voorschoten en nog terugkrijgen.' : ''),
      inputSchema: z
        .object({
          date: date.optional().describe('Peildatum; standaard alles tot nu.'),
          kind: z.enum(['receivable', 'payable', 'all']).default('all'),
          limit: limit(100, 50),
          cursor,
        })
        .strict(),
      outputSchema: advancesAccount ? openItemsWithAdvancesSchema : openItemsSchema,
      annotations: readOnly,
    },
    (a) => run(() => listOpenItems(ctx, a)),
  );

  server.registerTool(
    'get_ledger_account_statement',
    {
      title: 'Grootboekkaart',
      description: 'Grootboekkaart van een rekening over een periode: beginsaldo, de regels in boekvolgorde met lopend saldo (debet positief), totalen en eindsaldo. Standaard voor afsluiting, zoals get_profit_and_loss, en gelijk aan de regel in get_trial_balance; closingEntries en earlierYearsResult zeggen wat niet is meegeteld. Met view as_booked telt alles mee.',
      inputSchema: z
        .object({ ledger_account_id: z.uuid().describe('Rekening uit list_ledger_accounts.'), ...periodArgs, view, limit: limit(), cursor })
        .strict(),
      outputSchema: ledgerStatementSchema,
      annotations: readOnly,
    },
    (a) => run(() => getLedgerAccountStatement(ctx, { ledgerAccountId: a.ledger_account_id, from: a.from, to: a.to, year: a.year, quarter: a.quarter, month: a.month, view: a.view, limit: a.limit, cursor: a.cursor })),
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
    'list_audit_log',
    {
      title: 'Wie deed wat',
      description: 'Alle wijzigingen in de administratie, nieuwste eerst: wanneer, door wie, via welk kanaal en wat. Bij stamgegevens (contacten, producten, rekeningen, bedrijfsgegevens) staan de oude en de nieuwe waarde. Met from en to beperk je de periode.',
      inputSchema: z.object({ from: date.optional(), to: date.optional().describe('Tot en met deze dag.'), limit: limit(100, 50), cursor: z.uuid().optional().describe('nextCursor van de vorige pagina.') }).strict(),
      outputSchema: page(auditLogItemSchema),
      annotations: readOnly,
    },
    (a) => run(() => listAuditLog(ctx, { from: a.from, to: a.to, limit: a.limit, cursor: a.cursor })),
  );

  server.registerTool(
    'get_dashboard',
    {
      title: 'Dashboard',
      description: 'Btw van dit en het vorige kwartaal (positief is te betalen), met state of het kwartaal open, afgesloten of geïmporteerd is en outsideReturn als het eerste deel niet in het bedrag zit, per afgesloten kwartaal of er correcties open staan die op een keuze of een suppletie wachten (vatCorrections; geef message door), onverwerkte banktransacties, conceptbonnen, geboekte bonnen die nog openstaan en openstaande verkoopfacturen.',
      inputSchema: z.object({ date: date.optional().describe('Peildatum; standaard vandaag.') }).strict(),
      outputSchema: advancesAccount ? dashboardViewSchema.extend({ notices: dashboardViewSchema.shape.notices.describe('Signaal over de jaarstukken. Geen advies.') }) : dashboardViewSchema,
      annotations: readOnly,
    },
    (a) => run(() => getDashboardView(ctx, a)),
  );

  server.registerTool(
    'get_period_status',
    {
      title: 'Periodestatus',
      description: 'Per kwartaal van een jaar: of het open, afgesloten of geïmporteerd is (state), btw-slot, volledig slot, de vastgelegde btw-aangifte en de uiterste aangiftedatum; bij een Belgische administratie per aangifteperiode (kwartaal of maand) in vatPeriods; of het boekjaar is afgesloten en welke kwartalen daarvoor nog dicht moeten (quartersToClose); per bankrekening of het saldo in het grootboek op de laatste dag gelijk is aan dat van de bank; wat er op die dag nog op Kruisposten en Vraagposten staat (clearingBalances), met wat je dan nakijkt; per kwartaal de conceptfacturen met een latere factuurdatum waarvan de btw er nog in hoort; per afgesloten kwartaal of er correcties op open staan (openCorrections) en hoeveel suppleties erover zijn; welke afsluitingen en suppleties zijn heropend; en bij een jaar met geïmporteerde boekingen wat de gebruiker moet weten voor het afsluiten (warnings; geef ze door). Afsluiten kan alleen in de app, heropenen alleen met een script.',
      inputSchema: z.object({ year: z.number().int().min(1900).max(9999) }).strict(),
      outputSchema: advancesAccount ? periodStatusWithDocumentsSchema : periodStatusSchema,
      annotations: readOnly,
    },
    (a) => run(() => getPeriodStatus(ctx, a)),
  );

  server.registerTool(
    'get_trial_balance',
    {
      title: 'Kolommenbalans',
      description: 'Per grootboekrekening het beginsaldo, debet, credit en eindsaldo over een periode (op boekdatum). Debet positief; de som van de eindsaldi, met earlierYearsResult erbij, is 0. Standaard voor afsluiting: een afgesloten jaar houdt zijn omzet en kosten per rekening, en het resultaat van eerdere jaren die nog open zijn staat apart in earlierYearsResult. closingEntries zegt welke afsluitboekingen niet zijn meegeteld. Met view as_booked telt alles mee.',
      inputSchema: z.object({ ...periodArgs, view }).strict(),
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
        `Maakt een export en geeft een download-URL die vijf minuten geldig is. tables_csv: elke tabel van de administratie als CSV in een zip (tabellen.csv legt het formaat uit). documents_zip: alle documenten (bonnen, facturen, bankbestanden) in een zip; van definitieve verkoopfacturen zonder pdf wordt die eerst gemaakt, hooguit een halve minuut lang. Geef elke tekst in notices door aan de gebruiker: die zegt bijvoorbeeld welke pdf's niet in de zip zitten. year_overview_pdf: jaaroverzicht (${words.result.inline}, balans, btw per kwartaal, suppleties en correcties die nog niet zijn aangegeven) voor year. Voor een Nederlandse administratie is er ook een bestand met de hele boekhouding van een boekjaar voor een accountant, de Belastingdienst of een ander pakket: zie kind. Alleen voor een Belgische administratie: intervat_vat_return en intervat_intra_listing, een XML-bestand voor Intervat over een afgesloten periode (year met quarter of month), en intervat_client_listing, de klantenlisting van year; annual_accounts_zip, annual_accounts_xbrl en annual_accounts_pdf, de jaarrekening van year voor de Nationale Bank met de contactpersoon en het programma erbij, alleen de jaarrekening zelf, en een leesbare versie (alleen een vennootschap; get_annual_accounts zegt wat nog ontbreekt); year_workbook_xlsx, de boekhouding van year als Excel-werkboek voor de boekhouder (kolommenbalans, grootboek, journaal, klanten en leveranciers). De gebruiker dient bestanden voor Intervat en de Nationale Bank zelf in. Wijzigt geen boekhoudgegevens, maar bewaart de export als document; daarom de scope write.`,
      inputSchema: z
        .object({
          kind: z
            .enum(EXPORT_KINDS)
            .describe('auditfile_xaf is de auditfile (XAF 4.0, alleen voor een Nederlandse administratie) van boekjaar year: beginbalans, alle boekingen, relaties, btw-codes en rekeningen. Een jaar dat nog niet is afgesloten mag ook; notices zegt dan dat het nog kan veranderen.'),
          year: z.number().int().min(1900).max(9999).optional().describe('Verplicht bij year_overview_pdf, auditfile_xaf, year_workbook_xlsx, de bestanden voor Intervat en de jaarrekening.'),
          quarter: periodArgs.quarter,
          month: periodArgs.month,
          ask_refund: z.boolean().optional().describe('Alleen intervat_vat_return: vraag de teruggaaf van het tegoed.'),
          no_client_listing: z.boolean().optional().describe('Alleen intervat_vat_return over de laatste periode van het jaar: er zijn geen klanten voor de klantenlisting.'),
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
