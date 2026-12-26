import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { createAssetDisposalDraft, createDepreciationDraft, createFixedAsset, fixedAssetSchema, fixedAssetsSchema, listFixedAssets } from '@/services/belgium/fixed-assets';
import { type Ctx, ServiceError } from '@/services/context';
import { manualEntrySchema } from '@/services/manual-entries';
import { readOnly, run } from './server';

/**
 * The tools for the end of the year of a Belgian administration (PLAN.md 8, row 0). They read, keep registers and
 * prepare memoriaal drafts; making a draft final and closing a year happen in the app.
 */

const year = z.number().int().min(2000).max(2999).describe('Boekjaar.');
const date = z.iso.date();
const cents = (text: string) => z.number().int().min(0).describe(`${text}, in eurocent.`);
const idempotency_key = z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.');
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DRAFT = 'Er wordt niets geboekt: de gebruiker controleert het concept en maakt het definitief in de app.';

export function registerYearEndTools(server: McpServer, ctx: Ctx): void {
  /** Runs a change only for a token that may write. */
  const change = <T extends object>(fn: () => Promise<T>) =>
    run(() => {
      if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
      return fn();
    });

  // ===== Fixed assets (BE30) =====

  server.registerTool(
    'list_fixed_assets',
    {
      title: 'Activaregister (België)',
      description:
        'Alleen voor een Belgische administratie. De vaste activa met hun afschrijvingsschema, wat er voor het jaar nog definitief te boeken is (dueCents, waarvan draftCents als concept klaarstaat), eerdere jaren zonder afschrijving, en per rekening het register tegenover het grootboek op 31 december.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: fixedAssetsSchema,
      annotations: readOnly,
    },
    (a) => run(() => listFixedAssets(ctx, a)),
  );

  server.registerTool(
    'create_fixed_asset',
    {
      title: 'Activum toevoegen (België)',
      description:
        'Alleen voor een Belgische administratie: zet een investering in het activaregister, meestal uit een geboekt inkoopstuk op een rekening van klasse 2. Zonder cost_cents telt het hele bedrag van dat stuk dat nog niet in het register staat, met de niet-aftrekbare btw. Geef life_months of rate_bps, niet allebei. Boekt niets.',
      inputSchema: z
        .object({
          name: z.string().min(2).max(200),
          purchase_document_id: z.uuid().optional().describe('Het geboekte inkoopstuk (list_purchase_documents). Weglaten voor een activum uit een vorige boekhouding.'),
          asset_account_id: z.uuid().describe('Rekening van de aanschafwaarde (20 tot 27), niet die van de afschrijvingen.'),
          depreciation_account_id: z.uuid().optional().describe('Standaard de rekening die erbij hoort, zoals 240109 bij 240100.'),
          expense_account_id: z.uuid().optional().describe('Standaard 630200.'),
          cost_cents: cents('Aanschafwaarde met de niet-aftrekbare btw').optional(),
          residual_cents: cents('Restwaarde die niet wordt afgeschreven').optional(),
          in_use_on: date.describe('Datum van ingebruikname (JJJJ-MM-DD).'),
          life_months: z.number().int().min(12).max(1200).optional().describe('Gebruiksduur in maanden.'),
          rate_bps: z.number().int().min(100).max(10000).optional().describe('Percentage per jaar in basispunten: 20% is 2000.'),
          first_year: z.enum(['pro_rata', 'full']).optional().describe('Standaard per dag vanaf de ingebruikname. full mag alleen bij een eenmanszaak.'),
          opening_depreciated_cents: cents('Al afgeschreven in een vorige boekhouding').optional(),
          opening_year: year.optional().describe('Tot en met welk jaar dat is.'),
          idempotency_key,
        })
        .strict(),
      outputSchema: fixedAssetSchema,
      annotations: write,
    },
    (a) =>
      change(() =>
        createFixedAsset(ctx, {
          name: a.name,
          purchaseDocumentId: a.purchase_document_id ?? null,
          assetAccountId: a.asset_account_id,
          depreciationAccountId: a.depreciation_account_id,
          expenseAccountId: a.expense_account_id,
          costCents: a.cost_cents,
          residualCents: a.residual_cents,
          inUseOn: a.in_use_on,
          lifeMonths: a.life_months ?? null,
          rateBps: a.rate_bps ?? null,
          firstYear: a.first_year,
          openingDepreciatedCents: a.opening_depreciated_cents,
          openingYear: a.opening_year ?? null,
          idempotencyKey: a.idempotency_key,
        }),
      ),
  );

  server.registerTool(
    'create_depreciation_draft',
    {
      title: 'Afschrijvingen (concept, België)',
      description: `Alleen voor een Belgische administratie: maakt één concept-memoriaalboeking op 31 december met de afschrijving van alle activa die voor dat jaar nog geen boeking hebben. ${DRAFT}`,
      inputSchema: z.object({ year, idempotency_key }).strict(),
      outputSchema: manualEntrySchema,
      annotations: write,
    },
    (a) => change(() => createDepreciationDraft(ctx, { year: a.year, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'create_asset_disposal_draft',
    {
      title: 'Activum verkocht of buiten gebruik (concept, België)',
      description: `Alleen voor een Belgische administratie: maakt een concept-memoriaalboeking die een activum uit de boeken haalt, met de meerwaarde of minderwaarde. De verkoop zelf boek je met een verkoopfactuur; proceeds_cents is die opbrengst zonder btw. In het jaar van de verkoop komt er geen afschrijving meer bij. ${DRAFT}`,
      inputSchema: z
        .object({
          id: z.uuid().describe('Het activum (list_fixed_assets).'),
          kind: z.enum(['sale', 'scrapping']),
          date,
          proceeds_cents: cents('Opbrengst zonder btw; 0 bij buitengebruikstelling').optional(),
          proceeds_account_id: z.uuid().optional().describe('Rekening waarop de verkoopfactuur is geboekt; standaard 743000.'),
          idempotency_key,
        })
        .strict(),
      outputSchema: manualEntrySchema,
      annotations: write,
    },
    (a) => change(() => createAssetDisposalDraft(ctx, { id: a.id, kind: a.kind, date: a.date, proceedsCents: a.proceeds_cents, proceedsAccountId: a.proceeds_account_id, idempotencyKey: a.idempotency_key })),
  );
}
