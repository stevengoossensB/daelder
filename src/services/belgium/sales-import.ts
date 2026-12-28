import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isPdf, isZip } from '@/core/bank-file';
import { EXPERTM_SUFFIX } from '@/core/belgium/expertm';
import { readCsv } from '@/core/belgium/bank-shared';
import {
  IMPORT_TREATMENTS,
  type ImportedInvoice,
  type ReadInvoice,
  TABLE_COLUMNS,
  TABLE_COLUMN_KEYS,
  type TableMapping,
  type TableRow,
  guessSeparator,
  importedSalesEntry,
  inTheBooks,
  missingColumns,
  pdfForInvoice,
  saleFromUbl,
  salesFromTable,
  salesVatCode,
  seriesValue,
  suggestMapping,
} from '@/core/belgium/sales-import';
import { type ParsedUbl, UblError, isSameParty, looksLikeXml, parseUbl } from '@/core/belgium/ubl';
import { isWorkbookPart, readXlsx } from '@/core/belgium/xlsx';
import { BankFileError, decodeBankFile } from '@/core/bank-statement';
import { formatEuro } from '@/core/money';
import { normalizeCompanyName } from '@/core/purchase';
import { directReceiptWindow, findDirectReceipt } from '@/core/purchase-duplicates';
import { type InvoiceLineInput, addDays, formatDateNl, invoiceSeriesKey, invoiceVatDate, validateFinalization } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { type VatCodeDef, vatCodeMap } from '@/core/vat';
import { insertJournalEntry } from '@/db/journal-store';
import { administrations, bankAccounts, contacts, documents, journalEntries, ledgerAccounts, ledgerImports, numberSequences, periodLocks, salesInvoiceImports, salesInvoiceLines, salesInvoices } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type BuyerSnapshot, type SellerSnapshot, type VatSnapshot } from '@/lib/pdf/invoice-html';
import { unzipText } from '@/lib/unzip';
import { type Ctx, ServiceError, notFound } from '../context';
import { requireCountry } from '../country';
import { closedPeriods, directlyBooked, ibansOf } from '../direct-payments';
import { storeDocument } from '../documents';
import { insertManualEntryDraft, postDraft } from '../manual-entries';
import { mutate, parseInput, read, requirePermission } from '../run';
import { belgianSeller, loadVatCodes, openAmounts, toDef } from '../sales-invoices';
import { inUploadTurn, limitUploads } from '../upload-limit';

/**
 * Past sales invoices from an earlier program (docs/beslissingen-belgie.md BE55, BE56). The preview and the import do the same
 * work; only the import writes. An invoice that the books hold already, through the opening balance or an imported year,
 * is kept without an entry, so revenue and VAT never count twice.
 */

const WHAT = 'Verkoopfacturen uit een vorig programma inlezen';
export const MAX_SALES_IMPORT_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_INVOICES = 1000;
/** Where the opening balance from filed accounts puts what customers still owe (BE33). */
const OLD_DEBTORS_CODE = '400900';
/** Why an invoice has no VAT, when the source does not tell. */
export const ZERO_VAT_CODES = ['V0', 'VVERL', 'VEUD', 'VEUG', 'VEXP', 'VVRIJ', 'VGEEN'] as const;

const fileInput = z.object({
  filename: z.string().trim().min(1).max(255),
  bytes: z.custom<Uint8Array>((v) => v instanceof Uint8Array, 'Geen bestand.').refine((b) => b.byteLength > 0, 'Het bestand is leeg.'),
});
const cents = z.number().int().min(0).max(1e12);

