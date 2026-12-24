import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type Ctx, ServiceError } from '@/services/context';
import { getVatPeriod, vatPeriodSchema } from '@/services/closing';
import { createManualEntryDraft, getManualEntry, listManualEntries, manualEntrySchema, updateManualEntryDraft } from '@/services/manual-entries';
import { readOnly, run } from './server';

/**
 * Phase 6 memoriaal and closing tools (PLAN.md 8): reading memoriaal entries and the VAT quarter (the
 * return closing would file, rounded per B9, and what blocks it), creating and changing a draft.
 * Posting or deleting a memoriaal and closing a period are not available via MCP; the user does that in
 * the app.
 */

const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const idempotencyKey = z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.');
const uuid = z.uuid();

function requireWrite(ctx: Ctx) {
  if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
}

const lineInput = z
  .object({
    ledger_account_id: uuid.describe('Grootboekrekening (list_ledger_accounts). Niet de rekening van een bankrekening.'),
    amount_cents: z.number().int().describe('Bedrag in eurocent: positief is debet, negatief is credit.'),
    description: z.string().max(500).nullable().optional(),
    vat_code_id: uuid.nullable().optional().describe('Btw-code (list_vat_codes). Verplicht op Verschuldigde en Terugvorderbare btw; het rooster volgt uit code en rekening.'),
    sales_invoice_id: uuid.nullable().optional().describe('Verplicht op een Debiteuren-regel: de verkoopfactuur waar het bedrag bij hoort.'),
    purchase_document_id: uuid.nullable().optional().describe('Verplicht op een Crediteuren-regel: het inkoopstuk waar het bedrag bij hoort.'),
  })
  .strict();

const toLines = (ls: z.infer<typeof lineInput>[]) =>
  ls.map((l) => ({
    ledgerAccountId: l.ledger_account_id,
    amountCents: l.amount_cents,
    description: l.description ?? null,
    vatCodeId: l.vat_code_id ?? null,
    salesInvoiceId: l.sales_invoice_id ?? null,
    purchaseDocumentId: l.purchase_document_id ?? null,
  }));

export function registerManualEntryTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    'list_manual_entries',
    {
      title: 'Memoriaalboekingen',
      description: 'Memoriaalboekingen, nieuwste eerst: concepten en definitieve boekingen met hun regels, het verschil debet min credit en de journaalpost.',
      inputSchema: z
        .object({
          status: z.enum(['draft', 'posted']).optional(),
          limit: z.number().int().min(1).max(100).default(50).describe('Maximaal aantal resultaten (1-100).'),
          cursor: uuid.optional().describe('nextCursor van de vorige pagina.'),
        })
        .strict(),
      outputSchema: z.object({ items: z.array(manualEntrySchema), nextCursor: z.string().nullable() }),
      annotations: readOnly,
    },
    (a) => run(() => listManualEntries(ctx, a)),
  );

  server.registerTool(
    'get_manual_entry',
    {
      title: 'Memoriaalboeking',
      description: 'Een memoriaalboeking met regels, status, journaalpost en eventuele tegenboeking.',
      inputSchema: z.object({ id: uuid }).strict(),
      outputSchema: manualEntrySchema,
      annotations: readOnly,
    },
    (a) => run(() => getManualEntry(ctx, a.id)),
  );

  server.registerTool(
    'get_vat_period',
    {
      title: 'Btw-periode',
      description:
        'De btw-aangifte van een kwartaal of maand per rooster, met het te betalen bedrag (negatief is terug te krijgen) en de uiterste datum. Voor een afgesloten periode de vastgelegde aangifte; voor een open periode wat afsluiten zou vastleggen en wat het tegenhoudt. Afsluiten kan alleen in de app.',
      inputSchema: z.object({ year: z.number().int().min(2000).max(2999), quarter: z.number().int().min(1).max(4).optional().describe('Kwartaal 1-4. Geef quarter of month, niet allebei.'), month: z.number().int().min(1).max(12).optional().describe('Maand 1-12, voor wie maandelijks aangeeft.') }).strict(),
      outputSchema: vatPeriodSchema,
      annotations: readOnly,
    },
    (a) => run(() => getVatPeriod(ctx, a)),
  );

  server.registerTool(
    'update_manual_entry_draft',
    {
      title: 'Memoriaalboeking wijzigen (concept)',
      description: 'Wijzigt datum, omschrijving of regels van een concept-memoriaalboeking. Een definitieve boeking verandert niet; definitief maken gebeurt in de app.',
      inputSchema: z
        .object({
          id: uuid,
          date: z.iso.date().optional().describe('Boekdatum (jjjj-mm-dd), in een open periode.'),
          description: z.string().min(1).max(500).optional(),
          lines: z.array(lineInput).max(100).optional().describe('Vervangt alle regels.'),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: manualEntrySchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return updateManualEntryDraft(ctx, { id: a.id, date: a.date, description: a.description, lines: a.lines ? toLines(a.lines) : undefined, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'create_manual_entry_draft',
    {
      title: 'Memoriaalboeking (concept)',
      description:
        'Maakt een concept-memoriaalboeking, bijvoorbeeld een correctie van een bankboeking in een afgesloten periode: een andere rekening of btw-code, of een betaling naar een andere factuur of bon verplaatsen (regels op Handelsdebiteuren of Leveranciers met verwijzing naar het stuk). Er wordt niets geboekt: de gebruiker controleert het concept en maakt het definitief in de app. Datum in een open periode.',
      inputSchema: z
        .object({
          date: z.iso.date().describe('Boekdatum (jjjj-mm-dd), in een open periode.'),
          description: z.string().min(1).max(500),
          lines: z.array(lineInput).min(1).max(100).describe('Regels; debet en credit moeten bij het definitief maken gelijk zijn.'),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: manualEntrySchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return createManualEntryDraft(ctx, {
          date: a.date,
          description: a.description,
          lines: toLines(a.lines),
          idempotencyKey: a.idempotency_key,
        });
      }),
  );
}
