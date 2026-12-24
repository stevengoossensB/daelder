import { createHash } from 'node:crypto';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Declarant, IntervatError, clientListingXml, intraListingXml, vatReturnXml } from '@/core/intervat';
import { vatPeriod, vatPeriodCode, vatPeriodLabel } from '@/core/periods';
import { APP_PRIVILEGES } from '@/db/app-privileges';
import { documents } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { toCsv } from '@/lib/csv';
import { renderPdf } from '@/lib/pdf/render';
import { renderYearOverviewHtml } from '@/lib/pdf/year-overview-html';
import { signDocumentUrl } from '@/lib/signed-url';
import { getStorage } from '@/lib/storage';
import { createZip, type ZipEntry } from '@/lib/zip';
import { getAdministration } from './administration';
import { getVatPeriod } from './closing';
import { type Ctx, ServiceError } from './context';
import { documentWithUrlSchema, storeDocument } from './documents';
import { getClientListing, getIntraListing, getYearOverview, todayInBelgium } from './reports';
import { mutate, parseInput, read } from './run';

/**
 * Export (SPEC.md 9): every table of schema public as CSV, all documents as a zip, and the year
 * overview as PDF; and the files for Intervat (BE12), which the user uploads there. The file is stored as a document of kind 'export' and returned with a download URL
 * that is valid for five minutes (PLAN.md 8). Everything is read as the app role inside the tenant
 * transaction, so RLS limits it to the active administration.
 */