const baseInput = {
  files: z
    .array(fileInput.strict())
    .min(1, 'Kies minstens één bestand.')
    .max(MAX_FILES, `Kies hoogstens ${MAX_FILES} bestanden per keer.`)
    .refine((f) => f.reduce((n, x) => n + x.bytes.byteLength, 0) <= MAX_SALES_IMPORT_BYTES, 'De bestanden zijn samen groter dan 20 MB. Lees ze in delen in.'),
  /** Column numbers (from 0) of a table; proposed from the titles when left out. */
  mapping: z.partialRecord(z.enum(TABLE_COLUMN_KEYS), z.number().int().min(0).max(500)).optional(),
  /** Revenue account of invoices that are booked; the standard one when left out. */
  revenueAccountId: z.uuid().optional(),
  zeroVatCode: z.enum(ZERO_VAT_CODES).optional(),
  /** The account on which the opening balance has the unpaid invoices. */
  openAccountId: z.uuid().optional(),
};
export const previewSalesImportInput = z.object(baseInput).strict();
export const importSalesInvoicesInput = z
  .object({
    ...baseInput,
    /** `token` of the preview that the user saw; a change since then refuses the import. */
    token: z.string().length(64),
    /** The invoices to import, by number. */
    numbers: z.array(z.string().min(1).max(100)).min(1, 'Kies minstens één factuur.').max(MAX_INVOICES),
    /** What is still unpaid, by number, for invoices of the old books; replaces what the source says. */
    open: z.record(z.string().max(100), cents).default({}),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

export const salesImportRowSchema = z.object({
  source: z.string(),
  number: z.string().nullable(),
  kind: z.enum(['invoice', 'credit_note']).nullable(),
  invoiceDate: z.string().nullable(),
  customer: z.string().nullable(),
  newContact: z.boolean(),
  subtotalCents: z.number().int(),
  vatCents: z.number().int(),
  totalCents: z.number().int(),
  openCents: z.number().int().describe('Nog te betalen volgens de bron, 0 als de bron niets zegt.'),
  treatment: z
    .enum([...IMPORT_TREATMENTS, 'existing', 'refused'])
    .describe('reference: staat al in de oude boeken, wordt bewaard zonder boeking. open: idem, maar nog niet betaald. booked: wordt geboekt. existing: staat al in Daelder. refused: kan niet, zie reason.'),
  reason: z.string().nullable(),
  notes: z.array(z.string()),
  hasPdf: z.boolean().describe('Bij existing: de pdf wordt nog toegevoegd.'),
  /** Looks like it counts twice; the user has to pick it. */
  attention: z.boolean(),
});
export type SalesImportRow = z.infer<typeof salesImportRowSchema>;

export const salesImportPreviewSchema = z.object({
  token: z.string(),
  bookkeepingStart: z.string().nullable(),
  rows: z.array(salesImportRowSchema),
  /** Per year of the invoice date, to compare with the old program; credit notes are subtracted, refused rows left out. */
  years: z.array(z.object({ year: z.string(), invoices: z.number().int(), creditNotes: z.number().int(), subtotalCents: z.number().int(), vatCents: z.number().int(), totalCents: z.number().int() })),
  /** Nothing can be imported until these are solved. */
  blockers: z.array(z.string()),
  warnings: z.array(z.string()),
  table: z.object({ filename: z.string(), header: z.array(z.string()), mapping: z.partialRecord(z.enum(TABLE_COLUMN_KEYS), z.number().int()) }).nullable(),
});
export type SalesImportPreview = z.infer<typeof salesImportPreviewSchema>;

export const salesImportResultSchema = z.object({
  importId: z.uuid().nullable(),
  reference: z.number().int(),
  open: z.number().int(),
  booked: z.number().int(),
  pdfs: z.number().int(),
  contactsCreated: z.number().int(),
  /** The memoriaal that moves the unpaid amounts to Handelsdebiteuren. */
  openEntryId: z.uuid().nullable(),
});
export type SalesImportResult = z.infer<typeof salesImportResultSchema>;

type FileInput = z.output<typeof fileInput>;
type Options = Pick<z.output<typeof previewSalesImportInput>, 'mapping' | 'revenueAccountId' | 'zeroVatCode'>;

// ===== Reading the files =====

interface Source {
  read: ReadInvoice;
  file: FileInput;
  mimeType: string;
  ubl: ParsedUbl | null;
}
interface Sources {
  invoices: Source[];
  pdfs: FileInput[];
  table: SalesImportPreview['table'];
  missing: string[];
}

function tableRows(file: FileInput): { rows: TableRow[]; excel: boolean } {
  if (isZip(file.bytes)) {
    const sheets = readXlsx(unzipText(file.bytes, isWorkbookPart));
    const sheet = sheets.find((s) => s.filter((r) => r.some((c) => c.trim())).length > 1);
    return { rows: (sheet ?? []).map((cells, i) => ({ line: i + 1, cells })).filter((r) => r.cells.some((c) => c.trim())), excel: true };
  }
  const text = decodeBankFile(file.bytes);
  return { rows: readCsv(text, guessSeparator(text)).map((r) => ({ line: r.line, cells: r.fields })), excel: false };
}

function readSources(files: readonly FileInput[], mapping: TableMapping | undefined): Sources {
  const out: Sources = { invoices: [], pdfs: [], table: null, missing: [] };
  const failed = (file: FileInput, error: string) => out.invoices.push({ read: { source: file.filename, number: null, invoice: null, error, notes: [] }, file, mimeType: '', ubl: null });
  for (const file of files) {
    if (isPdf(file.bytes)) {
      out.pdfs.push(file);
    } else if (looksLikeXml(file.bytes)) {
      try {
        const ubl = parseUbl(file.bytes);
        out.invoices.push({ read: saleFromUbl(file.filename, ubl), file, mimeType: 'application/xml', ubl });
      } catch (e) {
        if (!(e instanceof UblError)) throw e;
        failed(file, e.message);
      }
    } else {
      if (out.table) throw new ServiceError('validation', 'Kies één tabel (csv of Excel) per keer.');
      let table: ReturnType<typeof tableRows>;
      try {
        table = tableRows(file);
      } catch (e) {
        if (!(e instanceof BankFileError)) throw e;
        failed(file, e.message);
        continue;
      }
      const [header, ...rows] = table.rows;
      if (!header || header.cells.filter((c) => c.trim()).length < 3 || rows.length === 0) {
        failed(file, 'Dit is geen e-factuur (UBL), geen pdf en geen tabel met een titelrij en facturen.');
        continue;
      }
      const used = mapping ?? suggestMapping(header.cells);
      out.table = { filename: file.filename, header: header.cells.map((c) => c.trim().slice(0, 100)), mapping: used };
      out.missing = missingColumns(used);
      const mimeType = table.excel ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv';
      if (out.missing.length === 0) for (const r of salesFromTable(rows, used, table.excel)) out.invoices.push({ read: r, file, mimeType, ubl: null });
    }
  }
  if (out.invoices.length > MAX_INVOICES) throw new ServiceError('validation', `Lees hoogstens ${MAX_INVOICES} facturen per keer in.`);
  return out;
}

// ===== Deciding per invoice =====

type ContactRow = typeof contacts.$inferSelect;
interface Line {
  code: VatCodeDef;
  codeId: string;
  baseCents: number;
  vatCents: number;
}
interface Item {
  row: SalesImportRow;
  source: Source;
  contact: ContactRow | null;
  /** Items with the same key are the same new customer. */
  contactKey: string;
  /** The row this one is already in Daelder as. */
  existingId: string | null;
  /** VAT per code, when every line has a clear one. Always there for `booked`. */
  lines: Line[] | null;
  pdf: { filename: string; bytes: Uint8Array } | null;
}
interface Prepared {
  items: Item[];
  preview: SalesImportPreview;
  administration: typeof administrations.$inferSelect;
  revenueAccountId: string | null;
}

/** The customer by number, or by name when no number says otherwise. */
function findContact(all: readonly ContactRow[], c: ImportedInvoice['customer']): ContactRow | null {
  if (c.enterpriseNumber || c.vatId) {
    const hit = all.find((x) => (c.enterpriseNumber !== null && (x.enterpriseNumber === c.enterpriseNumber || x.vatId === `BE${c.enterpriseNumber}`)) || (c.vatId !== null && x.vatId === c.vatId));
    if (hit) return hit;
  }
  const name = normalizeCompanyName(c.name);
  const named = all.filter((x) => normalizeCompanyName(x.companyName) === name && !((c.vatId || c.enterpriseNumber) && (x.vatId || x.enterpriseNumber)));
  return named.length === 1 ? named[0]! : null;
}

async function prepare(tx: Tx, ctx: Ctx, sources: Sources, options: Options): Promise<Prepared> {
  await requireCountry(tx, ctx, 'BE', WHAT);
  const [adm] = await tx.select().from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!adm) throw notFound('Administratie');
  const mine = eq(contacts.administrationId, ctx.administrationId);
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (sources.missing.length) blockers.push(`Wijs eerst aan in welke kolom dit staat: ${sources.missing.join(', ')}.`);

  // The setting counts; without it the books start with their first entry.
  const [first] = await tx.select({ d: sql<string | null>`least(min(${journalEntries.date}), min(${journalEntries.vatDate}))::text` }).from(journalEntries).where(eq(journalEntries.administrationId, ctx.administrationId));
  const start = adm.bookkeepingStartDate ?? first?.d ?? null;
  if (!start) blockers.push('Vul eerst bij Instellingen de begindatum van de boekhouding in. Daaraan ziet Daelder welke facturen al in je vorige boekhouding staan.');
  const imports = await tx.select({ start: ledgerImports.periodStart, end: ledgerImports.periodEnd }).from(ledgerImports).where(eq(ledgerImports.administrationId, ctx.administrationId));
  const { isClosed } = await closedPeriods(tx, ctx);
  const books = { start: start ?? '0001-01-01', imported: imports, isClosed };

  const contactRows = await tx.select().from(contacts).where(mine);
  const codeRows = await loadVatCodes(tx, ctx.administrationId);
  const defs = vatCodeMap(codeRows.map(toDef));
  const codeId = new Map(codeRows.map((c) => [c.code, c.id]));
  const present = await tx
    .select({
      id: salesInvoices.id,
      number: salesInvoices.number,
      kind: salesInvoices.kind,
      invoiceDate: salesInvoices.invoiceDate,
      totalCents: salesInvoices.totalCents,
      contactId: salesInvoices.contactId,
      ledgerImportId: salesInvoices.ledgerImportId,
      salesImportId: salesInvoices.salesImportId,
      hasPdf: sql<boolean>`exists (select 1 from ${documents} d where d.administration_id = ${ctx.administrationId} and d.sales_invoice_id = ${sql.raw('"sales_invoices"."id"')} and d.kind = 'sales_pdf')`,
    })
    .from(salesInvoices)
    .where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.status, 'final')));
  const byNumber = new Map(present.map((p) => [p.number, p]));

  const accounts = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.type, 'revenue')));
  const revenue = accounts.filter((a) => !a.archivedAt).sort((a, b) => a.code.localeCompare(b.code));
  const account = options.revenueAccountId ? revenue.find((a) => a.id === options.revenueAccountId) : (revenue.find((a) => a.code === '700000') ?? revenue[0]);
  if (options.revenueAccountId && !account) throw new ServiceError('validation', 'Kies een omzetrekening.');

  const own = { vatId: adm.vatId, enterpriseNumber: adm.enterpriseNumber };
  const pdfNames = sources.pdfs.map((p) => p.filename);
  const usedPdfs = new Set<string>();
  const seen = new Set<string>();
  const now = today();
  let withoutDueDate = false;

  const items = sources.invoices.map((source): Item => {
    const { read: r, ubl } = source;
    const i = r.invoice;
    const row: SalesImportRow = {
      source: r.source,
      number: r.number,
      kind: i?.kind ?? null,
      invoiceDate: i?.invoiceDate ?? null,
      customer: i?.customer.name ?? null,
      newContact: false,
      subtotalCents: i?.subtotalCents ?? 0,
      vatCents: i?.vatCents ?? 0,
      totalCents: i?.totalCents ?? 0,
      openCents: 0,
      treatment: 'refused',
      reason: r.error,
      notes: [...r.notes],
      hasPdf: false,
      attention: false,
    };
    const item: Item = { row, source, contact: null, contactKey: '', existingId: null, lines: null, pdf: null };
    const refuse = (reason: string) => {
      row.treatment = 'refused';
      row.reason = reason;
      return item;
    };
    if (!i) return item;
    if (ubl) {
      const sameSeller = isSameParty(ubl.invoice.supplier, own);
      if (sameSeller !== true) {
        if (isSameParty(ubl.invoice.buyer, own)) return refuse('Dit is een factuur aan jou, dus een inkoop. Upload ze bij Inkoop.');
        return refuse(sameSeller === null ? 'De e-factuur of je Instellingen noemt geen ondernemingsnummer, dus het is niet zeker dat deze factuur van jou is.' : 'Deze factuur is van een andere onderneming.');
      }
    }
    if (seen.has(i.number)) return refuse('Dit factuurnummer staat twee keer in deze selectie.');
    seen.add(i.number);
    if (i.invoiceDate > now) return refuse('De factuurdatum ligt in de toekomst.');

    item.contact = findContact(contactRows, i.customer);
    item.contactKey = item.contact?.id ?? `${i.customer.enterpriseNumber ?? i.customer.vatId ?? normalizeCompanyName(i.customer.name)}`;
    row.newContact = item.contact === null;
    if (item.contact && i.customer.vatId && !item.contact.vatId) row.notes.push('Bij het contact staat nog geen btw-nummer. Vul het aan voor de klantenlisting.');
    const filename = pdfForInvoice(i.number, pdfNames);
    if (filename) usedPdfs.add(filename);
    item.pdf = (filename ? sources.pdfs.find((p) => p.filename === filename) : ubl?.pdf) ?? null;

    // The same invoice under its own number, or an open item of an imported year that only knew the number of the old program.
    let same = byNumber.get(i.number);
    const renamed = same ? undefined : byNumber.get(`${i.number}${EXPERTM_SUFFIX}`);
    if (renamed?.ledgerImportId && renamed.kind === i.kind && renamed.invoiceDate === i.invoiceDate && renamed.totalCents === i.totalCents) same = renamed;
    if (same && (same.kind !== i.kind || same.invoiceDate !== i.invoiceDate || same.totalCents !== i.totalCents)) return refuse('Dit factuurnummer bestaat al in Daelder, met een andere datum of een ander bedrag.');
    if (!same && item.contact) {
      const alike = present.filter((p) => p.ledgerImportId && p.kind === i.kind && p.contactId === item.contact!.id && p.invoiceDate === i.invoiceDate && p.totalCents === i.totalCents);
      if (alike.length > 1) return refuse('In een geïmporteerd boekjaar staan meerdere facturen van deze klant met deze datum en dit bedrag. Het is niet duidelijk welke dit is.');
      same = alike[0];
      if (same) row.notes.push(`Staat in het geïmporteerde boekjaar als ${same.number}.`);
    }
    if (same) {
      item.existingId = same.id;
      row.newContact = false;
      row.treatment = 'existing';
      // An invoice made here has a PDF of its own.
      row.hasPdf = item.pdf !== null && !same.hasPdf && (same.ledgerImportId ?? same.salesImportId) !== null;
      return item;
    }
    row.hasPdf = item.pdf !== null;
    if (!i.dueDate && i.kind === 'invoice') withoutDueDate = true;

    // ----- VAT codes: only needed for an invoice that is booked, but kept with every invoice that has clear ones -----
    const buyer = { vatId: item.contact?.vatId ?? i.customer.vatId, countryCode: item.contact?.countryCode ?? i.customer.countryCode ?? 'BE' };
    const choices = i.vatLines.filter((l) => l.baseCents !== 0 || l.vatCents !== 0).map((l) => ({ l, choice: salesVatCode(l, buyer, options.zeroVatCode ?? null) }));
    const wrong = choices.find((c) => c.choice.code === null || !defs.has(c.choice.code));
    if (!wrong) item.lines = choices.map(({ l, choice }) => ({ code: defs.get(choice.code!)!, codeId: codeId.get(choice.code!)!, baseCents: l.baseCents, vatCents: l.vatCents }));

    if (inTheBooks(i.invoiceDate, books)) {
      row.openCents = i.openCents ?? 0;
      row.treatment = row.openCents > 0 ? 'open' : 'reference';
      return item;
    }

    // ----- Booked -----
    if (wrong) return refuse(wrong.choice.error ?? `Btw-code ${wrong.choice.code} bestaat niet in deze administratie.`);
    if (!account) return refuse('Er is geen omzetrekening om op te boeken.');
    const lines = coreLines(item.lines!, account.id);
    const relevant = ['buyer_vat_id', 'buyer_country', 'vat_date', 'vat_code', 'negative_base'];
    const errors = validateFinalization({
      country: 'BE',
      kind: i.kind,
      invoiceDate: i.invoiceDate,
      deliveryDate: i.deliveryDate,
      seller: { name: 'x', addressLine1: 'x', postalCode: 'x', city: 'x', countryCode: 'BE', vatId: adm.vatId, kvkNumber: null, enterpriseNumber: adm.enterpriseNumber },
      buyer: { name: i.customer.name, addressLine1: 'x', postalCode: 'x', city: 'x', ...buyer },
      lines,
      codes: defs,
    }).filter((e) => relevant.includes(e.code));
    if (errors.length) return refuse(errors.map((e) => e.message).join(' '));
    let vatDate: string;
    try {
      vatDate = invoiceVatDate({ kind: i.kind, invoiceDate: i.invoiceDate, deliveryDate: i.deliveryDate, lines, codes: defs });
    } catch (e) {
      return refuse((e as Error).message);
    }
    const inReturn = item.lines!.some((l) => l.code.baseRubric !== null);
    if (isClosed(i.invoiceDate, false) || isClosed(vatDate, inReturn)) return refuse('De periode is afgesloten of de btw-aangifte is gemaakt, en deze factuur staat niet in de boeken. Boek de correctie in een open periode met een memoriaalboeking.');
    row.treatment = 'booked';
    if ((i.openCents ?? i.totalCents) < i.totalCents) row.notes.push('Een betaling koppel je na het inlezen bij Bank.');
    return item;
  });

  await flagDirectReceipts(tx, ctx, adm, items);

  // ----- Numbers that the app itself would give out later -----
  const ahead = new Map<string, number>();
  for (const { row, source } of items) {
    if (row.treatment === 'existing' || row.treatment === 'refused') continue;
    const date = source.read.invoice!.invoiceDate;
    const key = invoiceSeriesKey(adm.invoiceNumberFormat, date);
    // No invoice is made here any more in a year from before the start.
    if (key !== 'all' && key < books.start.slice(0, 4)) continue;
    const value = seriesValue(adm.invoiceNumberFormat, date, row.number!);
    if (value !== null) ahead.set(key, Math.max(ahead.get(key) ?? 0, value));
  }
  for (const [key, highest] of ahead) {
    const [seq] = await tx.select({ next: numberSequences.nextValue }).from(numberSequences).where(and(eq(numberSequences.administrationId, ctx.administrationId), eq(numberSequences.kind, 'sales_invoice'), eq(numberSequences.seriesKey, key)));
    if ((seq?.next ?? 1) <= highest) blockers.push(`Deze facturen gebruiken nummers die Daelder zelf nog zou geven${key === 'all' ? '' : ` in ${key}`}. Zet bij Instellingen het volgende factuurnummer eerst op ${highest + 1} of hoger, of kies een ander nummerformaat.`);
  }

  const unused = pdfNames.filter((n) => !usedPdfs.has(n));
  if (unused.length) warnings.push(`Bij ${unused.length === 1 ? 'deze pdf hoort' : 'deze pdf’s hoort'} geen factuur in de selectie, of niet precies één. Zet het factuurnummer in de bestandsnaam: ${unused.slice(0, 10).join(', ')}${unused.length > 10 ? ` en nog ${unused.length - 10}` : ''}.`);
  if (withoutDueDate) warnings.push('Voor facturen zonder vervaldatum rekent Daelder met de betaaltermijn van de klant of van je Instellingen.');
  if (items.some((x) => x.row.treatment === 'booked')) warnings.push('Kijk na of de facturen die geboekt worden niet al op een andere manier in de boeken staan, bijvoorbeeld met een memoriaalboeking.');

  const years = new Map<string, SalesImportPreview['years'][number]>();
  for (const { row } of items) {
    if (row.treatment === 'refused') continue;
    const year = row.invoiceDate!.slice(0, 4);
    const y = years.get(year) ?? { year, invoices: 0, creditNotes: 0, subtotalCents: 0, vatCents: 0, totalCents: 0 };
    const sign = row.kind === 'credit_note' ? -1 : 1;
    y[sign === 1 ? 'invoices' : 'creditNotes']++;
    y.subtotalCents += sign * row.subtotalCents;
    y.vatCents += sign * row.vatCents;
    y.totalCents += sign * row.totalCents;
    years.set(year, y);
  }
  const rows = items.map((x) => x.row);
  const token = createHash('sha256').update(JSON.stringify([ctx.administrationId, start, account?.id, options.zeroVatCode, sources.table?.mapping, rows])).digest('hex');
  return {
    items,
    administration: adm,
    revenueAccountId: account?.id ?? null,
    preview: { token, bookkeepingStart: start, rows, years: [...years.values()].sort((a, b) => a.year.localeCompare(b.year)), blockers, warnings, table: sources.table },
  };
}

