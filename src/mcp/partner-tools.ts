import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type Ctx } from '@/services/context';
import { getPartnerCapital, listPartners, partnerCapitalSchema, partnerSchema } from '@/services/partners';
import { readOnly, run } from './server';

/**
 * Phase 14 read tools (PLAN.md 8): the partners of a vof or maatschap and their capital. Changing partners and
 * dividing the result when closing a year are not available through MCP.
 */
export function registerPartnerTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    'list_partners',
    {
      title: 'Vennoten',
      description: 'De vennoten van een vof of maatschap met hun aandeel in het resultaat. De id is de partner_id bij een privéboeking. Leeg bij een andere rechtsvorm. Wijzigen kan alleen een eigenaar, in de app.',
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ items: z.array(partnerSchema) }),
      annotations: readOnly,
    },
    () => run(() => listPartners(ctx)),
  );

  server.registerTool(
    'get_partner_capital',
    {
      title: 'Kapitaal per vennoot',
      description:
        'Per vennoot van een vof of maatschap over een boekjaar: beginkapitaal, stortingen, opnamen, betaalde inkomstenbelasting, aandeel in het resultaat en eindkapitaal, in eurocent. Zolang het jaar niet is afgesloten is het aandeel 0 en staat het voorstel op percentage in proposedShareCents. Dit is het aandeel in de boekhouding; de fiscale winst kan anders zijn. Leeg bij een andere rechtsvorm.',
      inputSchema: z.object({ year: z.number().int().min(1900).max(9999).describe('Boekjaar.') }).strict(),
      outputSchema: partnerCapitalSchema,
      annotations: readOnly,
    },
    (a) => run(() => getPartnerCapital(ctx, a)),
  );
}
