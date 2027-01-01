import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { CORRECTION_GRIDS } from '@/core/belgium/vat-correction';
import { type LegalFormProfile } from '@/core/legal-form-profiles';
import { type Ctx, ServiceError } from '@/services/context';
import { getVatQuarter, vatQuarterSchema } from '@/services/closing';
import { createManualEntryDraft, getManualEntry, listManualEntries, manualEntrySchema, manualEntryWithPersonSchema, updateManualEntryDraft } from '@/services/manual-entries';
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
    vat_code_id: uuid.nullable().optional().describe('Btw-code (list_vat_codes). Verplicht op Te betalen en Te vorderen btw (België: Verschuldigde en Terugvorderbare btw); de rubriek volgt uit code en rekening.'),
    vat_grid: z.enum(CORRECTION_GRIDS).nullable().optional().describe('Alleen in een Belgische administratie: btw-regularisatie in rooster 61 (credit op Verschuldigde btw) of 62 (debet op Terugvorderbare btw), in plaats van een btw-code. Maak een nieuwe met create_vat_correction_draft.'),
    sales_invoice_id: uuid.nullable().optional().describe('Verplicht op een Debiteuren-regel: de verkoopfactuur waar het bedrag bij hoort.'),
    purchase_document_id: uuid.nullable().optional().describe('Verplicht op een Crediteuren-regel: het inkoopstuk waar het bedrag bij hoort.'),
  })
  .strict();

/** In a stichting or vereniging, where the account for advances asks for the person (B147). */
const lineWithPersonInput = lineInput.extend({ contact_id: uuid.nullable().optional().describe('Verplicht op de rekening voor voorgeschoten bedragen: de persoon (list_contacts).') });

const toLines = (ls: (z.infer<typeof lineInput> & { contact_id?: string | null })[]) =>
  ls.map((l) => ({
    ledgerAccountId: l.ledger_account_id,
    amountCents: l.amount_cents,
    description: l.description ?? null,
    vatCodeId: l.vat_code_id ?? null,
    vatGrid: l.vat_grid ?? null,
    salesInvoiceId: l.sales_invoice_id ?? null,
    purchaseDocumentId: l.purchase_document_id ?? null,
    ...(l.contact_id ? { contactId: l.contact_id } : {}),
  }));

const correctsQuarter = z
  .object({ year: z.number().int().min(2000).max(2999), quarter: z.number().int().min(1).max(4) })
  .strict()
  .nullable()
  .optional()
  .describe('Alleen als de boeking een btw-aangifte verbetert die in Daelder al is afgesloten: het kwartaal van die aangifte. Dan zijn btw-codes nodig, en kiest de gebruiker bij het afsluiten van het volgende kwartaal of de correctie meegaat; boven EUR 1.000 per saldo is een suppletie nodig. Weglaten of null: de btw telt in het kwartaal van de boekdatum. Is de aangifte over dat kwartaal in Daelder al afgesloten, dan kan de gebruiker het concept zo niet definitief maken.');

export function registerManualEntryTools(server: McpServer, ctx: Ctx, { advancesAccount }: LegalFormProfile): void {
  const entrySchema = advancesAccount ? manualEntryWithPersonSchema : manualEntrySchema;
  const line = advancesAccount ? lineWithPersonInput : lineInput;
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
      outputSchema: z.object({ items: z.array(entrySchema), nextCursor: z.string().nullable() }),
      annotations: readOnly,
    },
    (a) => run(() => listManualEntries(ctx, a)),
  );

  server.registerTool(
    'get_manual_entry',
    {
      title: 'Memoriaalboeking',
      description: 'Een memoriaalboeking met regels, status, journaalpost, eventuele tegenboeking en de stukken erbij (documents; een bestand openen met get_document, een stuk toevoegen met request_document_upload).',
      inputSchema: z.object({ id: uuid }).strict(),
      outputSchema: entrySchema,
      annotations: readOnly,
    },
    (a) => run(() => getManualEntry(ctx, a.id)),
  );

  server.registerTool(
    'get_vat_quarter',
    {
      title: 'Btw-kwartaal',
      description:
        'De btw-aangifte van een kwartaal per rubriek, exact en afgerond op hele euro\'s in het voordeel van de ondernemer (B9), met het te betalen bedrag en het afrondingsverschil. Voor een afgesloten kwartaal de vastgelegde aangifte; voor een open kwartaal wat afsluiten zou vastleggen en wat het tegenhoudt. Correcties op eerdere, al afgesloten kwartalen staan er apart bij: waitingCorrections wachten op deze aangifte, met per kwartaal of ze mee mogen; includedCorrections zijn meegenomen; openCorrections staan nog open op dit kwartaal, met de uiterste dag voor een suppletie. Is termPassed true, dan is het kwartaal te lang geleden om nog zeker te corrigeren: geef termNotice door aan de gebruiker. supplement heeft dan de cijfers voor het suppletieformulier als die nu wordt gemaakt, supplements de afgesloten suppleties, en rubric3b wat er bij een gewijzigde rubriek 3b in de brief aan het Central Liaison Office moet. Een kwartaal of suppletie afsluiten en de indieningsdatum invullen kan alleen in de app. Niet in een administratie zonder btw-aangifte.',
      inputSchema: z.object({ year: z.number().int().min(2000).max(2999), quarter: z.number().int().min(1).max(4) }).strict(),
      outputSchema: vatQuarterSchema,
      annotations: readOnly,
    },
    (a) => run(() => getVatQuarter(ctx, a)),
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
          lines: z.array(line).max(100).optional().describe('Vervangt alle regels.'),
          corrects_quarter: correctsQuarter,
          expected_version: z.string().max(50).optional().describe('version uit get_manual_entry: weigert als het concept daarna is gewijzigd.'),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: entrySchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return updateManualEntryDraft(ctx, { id: a.id, date: a.date, description: a.description, lines: a.lines ? toLines(a.lines) : undefined, correctsQuarter: a.corrects_quarter, expectedVersion: a.expected_version, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'create_manual_entry_draft',
    {
      title: 'Memoriaalboeking (concept)',
      description:
        'Maakt een concept-memoriaalboeking, bijvoorbeeld een correctie van een bankboeking in een afgesloten periode: een andere rekening of btw-code, of een betaling naar een andere factuur of bon verplaatsen (Debiteuren- of Crediteurenregels met verwijzing naar het stuk). Met corrects_quarter verbetert de boeking een btw-aangifte die al is afgesloten. Heeft een regel een btw-code of staat ze op een btw-rekening, en ligt de datum in een kwartaal waarvan de aangifte in Daelder al is afgesloten, dan is de boeking zonder corrects_quarter niet definitief te maken. Vraag de gebruiker dan eerst of ze die aangifte verbetert: zo ja, geef corrects_quarter mee; zo nee, neem een datum in een open kwartaal. Er wordt niets geboekt: de gebruiker controleert het concept en maakt het definitief in de app. Datum in een open periode.',
      inputSchema: z
        .object({
          date: z.iso.date().describe('Boekdatum (jjjj-mm-dd), in een open periode.'),
          description: z.string().min(1).max(500),
          lines: z.array(line).min(1).max(100).describe('Regels; debet en credit moeten bij het definitief maken gelijk zijn.'),
          corrects_quarter: correctsQuarter,
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: entrySchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return createManualEntryDraft(ctx, {
          date: a.date,
          description: a.description,
          lines: toLines(a.lines),
          correctsQuarter: a.corrects_quarter,
          idempotencyKey: a.idempotency_key,
        });
      }),
  );
}