/** One line per VAT code, with the amount of the old invoice as price. */
function coreLines(lines: readonly Line[], revenueAccountId: string, description = 'x'): InvoiceLineInput[] {
  return lines.map((l) => ({ description, quantityMilli: 1000, unitPriceCents: l.baseCents, vatCode: l.code.code, revenueAccountId }));
}

function dueDateOf(i: ImportedInvoice, contact: Pick<ContactRow, 'paymentTermDays'> | null, adm: typeof administrations.$inferSelect): string {
  return i.dueDate ?? (i.kind === 'credit_note' ? i.invoiceDate : addDays(i.invoiceDate, contact?.paymentTermDays ?? adm.defaultPaymentTermDays));
}

/** A receipt that is already booked as revenue would count twice with its invoice (B123): the user has to pick that one. */
async function flagDirectReceipts(tx: Tx, ctx: Ctx, adm: typeof administrations.$inferSelect, items: readonly Item[]): Promise<void> {
  const booked = items.filter((x) => x.row.treatment === 'booked' && x.row.kind === 'invoice').map((x) => ({ x, i: x.source.read.invoice!, dueDate: dueDateOf(x.source.read.invoice!, x.contact, adm) }));
  if (booked.length === 0) return;
  const windows = booked.map((b) => directReceiptWindow({ invoiceDate: b.i.invoiceDate, dueDate: b.dueDate }));
  const receipts = await directlyBooked(tx, ctx, 'revenue', windows.map((w) => w.from).sort()[0]!, windows.map((w) => w.to).sort().at(-1)!);
  if (receipts.length === 0) return;
  for (const { x, i, dueDate } of booked) {
    const hit = findDirectReceipt({ invoiceDate: i.invoiceDate, dueDate, totalCents: i.totalCents, customerName: i.customer.name, customerIbans: await ibansOf(tx, ctx, x.contact?.id ?? null) }, receipts);
    if (!hit) continue;
    x.row.attention = true;
    x.row.notes.push(`De ontvangst van ${formatDateNl(hit.bookingDate)} van ${formatEuro(hit.amountCents)} is al rechtstreeks als omzet geboekt en lijkt bij deze factuur te horen. Boek die bankboeking eerst tegen, anders tellen de omzet en de btw dubbel.`);
  }
}

