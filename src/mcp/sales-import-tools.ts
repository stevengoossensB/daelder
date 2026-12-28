import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { TABLE_COLUMN_KEYS } from '@/core/belgium/sales-import';
import { ZERO_VAT_CODES, importSalesInvoices, previewSalesImport, salesImportPreviewSchema, salesImportResultSchema } from '@/services/belgium/sales-import';
import { type Ctx, ServiceError } from '@/services/context';
import { readOnly, run } from './server';

/** Sales invoices from an earlier program (BE55, BE56). What needs an entry is imported in the app. */

const base64 = z.string().min(4).max(7_000_000);
const files = z
  .array(z.object({ filename: z.string().min(1).max(255), content_base64: base64 }).strict())
  .min(1)
  .max(100)
  .describe('E-facturen (UBL, .xml), hoogstens één tabel (.csv of .xlsx, titels op de eerste rij) en de pdf’s, met het factuurnummer in de bestandsnaam. Samen hoogstens ongeveer 5 MB.');
const options = {
  files,
  mapping: z.partialRecord(z.enum(TABLE_COLUMN_KEYS), z.number().int().min(0).max(500)).optional().describe('Alleen voor een tabel: welke kolom (vanaf 0) wat bevat. Zonder mapping volgt de app de titels; table.mapping in het voorbeeld toont wat ze koos.'),
  zero_vat_code: z.enum(ZERO_VAT_CODES).optional().describe('Waarom facturen zonder btw geen btw hebben, als de bron dat niet zegt. Vraag dit aan de gebruiker.'),
};

function decode(input: z.output<typeof files>) {
  return input.map((f) => {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(f.content_base64)) throw new ServiceError('validation', 'content_base64 is geen geldige base64.');
    return { filename: f.filename, bytes: new Uint8Array(Buffer.from(f.content_base64, 'base64')) };
  });
}

export function registerSalesImportTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    'preview_past_sales_invoices',
    {
      title: 'Voorbeeld van oude verkoopfacturen (België)',
      description:
        'Alleen voor een Belgische administratie: leest verkoopfacturen en creditnota’s uit een vorig programma en toont per factuur wat inlezen zou doen, met de reden van elke weigering, en per jaar de totalen om met het oude programma te vergelijken. Bewaart niets. Geef token door aan store_past_sales_invoices.',
      inputSchema: z.object(options).strict(),
      outputSchema: salesImportPreviewSchema,
      annotations: readOnly,
    },
    (a) => run(() => previewSalesImport(ctx, { files: decode(a.files), mapping: a.mapping, zeroVatCode: a.zero_vat_code })),
  );

  server.registerTool(
    'store_past_sales_invoices',
    {
      title: 'Oude verkoopfacturen bewaren (België)',
      description:
        'Alleen voor een Belgische administratie: bewaart betaalde verkoopfacturen die al in de vorige boekhouding staan (treatment reference), met hun oorspronkelijke nummer, datum, bedragen en pdf, en voegt ontbrekende pdf’s toe (existing). Er wordt niets geboekt. Een bewaarde factuur kan niet meer worden gewijzigd of verwijderd: laat de gebruiker eerst het voorbeeld van preview_past_sales_invoices bevestigen. Facturen met treatment open of booked leest de gebruiker zelf in, in de app bij Verkoop. Dezelfde factuur nog eens geeft niets nieuws.',
      inputSchema: z
        .object({
          ...options,
          token: z.string().length(64).describe('token van het voorbeeld met dezelfde bestanden en keuzes.'),
          numbers: z.array(z.string().min(1).max(100)).min(1).max(1000).describe('De factuurnummers die ingelezen worden.'),
          idempotency_key: z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.'),
        })
        .strict(),
      outputSchema: salesImportResultSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (a) =>
      run(() => {
        if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
        return importSalesInvoices(ctx, { files: decode(a.files), mapping: a.mapping, zeroVatCode: a.zero_vat_code, token: a.token, numbers: a.numbers, idempotencyKey: a.idempotency_key });
      }),
  );
}
