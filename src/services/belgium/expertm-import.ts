import { gunzipSync, gzipSync } from 'node:zlib';
import { and, eq, isNotNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  EXPERTM_SUFFIX,
  type ExpertmDossier,
  ExpertmError,
  type ExpertmPlan,
  type PlannedEntry,
  accountTypeOf,
  compareTrialBalance,
  expertmYears,
  parseExpertm,
  parseTrialBalance,
  planExpertm,
  suggestExpertmAccounts,
  suggestedYears,
  vatHistory,
} from '@/core/belgium/expertm';
import { splitPeriodWarning } from '@/core/belgium/split-period';
import { isValidEnterpriseNumber, isValidVatId, normalizeEnterpriseNumber } from '@/core/belgium/identifiers';
import { seriesValue } from '@/core/belgium/sales-import';
import { closesAtYearEnd } from '@/core/legal-form-profiles';
import { formatEuro } from '@/core/money';
import { addDays, formatDateNl, invoiceSeriesKey } from '@/core/sales-invoice';
import { type AccountType } from '@/core/seed-data';
import { today } from '@/core/today';
import { isValidIban } from '@/core/xaf';
import { insertJournalEntry } from '@/db/journal-store';
import { administrations, bankAccounts, contacts, documents, filedAccounts, journalEntries, ledgerAccounts, ledgerImports, numberSequences, purchaseDocuments, salesInvoices } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type ConversionError, ExchangeError, MAX_BACKUP_BYTES, MAX_RECORD_BYTES, conversion, converterRuns, forget, handOver, isSqlServerBackup } from '@/lib/expertm-exchange';
import { getStorage } from '@/lib/storage';
import { type Ctx, ServiceError, notFound } from '../context';
import { requireCountry } from '../country';
import { storeDocument } from '../documents';
import { loadProfile } from '../legal-form';
import { accountTargetSchema } from '../ledger-import';
import { mutate, parseInput, read, requirePermission } from '../run';
import { inUploadTurn, inUserTurn, limitUploads } from '../upload-limit';

/**
 * Past financial years from Expert/M Plus (docs/beslissingen-belgie.md BE57 to BE59, docs/expertm.md). The user uploads the
 * backup of a dossier, a separate container turns it into records (docker/expertm), and the records are kept as a
 * document. The preview shows what a run of years becomes; confirm books it as one ledger import, with the rules of the
 * XAF import: all or nothing, once, and read-only afterwards. Not via MCP, like that import. Invoices that were paid are
 * listed without a booking (BE62), and an import from before that can still get them.
 */

const WHAT = 'De import uit Expert/M';
const RECORDS_MIME = 'application/gzip';
const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;
const MAX_LISTED = 200;

const FAILED: Record<ConversionError, string> = {
  version: 'Deze back-up komt van een nieuwere SQL Server dan de omzetter. Werk Daelder bij, of laat de back-up maken op SQL Server 2022 of ouder.',
  backup: 'Dit is geen leesbare back-up van een dossier. Neem het bestand Exp_<dossier>.bak uit de map Epp van het dossier en probeer het opnieuw.',
  structure: 'Deze back-up is geen dossier van Expert/M Plus, of van een versie die Daelder nog niet kent.',
  size: 'Dit dossier is te groot voor de omzetter.',
  cents: 'In dit dossier staan bedragen met delen van een cent. Zo\'n dossier kan Daelder niet overnemen.',
  space: 'Er is te weinig schijfruimte om de back-up om te zetten.',
};

// ===== Schemas =====

const yearsInput = { documentId: z.uuid(), firstYear: z.number().int().optional(), lastYear: z.number().int().optional() };
export const previewExpertmInput = z.object(yearsInput).strict();

export const compareExpertmInput = z.object({ documentId: z.uuid(), firstYear: z.number().int(), lastYear: z.number().int(), year: z.number().int(), xml: z.string().min(1).max(5 * 1024 * 1024) }).strict();

export const confirmExpertmInput = z
  .object({
    documentId: z.uuid(),
    firstYear: z.number().int(),
    lastYear: z.number().int(),
    /** Account in Expert/M to where it goes. Every account in use must be there. */
    accountMapping: z.record(z.string().regex(/^\d{1,10}$/), accountTargetSchema),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

const cents = z.number().int();
const suggestionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), ledgerAccountId: z.uuid(), code: z.string(), name: z.string() }),
  z.object({ kind: z.literal('new'), code: z.string(), name: z.string(), type: z.enum(ACCOUNT_TYPES) }),
]);

export const expertmPreviewSchema = z.object({
  documentId: z.uuid(),
  filename: z.string(),
  program: z.string().nullable(),
  companyName: z.string().nullable(),
  years: z.array(z.object({ id: z.number().int(), label: z.string(), from: z.string(), to: z.string(), closed: z.boolean(), over: z.boolean(), documents: z.number().int(), lines: z.number().int(), resultCents: cents })),
  /** Null when no year of the dossier is over. */
  selection: z.object({ firstYear: z.number().int(), lastYear: z.number().int(), periodStart: z.string(), periodEnd: z.string() }).nullable(),
  counts: z.object({ entries: z.number().int(), relations: z.number().int(), openItems: z.number().int(), listedItems: z.number().int() }),
  accounts: z.array(z.object({ code: z.string(), name: z.string(), type: z.enum(ACCOUNT_TYPES), documents: z.enum(['debtors', 'creditors']).nullable(), openingCents: cents, debitCents: cents, creditCents: cents, closingCents: cents, suggestion: suggestionSchema })),
  openItems: z.array(z.object({ side: z.enum(['debtors', 'creditors']), relationName: z.string().nullable(), number: z.string(), date: z.string(), totalCents: cents, openCents: cents })),
  vatReturns: z.number().int(),
  blockers: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type ExpertmPreview = z.infer<typeof expertmPreviewSchema>;

export const expertmResultSchema = z.object({
  ledgerImportId: z.uuid(),
  periodStart: z.string(),
  periodEnd: z.string(),
  entryCount: z.number().int(),
  accountsCreated: z.number().int(),
  contactsCreated: z.number().int(),
  contactsMatched: z.number().int(),
  salesInvoicesImported: z.number().int(),
  purchaseDocumentsImported: z.number().int(),
  /** Invoices and credit notes that are no open item, without a booking of their own. */
  salesInvoicesListed: z.number().int(),
  purchaseDocumentsListed: z.number().int(),
  bankAccountsCreated: z.number().int(),
  bookkeepingStartDate: z.string(),
  warnings: z.array(z.string()),
});
export type ExpertmResult = z.infer<typeof expertmResultSchema>;

export type ExpertmUpload = { kind: 'job'; job: string } | { kind: 'document'; documentId: string };
export type ExpertmProgress = { state: 'waiting'; converterRuns: boolean } | { state: 'done'; documentId: string };

export interface ExpertmHistory {
  /** Paid invoices of these years that are not in the lists yet: the import was done before Daelder took them along. */
  notListed: { sales: number; purchases: number };
  /** The years of the dossier that were imported. */
  years: { label: string; from: string; to: string }[];
  vatReturns: { label: string; date: string | null; final: boolean; dueCents: number; refundCents: number }[];
}

// ===== The file =====

const invalid = (e: unknown): never => {
  if (e instanceof ExpertmError) throw new ServiceError('validation', e.message);
  throw e;
};

/** The records as text, from a file that may be packed. */
function unpack(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  try {
    return new Uint8Array(gunzipSync(bytes, { maxOutputLength: MAX_RECORD_BYTES }));
  } catch {
    throw new ServiceError('validation', 'Het bestand is beschadigd of te groot.');
  }
}

function parse(records: Uint8Array): ExpertmDossier {
  try {
    return parseExpertm(records);
  } catch (e) {
    return invalid(e);
  }
}

async function keepRecords(ctx: Ctx, records: Uint8Array, filename: string): Promise<string> {
  const dossier = parse(records);
  return mutate(ctx, { action: 'expertm.upload', entityType: 'document', input: { filename, size: records.byteLength } }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', WHAT);
    const doc = await storeDocument(tx, ctx, { kind: 'ledger_file', filename, mimeType: RECORDS_MIME, bytes: new Uint8Array(gzipSync(records)) });
    if (doc.kind !== 'ledger_file') throw new ServiceError('validation', 'Dit bestand is al als ander soort document opgeslagen.');
    return { result: doc.id, entityId: doc.id, summary: { years: dossier.years.length, entries: dossier.entries.length } };
  });
}

async function collect(chunks: AsyncIterable<Uint8Array>, max: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const c of chunks) {
    size += c.byteLength;
    if (size > max) throw new ServiceError('validation', 'Het bestand is te groot.');
    parts.push(c);
  }
  return new Uint8Array(Buffer.concat(parts));
}

