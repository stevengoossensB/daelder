import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { GRIDS } from '@/core/belgium/grids';
import { CORRECTION_GRIDS } from '@/core/belgium/vat-correction';
import { getVatPeriod, vatPeriodSchema } from '@/services/belgium/closing';
import { eInvoiceSchema, getEInvoice } from '@/services/belgium/e-invoice';
import { fetchPeppolInbox, fetchPeppolResultSchema, listPeppolDocuments, peppolDocumentsSchema } from '@/services/belgium/peppol-receive';
import { belgianVatReportSchema, clientListingSchema, getBelgianVatReport, getClientListing, getIntraListing, intraListingSchema } from '@/services/belgium/reports';
import { getTurnoverCheck, turnoverCheckSchema } from '@/services/belgium/turnover-check';
import { createVatCorrectionDraft } from '@/services/belgium/vat-corrections';
import { type Ctx, ServiceError } from '@/services/context';
import { manualEntrySchema } from '@/services/manual-entries';
import { readOnly, run } from './server';

/**
 * The tools for an administration with Belgian bookkeeping rules (PLAN.md 8). The read tools stand next
 * to `get_vat_report` and `get_vat_quarter`, which give the Dutch return. Closing a period is not
 * available through MCP; the files for Intervat come from `request_export`. A VAT correction is prepared
 * as a memoriaal draft; making it final happens in the app.
 */

/** 5 MB of bytes as base64. */
const MAX_INLINE_BASE64 = Math.ceil((5 * 1024 * 1024) / 3) * 4;

const date = z.iso.date();
const periodArgs = {
  from: date.optional().describe('Eerste dag (JJJJ-MM-DD), samen met to. Of gebruik year met quarter of month.'),
  to: date.optional().describe('Laatste dag (JJJJ-MM-DD), inclusief.'),
  year: z.number().int().min(1900).max(9999).optional().describe('Boekjaar; zonder quarter of month het hele jaar.'),
  quarter: z.number().int().min(1).max(4).optional().describe('Kwartaal 1-4, samen met year.'),
  month: z.number().int().min(1).max(12).optional().describe('Maand 1-12, samen met year; niet samen met quarter.'),
};