// ===== Preview =====

/** What an import would do with these files. Writes nothing, so every role may see it. */
export async function previewSalesImport(ctx: Ctx, input: z.input<typeof previewSalesImportInput>): Promise<SalesImportPreview> {
  const { files, ...options } = parseInput(previewSalesImportInput, input);
  limitUploads(ctx);
  return inUploadTurn(ctx, async () => {
    const sources = readSources(files, options.mapping);
    return read(ctx, async (tx) => (await prepare(tx, ctx, sources, options)).preview);
  });
}

// ===== Import =====

/** The first day that takes an entry again: after the closed years and the imported ones. */
async function firstOpenDay(tx: Tx, ctx: Ctx, start: string): Promise<string> {
  const r = await tx.execute<{ d: string }>(sql`
    select greatest(${start}::date,
      (select max(${periodLocks.endDate}) + 1 from ${periodLocks} where administration_id = ${ctx.administrationId} and kind = 'full' and released_at is null),
      (select max(${ledgerImports.periodEnd}) + 1 from ${ledgerImports} where administration_id = ${ctx.administrationId}))::text as d`);
  return r.rows[0]!.d;
}

/** The account that holds the unpaid invoices of the old books, with its balance. */
async function openAccount(tx: Tx, ctx: Ctx, id: string | undefined): Promise<{ id: string; label: string; balanceCents: number }> {
  const [a] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), id ? eq(ledgerAccounts.id, id) : eq(ledgerAccounts.code, OLD_DEBTORS_CODE)));
  if (!a) throw new ServiceError('validation', 'Kies de rekening waarop de openstaande facturen in je beginbalans staan. Zonder dat bedrag in de beginbalans kunnen openstaande facturen uit de vorige boekhouding niet worden gekoppeld.');
  const [bank] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(and(eq(bankAccounts.administrationId, ctx.administrationId), eq(bankAccounts.ledgerAccountId, a.id)));
  if (a.type !== 'asset' || a.systemRole || bank) throw new ServiceError('validation', `Rekening ${a.code} ${a.name} kan geen openstaande facturen uit de beginbalans bevatten. Kies een gewone activarekening, meestal ${OLD_DEBTORS_CODE}.`);
  const r = await tx.execute<{ s: string }>(sql`select coalesce(sum(amount_cents), 0)::text as s from journal_lines where administration_id = ${ctx.administrationId} and ledger_account_id = ${a.id}`);
  return { id: a.id, label: `${a.code} ${a.name}`, balanceCents: Number(r.rows[0]!.s) };
}

