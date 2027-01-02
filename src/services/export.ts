import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { MISSING_PDFS_FILE, type MissingPdf, missingPdfNotices, missingPdfText } from '@/core/missing-pdfs';
import { APP_PRIVILEGES } from '@/db/app-privileges';
import { documents, entryDocuments } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { toCsv } from '@/lib/csv';
import { renderAnnualAccountsHtml } from '@/lib/pdf/annual-accounts-html';
import { renderPdf } from '@/lib/pdf/render';
import { renderYearOverviewHtml } from '@/lib/pdf/year-overview-html';
import { consume } from '@/lib/rate-limit';
import { signDocumentUrl } from '@/lib/signed-url';
import { getStorage } from '@/lib/storage';
import { createZip, type ZipEntry } from '@/lib/zip';
import { annualAccountsFile, annualAccountsPackage, getAnnualAccounts } from './belgium/annual-accounts';
import { intervatFile } from './belgium/intervat';
import { yearWorkbook } from './belgium/year-workbook';
import { auditfileName, buildAdministrationAuditfile } from './auditfile';
import { type Ctx, ServiceError } from './context';
import { documentWithUrlSchema, storeDocument } from './documents';
import { getYearOverview, todayInNetherlands } from './reports';
import { mutate, parseInput, read, requirePermission } from './run';
import { loadInvoicesWithoutPdf, makeMissingInvoicePdfs } from './sales-invoices';

/**
 * Export (SPEC.md 9): every table of schema public as CSV, all documents as a zip, the year
 * overview as PDF, and the auditfile (XAF 4.0) of a fiscal year. The file is stored as a document of kind 'export' and returned with a download URL
 * that is valid for five minutes (PLAN.md 8). Everything is read as the app role inside the tenant
 * transaction, so RLS limits it to the active administration. A Belgian administration can also get the
 * files for Intervat (docs/beslissingen-belgie.md BE12) and the annual accounts for the National Bank (BE34), which the
 * user uploads there, and the books of a year as an Excel workbook for the accountant (BE82).
 */