export const EXPORT_KINDS = ['tables_csv', 'documents_zip', 'year_overview_pdf', 'intervat_vat_return', 'intervat_intra_listing', 'intervat_client_listing'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/** Files for Intervat about one VAT period (BE12). */
const PERIOD_KINDS: ReadonlySet<ExportKind> = new Set(['intervat_vat_return', 'intervat_intra_listing']);

export const requestExportInput = z
  .object({
    kind: z.enum(EXPORT_KINDS),
    year: z.number().int().min(1900).max(9999).optional(),
    quarter: z.number().int().min(1).max(4).optional(),
    month: z.number().int().min(1).max(12).optional(),
    /** VAT return: ask for the refund of the credit. */
    askRefund: z.boolean().optional(),
    /** VAT return, last period of the year: there are no customers for the annual listing. */
    noClientListing: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict()
  .refine((v) => v.kind === 'tables_csv' || v.kind === 'documents_zip' || v.year !== undefined, { message: 'Deze export heeft een jaar nodig.', path: ['year'] })
  .refine((v) => !PERIOD_KINDS.has(v.kind) || (v.quarter === undefined) !== (v.month === undefined), { message: 'Geef een kwartaal of een maand.', path: ['quarter'] });

export const exportResultSchema = documentWithUrlSchema.extend({
  exportKind: z.enum(EXPORT_KINDS),
  fileCount: z.number().int().describe('Aantal bestanden in de zip (1 bij een pdf of xml).'),
});
export type ExportResult = z.infer<typeof exportResultSchema>;

/** Every table in schema public, from the privilege spec (the catalog test keeps it equal to the database). */
export const EXPORT_TABLES: readonly string[] = Object.keys(APP_PRIVILEGES).sort();

const ZIP = 'application/zip';

const CSV_NOTE =
  'UTF-8 met BOM, komma, CRLF. Een leeg veld is NULL, "" is lege tekst. Bedragen (*_cents) in centen, positief is debet. ' +
  'Tekst die als formule zou beginnen (=, +, -, @, tab) en geen getal is, kreeg een apostrof ervoor.';

/** One CSV per table, rows of the active administration only (RLS plus an explicit filter). */
async function tablesCsv(tx: Tx): Promise<ZipEntry[]> {
  const counts: [string, number][] = [];
  const files: ZipEntry[] = [];
  for (const table of EXPORT_TABLES) {
    const column = table === 'administrations' ? 'id' : 'administration_id';
    const r = await tx.execute(sql`select * from ${sql.identifier(table)} where ${sql.identifier(column)} = app.current_administration_id() order by 1, 2`);
    const fields = (r as unknown as { fields: { name: string }[] }).fields.map((f) => f.name);
    files.push({ name: `${table}.csv`, data: Buffer.from(toCsv(fields, r.rows.map((row) => fields.map((f) => (row as Record<string, unknown>)[f]))), 'utf8') });
    counts.push([table, r.rows.length]);
  }
  // The index explains how to read the files (review finding 13): NULL, empty text, amounts, the guard.
  files.unshift({ name: 'tabellen.csv', data: Buffer.from(toCsv(['tabel', 'rijen', 'bestand', 'toelichting'], counts.map(([t, n]) => [t, n, `${t}.csv`, CSV_NOTE])), 'utf8') });
  return files;
}

/** A file name that is safe inside a zip on every platform: no path separators, reserved or control characters. */
function safeName(s: string): string {
  const cleaned = [...s].map((c) => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? '_' : c)).join('');
  return cleaned.replace(/^\.+/, '_').slice(0, 120) || 'bestand';
}

interface DocRow {
  id: string;
  kind: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  salesInvoiceId: string | null;
  derivedFromDocumentId: string | null;
  createdAt: Date;
}

/** All documents of the administration except earlier exports, each under its kind, plus a manifest. */
async function documentsZip(ctx: Ctx): Promise<ZipEntry[]> {
  const rows: DocRow[] = await read(ctx, (tx) =>
    tx
      .select({
        id: documents.id,
        kind: documents.kind,
        originalFilename: documents.originalFilename,
        mimeType: documents.mimeType,
        sizeBytes: documents.sizeBytes,
        sha256: documents.sha256,
        storageKey: documents.storageKey,
        salesInvoiceId: documents.salesInvoiceId,
        derivedFromDocumentId: documents.derivedFromDocumentId,
        createdAt: documents.createdAt,
      })
      .from(documents)
      .where(and(eq(documents.administrationId, ctx.administrationId), ne(documents.kind, 'export')))
      .orderBy(asc(documents.createdAt), asc(documents.id)),
  );
  const storage = getStorage();
  const files: ZipEntry[] = [];
  const manifest: unknown[][] = [];
  for (const d of rows) {
    const bytes = await storage.get(d.storageKey);
    if (createHash('sha256').update(bytes).digest('hex') !== d.sha256) throw new Error(`Document ${d.id} does not match its sha256`);
    const name = `documenten/${d.kind}/${d.createdAt.toISOString().slice(0, 10)}-${d.id.slice(-12)}-${safeName(d.originalFilename)}`;
    files.push({ name, data: bytes, modifiedAt: d.createdAt });
    manifest.push([d.id, d.kind, d.originalFilename, d.mimeType, d.sizeBytes, d.sha256, d.salesInvoiceId, d.derivedFromDocumentId, d.createdAt, name]);
  }
  files.unshift({
    name: 'documenten.csv',
    data: Buffer.from(toCsv(['id', 'kind', 'original_filename', 'mime_type', 'size_bytes', 'sha256', 'sales_invoice_id', 'derived_from_document_id', 'created_at', 'bestand'], manifest), 'utf8'),
  });
  return files;
}

/** Jaaroverzicht as PDF: profit and loss, balance sheet per 31-12 and the VAT return per period. */
export async function renderYearOverviewPdf(ctx: Ctx, year: number): Promise<Uint8Array> {
  const overview = await getYearOverview(ctx, { year });
  return renderPdf(renderYearOverviewHtml({ ...overview, generatedOn: todayInBelgium() }));
}

type IntervatRequest = Pick<z.output<typeof requestExportInput>, 'kind' | 'year' | 'quarter' | 'month' | 'askRefund' | 'noClientListing'>;

/**
 * A file for Intervat. The VAT return and the intra-Community listing need a closed period, so that
 * what is filed is what the books keep; the annual listing needs a year that has ended.
 */
async function intervatFile(ctx: Ctx, q: IntervatRequest): Promise<{ filename: string; xml: string }> {
  const adm = await getAdministration(ctx);
  const declarant: Declarant = { vatId: adm.vatId, name: adm.legalName ?? adm.name, addressLine1: adm.addressLine1, postalCode: adm.postalCode, city: adm.city, email: adm.email };
  const year = q.year!;
  try {
    if (q.kind === 'intervat_client_listing') {
      if (todayInBelgium() <= `${year}-12-31`) throw new ServiceError('validation', `Het jaar ${year} is nog niet voorbij.`);
      return { filename: `klantenlisting-${year}.xml`, xml: clientListingXml({ declarant, listing: await getClientListing(ctx, { year }) }) };
    }
    const period = q.quarter !== undefined ? vatPeriod('quarter', year, q.quarter) : vatPeriod('month', year, q.month!);
    const ref = { year, ...(q.quarter !== undefined ? { quarter: q.quarter } : { month: q.month }) };
    const v = await getVatPeriod(ctx, ref);
    if (!v.closed || !v.vatReturn) throw new ServiceError('validation', `Sluit eerst ${vatPeriodLabel(period)} af bij Periodes; daarna kun je het bestand voor Intervat maken.`);
    const code = vatPeriodCode(period);
    if (q.kind === 'intervat_intra_listing') {
      return { filename: `ic-opgave-${code}.xml`, xml: intraListingXml({ declarant, period, listing: await getIntraListing(ctx, ref) }) };
    }
    const lastOfYear = period.end.endsWith('-12-31');
    if (q.noClientListing && !lastOfYear) throw new ServiceError('validation', 'Alleen in de laatste aangifte van het jaar kun je aanduiden dat er geen klantenlisting is.');
    return {
      filename: `btw-aangifte-${code}.xml`,
      xml: vatReturnXml({ declarant, period, totals: v.vatReturn, askRefund: q.askRefund ?? false, clientListingNihil: q.noClientListing ?? false }),
    };
  } catch (e) {
    if (e instanceof IntervatError) throw new ServiceError('validation', e.message);
    throw e;
  }
}

/**
 * Makes an export, stores it as a document of kind 'export' and returns it with a download URL that
 * is valid for five minutes. Owner only; the request is in the audit log.
 */
export async function requestExport(ctx: Ctx, input: z.input<typeof requestExportInput>): Promise<ExportResult> {
  const { idempotencyKey: key, ...q } = parseInput(requestExportInput, input);
  const today = todayInBelgium();
  // Work that does not need the transaction is done before it: files from storage, the PDF.
  let prepared: { files?: ZipEntry[]; pdf?: Uint8Array; xml?: { filename: string; xml: string } } = {};
  if (q.kind === 'documents_zip') prepared = { files: await documentsZip(ctx) };
  if (q.kind === 'year_overview_pdf') prepared = { pdf: await renderYearOverviewPdf(ctx, q.year!) };
  if (q.kind.startsWith('intervat_')) prepared = { xml: await intervatFile(ctx, q) };
  const stored = await mutate(ctx, { action: 'export.request', entityType: 'document', input: q, idempotencyKey: key }, async (tx) => {
    let file: { filename: string; mimeType: string; bytes: Uint8Array; count: number };
    if (q.kind === 'tables_csv') {
      const files = await tablesCsv(tx);
      file = { filename: `dossio-tabellen-${today}.zip`, mimeType: ZIP, bytes: createZip(files), count: files.length };
    } else if (q.kind === 'documents_zip') {
      const files = prepared.files!;
      file = { filename: `dossio-documenten-${today}.zip`, mimeType: ZIP, bytes: createZip(files), count: files.length };
    } else if (prepared.xml) {
      file = { filename: prepared.xml.filename, mimeType: 'application/xml', bytes: Buffer.from(prepared.xml.xml, 'utf8'), count: 1 };
    } else {
      file = { filename: `dossio-jaaroverzicht-${q.year}.pdf`, mimeType: 'application/pdf', bytes: prepared.pdf!, count: 1 };
    }
    const doc = await storeDocument(tx, ctx, { kind: 'export', filename: file.filename, mimeType: file.mimeType, bytes: file.bytes });
    return { result: { doc, count: file.count }, entityId: doc.id, summary: { exportKind: q.kind, year: q.year ?? null, quarter: q.quarter ?? null, month: q.month ?? null, sizeBytes: doc.sizeBytes, fileCount: file.count } };
  });
  const signed = signDocumentUrl({ administrationId: ctx.administrationId, userId: ctx.userId, documentId: stored.doc.id });
  return { ...stored.doc, downloadUrl: signed.url, downloadUrlExpiresAt: signed.expiresAt, exportKind: q.kind, fileCount: stored.count };
}