/** The first bytes tell what the file is; they are passed on with the rest. */
async function peek(source: AsyncIterable<Uint8Array>): Promise<{ start: Uint8Array; all: AsyncIterable<Uint8Array> }> {
  const it = source[Symbol.asyncIterator]();
  const first: Uint8Array[] = [];
  let size = 0;
  while (size < 8) {
    const r = await it.next();
    if (r.done) break;
    first.push(r.value);
    size += r.value.byteLength;
  }
  const start = new Uint8Array(Buffer.concat(first));
  return {
    start,
    all: (async function* () {
      yield start;
      for (let r = await it.next(); !r.done; r = await it.next()) yield r.value;
    })(),
  };
}

/** Takes a backup for the converter, or records that were converted elsewhere. The file is never whole in memory when it is a backup. */
export async function uploadExpertmFile(ctx: Ctx, input: { filename: string; chunks: AsyncIterable<Uint8Array> }): Promise<ExpertmUpload> {
  await requirePermission(ctx, 'expertm.upload');
  await read(ctx, (tx) => requireCountry(tx, ctx, 'BE', WHAT));
  limitUploads(ctx);
  const filename = input.filename.trim().slice(0, 200) || 'dossier.bak';
  return inUserTurn(ctx, 'expertm', 1, async () => {
    const { start, all } = await peek(input.chunks);
    if (start.byteLength === 0) throw new ServiceError('validation', 'Het bestand is leeg.');
    if (!isSqlServerBackup(start)) {
      return { kind: 'document' as const, documentId: await inUploadTurn(ctx, async () => keepRecords(ctx, unpack(await collect(all, MAX_RECORD_BYTES)), filename)) };
    }
    if (!(await converterRuns())) throw new ServiceError('validation', 'De omzetter voor Expert/M draait niet. Start hem eerst (zie de uitleg hierboven) en kies het bestand daarna opnieuw.');
    try {
      return { kind: 'job' as const, job: await handOver(ctx.administrationId, all) };
    } catch (e) {
      if (!(e instanceof ExchangeError)) throw e;
      if (e.reason === 'too_large') throw new ServiceError('validation', `De back-up is groter dan ${MAX_BACKUP_BYTES / 1024 ** 3} GB.`);
      if (e.reason === 'space') throw new ServiceError('validation', FAILED.space);
      throw new ServiceError('rate_limited', 'De omzetter is bezig met andere dossiers. Probeer het over enkele minuten opnieuw.');
    }
  });
}

/** Whether a backup is converted yet; when it is, its records are kept and the files of the converter go. */
export async function expertmProgress(ctx: Ctx, input: { job: string; filename: string }): Promise<ExpertmProgress> {
  const { job, filename } = parseInput(z.object({ job: z.uuid(), filename: z.string().max(255) }).strict(), input);
  await requirePermission(ctx, 'expertm.upload');
  return inUserTurn(ctx, 'expertm', 1, async () => {
    let c: Awaited<ReturnType<typeof conversion>>;
    try {
      c = await conversion(ctx.administrationId, job);
    } catch (e) {
      if (!(e instanceof ExchangeError)) throw e;
      await forget(ctx.administrationId, job);
      throw new ServiceError('validation', FAILED.size);
    }
    if (c.state === 'waiting') return { state: 'waiting', converterRuns: await converterRuns() };
    if (c.state === 'gone') throw new ServiceError('not_found', 'De omgezette back-up is er niet meer. Kies het bestand opnieuw.');
    if (c.state === 'failed') {
      await forget(ctx.administrationId, job);
      throw new ServiceError('validation', FAILED[c.error]);
    }
    const documentId = await keepRecords(ctx, c.bytes, filename.trim() || 'dossier.bak');
    await forget(ctx.administrationId, job);
    return { state: 'done', documentId };
  });
}

export async function expertmConverterRuns(): Promise<boolean> {
  return converterRuns();
}

async function loadDossier(tx: Tx, ctx: Ctx, documentId: string) {
  const [doc] = await tx.select().from(documents).where(and(eq(documents.administrationId, ctx.administrationId), eq(documents.id, documentId)));
  if (!doc || doc.kind !== 'ledger_file' || doc.mimeType !== RECORDS_MIME) throw notFound('Dossier van Expert/M');
  return { doc, dossier: parse(unpack(await getStorage().get(doc.storageKey))) };
}

function plan(d: ExpertmDossier, first: number, last: number): ExpertmPlan {
  try {
    return planExpertm(d, first, last);
  } catch (e) {
    return invalid(e);
  }
}

// ===== What stands in the way =====

const nl = formatDateNl;

