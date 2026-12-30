import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type LegalFormProfile } from '@/core/legal-form-profiles';
import { administrationSchema, getAdministration } from '@/services/administration';
import { type Ctx, ServiceError } from '@/services/context';
import { ledgerAccountSchema, listLedgerAccounts } from '@/services/ledger-accounts';
import { listVatCodes, vatCodeSchema } from '@/services/vat-codes';
import { registerBelgiumTools } from './belgium-tools';
import { registerSalesImportTools } from './sales-import-tools';
import { registerYearEndTools } from './year-end-tools';
import { registerBankTools } from './bank-tools';
import { registerPartnerTools } from './partner-tools';
import { registerPurchaseTools } from './purchase-tools';
import { registerManualEntryTools } from './manual-entry-tools';
import { registerResultAppropriationTools } from './result-appropriation-tools';
import { registerReportTools } from './report-tools';
import { registerSalesTools } from './sales-tools';

/**
 * One MCP server per request. Tools are a schema plus a service call; the administration comes
 * from the token (ctx), never from tool input.
 */

export const pageInput = z
  .object({
    limit: z.number().int().min(1).max(100).default(100).describe('Maximaal aantal resultaten (1-100).'),
    cursor: z.string().max(200).optional().describe('nextCursor van de vorige pagina.'),
    include_archived: z.boolean().default(false).describe('Ook gearchiveerde items tonen.'),
  })
  .strict();

export const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export async function run<T extends object>(fn: () => Promise<T>) {
  try {
    const result = await fn();
    return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result as Record<string, unknown> };
  } catch (e) {
    if (e instanceof ServiceError) {
      return { isError: true, content: [{ type: 'text' as const, text: `${e.code}: ${e.message}` }] };
    }
    throw e;
  }
}

/**
 * `words` are those of the legal form of the administration: the descriptions of the tools use them. With partners
 * (a vof or maatschap) a private booking also asks for `partner_id`; elsewhere the tools do not know the field.
 * Only a Belgian administration can book a repayment from the loan register (BE94).
 */
export function createMcpServer(ctx: Ctx, profile: LegalFormProfile, belgian: boolean): McpServer {
  const server = new McpServer({ name: 'daelder', version: '0.6.2' });

  server.registerTool(
    'get_administration',
    {
      title: 'Administratie',
      description: 'Bedrijfsgegevens en instellingen van de administratie waarvoor deze verbinding geldt.',
      inputSchema: z.object({}).strict(),
      outputSchema: administrationSchema,
      annotations: readOnly,
    },
    () => run(() => getAdministration(ctx)),
  );

  server.registerTool(
    'list_ledger_accounts',
    {
      title: 'Grootboekrekeningen',
      description: 'Het grootboekschema, gesorteerd op rekeningcode.',
      inputSchema: pageInput,
      outputSchema: page(ledgerAccountSchema),
      annotations: readOnly,
    },
    (args) => run(() => listLedgerAccounts(ctx, { limit: args.limit, cursor: args.cursor, includeArchived: args.include_archived })),
  );

  server.registerTool(
    'list_vat_codes',
    {
      title: 'Btw-codes',
      description: 'Btw-codes met tarief (basispunten), mechanisme en aangifterubrieken (bij een Belgische administratie: labels voor de roosters). Een administratie zonder btw-aangifte heeft ze niet; de tool geeft dan een melding.',
      inputSchema: pageInput,
      outputSchema: page(vatCodeSchema),
      annotations: readOnly,
    },
    (args) => run(() => listVatCodes(ctx, { limit: args.limit, cursor: args.cursor, includeArchived: args.include_archived })),
  );

  registerSalesTools(server, ctx);
  registerPurchaseTools(server, ctx, profile);
  registerBankTools(server, ctx, profile, belgian);
  registerReportTools(server, ctx, profile);
  registerManualEntryTools(server, ctx, profile);
  registerResultAppropriationTools(server, ctx);
  registerBelgiumTools(server, ctx);
  registerYearEndTools(server, ctx);
  registerSalesImportTools(server, ctx);
  registerPartnerTools(server, ctx);

  return server;
}
