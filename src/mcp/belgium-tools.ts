import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { GRIDS } from '@/core/belgium/grids';
import { getVatPeriod, vatPeriodSchema } from '@/services/belgium/closing';
import { belgianVatReportSchema, clientListingSchema, getBelgianVatReport, getClientListing, getIntraListing, intraListingSchema } from '@/services/belgium/reports';
import { type Ctx } from '@/services/context';
import { readOnly, run } from './server';

/**
 * Phase 8 read tools (PLAN.md 8), for an administration with Belgian bookkeeping rules. They stand next
 * to `get_vat_report` and `get_vat_quarter`, which give the Dutch return. Closing a period is not
 * available through MCP; the files for Intervat come from `request_export`.
 */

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
}