async function blockersFor(tx: Tx, ctx: Ctx, d: ExpertmDossier, p: ExpertmPlan): Promise<{ code: 'conflict' | 'validation'; message: string }[]> {
  const out: { code: 'conflict' | 'validation'; message: string }[] = [];
  const add = (message: string, code: 'conflict' | 'validation' = 'validation') => out.push({ code, message });
  const [adm] = await tx.select().from(administrations).where(eq(administrations.id, ctx.administrationId));
  const [imported] = await tx.select({ start: ledgerImports.periodStart, end: ledgerImports.periodEnd }).from(ledgerImports).where(eq(ledgerImports.administrationId, ctx.administrationId));
  if (imported) add(`Deze administratie heeft al geïmporteerde boekjaren (${nl(imported.start)} t/m ${nl(imported.end)}). Een tweede import zou de saldi dubbel boeken.`, 'conflict');
  else {
    const [entry] = await tx
      .select({ date: journalEntries.date })
      .from(journalEntries)
      .where(and(eq(journalEntries.administrationId, ctx.administrationId), or(lte(journalEntries.date, p.periodEnd), lte(journalEntries.vatDate, p.periodEnd))))
      .limit(1);
    if (entry) add(`Er staan al boekingen op of voor ${nl(p.periodEnd)}. Importeren kan alleen vóór de eerste eigen boeking in die jaren. Gebruik een nieuwe administratie, of kies minder jaren.`);
  }
  const own = adm?.enterpriseNumber;
  const theirs = d.vat ? normalizeEnterpriseNumber(d.vat) : null;
  if (own && theirs && own !== theirs) add('Dit dossier is van een andere onderneming: het ondernemingsnummer verschilt van dat bij Instellingen.');
  if (p.periodEnd >= today()) add(`Het laatste gekozen boekjaar loopt t/m ${nl(p.periodEnd)} en is nog niet voorbij. Na de import kun je t/m die dag niets meer boeken. Kies een vroeger jaar als laatste jaar, en boek dit jaar in Daelder.`);
  const locks = await tx.execute<{ start_date: string; end_date: string }>(sql`
    select start_date::text, end_date::text from period_locks
     where administration_id = ${ctx.administrationId} and released_at is null and start_date <= ${p.periodEnd}::date and end_date >= ${p.periodStart}::date
     order by start_date`);
  for (const l of locks.rows) add(`Er is al een afgesloten periode ${nl(l.start_date)} t/m ${nl(l.end_date)} in de gekozen jaren.`);
  // Sales invoices from files (BE55) that were booked as still open: these years hold the same receivables.
  const [open] = await tx
    .select({ number: salesInvoices.number })
    .from(salesInvoices)
    .where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.importTreatment, 'open'), lte(salesInvoices.invoiceDate, p.periodEnd)))
    .limit(1);
  if (open) add(`Bij Verkoop zijn al openstaande facturen uit een eerder programma ingelezen, zoals ${open.number}. Met deze import zouden ze dubbel tellen. Lees in een nieuwe administratie eerst Expert/M in en daarna die facturen.`);
  // An open invoice keeps its number, and the app itself must not give that one again (as in BE55). Only without a year in it.
  if (adm && invoiceSeriesKey(adm.invoiceNumberFormat, p.periodEnd) === 'all') {
    const highest = Math.max(0, ...p.openItems.filter((i) => i.side === 'debtors').map((i) => seriesValue(adm.invoiceNumberFormat, i.date, i.number) ?? 0));
    const [seq] = await tx.select({ next: numberSequences.nextValue }).from(numberSequences).where(and(eq(numberSequences.administrationId, ctx.administrationId), eq(numberSequences.kind, 'sales_invoice'), eq(numberSequences.seriesKey, 'all')));
    if ((seq?.next ?? 1) <= highest) add(`Openstaande facturen in dit dossier gebruiken nummers die Daelder zelf nog zou geven. Zet bij Instellingen het volgende factuurnummer eerst op ${highest + 1} of hoger, of kies een ander nummerformaat.`);
  }
  // Its opening balance says the same as the balance at the end of this import.
  const opening = await tx.execute(sql`
    select 1 from filed_accounts f
      join journal_entries e on e.administration_id = f.administration_id and e.manual_entry_id = f.opening_entry_id and e.reverses_entry_id is null
     where f.administration_id = ${ctx.administrationId}
       and not exists (select 1 from journal_entries r where r.administration_id = e.administration_id and r.reverses_entry_id = e.id) limit 1`);
  if (opening.rows.length > 0) add('Er is al een beginbalans geboekt uit een neergelegde jaarrekening. Boek ze eerst tegen bij Memoriaal: met deze import zou ze dubbel tellen.');
  for (const problem of p.problems) add(problem);
  return out;
}

async function warningsFor(tx: Tx, ctx: Ctx, d: ExpertmDossier, p: ExpertmPlan, first: number, last: number): Promise<string[]> {
  const out: string[] = [];
  const open = d.years.filter((y) => !y.closed && y.id >= first && y.to <= p.periodEnd && y.from >= p.periodStart);
  if (open.length > 0) out.push(`Boekjaar ${open.map((y) => y.label).join(', ')} is in Expert/M nog niet afgesloten. Wat je boekhouder daar later nog wijzigt, komt niet in Daelder.`);
  const [adm] = await tx.select({ number: administrations.enterpriseNumber, vatPeriod: administrations.vatPeriod }).from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!adm?.number || !d.vat) out.push(`Daelder kon niet nagaan of dit dossier van deze onderneming is. Volgens het bestand is het van ${d.companyName ?? 'een onbekende onderneming'}.`);
  const split = adm && adm.vatPeriod !== 'none' ? splitPeriodWarning(p.periodEnd, adm.vatPeriod === 'month' ? 'month' : 'quarter') : null;
  if (split) out.push(split);
  out.push(...p.notes);
  for (const code of p.accounts.filter((a) => a.code.startsWith('0')).map((a) => a.code)) out.push(`Rekening ${code} is een rekening buiten balans (klasse 0). Ze komt als actief op de balans; de tegenrekening houdt haar in evenwicht.`);
  const [draft] = await tx.select({ id: filedAccounts.id }).from(filedAccounts).where(and(eq(filedAccounts.administrationId, ctx.administrationId), sql`${filedAccounts.openingEntryId} is not null`)).limit(1);
  if (draft) out.push('Er staat een concept voor een beginbalans uit een neergelegde jaarrekening klaar bij Memoriaal. Maak dat na de import niet definitief.');
  const start = await tx.execute<{ description: string; date: string }>(sql`
    select m.description, e.date::text from journal_entries e
      join manual_entries m on m.administration_id = e.administration_id and m.id = e.manual_entry_id
     where e.administration_id = ${ctx.administrationId} and e.date > ${p.periodEnd}::date and e.reverses_entry_id is null
       and not exists (select 1 from journal_entries r where r.administration_id = e.administration_id and r.reverses_entry_id = e.id)
       and exists (select 1 from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
                    where l.administration_id = e.administration_id and l.entry_id = e.id and (a.code ~ '^1[0-4]' or a.code in ('400900', '440900')))
     order by e.date, e.entry_no limit 3`);
  for (const e of start.rows) out.push(`De memoriaalboeking "${e.description}" van ${nl(e.date)} raakt het eigen vermogen of de openstaande posten. Is dat een beginbalans, boek ze dan eerst tegen: met deze import zou ze dubbel tellen.`);
  const skipped = new Map(d.skipped.map((s) => [s.what, s.count]));
  if (skipped.has('assets')) out.push(`De ${skipped.get('assets')} vaste activa uit het afschrijvingsregister komen niet mee, hun boekingen wel. Voeg wat je nog afschrijft toe bij Vaste activa.`);
  if (skipped.has('analytical')) out.push('Analytische boekingen (kostenplaatsen) komen niet mee.');
  const lastYear = d.years.find((y) => y.id === last)!;
  if (d.years.some((y) => y.from > lastYear.to)) out.push(`De jaren na ${lastYear.label} komen niet mee. Alles vanaf ${nl(addDays(p.periodEnd, 1))} boek je in Daelder.`);
  return out;
}

