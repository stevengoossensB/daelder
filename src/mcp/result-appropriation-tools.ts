import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type Ctx, ServiceError } from '@/services/context';
import { manualEntrySchema } from '@/services/manual-entries';
import { createResultAppropriationDraft } from '@/services/result-appropriation';
import { run } from './server';

/** Phase 11 (PLAN.md 8): the draft of the appropriation of the result of a bv. Making it final happens in the app. */
export function registerResultAppropriationTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    'create_result_appropriation_draft',
    {
      title: 'Resultaatbestemming (concept)',
      description:
        'Alleen voor een bv, na het besluit van de aandeelhouders en na de jaarafsluiting: zet een concept-memoriaalboeking klaar die het onverdeelde resultaat verdeelt over reserves en dividend, op de datum van het besluit. Wat niet als dividend of voor een bepaalde reserve is opgegeven gaat naar overige reserves; een verlies gaat daarvan af. Er wordt niets geboekt: de gebruiker controleert het concept en maakt het definitief in de app. Vraag de gebruiker naar het besluit; verzin geen verdeling.',
      inputSchema: z
        .object({
          year: z.number().int().min(2000).max(2999).describe('Het boekjaar waarover is besloten; dat moet zijn afgesloten.'),
          date: z.iso.date().describe('Datum van het besluit (jjjj-mm-dd), in een open periode na het boekjaar. Bij dividend: de dag waarop ook het bestuur de uitkering heeft goedgekeurd, als die later is.'),
          dividend_with_tax_cents: z.number().int().min(0).default(0).describe('Bruto dividend in eurocent waarop 15% dividendbelasting wordt ingehouden, naar beneden afgerond op hele euro\'s.'),
          dividend_without_tax_cents: z.number().int().min(0).default(0).describe('Dividend in eurocent zonder inhouding, aan een moeder-bv met deelnemingsvrijstelling.'),
          reserves: z
            .array(z.object({ ledger_account_id: z.uuid().describe('Rekening van het eigen vermogen (list_ledger_accounts).'), amount_cents: z.number().int().min(1) }).strict())
            .max(20)
            .default([])
            .describe('Bedragen voor bepaalde reserves, zoals een statutaire reserve; niet Geplaatst kapitaal of Agioreserve. De rest gaat vanzelf naar overige reserves.'),
          idempotency_key: z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.'),
        })
        .strict(),
      outputSchema: manualEntrySchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (a) =>
      run(() => {
        if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
        return createResultAppropriationDraft(ctx, {
          year: a.year,
          date: a.date,
          dividendWithTaxCents: a.dividend_with_tax_cents,
          dividendWithoutTaxCents: a.dividend_without_tax_cents,
          reserves: a.reserves.map((r) => ({ ledgerAccountId: r.ledger_account_id, amountCents: r.amount_cents })),
          idempotencyKey: a.idempotency_key,
        });
      }),
  );
}