/**
 * Imports the chosen invoices, all or none. Through MCP only what needs no entry: making invoices final and posting a
 * memoriaal happen in the app (PLAN.md 8).
 */
export async function importSalesInvoices(ctx: Ctx, input: z.input<typeof importSalesInvoicesInput>): Promise<SalesImportResult> {
  const { files, idempotencyKey, ...data } = parseInput(importSalesInvoicesInput, input);
  limitUploads(ctx);
  return inUploadTurn(ctx, async () => {
    await requirePermission(ctx, 'sales_invoice.import');
    const sources = readSources(files, data.mapping);
    const hashes = files.map((f) => createHash('sha256').update(f.bytes).digest('hex'));
    return mutate(ctx, { action: 'sales_invoice.import', entityType: 'sales_invoice_import', input: { ...data, files: hashes }, idempotencyKey }, async (tx) => {
      // Same lock order as every booking: the shared period guard before any row lock.
      await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
      const prepared = await prepare(tx, ctx, sources, data);
      const { preview, administration: adm } = prepared;
      if (preview.token !== data.token) throw new ServiceError('conflict', 'De bestanden, de keuzes of de boekhouding zijn veranderd sinds het voorbeeld. Bekijk het voorbeeld opnieuw.');
      if (preview.blockers.length) throw new ServiceError('validation', preview.blockers.join(' '));
      const wanted = new Set(data.numbers);
      const chosen = prepared.items.filter((x) => x.row.number !== null && x.row.treatment !== 'refused' && wanted.has(x.row.number));
      if (chosen.length !== wanted.size) throw new ServiceError('validation', 'Een gekozen factuur staat niet in het voorbeeld of is daar geweigerd.');

      for (const x of chosen) {
        const { row } = x;
        const open = data.open[row.number!];
        if (open === undefined || (row.treatment !== 'reference' && row.treatment !== 'open')) continue;
        if (open > row.totalCents) throw new ServiceError('validation', `Factuur ${row.number}: er kan niet meer openstaan dan het totaal.`);
        row.openCents = open;
        row.treatment = open > 0 ? 'open' : 'reference';
      }
      if (ctx.source === 'mcp' && chosen.some((x) => x.row.treatment === 'open' || x.row.treatment === 'booked')) {
        throw new ServiceError('validation', 'Facturen die geboekt worden of nog openstaan, leest de gebruiker zelf in, in de app bij Verkoop. Kies hier alleen facturen met treatment reference of existing.');
      }
      const result = await write(tx, ctx, prepared, chosen, adm, data.openAccountId);
      return { result, entityId: result.importId, summary: { reference: result.reference, open: result.open, booked: result.booked, pdfs: result.pdfs, contactsCreated: result.contactsCreated } };
    });
  });
}