// ===== Preview =====

async function loadChart(tx: Tx, ctx: Ctx) {
  const accounts = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId));
  const banks = await tx.select().from(bankAccounts).where(eq(bankAccounts.administrationId, ctx.administrationId));
  return { accounts, banks };
}

export async function previewExpertmImport(ctx: Ctx, input: z.input<typeof previewExpertmInput>): Promise<ExpertmPreview> {
  const { documentId, firstYear, lastYear } = parseInput(previewExpertmInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', WHAT);
    const { doc, dossier } = await loadDossier(tx, ctx, documentId);
    const now = today();
    const base = {
      documentId,
      filename: doc.originalFilename,
      program: dossier.program,
      companyName: dossier.companyName,
      years: expertmYears(dossier).map((y) => ({ ...y, over: y.to < now })),
    };
    const suggested = suggestedYears(dossier, now);
    const first = firstYear ?? suggested?.first;
    const last = lastYear ?? suggested?.last;
    if (first === undefined || last === undefined) {
      return expertmPreviewSchema.parse({ ...base, selection: null, counts: { entries: 0, relations: 0, openItems: 0, listedItems: 0 }, accounts: [], openItems: [], vatReturns: 0, blockers: ['Geen enkel boekjaar in dit dossier is al voorbij.'], warnings: [] });
    }
    const p = plan(dossier, first, last);
    const { accounts, banks } = await loadChart(tx, ctx);
    const chart = accounts.map((a) => ({ code: a.code, type: a.type as AccountType, systemRole: a.systemRole, iban: banks.find((b) => b.ledgerAccountId === a.id)?.iban ?? null, archived: a.archivedAt !== null }));
    const suggestions = suggestExpertmAccounts(p.accounts, chart);
    const byCode = new Map(accounts.map((a) => [a.code, a]));
    return expertmPreviewSchema.parse({
      ...base,
      selection: { firstYear: first, lastYear: last, periodStart: p.periodStart, periodEnd: p.periodEnd },
      counts: { entries: p.entries.length, relations: p.relations.length, openItems: p.openItems.length, listedItems: p.listedItems.length },
      accounts: p.accounts.map((a) => {
        const s = suggestions.get(a.code)!;
        const existing = s.kind === 'existing' ? byCode.get(s.code)! : null;
        return {
          code: a.code,
          name: a.name,
          type: a.type,
          documents: a.documents,
          openingCents: a.openingCents,
          debitCents: a.debitCents,
          creditCents: a.creditCents,
          closingCents: a.closingCents,
          suggestion: existing ? { kind: 'existing', ledgerAccountId: existing.id, code: existing.code, name: existing.name } : s,
        };
      }),
      openItems: p.openItems.slice(0, MAX_LISTED).map((i) => ({ side: i.side, relationName: i.relation ? dossier.relations.get(i.relation)!.name : null, number: i.number, date: i.date, totalCents: i.totalCents, openCents: i.openCents })),
      vatReturns: vatHistory(dossier, p.periodEnd).length,
      blockers: (await blockersFor(tx, ctx, dossier, p)).map((b) => b.message),
      warnings: await warningsFor(tx, ctx, dossier, p, first, last),
    });
  });
}

/** The trial balance of one of the years, exported by Expert/M itself, next to what the import gives. */
export async function compareExpertmBalance(ctx: Ctx, input: z.input<typeof compareExpertmInput>): Promise<{ year: string; accounts: number; differences: ReturnType<typeof compareTrialBalance> }> {
  const data = parseInput(compareExpertmInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', WHAT);
    const { dossier } = await loadDossier(tx, ctx, data.documentId);
    const p = plan(dossier, data.firstYear, data.lastYear);
    try {
      const trial = parseTrialBalance(data.xml);
      return { year: dossier.years.find((y) => y.id === data.year)?.label ?? '', accounts: trial.size, differences: compareTrialBalance(dossier, p, data.year, trial) };
    } catch (e) {
      return invalid(e);
    }
  });
}

// ===== Confirm =====

interface Target {
  id: string;
  type: AccountType;
  systemRole: string | null;
}

/** Checks where each account goes, and makes the new ones. */
async function resolveAccounts(tx: Tx, ctx: Ctx, p: ExpertmPlan, mapping: z.output<typeof confirmExpertmInput>['accountMapping']): Promise<{ targets: Map<string, Target>; created: number }> {
  const { accounts } = await loadChart(tx, ctx);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const codes = new Set(accounts.map((a) => a.code));
  const problems: string[] = [];
  const fresh = new Map<string, { name: string; type: AccountType }>();
  for (const a of p.accounts) {
    const t = mapping[a.code];
    if (!t) {
      problems.push(`Rekening ${a.code} is niet gekoppeld.`);
      continue;
    }
    let type: AccountType;
    let role: string | null = null;
    if (t.kind === 'existing') {
      const own = byId.get(t.ledgerAccountId);
      if (!own) {
        problems.push(`De rekening voor ${a.code} bestaat niet in deze administratie.`);
        continue;
      }
      if (own.archivedAt) problems.push(`Rekening ${own.code} (voor ${a.code}) is gearchiveerd.`);
      type = own.type as AccountType;
      role = own.systemRole;
    } else {
      type = t.type;
      if (codes.has(t.code)) problems.push(`Rekening ${t.code} (voor ${a.code}) bestaat al. Kies die rekening of een andere code.`);
      else if ((fresh.get(t.code)?.type ?? t.type) !== t.type) problems.push(`Nieuwe rekening ${t.code} heeft twee verschillende soorten.`);
      else if (!fresh.has(t.code)) fresh.set(t.code, { name: t.name, type: t.type });
    }
    const result = (x: AccountType) => x === 'revenue' || x === 'expense';
    if (result(type) !== result(accountTypeOf(a.code))) problems.push(`Rekening ${a.code} is een ${result(type) ? 'balansrekening en kan niet naar een rekening van kosten of opbrengsten' : 'rekening van kosten of opbrengsten en kan niet naar een balansrekening'}.`);
    if (a.documents && role !== a.documents) problems.push(`Op rekening ${a.code} staan stukken van ${a.documents === 'debtors' ? 'klanten' : 'leveranciers'}. Koppel haar aan de rekening ${a.documents === 'debtors' ? 'Handelsdebiteuren' : 'Leveranciers'} van Daelder.`);
  }
  if (problems.length > 0) throw new ServiceError('validation', problems.slice(0, 5).join(' '), problems.map((message) => ({ message })));
  const profile = await loadProfile(tx, ctx.administrationId);
  const newIds = new Map<string, string>();
  for (const [code, a] of fresh) {
    const [row] = await tx.insert(ledgerAccounts).values({ administrationId: ctx.administrationId, code, name: a.name, type: a.type, closesAtYearEnd: closesAtYearEnd(profile, a.type) }).returning({ id: ledgerAccounts.id });
    newIds.set(code, row!.id);
  }
  const targets = new Map<string, Target>();
  for (const a of p.accounts) {
    const t = mapping[a.code]!;
    if (t.kind === 'new') targets.set(a.code, { id: newIds.get(t.code)!, type: t.type, systemRole: null });
    else {
      const own = byId.get(t.ledgerAccountId)!;
      targets.set(a.code, { id: own.id, type: own.type as AccountType, systemRole: own.systemRole });
    }
  }
  return { targets, created: fresh.size };
}