export const EXPORT_KINDS = ['tables_csv', 'documents_zip', 'year_overview_pdf', 'auditfile_xaf', 'intervat_vat_return', 'intervat_intra_listing', 'intervat_client_listing', 'annual_accounts_xbrl', 'annual_accounts_zip', 'annual_accounts_pdf', 'year_workbook_xlsx'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/** Files for Intervat about one VAT period. */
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
  .refine((v) => v.kind !== 'year_overview_pdf' || v.year !== undefined, { message: 'Een jaaroverzicht heeft een jaar nodig.', path: ['year'] })
  .refine((v) => v.kind !== 'auditfile_xaf' || v.year !== undefined, { message: 'Een auditfile heeft een boekjaar nodig.', path: ['year'] })
  .refine((v) => v.kind !== 'year_workbook_xlsx' || v.year !== undefined, { message: 'Een Excel-werkboek heeft een jaar nodig.', path: ['year'] })
  .refine((v) => !v.kind.startsWith('intervat_') || v.year !== undefined, { message: 'Een bestand voor Intervat heeft een jaar nodig.', path: ['year'] })
  .refine((v) => !v.kind.startsWith('annual_accounts_') || v.year !== undefined, { message: 'Een jaarrekening heeft een jaar nodig.', path: ['year'] })
  .refine((v) => !PERIOD_KINDS.has(v.kind) || (v.quarter === undefined) !== (v.month === undefined), { message: 'Geef een kwartaal of een maand.', path: ['quarter'] });

export const exportResultSchema = documentWithUrlSchema.extend({
  exportKind: z.enum(EXPORT_KINDS),
  fileCount: z.number().int().describe('Aantal bestanden in de zip (1 bij een pdf, xml of auditfile).'),
  notices: z.array(z.string()).optional().describe('Wat je over dit bestand moet weten. Bij auditfile_xaf en year_workbook_xlsx bijvoorbeeld dat het jaar nog niet is afgesloten; bij documents_zip van welke verkoopfacturen de pdf er niet in zit. Ontbreekt als er niets is.'),
});
export type ExportResult = z.infer<typeof exportResultSchema>;

/** Every table in schema public, from the privilege spec (the catalog test keeps it equal to the database). */
export const EXPORT_TABLES: readonly string[] = Object.keys(APP_PRIVILEGES).sort();

const ZIP = 'application/zip';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const CSV_NOTE =
  'UTF-8 met BOM, komma, CRLF. Een leeg veld is NULL, "" is lege tekst. Bedragen (*_cents) in centen, positief is debet. ' +
  'Tekst die als formule zou beginnen (=, +, -, @, tab) en geen getal is, kreeg een apostrof ervoor.';

/**
 * Left out: the hash of an invitation link, and stored answers, which hold links that work for a few minutes for
 * whoever has them. Neither is bookkeeping, and neither is the key of an AI or Peppol provider, nor the sign-in of a mail account.
 */
const NOT_EXPORTED: Record<string, readonly string[]> = { invitations: ['token_hash'], idempotency_keys: ['response'], ai_settings: ['api_key_encrypted', 'api_key_last4', 'chatgpt_session_encrypted'], peppol_settings: ['api_key_encrypted', 'api_key_last4'], mail_accounts: ['secret_encrypted'] };

/** One CSV per table, rows of the active administration only (RLS plus an explicit filter). */
async function tablesCsv(tx: Tx): Promise<ZipEntry[]> {
  const counts: [string, number][] = [];
  const files: ZipEntry[] = [];
  for (const table of EXPORT_TABLES) {
    const column = table === 'administrations' ? 'id' : 'administration_id';
    const r = await tx.execute(sql`select * from ${sql.identifier(table)} where ${sql.identifier(column)} = app.current_administration_id() order by 1, 2`);
    const fields = (r as unknown as { fields: { name: string }[] }).fields.map((f) => f.name).filter((f) => !NOT_EXPORTED[table]?.includes(f));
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

interface LinkRow extends Record<string, unknown> {
  document_id: string;
  manual_entry_id: string | null;
  bank_transaction_id: string | null;
  /** Of the booking and its reversal; none for what is not booked. */
  entry_nos: number[];
}

/**
 * All documents of the administration except earlier exports, each under its kind, plus a manifest. An export that was
 * attached to a booking is evidence too. The manifest says which bookings a document was attached to (B238).
 * First the PDFs of final invoices that are not there yet are made; the notices and a text file name the invoices
 * whose PDF is not in the zip.
 */
async function documentsZip(ctx: Ctx): Promise<{ files: ZipEntry[]; notices: string[] }> {
  const failed = await makeMissingInvoicePdfs(ctx);
  const { rows, links, withoutPdf } = await read(ctx, async (tx) => {
    const attached = tx.select({ id: entryDocuments.documentId }).from(entryDocuments).where(eq(entryDocuments.administrationId, ctx.administrationId));
    const rows: DocRow[] = await tx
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
      .where(and(eq(documents.administrationId, ctx.administrationId), or(ne(documents.kind, 'export'), inArray(documents.id, attached))))
      .orderBy(asc(documents.createdAt), asc(documents.id));
    const links = await tx.execute<LinkRow>(sql`
      select d.document_id, d.manual_entry_id, d.bank_transaction_id,
             array(select e.entry_no::int from journal_entries e
                    where e.administration_id = d.administration_id and (e.manual_entry_id = d.manual_entry_id or e.bank_transaction_id = d.bank_transaction_id)
                    order by e.entry_no) as entry_nos
        from entry_documents d
       where d.administration_id = ${ctx.administrationId}
       order by d.id`);
    return { rows, links: links.rows, withoutPdf: await loadInvoicesWithoutPdf(tx, ctx) };
  });
  const storage = getStorage();
  const files: ZipEntry[] = [];
  const manifest: unknown[][] = [];
  for (const d of rows) {
    const bytes = await storage.get(d.storageKey);
    if (createHash('sha256').update(bytes).digest('hex') !== d.sha256) throw new Error(`Document ${d.id} does not match its sha256`);
    const name = `documenten/${d.kind}/${d.createdAt.toISOString().slice(0, 10)}-${d.id.slice(-12)}-${safeName(d.originalFilename)}`;
    files.push({ name, data: bytes, modifiedAt: d.createdAt });
    const own = links.filter((l) => l.document_id === d.id);
    const list = (values: readonly (string | number | null)[]) => values.filter((v) => v !== null).join(' ') || null;
    manifest.push([d.id, d.kind, d.originalFilename, d.mimeType, d.sizeBytes, d.sha256, d.salesInvoiceId, d.derivedFromDocumentId, d.createdAt, name, list(own.map((l) => l.manual_entry_id)), list(own.map((l) => l.bank_transaction_id)), list(own.flatMap((l) => l.entry_nos))]);
  }
  files.unshift({
    name: 'documenten.csv',
    data: Buffer.from(toCsv(['id', 'kind', 'original_filename', 'mime_type', 'size_bytes', 'sha256', 'sales_invoice_id', 'derived_from_document_id', 'created_at', 'bestand', 'manual_entry_ids', 'bank_transaction_ids', 'entry_nos'], manifest), 'utf8'),
  });
  const missing = withoutPdf.map(({ id, isImported, ...inv }): MissingPdf => ({ ...inv, reason: isImported ? 'imported' : failed.has(id) ? 'failed' : 'left' }));
  const text = missingPdfText(missing);
  if (text !== null) files.unshift({ name: MISSING_PDFS_FILE, data: Buffer.from(text, 'utf8') });
  return { files, notices: missingPdfNotices(missing) };
}

/** Jaaroverzicht as PDF: profit and loss, balance sheet per 31-12 and the VAT return per quarter. */
export async function renderYearOverviewPdf(ctx: Ctx, year: number): Promise<Uint8Array> {
  const overview = await getYearOverview(ctx, { year });
  return renderPdf(renderYearOverviewHtml({ ...overview, generatedOn: todayInNetherlands() }));
}

/**
 * Makes an export, stores it as a document of kind 'export' and returns it with a download URL that
 * is valid for five minutes. Every role may; the request is in the audit log.
 */
export async function requestExport(ctx: Ctx, input: z.input<typeof requestExportInput>): Promise<ExportResult> {
  const { idempotencyKey: key, ...q } = parseInput(requestExportInput, input);
  await requirePermission(ctx, 'export.request');
  const wait = consume('exportUser', ctx.userId);
  if (wait) throw new ServiceError('rate_limited', `Je hebt veel exports achter elkaar gemaakt. Probeer het over ${Math.ceil(wait / 60)} minuten opnieuw.`);
  const today = todayInNetherlands();
  // Work that does not need the transaction is done before it: files from storage, the PDF.
  let prepared: { files?: ZipEntry[]; notices?: string[]; pdf?: Uint8Array; xml?: { filename: string; xml: string; notices?: string[] }; zip?: { filename: string; files: ZipEntry[] } } = {};
  if (q.kind === 'documents_zip') prepared = await documentsZip(ctx);
  if (q.kind === 'year_overview_pdf') prepared = { pdf: await renderYearOverviewPdf(ctx, q.year!) };
  if (q.kind.startsWith('intervat_')) prepared = { xml: await intervatFile(ctx, q) };
  if (q.kind === 'annual_accounts_xbrl') prepared = { xml: await annualAccountsFile(ctx, q.year!) };
  if (q.kind === 'annual_accounts_zip') prepared = { zip: await annualAccountsPackage(ctx, q.year!) };
  if (q.kind === 'annual_accounts_pdf') prepared = { pdf: await renderPdf(renderAnnualAccountsHtml(await getAnnualAccounts(ctx, { year: q.year! }))) };
  const stored = await mutate(ctx, { action: 'export.request', entityType: 'document', input: q, idempotencyKey: key }, async (tx) => {
    let file: { filename: string; mimeType: string; bytes: Uint8Array; count: number; notices?: string[] };
    if (q.kind === 'tables_csv') {
      const files = await tablesCsv(tx);
      file = { filename: `daelder-tabellen-${today}.zip`, mimeType: ZIP, bytes: createZip(files), count: files.length };
    } else if (q.kind === 'documents_zip') {
      const files = prepared.files!;
      file = { filename: `daelder-documenten-${today}.zip`, mimeType: ZIP, bytes: createZip(files), count: files.length, ...(prepared.notices!.length > 0 ? { notices: prepared.notices } : {}) };
    } else if (prepared.zip) {
      file = { filename: prepared.zip.filename, mimeType: ZIP, bytes: createZip(prepared.zip.files), count: prepared.zip.files.length };
    } else if (prepared.xml) {
      file = { filename: prepared.xml.filename, mimeType: 'application/xml', bytes: Buffer.from(prepared.xml.xml, 'utf8'), count: 1, ...(prepared.xml.notices ? { notices: prepared.xml.notices } : {}) };
    } else if (q.kind === 'auditfile_xaf') {
      const { xml, notices } = await buildAdministrationAuditfile(tx, ctx, q.year!);
      file = { filename: auditfileName(q.year!), mimeType: 'application/xml', bytes: Buffer.from(xml, 'utf8'), count: 1, notices };
    } else if (q.kind === 'year_workbook_xlsx') {
      file = { ...(await yearWorkbook(tx, ctx, q.year!)), mimeType: XLSX, count: 1 };
    } else {
      file = { filename: q.kind === 'annual_accounts_pdf' ? `jaarrekening-${q.year}.pdf` : `daelder-jaaroverzicht-${q.year}.pdf`, mimeType: 'application/pdf', bytes: prepared.pdf!, count: 1 };
    }
    const doc = await storeDocument(tx, ctx, { kind: 'export', filename: file.filename, mimeType: file.mimeType, bytes: file.bytes });
    return { result: { doc, count: file.count, ...(file.notices ? { notices: file.notices } : {}) }, entityId: doc.id, summary: { exportKind: q.kind, year: q.year ?? null, ...(q.quarter !== undefined ? { quarter: q.quarter } : {}), ...(q.month !== undefined ? { month: q.month } : {}), sizeBytes: doc.sizeBytes, fileCount: file.count } };
  });
  const signed = signDocumentUrl({ administrationId: ctx.administrationId, userId: ctx.userId, documentId: stored.doc.id, clientId: ctx.clientId });
  return { ...stored.doc, downloadUrl: signed.url, downloadUrlExpiresAt: signed.expiresAt, exportKind: q.kind, fileCount: stored.count, ...(stored.notices ? { notices: stored.notices } : {}) };
}