async function write(tx: Tx, ctx: Ctx, prepared: Prepared, chosen: readonly Item[], adm: typeof administrations.$inferSelect, openAccountId: string | undefined): Promise<SalesImportResult> {
  const result: SalesImportResult = { importId: null, reference: 0, open: 0, booked: 0, pdfs: 0, contactsCreated: 0, openEntryId: null };
  const addPdf = async (invoiceId: string, x: Item) => {
    if (!x.pdf || !x.row.hasPdf) return;
    const d = await storeDocument(tx, ctx, { kind: 'sales_pdf', filename: x.pdf.filename, mimeType: 'application/pdf', bytes: x.pdf.bytes, salesInvoiceId: invoiceId });
    if (d.salesInvoiceId !== invoiceId) throw new ServiceError('validation', `De pdf van factuur ${x.row.number} is al bewaard bij een ander stuk. Haal ze uit de selectie.`);
    result.pdfs++;
  };
  for (const x of chosen) if (x.existingId) await addPdf(x.existingId, x);
  const order = { reference: 0, open: 0, booked: 1 } as Record<string, number>;
  const fresh = chosen
    .filter((x) => !x.existingId)
    .map((x) => ({ ...x, invoice: x.source.read.invoice! }))
    // The old books first, and invoices before the credit notes that name them.
    .sort((a, b) => order[a.row.treatment]! - order[b.row.treatment]! || Number(a.invoice.kind === 'credit_note') - Number(b.invoice.kind === 'credit_note') || a.invoice.invoiceDate.localeCompare(b.invoice.invoiceDate) || a.invoice.number.localeCompare(b.invoice.number));
  if (fresh.length === 0) return result;

  const [imported] = await tx.insert(salesInvoiceImports).values({ administrationId: ctx.administrationId, invoiceCount: fresh.length, createdByUserId: ctx.userId, createdVia: ctx.source }).returning({ id: salesInvoiceImports.id });
  result.importId = imported!.id;

  // ----- Customers -----
  const people = new Map<string, ContactRow>();
  for (const x of fresh) {
    if (people.has(x.contactKey)) continue;
    let contact = x.contact;
    if (contact && !contact.isCustomer) [contact] = (await tx.update(contacts).set({ isCustomer: true }).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, contact.id))).returning()) as [ContactRow];
    if (!contact) {
      const c = x.invoice.customer;
      [contact] = (await tx
        .insert(contacts)
        .values({ administrationId: ctx.administrationId, isCustomer: true, isSupplier: false, companyName: c.name, vatId: c.vatId, enterpriseNumber: c.enterpriseNumber, countryCode: c.countryCode ?? 'BE', addressLine1: c.addressLine1, addressLine2: c.addressLine2, postalCode: c.postalCode, city: c.city })
        .returning()) as [ContactRow];
      result.contactsCreated++;
    }
    people.set(x.contactKey, contact!);
  }

  const seller: SellerSnapshot = {
    name: adm.legalName ?? adm.name,
    addressLine1: adm.addressLine1,
    addressLine2: adm.addressLine2,
    postalCode: adm.postalCode,
    city: adm.city,
    countryCode: adm.countryCode,
    kvkNumber: adm.kvkNumber,
    ...belgianSeller(adm),
    vatId: adm.vatId,
    iban: adm.iban,
    email: adm.email,
    phone: adm.phone,
    invoiceFooter: adm.invoiceFooter,
    logoDocumentId: adm.logoDocumentId,
  };
  const accounts = await tx.select({ id: ledgerAccounts.id, systemRole: ledgerAccounts.systemRole }).from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId));
  const debtors = accounts.find((a) => a.systemRole === 'debtors')?.id;
  const vatPayable = accounts.find((a) => a.systemRole === 'vat_payable')?.id;
  if (!debtors || !vatPayable) throw new ServiceError('validation', 'De rekeningen Handelsdebiteuren en Verschuldigde btw ontbreken.');

  const openLines: { id: string; cents: number; number: string }[] = [];
  const sourceIds = new Map<FileInput, string>();
  const codes = new Map(fresh.flatMap((x) => x.lines ?? []).map((l) => [l.code.code, l.code]));

  // ----- What customers still owe moves from the opening balance to its invoices -----
  const bookOpen = async () => {
    if (openLines.length === 0) return;
    const from = await openAccount(tx, ctx, openAccountId);
    const sum = openLines.reduce((n, l) => n + l.cents, 0);
    if (sum < Math.min(0, from.balanceCents) || sum > Math.max(0, from.balanceCents)) {
      throw new ServiceError('validation', `De openstaande facturen zijn samen ${formatEuro(sum)}, maar op ${from.label} staat ${formatEuro(from.balanceCents)}. Kijk na welke facturen nog openstaan, of verbeter eerst de beginbalans.`);
    }
    const draft = await insertManualEntryDraft(tx, ctx, {
      date: await firstOpenDay(tx, ctx, prepared.preview.bookkeepingStart!),
      description: 'Openstaande verkoopfacturen uit het vorige programma',
      lines: [
        ...openLines.map((l) => ({ ledgerAccountId: debtors, amountCents: l.cents, description: `Factuur ${l.number}`, vatCodeId: null, salesInvoiceId: l.id, purchaseDocumentId: null })),
        ...(sum === 0 ? [] : [{ ledgerAccountId: from.id, amountCents: -sum, description: null, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null }]),
      ],
    });
    result.openEntryId = (await postDraft(tx, ctx, draft)).posted.id;
    openLines.length = 0;
  };

  for (const x of fresh) {
    const { invoice: i, row } = x;
    // A credit note that is booked can lower an open amount of the old books.
    if (row.treatment === 'booked') await bookOpen();
    const contact = people.get(x.contactKey)!;
    if (!sourceIds.has(x.source.file)) sourceIds.set(x.source.file, (await storeDocument(tx, ctx, { kind: 'ledger_file', filename: x.source.file.filename, mimeType: x.source.mimeType, bytes: x.source.file.bytes })).id);
    let credited: { id: string; number: string; invoiceDate: string } | null = null;
    if (i.creditedNumber) {
      const [orig] = await tx
        .select({ id: salesInvoices.id, number: salesInvoices.number, invoiceDate: salesInvoices.invoiceDate })
        .from(salesInvoices)
        .where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.number, i.creditedNumber), eq(salesInvoices.kind, 'invoice'), eq(salesInvoices.contactId, contact.id)));
      if (orig) credited = { ...orig, number: orig.number! };
    }
    const buyer: BuyerSnapshot = {
      companyName: i.customer.name,
      attention: null,
      addressLine1: i.customer.addressLine1,
      addressLine2: i.customer.addressLine2,
      postalCode: i.customer.postalCode,
      city: i.customer.city,
      countryCode: i.customer.countryCode ?? contact.countryCode,
      vatId: i.customer.vatId,
      kvkNumber: null,
      enterpriseNumber: i.customer.enterpriseNumber,
    };
    const perCode = new Map<string, VatSnapshot['perCode'][number]>();
    for (const l of x.lines ?? []) {
      const t = perCode.get(l.code.code);
      if (t) {
        t.baseCents += l.baseCents;
        t.vatCents += l.vatCents;
      } else perCode.set(l.code.code, { code: l.code.code, name: l.code.name, rateBps: l.code.rateBps, mechanism: l.code.mechanism, baseCents: l.baseCents, vatCents: l.vatCents, note: l.code.invoiceNote });
    }
    const final = {
      status: 'final',
      number: i.number,
      dueDate: dueDateOf(i, contact, adm),
      subtotalCents: i.subtotalCents,
      vatCents: i.vatCents,
      totalCents: i.totalCents,
      sellerSnapshot: seller,
      buyerSnapshot: buyer,
      vatSnapshot: { perCode: [...perCode.values()], credited: credited && { number: credited.number, invoiceDate: credited.invoiceDate } } satisfies VatSnapshot,
      finalizedAt: new Date(),
      finalizedByUserId: ctx.userId,
    };
    const treatment = row.treatment as 'reference' | 'open' | 'booked';
    const notes = [i.creditedNumber && !credited ? `Creditnota van factuur ${i.creditedNumber}, die hier niet staat.` : null, treatment === 'booked' ? null : i.description].filter(Boolean).join('\n') || null;
    const [created] = await tx
      .insert(salesInvoices)
      .values({
        administrationId: ctx.administrationId,
        kind: i.kind,
        contactId: contact.id,
        creditedInvoiceId: credited?.id ?? null,
        invoiceDate: i.invoiceDate,
        deliveryDate: i.deliveryDate,
        reference: i.reference,
        notes,
        salesImportId: result.importId,
        importTreatment: treatment,
        sourceDocumentId: sourceIds.get(x.source.file)!,
        ...(treatment === 'booked' ? {} : { isImported: true, ...final }),
      })
      .returning({ id: salesInvoices.id });
    const id = created!.id;
    result[treatment]++;
    if (treatment === 'open') openLines.push({ id, cents: i.kind === 'credit_note' ? -row.openCents : row.openCents, number: i.number });
    if (treatment === 'booked') {
      const lines = x.lines!;
      const revenueAccountId = prepared.revenueAccountId!;
      const core = coreLines(lines, revenueAccountId, i.description ?? 'Volgens factuur');
      await tx.insert(salesInvoiceLines).values(core.map((l, n) => ({ administrationId: ctx.administrationId, invoiceId: id, position: n + 1, description: l.description, quantityMilli: l.quantityMilli, unitPriceCents: l.unitPriceCents, lineTotalCents: l.unitPriceCents, vatCodeId: lines[n]!.codeId, vatRateBps: lines[n]!.code.rateBps, revenueAccountId })));
      await tx.update(salesInvoices).set(final).where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.id, id)));
      const originalOpenCents = credited ? ((await openAmounts(tx, ctx.administrationId, [credited.id])).get(credited.id) ?? 0) : 0;
      const entry = importedSalesEntry({ kind: i.kind, lines: lines.map((l) => ({ accountId: revenueAccountId, vatCode: l.code.code, baseCents: l.baseCents, vatCents: l.vatCents })), codes, accounts: { debtors, vatPayable }, originalOpenCents });
      const codeIds = new Map(lines.map((l) => [l.code.code, l.codeId]));
      await insertJournalEntry(tx, ctx.administrationId, {
        date: i.invoiceDate,
        vatDate: invoiceVatDate({ kind: i.kind, invoiceDate: i.invoiceDate, deliveryDate: i.deliveryDate, lines: core, codes }),
        description: `${i.kind === 'credit_note' ? 'Creditnota' : 'Factuur'} ${i.number} ${contact.companyName}`.slice(0, 500),
        sourceType: 'sales_invoice',
        salesInvoiceId: id,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: entry.map((l) => ({
          ledgerAccountId: l.accountId,
          amountCents: l.amountCents,
          vatCodeId: l.vatCode ? (codeIds.get(l.vatCode) ?? null) : null,
          vatRubric: l.vatRubric ?? null,
          vatComponent: l.vatComponent ?? null,
          contactId: l.accountId === debtors ? contact.id : null,
          salesInvoiceId: l.openItem === 'self' ? id : l.openItem === 'original' ? credited!.id : null,
        })),
      });
    }
    await addPdf(id, x);
  }

  await bookOpen();
  return result;
}

export const SALES_IMPORT_COLUMNS = TABLE_COLUMN_KEYS.map((key) => ({ key, label: TABLE_COLUMNS[key].label }));