const clip = (s: string | null, max: number) => s?.trim().slice(0, max) || null;
const importNotes = (p: ExpertmPlan) => `Geïmporteerd uit Expert/M (${p.firstLabel === p.lastLabel ? p.lastLabel : `${p.firstLabel} t/m ${p.lastLabel}`})`;
const plainName = (s: string) => s.toLowerCase().normalize('NFD').replace(/\b(b\.?v\.?b\.?a|b\.?v|n\.?v|c\.?v|v\.?o\.?f|s\.?r\.?l|s\.?a|vzw|asbl)\b\.?/g, '').replace(/[^a-z0-9]/g, '');

const refOf = (id: string) => `expertm:${id}`.slice(0, 100);

/** Customers and suppliers become contacts; one that is both, or that is already there, is one contact. */
async function importContacts(tx: Tx, ctx: Ctx, relations: ExpertmPlan['relations']) {
  type Contact = typeof contacts.$inferSelect;
  const known = await tx.select().from(contacts).where(eq(contacts.administrationId, ctx.administrationId));
  const byNumber = new Map<string, Contact>();
  const byName = new Map<string, Contact>();
  const remember = (c: Contact) => {
    for (const n of [c.vatId, c.enterpriseNumber && `BE${c.enterpriseNumber}`]) if (n && !byNumber.has(n)) byNumber.set(n, c);
    const name = plainName(c.companyName);
    if (name && !byName.has(name)) byName.set(name, c);
  };
  known.filter((c) => !c.archivedAt).forEach(remember);
  // A contact that came from this dossier before, also when it was renamed since.
  const byRef = new Map(known.filter((c) => c.externalRef?.startsWith('expertm:')).map((c) => [c.externalRef!, c]));
  const ids = new Map<string, string>();
  const matched = new Set<string>();
  const created = new Set<string>();
  for (const r of relations) {
    const role = r.id.startsWith('C') ? ({ isCustomer: true } as const) : ({ isSupplier: true } as const);
    const vat = identify(r);
    const name = clip(r.name, 200) ?? `Relatie ${r.id}`;
    const sameName = byName.get(plainName(name));
    // The same name with another number is somebody else.
    const found = byRef.get(refOf(r.id)) ?? (vat.vatId ? byNumber.get(vat.vatId) : undefined) ?? (vat.enterpriseNumber ? byNumber.get(`BE${vat.enterpriseNumber}`) : undefined) ?? (sameName && !(vat.vatId && sameName.vatId && sameName.vatId !== vat.vatId) ? sameName : undefined);
    if (found) {
      if (('isCustomer' in role && !found.isCustomer) || ('isSupplier' in role && !found.isSupplier)) {
        await tx.update(contacts).set(role).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, found.id)));
        Object.assign(found, role);
      }
      ids.set(r.id, found.id);
      if (!created.has(found.id)) matched.add(found.id);
      continue;
    }
    const country = [r.country, r.vatCountry].map((c) => c?.toUpperCase()).find((c) => c && /^[A-Z]{2}$/.test(c)) ?? 'BE';
    const [row] = await tx
      .insert(contacts)
      .values({
        administrationId: ctx.administrationId,
        isCustomer: false,
        isSupplier: false,
        ...role,
        companyName: name,
        addressLine1: clip(r.street, 200),
        postalCode: clip(r.postal, 20),
        city: clip(r.city, 100),
        countryCode: country,
        email: r.email && z.email().safeParse(r.email).success ? r.email : null,
        phone: clip(r.phone, 40),
        ...vat,
        externalRef: refOf(r.id),
      })
      .returning();
    ids.set(r.id, row!.id);
    created.add(row!.id);
    remember(row!);
  }
  return { ids, created: created.size, matched: matched.size };
}

/** The VAT number and, for a Belgian one, the enterprise number; nothing when the number is not valid. */
function identify(r: { vat: string | null; vatCountry: string | null }): { vatId: string | null; enterpriseNumber: string | null } {
  const raw = r.vat?.replace(/[^0-9A-Za-z]/g, '').toUpperCase() ?? '';
  if (!raw) return { vatId: null, enterpriseNumber: null };
  const country = /^[A-Z]{2}/.exec(raw)?.[0] ?? r.vatCountry?.toUpperCase() ?? 'BE';
  const rest = raw.replace(/^[A-Z]{2}/, '');
  if (country === 'BE') {
    const number = normalizeEnterpriseNumber(rest);
    return number && isValidEnterpriseNumber(number) ? { vatId: `BE${number}`, enterpriseNumber: number } : { vatId: null, enterpriseNumber: null };
  }
  const vatId = `${country === 'GR' ? 'EL' : country}${rest}`;
  return { vatId: isValidVatId(vatId) ? vatId : null, enterpriseNumber: null };
}

const sellerOf = (adm: typeof administrations.$inferSelect) => ({
  name: adm.legalName ?? adm.name, addressLine1: adm.addressLine1, addressLine2: adm.addressLine2, postalCode: adm.postalCode, city: adm.city, countryCode: adm.countryCode,
  kvkNumber: adm.kvkNumber, vatId: adm.vatId, iban: adm.iban, email: adm.email, phone: adm.phone, invoiceFooter: adm.invoiceFooter, logoDocumentId: adm.logoDocumentId,
});
const buyerOf = (c: typeof contacts.$inferSelect) => ({ companyName: c.companyName, attention: c.attention, addressLine1: c.addressLine1, addressLine2: c.addressLine2, postalCode: c.postalCode, city: c.city, countryCode: c.countryCode, vatId: c.vatId, kvkNumber: c.kvkNumber });