export function registerBelgiumTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    'get_belgian_vat_report',
    {
      title: 'Btw-overzicht (België)',
      description:
        'Alleen voor een Belgische administratie. Btw-overzicht per periode op btw-datum: bedragen per rooster van de btw-aangifte, de verschuldigde btw (XX), de aftrekbare btw (YY) en het saldo (positief is te betalen, rooster 71; negatief is terug te krijgen, rooster 72), plus de intracommunautaire handelingen per klant. Met drill_down_grid de onderliggende journaalregels van een rooster; hun reportedCents tellen op tot het bedrag in dat rooster.',
      inputSchema: z
        .object({
          ...periodArgs,
          drill_down_grid: z.enum(GRIDS).optional().describe('Toon de journaalregels van dit rooster.'),
          limit: z.number().int().min(1).max(100).default(100).describe('Maximaal aantal resultaten (1-100).'),
          cursor: z.string().max(100).optional().describe('nextCursor van de vorige pagina.'),
        })
        .strict(),
      outputSchema: belgianVatReportSchema,
      annotations: readOnly,
    },
    (a) =>
      run(() =>
        getBelgianVatReport(ctx, {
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
    'get_belgian_vat_period',
    {
      title: 'Btw-periode (België)',
      description:
        'Alleen voor een Belgische administratie. De btw-aangifte van een kwartaal of maand per rooster, met het te betalen bedrag (negatief is terug te krijgen) en de uiterste datum. Voor een afgesloten periode de vastgelegde aangifte; voor een open periode wat afsluiten zou vastleggen en wat het tegenhoudt. Afsluiten kan alleen in de app.',
      inputSchema: z
        .object({
          year: z.number().int().min(2000).max(2999),
          quarter: z.number().int().min(1).max(4).optional().describe('Kwartaal 1-4. Geef quarter of month, niet allebei.'),
          month: z.number().int().min(1).max(12).optional().describe('Maand 1-12, voor wie maandelijks aangeeft.'),
        })
        .strict(),
      outputSchema: vatPeriodSchema,
      annotations: readOnly,
    },
    (a) => run(() => getVatPeriod(ctx, a)),
  );

  server.registerTool(
    'get_intra_listing',
    {
      title: 'Intracommunautaire opgave (België)',
      description:
        "Alleen voor een Belgische administratie. Leveringen van goederen (L) en diensten (S) aan btw-plichtige klanten in andere lidstaten over een periode, per btw-nummer. Creditnota's zijn afgetrokken. Hoort bij de roosters 44, 46 en 48.",
      inputSchema: z.object(periodArgs).strict(),
      outputSchema: intraListingSchema,
      annotations: readOnly,
    },
    (a) => run(() => getIntraListing(ctx, a)),
  );

  server.registerTool(
    'get_client_listing',
    {
      title: 'Klantenlisting (België)',
      description:
        'Alleen voor een Belgische administratie. Jaarlijkse listing van Belgische btw-plichtige klanten met meer dan 250 euro omzet exclusief btw in het kalenderjaar: omzet en btw per klant.',
      inputSchema: z.object({ year: z.number().int().min(2000).max(2999) }).strict(),
      outputSchema: clientListingSchema,
      annotations: readOnly,
    },
    (a) => run(() => getClientListing(ctx, a)),
  );

  server.registerTool(
    'get_turnover_check',
    {
      title: 'Omzet naast de btw-aangiften (België)',
      description:
        'Alleen voor een Belgische administratie. Vergelijkt de omzet van een jaar in de boeken (rekeningen 70) met die in de btw-aangiften (roosters 00 tot en met 47 min 48 en 49), en geeft per verschil de reden en de boekingen. explained false: laat de gebruiker die boekingen nakijken. Er wordt niets geboekt; het verschil uitleggen kan alleen in de app, bij Jaarcontrole.',
      inputSchema: z.object({ year: z.number().int().min(2000).max(2999) }).strict(),
      outputSchema: turnoverCheckSchema,
      annotations: readOnly,
    },
    (a) => run(() => getTurnoverCheck(ctx, a)),
  );

  server.registerTool(
    'get_sales_e_invoice',
    {
      title: 'E-factuur van een verkoopfactuur (België)',
      description:
        'Alleen voor een Belgische administratie. De e-factuur (UBL 2.1, Peppol BIS Billing 3.0) van een definitieve verkoopfactuur of creditfactuur, als xml en zonder de pdf. In de app download je hem met de pdf erin. Deze tool verstuurt niets; via Peppol versturen kan alleen in de app. Een klant zonder ondernemingsnummer of btw-nummer, een concept en een factuur uit een vorig programma worden geweigerd.',
      inputSchema: z.object({ id: z.uuid().describe('Id van de verkoopfactuur (list_sales_invoices).') }).strict(),
      outputSchema: eInvoiceSchema,
      annotations: readOnly,
    },
    ({ id }) => run(() => getEInvoice(ctx, { id, withPdf: false })),
  );

  server.registerTool(
    'list_peppol_documents',
    {
      title: 'Verstuurd en ontvangen via Peppol (België)',
      description:
        'Alleen voor een Belgische administratie. Wat via Peppol is ontvangen (received, elk met het originele bestand en het inkoopstuk) en verstuurd (sent, met de status), nieuwste eerst. Met sales_invoice_id alleen wat over die verkoopfactuur is verstuurd. Een ontvangen bericht met een problem is bewaard, maar niet ingelezen: de gebruiker kijkt het na. Versturen en de koppeling instellen kan alleen in de app.',
      inputSchema: z
        .object({
          sales_invoice_id: z.uuid().optional().describe('Id van de verkoopfactuur (list_sales_invoices).'),
          limit: z.number().int().min(1).max(100).default(50).describe('Maximaal aantal per lijst (1-100).'),
        })
        .strict(),
      outputSchema: peppolDocumentsSchema,
      annotations: readOnly,
    },
    (a) => run(() => listPeppolDocuments(ctx, { salesInvoiceId: a.sales_invoice_id, limit: a.limit })),
  );

  server.registerTool(
    'fetch_peppol_documents',
    {
      title: 'Nieuwe facturen ophalen via Peppol (België)',
      description:
        'Alleen voor een Belgische administratie waar ontvangen via Peppol aanstaat. Haalt nieuwe facturen op bij de Peppol-aanbieder en zet ze als concept bij de inkoopstukken; er wordt niets geboekt. De app doet dit zelf ook elk uur. Bekijk het resultaat met list_peppol_documents. Nog een keer oproepen geeft nooit dubbele stukken.',
      inputSchema: z.object({ idempotency_key: z.string().min(1).max(200).describe('Eigen sleutel voor deze oproep. Los daarvan wordt elk bericht maar één keer bewaard.') }).strict(),
      outputSchema: fetchPeppolResultSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    () => run(() => fetchPeppolInbox(ctx)),
  );

  server.registerTool(
    'create_vat_correction_draft',
    {
      title: 'Btw-regularisatie (concept)',
      description:
        'Alleen voor een Belgische administratie: zet een concept-memoriaalboeking klaar voor een btw-correctie die uit geen factuur volgt, zoals een vergissing in een eerdere aangifte, een jaarlijkse herziening of een beslissing van de administratie. Rooster 61 is in het voordeel van de Staat, 62 in het voordeel van de onderneming. Niet voor een creditnota: die heeft de roosters 63 en 64 en boek je als inkoop- of verkoopcreditnota. De correctie komt in de aangifte van de periode waarin de datum valt; een afgesloten periode wordt geweigerd. Er wordt niets geboekt: de gebruiker controleert het concept en maakt het definitief in de app.',
      inputSchema: z
        .object({
          grid: z.enum(CORRECTION_GRIDS).describe('61: btw die je alsnog verschuldigd bent. 62: btw die je terugkrijgt.'),
          date,
          amount_cents: z.number().int().min(1).describe('Btw-bedrag in eurocent, altijd positief.'),
          ledger_account_id: z.uuid().describe('Tegenrekening (list_ledger_accounts), meestal de kosten- of opbrengstenrekening waar het verschil hoort. Geen bank-, btw-, klanten- of leveranciersrekening.'),
          reason: z.string().min(3).max(400).describe('Waarom de correctie nodig is; komt in de omschrijving van de boeking.'),
          filename: z.string().min(1).max(255).optional().describe('Bestandsnaam van het bewijsstuk, samen met content_base64.'),
          content_base64: z.string().min(16).max(MAX_INLINE_BASE64).optional().describe('Bewijsstuk (pdf, jpeg, png of webp) als base64, tot 5 MB.'),
          idempotency_key: z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.'),
        })
        .strict(),
      outputSchema: manualEntrySchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (a) =>
      run(() => {
        if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
        if ((a.filename === undefined) !== (a.content_base64 === undefined)) throw new ServiceError('validation', 'Geef filename en content_base64 samen, of geen van beide.');
        if (a.content_base64 !== undefined && !/^[A-Za-z0-9+/]+={0,2}$/.test(a.content_base64)) throw new ServiceError('validation', 'content_base64 is geen geldige base64.');
        return createVatCorrectionDraft(ctx, {
          grid: a.grid,
          date: a.date,
          amountCents: a.amount_cents,
          ledgerAccountId: a.ledger_account_id,
          reason: a.reason,
          ...(a.filename !== undefined && a.content_base64 !== undefined ? { file: { filename: a.filename, bytes: new Uint8Array(Buffer.from(a.content_base64, 'base64')) } } : {}),
          idempotencyKey: a.idempotency_key,
        });
      }),
  );
}