/** The contact for documents without a customer or supplier. */
async function nobody(tx: Tx, ctx: Ctx, side: 'debtors' | 'creditors'): Promise<string> {
  const externalRef = refOf(`onbekend:${side}`);
  const [have] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.externalRef, externalRef))).limit(1);
  if (have) return have.id;
  const [row] = await tx
    .insert(contacts)
    .values({ administrationId: ctx.administrationId, isCustomer: side === 'debtors', isSupplier: side === 'creditors', companyName: `Onbekend (${side === 'debtors' ? 'klanten' : 'leveranciers'} uit Expert/M)`, countryCode: 'BE', externalRef })
    .returning({ id: contacts.id });
  return row!.id;
}

type DocumentRef = { kind: 'sales' | 'purchase'; id: string; contactId: string };

/** What is still open becomes an imported invoice, so that a later payment finds it. */
async function importOpenItems(tx: Tx, ctx: Ctx, p: ExpertmPlan, ledgerImportId: string, contactIds: Map<string, string>) {
  const [adm] = await tx.select().from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!adm) throw notFound('Administratie');
  const refs = new Map<string, DocumentRef>();
  const notes = importNotes(p);
  const present = await tx
    .select({ id: salesInvoices.id, number: salesInvoices.number, kind: salesInvoices.kind, contactId: salesInvoices.contactId, date: salesInvoices.invoiceDate, totalCents: salesInvoices.totalCents, treatment: salesInvoices.importTreatment })
    .from(salesInvoices)
    .where(eq(salesInvoices.administrationId, ctx.administrationId));
  const taken = new Set(present.map((r) => r.number));
  // Invoices that were read from files before (BE55), without journal lines so far. Each stands for one open item.
  const onFile = present.filter((r) => r.treatment === 'reference' && r.kind === 'invoice');
  const claimed = new Set<string>();
  const items = p.openItems.map((item) => ({ item, contactId: (item.relation && contactIds.get(item.relation)) || null, existing: null as (typeof onFile)[number] | null }));
  const claim = (x: (typeof items)[number], same: (r: (typeof onFile)[number]) => boolean) => {
    if (x.existing || x.item.side !== 'debtors') return;
    const found = onFile.filter((r) => !claimed.has(r.id) && r.date === x.item.date && r.totalCents === x.item.totalCents && same(r));
    if (found.length !== 1) return;
    x.existing = found[0]!;
    claimed.add(found[0]!.id);
  };
  // The number first, for all of them: another invoice of that customer can have the same date and amount.
  for (const x of items) claim(x, (r) => r.number === x.item.number);
  for (const x of items) claim(x, (r) => r.contactId === x.contactId);
  const seller = sellerOf(adm);
  const count = { sales: 0, purchases: 0 };
  for (const { item, contactId: known, existing } of items) {
    if (existing) {
      refs.set(item.document, { kind: 'sales', id: existing.id, contactId: existing.contactId });
      continue;
    }
    const contactId = known ?? (await nobody(tx, ctx, item.side));
    const amounts = { subtotalCents: item.subtotalCents, vatCents: item.vatCents, totalCents: item.totalCents };
    if (item.side === 'creditors') {
      const [row] = await tx
        .insert(purchaseDocuments)
        .values({ administrationId: ctx.administrationId, status: 'booked', contactId, invoiceNumber: item.number.slice(0, 100), invoiceDate: item.date, dueDate: item.due, description: notes, currency: 'EUR', ...amounts, isImported: true, ledgerImportId, bookedAt: new Date(), bookedByUserId: ctx.userId })
        .returning({ id: purchaseDocuments.id });
      refs.set(item.document, { kind: 'purchase', id: row!.id, contactId });
      count.purchases++;
      continue;
    }
    let number = item.number.slice(0, 90);
    for (let n = 2; taken.has(number); n++) number = `${item.number.slice(0, 90)} (${n})`;
    taken.add(number);
    const [contact] = await tx.select().from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, contactId)));
    const c = contact!;
    const due = item.due ?? addDays(item.date, c.paymentTermDays ?? adm.defaultPaymentTermDays);
    const [row] = await tx
      .insert(salesInvoices)
      .values({
        administrationId: ctx.administrationId,
        kind: 'invoice',
        status: 'final',
        number,
        contactId,
        invoiceDate: item.date,
        dueDate: due < item.date ? item.date : due,
        notes,
        ...amounts,
        sellerSnapshot: seller,
        buyerSnapshot: buyerOf(c),
        vatSnapshot: { perCode: [], credited: null },
        isImported: true,
        ledgerImportId,
        finalizedAt: new Date(),
        finalizedByUserId: ctx.userId,
      })
      .returning({ id: salesInvoices.id });
    refs.set(item.document, { kind: 'sales', id: row!.id, contactId });
    count.sales++;
  }
  return { refs, ...count };
}

type ListedItem = ExpertmPlan['listedItems'][number];

/** The paid invoices and unused credit notes that are not here yet: an invoice that was read from a file (BE55) already is. */
async function toList(tx: Tx, ctx: Ctx, p: ExpertmPlan): Promise<ListedItem[]> {
  const rows = await tx
    .select({ number: salesInvoices.number, kind: salesInvoices.kind, date: salesInvoices.invoiceDate, totalCents: salesInvoices.totalCents, name: contacts.companyName, vatId: contacts.vatId })
    .from(salesInvoices)
    .innerJoin(contacts, and(eq(contacts.administrationId, salesInvoices.administrationId), eq(contacts.id, salesInvoices.contactId)))
    .where(and(eq(salesInvoices.administrationId, ctx.administrationId), isNotNull(salesInvoices.salesImportId),
      // Not one that already stands for an open item of the dossier.
      sql`not (${salesInvoices.importTreatment} = 'reference' and exists (select 1 from journal_lines l where l.administration_id = ${salesInvoices.administrationId} and l.sales_invoice_id = ${salesInvoices.id}))`));
  const present = new Map<string, typeof rows>();
  const key = (kind: string, date: string, cents: number) => `${kind}|${date}|${cents}`;
  for (const r of rows) present.set(key(r.kind, r.date, r.totalCents ?? 0), [...(present.get(key(r.kind, r.date, r.totalCents ?? 0)) ?? []), r]);
  const relations = new Map(p.relations.map((r) => [r.id, r]));
  const missing = p.listedItems.filter((i) => {
    if (i.side === 'creditors') return true;
    const alike = present.get(key(i.totalCents < 0 ? 'credit_note' : 'invoice', i.date, Math.abs(i.totalCents)));
    const at = alike?.findIndex((r) => r.number === i.number) ?? -1;
    if (at !== -1) alike!.splice(at, 1);
    return at === -1;
  });
  // Then by customer: the file can have another number than Expert/M.
  return missing.filter((i) => {
    if (i.side === 'creditors') return true;
    const relation = i.relation ? relations.get(i.relation) : undefined;
    if (!relation) return true;
    const alike = present.get(key(i.totalCents < 0 ? 'credit_note' : 'invoice', i.date, Math.abs(i.totalCents)));
    const vatId = identify(relation).vatId;
    const same = (r: (typeof rows)[number]) => (vatId !== null && r.vatId === vatId) || plainName(r.name) === plainName(relation.name);
    if (alike?.filter(same).length !== 1) return true;
    alike.splice(alike.findIndex(same), 1);
    return false;
  });
}

/** Puts them in the lists of sales and purchases. The entries of the import are the bookkeeping: nothing is booked, and no line refers to them. */
async function listItems(tx: Tx, ctx: Ctx, p: ExpertmPlan, items: ListedItem[], ledgerImportId: string, contactIds: Map<string, string>): Promise<{ sales: number; purchases: number }> {
  const [adm] = await tx.select().from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!adm) throw notFound('Administratie');
  const people = new Map((await tx.select().from(contacts).where(eq(contacts.administrationId, ctx.administrationId))).map((c) => [c.id, c]));
  const taken = new Set((await tx.select({ number: salesInvoices.number }).from(salesInvoices).where(eq(salesInvoices.administrationId, ctx.administrationId))).map((r) => r.number));
  const own = invoiceSeriesKey(adm.invoiceNumberFormat, p.periodEnd) === 'all';
  const seller = sellerOf(adm);
  const sales: (typeof salesInvoices.$inferInsert)[] = [];
  const purchases: (typeof purchaseDocuments.$inferInsert)[] = [];
  // The lists show the newest id first, so an old invoice gets an id of its own day.
  const idOn = (date: string) => sql`uuidv7(${date}::date::timestamptz - clock_timestamp())` as unknown as string;
  for (const i of items) {
    let contactId = i.relation ? contactIds.get(i.relation) : undefined;
    if (!contactId) {
      contactId = await nobody(tx, ctx, i.side);
      if (!people.has(contactId)) people.set(contactId, (await tx.select().from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, contactId))))[0]!);
    }
    const rest = i.restCents === 0 ? '' : ` Op het einde van ${p.lastLabel} was hiervan ${formatEuro(Math.abs(i.restCents))} nog niet verrekend.`;
    const about = `${importNotes(p)}, boeking ${i.entry}.${rest}`;
    const due = i.due && i.due >= i.date ? i.due : null;
    const base = { id: idOn(i.date), administrationId: ctx.administrationId, contactId, invoiceDate: i.date, isImported: true, ledgerImportId };
    if (i.side === 'creditors') {
      purchases.push({ ...base, status: 'booked', invoiceNumber: i.number.slice(0, 100), dueDate: due, /* The list shows no number. */ description: `${i.number.slice(0, 100)}. ${about}`, currency: 'EUR', subtotalCents: i.subtotalCents, vatCents: i.vatCents, totalCents: i.totalCents, importTreatment: i.restCents === 0 ? 'reference' : 'unsettled', bookedAt: new Date(), bookedByUserId: ctx.userId });
      continue;
    }
    // Without a year in its numbers the app could give this one again itself.
    const wanted = `${i.number.slice(0, 75)}${own && seriesValue(adm.invoiceNumberFormat, i.date, i.number) !== null ? EXPERTM_SUFFIX : ''}`;
    let number = wanted;
    for (let n = 2; taken.has(number); n++) number = `${wanted} (${n})`;
    taken.add(number);
    const abs = Math.abs;
    sales.push({
      ...base,
      kind: i.totalCents < 0 ? 'credit_note' : 'invoice',
      status: 'final',
      number,
      dueDate: due ?? i.date,
      notes: about,
      subtotalCents: abs(i.subtotalCents),
      vatCents: abs(i.vatCents),
      totalCents: abs(i.totalCents),
      sellerSnapshot: seller,
      buyerSnapshot: buyerOf(people.get(contactId)!),
      vatSnapshot: { perCode: [], credited: null },
      importTreatment: 'reference',
      finalizedAt: new Date(),
      finalizedByUserId: ctx.userId,
    });
  }
  for (let n = 0; n < sales.length; n += 200) await tx.insert(salesInvoices).values(sales.slice(n, n + 200));
  for (let n = 0; n < purchases.length; n += 200) await tx.insert(purchaseDocuments).values(purchases.slice(n, n + 200));
  return { sales: sales.length, purchases: purchases.length };
}

/** Each euro bank account of the dossier, on the ledger account it went to, so that a later bank file continues its balance. */
async function importBankAccounts(tx: Tx, ctx: Ctx, p: ExpertmPlan, targets: Map<string, Target>, start: string) {
  const existing = await tx.select({ iban: bankAccounts.iban, ledgerAccountId: bankAccounts.ledgerAccountId }).from(bankAccounts).where(eq(bankAccounts.administrationId, ctx.administrationId));
  const ibans = new Map(existing.map((b) => [b.iban, b.ledgerAccountId]));
  const ledgers = new Set(existing.map((b) => b.ledgerAccountId));
  const skipped: string[] = [];
  let created = 0;
  for (const a of p.accounts) {
    if (!a.iban || !isValidIban(a.iban)) continue;
    const t = targets.get(a.code)!;
    if (ibans.get(a.iban) === t.id) continue;
    if (ibans.has(a.iban)) {
      skipped.push(`Bankrekening ${a.iban} bestond al op een andere grootboekrekening dan ${a.code}. Het geïmporteerde saldo staat daar los van.`);
      continue;
    }
    if (ledgers.has(t.id) || t.type !== 'asset' || t.systemRole) {
      skipped.push(`Rekening ${a.code} (${a.iban}) is niet als bankrekening toegevoegd: haar grootboekrekening hoort al bij iets anders.`);
      continue;
    }
    await tx.insert(bankAccounts).values({ administrationId: ctx.administrationId, iban: a.iban, name: (a.bankName ?? `Bank ${a.iban}`).slice(0, 100), ledgerAccountId: t.id, importStartDate: start });
    ibans.set(a.iban, t.id);
    ledgers.add(t.id);
    created++;
  }
  return { created, skipped };
}

/** Books the chosen years. Everything or nothing, and only once per administration. */
export async function confirmExpertmImport(ctx: Ctx, input: z.input<typeof confirmExpertmInput>): Promise<ExpertmResult> {
  const { idempotencyKey: key, ...data } = parseInput(confirmExpertmInput, input);
  limitUploads(ctx);
  return mutate(ctx, { action: 'expertm.import', entityType: 'ledger_import', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', WHAT);
    // As in confirmLedgerImport: first the period guard, and never a nested transaction in here (X-N5).
    await tx.execute(sql`select app.lock_periods_for_closing()`);
    const { doc, dossier } = await loadDossier(tx, ctx, data.documentId);
    const p = plan(dossier, data.firstYear, data.lastYear);
    const blockers = await blockersFor(tx, ctx, dossier, p);
    if (blockers.length > 0) throw new ServiceError(blockers[0]!.code, blockers.map((b) => b.message).join(' '));
    if (p.entries.length === 0 && !p.opening) throw new ServiceError('validation', 'In de gekozen jaren staat geen enkele boeking.');

    const { targets, created } = await resolveAccounts(tx, ctx, p, data.accountMapping);
    const people = await importContacts(tx, ctx, p.relations);
    const [imp] = await tx
      .insert(ledgerImports)
      .values({
        administrationId: ctx.administrationId,
        documentId: doc.id,
        format: 'expertm_1',
        fiscalYear: Number(p.periodEnd.slice(0, 4)),
        periodStart: p.periodStart,
        periodEnd: p.periodEnd,
        accountMapping: Object.fromEntries([...targets].map(([code, t]) => [code, t.id])),
        vatCodeMapping: {},
        entryCount: p.entries.length,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
      })
      .returning({ id: ledgerImports.id });
    const ledgerImportId = imp!.id;
    const docs = await importOpenItems(tx, ctx, p, ledgerImportId, people.ids);
    const store = (e: PlannedEntry) =>
      insertJournalEntry(tx, ctx.administrationId, {
        date: e.date,
        vatDate: e.date,
        description: e.description,
        sourceType: e.kind === 'opening' ? 'opening_balance' : 'ledger_import',
        ledgerImportId,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: e.lines.map((l) => {
          const ref = l.document ? docs.refs.get(l.document) : undefined;
          return {
            ledgerAccountId: targets.get(l.account)!.id,
            amountCents: l.cents,
            description: l.text,
            contactId: ref?.contactId ?? (l.relation ? people.ids.get(l.relation)! : null),
            salesInvoiceId: ref?.kind === 'sales' ? ref.id : null,
            purchaseDocumentId: ref?.kind === 'purchase' ? ref.id : null,
          };
        }),
      });
    if (p.opening) await store(p.opening);
    for (const e of p.entries) await store(e);
    const listed = await listItems(tx, ctx, p, await toList(tx, ctx, p), ledgerImportId, people.ids);

    const start = addDays(p.periodEnd, 1);
    const banks = await importBankAccounts(tx, ctx, p, targets, start);
    const [adm] = await tx.select({ start: administrations.bookkeepingStartDate }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    const bookkeepingStartDate = adm?.start && adm.start > start ? adm.start : start;
    if (bookkeepingStartDate !== adm?.start) await tx.update(administrations).set({ bookkeepingStartDate }).where(eq(administrations.id, ctx.administrationId));

    return {
      result: {
        ledgerImportId,
        periodStart: p.periodStart,
        periodEnd: p.periodEnd,
        entryCount: p.entries.length,
        accountsCreated: created,
        contactsCreated: people.created,
        contactsMatched: people.matched,
        salesInvoicesImported: docs.sales,
        purchaseDocumentsImported: docs.purchases,
        salesInvoicesListed: listed.sales,
        purchaseDocumentsListed: listed.purchases,
        bankAccountsCreated: banks.created,
        bookkeepingStartDate,
        warnings: [...(await warningsFor(tx, ctx, dossier, p, data.firstYear, data.lastYear)), ...banks.skipped],
      },
      entityId: ledgerImportId,
      summary: { from: p.periodStart, to: p.periodEnd, years: p.yearCount, entries: p.entries.length, openItems: docs.sales + docs.purchases, listed: listed.sales + listed.purchases },
    };
  });
}

/** The plan of the years that were imported, from the file that was kept with the import. */
function planOfImport(dossier: ExpertmDossier, imp: { periodStart: string; periodEnd: string }): ExpertmPlan {
  const years = dossier.years.filter((y) => y.from >= imp.periodStart && y.to <= imp.periodEnd);
  return plan(dossier, years[0]!.id, years.at(-1)!.id);
}

const importOf = async (tx: Tx, ctx: Ctx) =>
  (await tx.select().from(ledgerImports).where(and(eq(ledgerImports.administrationId, ctx.administrationId), eq(ledgerImports.format, 'expertm_1'))))[0];

/** What an earlier import did not list yet. It is all or nothing, so one listed document means that it was done. */
async function notListedYet(tx: Tx, ctx: Ctx, ledgerImportId: string, p: ExpertmPlan): Promise<ListedItem[]> {
  const r = await tx.execute(sql`
    select 1 from sales_invoices where administration_id = ${ctx.administrationId} and ledger_import_id = ${ledgerImportId} and import_treatment is not null
    union all select 1 from purchase_documents where administration_id = ${ctx.administrationId} and ledger_import_id = ${ledgerImportId} and import_treatment is not null limit 1`);
  return r.rows.length > 0 ? [] : toList(tx, ctx, p);
}

/** Adds the paid invoices to an import that was done before they came along (BE62). Nothing is booked, and a second time adds nothing. */
export async function listPaidExpertmInvoices(ctx: Ctx, input: { idempotencyKey?: string } = {}): Promise<{ sales: number; purchases: number }> {
  const { idempotencyKey: key } = parseInput(z.object({ idempotencyKey: z.string().min(1).max(200).optional() }).strict(), input);
  return mutate(ctx, { action: 'expertm.list_paid', entityType: 'ledger_import', input: {}, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', WHAT);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`expertm-list:${ctx.administrationId}`}, 0))`);
    const imp = await importOf(tx, ctx);
    if (!imp) throw notFound('Import uit Expert/M');
    const { dossier } = await loadDossier(tx, ctx, imp.documentId!);
    const p = planOfImport(dossier, imp);
    const items = await notListedYet(tx, ctx, imp.id, p);
    const used = new Set(items.map((i) => i.relation));
    const people = await importContacts(tx, ctx, p.relations.filter((r) => used.has(r.id)));
    const result = await listItems(tx, ctx, p, items, imp.id, people.ids);
    return { result, entityId: imp.id, summary: result };
  });
}

/** The years that were imported and the VAT returns Expert/M filed for them, from the stored file. Null without an import. */
export async function getExpertmHistory(ctx: Ctx): Promise<ExpertmHistory | null> {
  return read(ctx, async (tx) => {
    const imp = await importOf(tx, ctx);
    if (!imp) return null;
    const { dossier } = await loadDossier(tx, ctx, imp.documentId!);
    const missing = await notListedYet(tx, ctx, imp.id, planOfImport(dossier, imp));
    const sales = missing.filter((i) => i.side === 'debtors').length;
    return {
      notListed: { sales, purchases: missing.length - sales },
      years: dossier.years.filter((y) => y.from >= imp.periodStart && y.to <= imp.periodEnd).map(({ label, from, to }) => ({ label, from, to })),
      vatReturns: vatHistory(dossier, imp.periodEnd).map(({ label, date, final, dueCents, refundCents }) => ({ label, date, final, dueCents, refundCents })),
    };
  });
}
