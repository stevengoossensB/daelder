import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CORRECTION_GRIDS, isCorrectionGrid } from '@/core/belgium/vat-correction';
import { ManualEntryError, type ManualEntryErrorCode, buildManualEntryLines } from '@/core/manual-entry';
import { type ClosedDates } from '@/core/reversal';
import { type VatCodeDef, needsCustomerVatId } from '@/core/vat';
import { quarterOf, quarterRange } from '@/core/vat-closing';
import { insertJournalEntry } from '@/db/journal-store';
import { accruals, bankAccounts, contacts, filedAccounts, journalEntries, ledgerAccounts, manualEntries, purchaseDocuments, salesInvoices, vatCodes } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { NO_PERSON_HERE, checkAdvanceLines } from './advances';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf, requireCountry } from './country';
import { entryDocumentSchema, loadEntryDocuments } from './entry-documents';
import { bookReversal } from './journal';
import { loadProfile } from './legal-form';
import { loadClosedDates, reversalOf, reversalSchema } from './reversals';
import { mutate, parseInput, read } from './run';
import { appropriationWarning } from './unappropriated-result';
import { type QuarterRef, correctedQuarterOf, placeVatOnQuarter, quarterInput, quarterRef, quarterSchema, recordVatCorrection, refuseUnnamedCorrection, requireCorrectableQuarter } from './vat-corrections';
import { checkAccountFits, checkCodeIdsFit, loadVatPeriod } from './vat-period';

/**
 * Memoriaal (manual entries, PLAN.md 5.4, B31): a draft that the user edits freely, then posts as a
 * journal entry with source 'manual'. Used for corrections, also of a bank booking in a closed period
 * (B28): a different account or VAT code, or a payment moved to another invoice or purchase document
 * (a debtors or creditors line that refers to the document, so open items follow). Posting is not
 * available via MCP (PLAN.md 8); creating a draft is.
 */

const idempotencyKey = z.string().min(1).max(200).optional();
const uuid = z.uuid();
const cents = z.number().int().refine((n) => Number.isSafeInteger(n) && Math.abs(n) <= 1e13, 'Bedrag in centen');

export const manualEntryLineInput = z
  .object({
    ledgerAccountId: uuid,
    /** Positive is debit, negative is credit. 0 is allowed in a draft, not when posting. */
    amountCents: cents,
    description: z.string().trim().max(500).nullable().optional(),
    /** VAT code: required on Te betalen/Te vorderen btw; the rubric follows from code and account. */
    vatCodeId: uuid.nullable().optional(),
    /** Belgium: a VAT correction in grid 61 or 62 on a VAT account, instead of a VAT code (BE28). */
    vatGrid: z.enum(CORRECTION_GRIDS).nullable().optional(),
    /** Required on a Debiteuren line: the sales invoice the amount belongs to. */
    salesInvoiceId: uuid.nullable().optional(),
    /** Required on a Crediteuren line: the purchase document the amount belongs to. */
    purchaseDocumentId: uuid.nullable().optional(),
    /** The customer, with a VAT code that needs their VAT id. In a stichting or vereniging also the person on the account for advances (B147). */
    contactId: uuid.nullable().optional(),
  })
  .strict();
export type ManualEntryLineInput = z.input<typeof manualEntryLineInput>;

const lines = z.array(manualEntryLineInput).max(100);
/** The version of the draft the caller read; a change since then refuses the write. */
const expectedVersion = z.string().max(50).optional();

export const createManualEntryDraftInput = z
  .object({
    date: z.iso.date(),
    description: z.string().trim().min(1).max(500),
    lines: lines.default([]),
    /** The closed VAT quarter this entry corrects (B250). Without it the VAT counts in the quarter of the date. */
    correctsQuarter: quarterInput.nullable().optional(),
    idempotencyKey,
  })
  .strict();

export const updateManualEntryDraftInput = z
  .object({
    id: uuid,
    date: z.iso.date().optional(),
    description: z.string().trim().min(1).max(500).optional(),
    lines: lines.optional(),
    /** Null: no longer a correction. Left out: unchanged. */
    correctsQuarter: quarterInput.nullable().optional(),
    expectedVersion,
    idempotencyKey,
  })
  .strict();

export const manualEntryLineSchema = z.object({
  ledgerAccountId: z.uuid(),
  amountCents: z.number().int(),
  description: z.string().nullable(),
  vatCodeId: z.uuid().nullable(),
  vatGrid: z.enum(CORRECTION_GRIDS).optional().describe('Alleen bij een btw-regularisatie (België): rooster 61 of 62.'),
  salesInvoiceId: z.uuid().nullable(),
  purchaseDocumentId: z.uuid().nullable(),
  contactId: z.uuid().optional().describe('De klant, bij een btw-code die het btw-id van de klant vraagt. In een stichting of vereniging ook de persoon, op de rekening voor voorgeschoten bedragen.'),
});
export type ManualEntryLine = z.infer<typeof manualEntryLineSchema>;

const warningSchema = z.object({ code: z.string(), message: z.string() });

export const manualEntrySchema = z.object({
  id: z.uuid(),
  status: z.enum(['draft', 'posted']),
  date: z.string(),
  description: z.string(),
  lines: z.array(manualEntryLineSchema),
  /** Sum of the debit lines. */
  debitCents: z.number().int(),
  /** Debit minus credit; must be 0 to post. */
  differenceCents: z.number().int(),
  /** The document the entry is based on (get_document); only there when it has one. */
  documentId: z.uuid().optional(),
  correctsQuarter: quarterSchema.nullable().describe('Het afgesloten btw-kwartaal dat deze boeking verbetert. Null: de btw telt in het kwartaal van de boekdatum.'),
  journalEntryId: z.uuid().nullable(),
  entryNo: z.number().int().nullable(),
  /** Set once the posted entry is reversed (reverseManualEntry): the reversal and its date. */
  reversalEntryId: z.uuid().nullable(),
  reversedOn: z.string().nullable(),
  reversalCorrectsQuarter: quarterSchema.nullable().describe('Het btw-kwartaal op de afgesloten aangifte waarvan de tegenboeking een correctie is. Null bij een gewone tegenboeking of zonder tegenboeking.'),
  reversal: reversalSchema.nullable().describe('Wat tegenboeken in de app nu zou doen; via MCP kan dat niet. Null bij een concept en als er al is tegengeboekt.'),
  postedAt: z.string().nullable(),
  createdVia: z.string(),
  createdAt: z.string(),
  /** Changes with every write; send it back as expectedVersion to refuse a save based on an older version. */
  version: z.string(),
  /** The papers behind it (B238). */
  documents: z.array(entryDocumentSchema),
  warnings: z.array(warningSchema),
});
export type ManualEntry = z.infer<typeof manualEntrySchema>;

type Row = typeof manualEntries.$inferSelect;

/** Every write of a draft sets updatedAt. */
const versionOf = (row: Row) => row.updatedAt.toISOString();

const correctsQuarterOf = (row: Row): QuarterRef | null => (row.correctsPeriodStart ? quarterRef(quarterOf(row.correctsPeriodStart)) : null);

/** What to store for a quarter in the input; refused at once when it cannot be corrected. Posting checks it again. */
async function correctsPeriodStart(tx: Tx, ctx: Ctx, quarter: QuarterRef | null): Promise<string | null> {
  return quarter && (await requireCorrectableQuarter(tx, ctx.administrationId, quarter)).start;
}

function normalizeLines(input: readonly z.output<typeof manualEntryLineInput>[]): ManualEntryLine[] {
  return input.map((l) => ({
    ledgerAccountId: l.ledgerAccountId,
    amountCents: l.amountCents === 0 ? 0 : l.amountCents,
    description: l.description ? l.description : null,
    vatCodeId: l.vatCodeId ?? null,
    ...(l.vatGrid ? { vatGrid: l.vatGrid } : {}),
    salesInvoiceId: l.salesInvoiceId ?? null,
    purchaseDocumentId: l.purchaseDocumentId ?? null,
    // Only when given, so what is stored and compared for lines without a contact stays the same.
    ...(l.contactId ? { contactId: l.contactId } : {}),
  }));
}

export async function manualEntryView(tx: Tx, ctx: Ctx, row: Row, warnings: { code: string; message: string }[] = [], closed?: ClosedDates): Promise<ManualEntry> {
  const ls = z.array(manualEntryLineSchema).parse(row.lines);
  const [entry] = await tx
    .select({ id: journalEntries.id, entryNo: journalEntries.entryNo, date: journalEntries.date, vatDate: journalEntries.vatDate })
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.manualEntryId, row.id), sql`${journalEntries.reversesEntryId} is null`));
  const [reversal] = entry
    ? await tx
        .select({ id: journalEntries.id, date: journalEntries.date })
        .from(journalEntries)
        .where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.reversesEntryId, entry.id)))
    : [];
  const debit = ls.reduce((a, l) => a + (l.amountCents > 0 ? BigInt(l.amountCents) : 0n), 0n);
  const diff = ls.reduce((a, l) => a + BigInt(l.amountCents), 0n);
  return {
    id: row.id,
    status: row.status as ManualEntry['status'],
    date: row.date,
    description: row.description,
    lines: ls,
    debitCents: Number(debit),
    differenceCents: diff === 0n ? 0 : Number(diff),
    ...(row.documentId ? { documentId: row.documentId } : {}),
    correctsQuarter: correctsQuarterOf(row),
    journalEntryId: entry?.id ?? null,
    entryNo: entry?.entryNo ?? null,
    reversalEntryId: reversal?.id ?? null,
    reversedOn: reversal?.date ?? null,
    reversalCorrectsQuarter: await correctedQuarterOf(tx, ctx.administrationId, reversal?.id ?? null),
    reversal: entry && !reversal ? await reversalOf(tx, ctx, entry, 'boeking', closed) : null,
    postedAt: row.postedAt?.toISOString() ?? null,
    createdVia: row.createdVia,
    createdAt: row.createdAt.toISOString(),
    version: versionOf(row),
    documents: await loadEntryDocuments(tx, ctx, { manualEntryId: row.id }),
    warnings,
  };
}

async function load(tx: Tx, ctx: Ctx, id: string, forUpdate = false): Promise<Row> {
  const q = tx.select().from(manualEntries).where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.id, id)));
  const [row] = forUpdate ? await q.for('update') : await q;
  if (!row) throw notFound('Memoriaalboeking');
  return row;
}

/** Locks a draft for a change. With `version` it refuses when the draft changed since that version was read. */
async function lockDraft(tx: Tx, ctx: Ctx, id: string, version?: string): Promise<Row> {
  const row = await load(tx, ctx, id, true);
  if (row.status !== 'draft') throw new ServiceError('conflict', 'Deze memoriaalboeking is al definitief en kan niet meer worden gewijzigd.');
  if (version !== undefined && versionOf(row) !== version) {
    throw new ServiceError('conflict', 'Dit concept is intussen ergens anders gewijzigd. Je wijzigingen zijn niet opgeslagen. Laad de nieuwste versie en voer ze opnieuw in.');
  }
  return row;
}

/** The accounts, codes and documents the lines refer to, all within the active administration. */
async function loadRefs(tx: Tx, ctx: Ctx, ls: readonly ManualEntryLine[], opening = false) {
  const ids = (pick: (l: ManualEntryLine) => string | null) => [...new Set(ls.flatMap((l) => (pick(l) ? [pick(l)!] : [])))];
  const accountIds = ids((l) => l.ledgerAccountId);
  const codeIds = ids((l) => l.vatCodeId);
  const salesIds = ids((l) => l.salesInvoiceId);
  const purchaseIds = ids((l) => l.purchaseDocumentId);
  const contactIds = ids((l) => l.contactId ?? null);
  const adm = ctx.administrationId;
  const accounts = accountIds.length ? await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, adm), inArray(ledgerAccounts.id, accountIds))) : [];
  const codes = codeIds.length ? await tx.select().from(vatCodes).where(and(eq(vatCodes.administrationId, adm), inArray(vatCodes.id, codeIds))) : [];
  const sales = salesIds.length
    ? await tx.select({ id: salesInvoices.id, status: salesInvoices.status, kind: salesInvoices.kind, number: salesInvoices.number, contactId: salesInvoices.contactId }).from(salesInvoices).where(and(eq(salesInvoices.administrationId, adm), inArray(salesInvoices.id, salesIds)))
    : [];
  const purchases = purchaseIds.length
    ? await tx.select({ id: purchaseDocuments.id, status: purchaseDocuments.status, invoiceNumber: purchaseDocuments.invoiceNumber, contactId: purchaseDocuments.contactId, totalCents: purchaseDocuments.totalCents }).from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, adm), inArray(purchaseDocuments.id, purchaseIds)))
    : [];
  const people = contactIds.length
    ? await tx.select({ id: contacts.id, name: contacts.companyName, countryCode: contacts.countryCode, vatId: contacts.vatId }).from(contacts).where(and(eq(contacts.administrationId, adm), inArray(contacts.id, contactIds)))
    : [];
  // A customer can be named in every legal form; anybody else is a person who paid in advance. Posting checks the account.
  const noCustomer = ls.findIndex((l) => l.contactId && !codes.some((c) => c.id === l.vatCodeId && needsCustomerVatId(toDef(c))));
  if (noCustomer >= 0 && !(await loadProfile(tx, adm)).advancesAccount) {
    throw new ServiceError('validation', `Regel ${noCustomer + 1}: ${CUSTOMER_ON_WRONG_LINE}`, { code: 'contact_on_wrong_account', line: noCustomer });
  }
  for (const id of contactIds) if (!people.some((p) => p.id === id)) throw new ServiceError('validation', 'Een contact van de memoriaalboeking bestaat niet in deze administratie.');
  const bankLedgers = new Set((await tx.select({ id: bankAccounts.ledgerAccountId }).from(bankAccounts).where(eq(bankAccounts.administrationId, adm))).map((r) => r.id));
  for (const id of accountIds) if (!accounts.some((a) => a.id === id)) throw new ServiceError('validation', 'Een grootboekrekening van de memoriaalboeking bestaat niet in deze administratie.');
  for (const id of codeIds) if (!codes.some((c) => c.id === id)) throw new ServiceError('validation', 'Een btw-code van de memoriaalboeking bestaat niet in deze administratie.');
  if (ls.some((l) => isCorrectionGrid(l.vatGrid))) await requireCountry(tx, ctx, 'BE', 'Een btw-regularisatie in rooster 61 of 62');
  await checkCodeIdsFit(tx, adm, codeIds);
  const vatPeriod = await loadVatPeriod(tx, adm);
  for (const a of accounts) checkAccountFits(vatPeriod, a);
  for (const id of salesIds) if (!sales.some((s) => s.id === id)) throw new ServiceError('validation', 'Een verkoopfactuur van de memoriaalboeking bestaat niet in deze administratie.');
  for (const id of purchaseIds) if (!purchases.some((p) => p.id === id)) throw new ServiceError('validation', 'Een inkoopstuk van de memoriaalboeking bestaat niet in deze administratie.');
  // Only the opening balance from filed annual accounts sets the first balance of a bank account.
  for (const id of accountIds) if (bankLedgers.has(id) && !opening) throw new ServiceError('validation', 'De grootboekrekening van een bankrekening wordt alleen via de banktransacties geboekt, niet met een memoriaalboeking.');
  return { accounts, codes, sales, purchases, people };
}

export function toDef(c: typeof vatCodes.$inferSelect): VatCodeDef {
  return {
    code: c.code,
    name: c.name,
    direction: c.direction as VatCodeDef['direction'],
    rateBps: c.rateBps,
    mechanism: c.mechanism as VatCodeDef['mechanism'],
    baseRubric: c.baseRubric as VatCodeDef['baseRubric'],
    vatRubric: c.vatRubric as VatCodeDef['vatRubric'],
    deductionRubric: c.deductionRubric as VatCodeDef['deductionRubric'],
    deductibleBps: c.deductibleBps,
    periodBasis: c.periodBasis as VatCodeDef['periodBasis'],
    requiresCustomerVatId: c.requiresCustomerVatId,
    invoiceNote: c.invoiceNote,
  };
}

/** B21: up to EUR 1.000 VAT difference a correction goes into the next return; above it, a suppletion. */
const SUPPLETION_THRESHOLD_CENTS = 100000n;

const CUSTOMER_ON_WRONG_LINE = `Alleen een regel met een btw-code die het btw-id van de klant vraagt, noemt een klant. ${NO_PERSON_HERE}`;

/** The other codes have their Dutch text in the error itself. */
const ERROR_MESSAGES: Record<Exclude<ManualEntryErrorCode, 'customer_missing' | 'customer_vat_id'>, string> = {
  invalid_entry: 'De memoriaalboeking moet minstens twee regels hebben, geen regel van 0 en in balans zijn (debet is credit).',
  vat_account_needs_vat_code: 'Een regel op Te betalen of Te vorderen btw heeft een btw-code nodig; daaruit volgt de rubriek van de aangifte.',
  vat_code_not_for_account: 'Deze btw-code past niet bij de rekening van de regel.',
  sales_code_needs_revenue_account: 'Een verkoopcode hoort bij een omzetrekening.',
  purchase_code_needs_cost_account: 'Een inkoopcode hoort bij een kosten- of activarekening.',
  debtors_needs_sales_invoice: 'Een regel op Debiteuren verwijst naar een verkoopfactuur.',
  creditors_needs_purchase_document: 'Een regel op Crediteuren verwijst naar een inkoopstuk.',
  reference_on_wrong_account: 'Alleen een regel op Debiteuren verwijst naar een verkoopfactuur, en alleen een regel op Crediteuren naar een inkoopstuk.',
  correction_on_wrong_account: 'Rooster 61 hoort op Verschuldigde btw en rooster 62 op Terugvorderbare btw.',
  correction_on_wrong_side: 'Rooster 61 boek je credit en rooster 62 debet. Is de regularisatie in het voordeel van de ander, kies dan het andere rooster.',
  correction_with_vat_code: 'Een regularisatie in rooster 61 of 62 heeft geen btw-code.',
  contact_on_wrong_account: 'Alleen een regel op de rekening voor voorgeschoten bedragen noemt een persoon, en alleen een regel met een btw-code die het btw-id van de klant vraagt een klant.',
};

// ===== Read =====

export async function getManualEntry(ctx: Ctx, id: string): Promise<ManualEntry> {
  const mid = parseInput(uuid, id);
  return read(ctx, async (tx) => {
    const row = await load(tx, ctx, mid);
    const warnings = await suppletionWarnings(tx, ctx, row);
    if (row.status === 'draft') warnings.push(...(await resultWarnings(tx, ctx, row)));
    if (await isPaired(tx, ctx, mid)) warnings.push({ code: 'accrual_pair', message: PAIRED });
    const filedYear = row.status === 'draft' ? await openingOf(tx, ctx, mid) : null;
    if (filedYear !== null) {
      warnings.push({ code: 'opening_from_filing', message: `Deze beginbalans komt uit de jaarrekening van ${filedYear}, die alleen totalen per rubriek heeft. Verdeel ze over de juiste rekeningen voor je ze definitief maakt. Wat er na te kijken is, staat bij Rapporten, Jaareinde, Vorige jaarrekening.` });
    }
    return manualEntryView(tx, ctx, row, warnings);
  });
}

/** For a bv: whether the entry takes from Onverdeeld resultaat what is there (B117). */
async function resultWarnings(tx: Tx, ctx: Ctx, row: Row): Promise<{ code: string; message: string }[]> {
  const w = await appropriationWarning(tx, ctx, row.date, z.array(manualEntryLineSchema).parse(row.lines));
  return w ? [w] : [];
}

export const listManualEntriesInput = z
  .object({
    status: z.enum(['draft', 'posted']).optional(),
    limit: z.number().int().min(1).max(100).default(50),
    /** The id of the last item of the previous page (ids are time-ordered). */
    cursor: uuid.optional(),
  })
  .strict();

/** Manual entries, newest first. */
export async function listManualEntries(ctx: Ctx, input: z.input<typeof listManualEntriesInput> = {}): Promise<{ items: ManualEntry[]; nextCursor: string | null }> {
  const q = parseInput(listManualEntriesInput, input);
  return read(ctx, async (tx) => {
    const rows = await tx
      .select()
      .from(manualEntries)
      .where(and(eq(manualEntries.administrationId, ctx.administrationId), q.status ? eq(manualEntries.status, q.status) : undefined, q.cursor ? lt(manualEntries.id, q.cursor) : undefined))
      .orderBy(desc(manualEntries.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const closed = await loadClosedDates(tx, ctx);
    const items: ManualEntry[] = [];
    for (const r of page) items.push(await manualEntryView(tx, ctx, r, [], closed));
    return { items, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
  });
}

// ===== Drafts =====

export async function createManualEntryDraft(ctx: Ctx, input: z.input<typeof createManualEntryDraftInput>): Promise<ManualEntry> {
  const { idempotencyKey: key, ...data } = parseInput(createManualEntryDraftInput, input);
  const ls = normalizeLines(data.lines);
  return mutate(ctx, { action: 'manual_entry.create_draft', entityType: 'manual_entry', input: { ...data, lines: ls }, idempotencyKey: key }, async (tx) => {
    const row = await insertManualEntryDraft(tx, ctx, { ...data, lines: ls, correctsPeriodStart: await correctsPeriodStart(tx, ctx, data.correctsQuarter ?? null) });
    return { result: await manualEntryView(tx, ctx, row), entityId: row.id, summary: { lines: ls.length } };
  });
}

/** Stores a draft inside the caller's transaction, after checking what its lines refer to. */
export async function insertManualEntryDraft(tx: Tx, ctx: Ctx, input: { date: string; description: string; lines: ManualEntryLine[]; documentId?: string | null; correctsPeriodStart?: string | null; opening?: boolean }): Promise<Row> {
  await loadRefs(tx, ctx, input.lines, input.opening);
  const [row] = await tx
    .insert(manualEntries)
    .values({ administrationId: ctx.administrationId, date: input.date, description: input.description, lines: input.lines, documentId: input.documentId ?? null, correctsPeriodStart: input.correctsPeriodStart ?? null, createdByUserId: ctx.userId, createdVia: ctx.source })
    .returning();
  if (!row) throw new Error('manual entry insert returned nothing');
  return row;
}

/** Of the two entries of an accrual (Belgium, BE31) one alone would leave a wrong amount in a year. */
async function refusePaired(tx: Tx, ctx: Ctx, id: string): Promise<void> {
  if (await isPaired(tx, ctx, id)) throw new ServiceError('validation', PAIRED);
}

async function isPaired(tx: Tx, ctx: Ctx, id: string): Promise<boolean> {
  const [pair] = await tx.select({ id: accruals.id }).from(accruals).where(and(eq(accruals.administrationId, ctx.administrationId), or(eq(accruals.firstManualEntryId, id), eq(accruals.secondManualEntryId, id))));
  return pair !== undefined;
}

/** The year of the filed annual accounts this entry opens the books with (Belgium, BE33), or null. */
async function openingOf(tx: Tx, ctx: Ctx, id: string): Promise<number | null> {
  const [filed] = await tx.select({ year: filedAccounts.fiscalYear }).from(filedAccounts).where(and(eq(filedAccounts.administrationId, ctx.administrationId), eq(filedAccounts.openingEntryId, id)));
  return filed?.year ?? null;
}

const PAIRED = 'Deze boeking hoort bij een andere: samen verdelen ze een bedrag over twee jaren. Maak ze samen definitief, of verwijder of boek ze samen tegen, bij Rapporten, Jaareinde, Over twee jaren.';

export async function updateManualEntryDraft(ctx: Ctx, input: z.input<typeof updateManualEntryDraftInput>): Promise<ManualEntry> {
  const { idempotencyKey: key, id, expectedVersion: version, ...data } = parseInput(updateManualEntryDraftInput, input);
  const ls = data.lines ? normalizeLines(data.lines) : undefined;
  return mutate(ctx, { action: 'manual_entry.update_draft', entityType: 'manual_entry', input: { id, ...data, lines: ls, expectedVersion: version }, idempotencyKey: key }, async (tx) => {
    const before = await lockDraft(tx, ctx, id, version);
    await refusePaired(tx, ctx, id);
    if (ls) await loadRefs(tx, ctx, ls, (await openingOf(tx, ctx, id)) !== null);
    // The same quarter again is no change: a draft can still be edited when that quarter was reopened since.
    const corrects = data.correctsQuarter;
    const unchanged = corrects === undefined || (corrects !== null && quarterRange(corrects.year, corrects.quarter).start === before.correctsPeriodStart);
    const [row] = await tx
      .update(manualEntries)
      .set({ ...(data.date ? { date: data.date } : {}), ...(data.description ? { description: data.description } : {}), ...(ls ? { lines: ls } : {}), ...(unchanged ? {} : { correctsPeriodStart: await correctsPeriodStart(tx, ctx, corrects) }), updatedAt: new Date() })
      .where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.id, id)))
      .returning();
    if (!row) throw notFound('Memoriaalboeking');
    return { result: await manualEntryView(tx, ctx, row), entityId: id, summary: { lines: ls?.length ?? null } };
  });
}

export async function deleteManualEntryDraft(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  const { id } = parseInput(z.object({ id: uuid }).strict(), input);
  return mutate(ctx, { action: 'manual_entry.delete_draft', entityType: 'manual_entry', input: { id } }, async (tx) => {
    await lockDraft(tx, ctx, id);
    await refusePaired(tx, ctx, id);
    await tx.delete(manualEntries).where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.id, id)));
    return { result: { id }, entityId: id };
  });
}

// ===== Post =====

export const postManualEntryInput = z.object({ id: uuid, expectedVersion, idempotencyKey }).strict();

/**
 * Posts a draft: validates the lines (B31) and books them as one journal entry on the memoriaal date
 * (source 'manual'). The database refuses a date in a closed period, and VAT lines in a closed VAT
 * period; for a quarter whose return is closed in the app the refusal says how to correct it. With `correctsQuarter` on the draft it is a correction on that quarter, and its VAT date lies in
 * the first quarter without a return (B250). A line with a code that needs the customer's VAT id names the customer and
 * keeps that VAT id; the reversal copies it without asking again. Returns warnings when a document ends up overpaid.
 */
export async function postManualEntry(ctx: Ctx, input: z.input<typeof postManualEntryInput>): Promise<ManualEntry> {
  const { id, expectedVersion: version, idempotencyKey: key } = parseInput(postManualEntryInput, input);
  return mutate(ctx, { action: 'manual_entry.post', entityType: 'manual_entry', input: { id, expectedVersion: version }, idempotencyKey: key }, async (tx) => {
    // Period guard before any row lock, as everywhere else, so posting and closing cannot deadlock.
    await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
    const row = await lockDraft(tx, ctx, id, version);
    await refusePaired(tx, ctx, id);
    const { posted, entry, corrects, warnings } = await postDraft(tx, ctx, row);
    return { result: await manualEntryView(tx, ctx, posted, warnings), entityId: row.id, summary: { entryNo: entry.entryNo, lines: entry.lines, ...(corrects ? { correctsQuarter: corrects } : {}) } };
  });
}

/** Books a locked draft inside the caller's transaction, which holds the period guard. */
export async function postDraft(tx: Tx, ctx: Ctx, row: Row): Promise<{ posted: Row; entry: { id: string; entryNo: number; lines: number }; corrects: QuarterRef | null; warnings: { code: string; message: string }[] }> {
  const ls = z.array(manualEntryLineSchema).parse(row.lines);
  const refs = await loadRefs(tx, ctx, ls, (await openingOf(tx, ctx, row.id)) !== null);
  for (const s of refs.sales) if (s.status !== 'final') throw new ServiceError('validation', 'Een memoriaalregel kan alleen verwijzen naar een definitieve verkoopfactuur.');
  for (const p of refs.purchases) if (p.status !== 'booked') throw new ServiceError('validation', 'Een memoriaalregel kan alleen verwijzen naar een geboekt inkoopstuk, niet naar een concept of een tegengeboekt stuk.');
  let built: ReturnType<typeof buildManualEntryLines>;
  try {
    built = buildManualEntryLines(
      ls.map((l) => {
        const code = l.vatCodeId ? refs.codes.find((c) => c.id === l.vatCodeId) : undefined;
        return {
          account: refs.accounts.find((a) => a.id === l.ledgerAccountId)!,
          amountCents: l.amountCents,
          description: l.description,
          vatCode: code ? toDef(code) : null,
          vatGrid: l.vatGrid ?? null,
          salesInvoiceId: l.salesInvoiceId,
          purchaseDocumentId: l.purchaseDocumentId,
          contactId: l.contactId,
          customer: l.contactId ? refs.people.find((p) => p.id === l.contactId) : null,
        };
      }),
      await countryOf(tx, ctx.administrationId),
    );
  } catch (e) {
    if (e instanceof ManualEntryError) {
      const where = e.line === null ? '' : `Regel ${e.line + 1}: `;
      throw new ServiceError('validation', `${where}${e.code === 'customer_missing' || e.code === 'customer_vat_id' ? e.message : ERROR_MESSAGES[e.code]}`, { code: e.code, line: e.line });
    }
    throw e;
  }
  await checkAdvanceLines(tx, ctx, row.date, ls);
  const corrects = correctsQuarterOf(row);
  // The same lines as the database refuses in a closed VAT quarter.
  const onVatAccount = (accountId: string) => ['vat_payable', 'vat_receivable'].includes(refs.accounts.find((a) => a.id === accountId)?.systemRole ?? '');
  if (!corrects && built.some((l) => !!l.vatRubric || onVatAccount(l.accountId))) await refuseUnnamedCorrection(tx, ctx, { bookingDate: row.date, lines: built });
  const placement = corrects ? await placeVatOnQuarter(tx, ctx, { quarter: corrects, bookingDate: row.date, lines: built }) : { vatDate: row.date, corrects: null };
  // Before the booking: what is on the account now, against what this takes from it.
  const resultWarning = await resultWarnings(tx, ctx, row);
  const entry = await insertJournalEntry(tx, ctx.administrationId, {
    date: row.date,
    vatDate: placement.vatDate,
    description: row.description,
    sourceType: 'manual',
    manualEntryId: row.id,
    createdByUserId: ctx.userId,
    createdVia: ctx.source,
    lines: built.map((l, i) => ({
      ledgerAccountId: l.accountId,
      amountCents: l.amountCents,
      description: l.description ?? null,
      vatCodeId: ls[i]!.vatCodeId,
      vatRubric: l.vatRubric ?? null,
      vatComponent: l.vatComponent ?? null,
      contactId: l.salesInvoiceId ? refs.sales.find((s) => s.id === l.salesInvoiceId)!.contactId : l.purchaseDocumentId ? (refs.purchases.find((p) => p.id === l.purchaseDocumentId)!.contactId ?? null) : (l.contactId ?? null),
      salesInvoiceId: l.salesInvoiceId,
      purchaseDocumentId: l.purchaseDocumentId,
      customerVatId: l.customerVatId ?? null,
    })),
  });
  await recordVatCorrection(tx, ctx, { entryId: entry.id, placement, lines: built });
  const [posted] = await tx
    .update(manualEntries)
    .set({ status: 'posted', postedAt: new Date(), postedByUserId: ctx.userId, updatedAt: new Date() })
    .where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.id, row.id)))
    .returning();
  const warnings = await overpaidWarnings(tx, ctx, refs);
  warnings.push(...(await suppletionWarnings(tx, ctx, posted!)), ...resultWarning);
  return { posted: posted!, entry: { ...entry, lines: built.length }, corrects, warnings };
}

/**
 * B21, B41, B250: without a corrected quarter the VAT of a memoriaal goes into the return of its own quarter.
 * When it does correct an earlier return and the memoriaal entries of the quarter change the VAT by more than
 * EUR 1.000, that takes a suppletion, and the same VAT may not be in the next return as well. The warning says
 * how to take it out and book it on the right quarter, so it only shows while the quarter is open. A quarter without a
 * return closed in the app cannot be corrected; that VAT goes straight to Btw-afdracht. An entry
 * that names the quarter it corrects does not count: closing keeps it out by itself. A reversal with its
 * VAT in the same quarter, which is where it goes while that is open (B242), has no effect.
 * Belgium has no suppletion: a correction always goes into the next return (BE16).
 */
async function suppletionWarnings(tx: Tx, ctx: Ctx, row: Row): Promise<{ code: string; message: string }[]> {
  if (row.status !== 'posted' || (await countryOf(tx, ctx.administrationId)) !== 'NL') return [];
  const r = await tx.execute<{ vat_date: string; reversal: boolean; vat: boolean; locked: boolean; correction: boolean }>(sql`
    select e.vat_date::text as vat_date, e.reverses_entry_id is not null as reversal,
           exists (select 1 from journal_lines l where l.administration_id = e.administration_id and l.entry_id = e.id and l.vat_component = 'vat') as vat,
           exists (select 1 from period_locks p where p.administration_id = e.administration_id and p.released_at is null and e.vat_date between p.start_date and p.end_date) as locked,
           exists (select 1 from vat_corrections c where c.administration_id = e.administration_id and c.entry_id = e.id) as correction
      from journal_entries e
     where e.administration_id = ${ctx.administrationId} and e.manual_entry_id = ${row.id}`);
  const original = r.rows.find((e) => !e.reversal);
  const reversal = r.rows.find((e) => e.reversal);
  const entry = reversal ?? original;
  if (!original || !entry || !entry.vat || entry.locked || entry.correction) return [];
  if (reversal && quarterOf(reversal.vat_date).start === quarterOf(original.vat_date).start) return [];
  const effect = await quarterMemoriaalVatEffect(tx, ctx, entry.vat_date);
  if (effect <= SUPPLETION_THRESHOLD_CENTS && effect >= -SUPPLETION_THRESHOLD_CENTS) return [];
  const undo = reversal
    ? 'Maak dan eerst een memoriaalboeking met dezelfde regels en btw-codes als de oorspronkelijke, op de datum van de tegenboeking.'
    : 'Boek deze boeking dan eerst tegen op haar eigen datum.';
  return [
    {
      code: 'suppletion',
      message:
        'De memoriaalboekingen van dit kwartaal veranderen de btw samen met meer dan EUR 1.000. Dat bedrag komt in de aangifte van dit kwartaal. ' +
        'Verbeteren ze een kwartaal dat al is aangegeven, dan moet dat met een suppletie bij de Belastingdienst (B21) en mag het niet ook in deze aangifte. ' +
        `${undo} Is de aangifte over dat kwartaal in Daelder afgesloten, boek de correctie daarna opnieuw met btw-codes en kies daarbij het kwartaal dat ze verbetert. ` +
        'Is het een geïmporteerd kwartaal of een van voor de start in Daelder, dan maak je de suppletie buiten Daelder: boek de correctie daarna zonder btw-codes, met het btw-bedrag op Btw-afdracht.',
    },
  ];
}

/** The net VAT effect (due minus deductible) of all memoriaal entries with a VAT date in the quarter of `date`, without marked corrections. */
async function quarterMemoriaalVatEffect(tx: Tx, ctx: Ctx, date: string): Promise<bigint> {
  const { start, end } = quarterOf(date);
  const r = await tx.execute<{ s: string }>(sql`
    select coalesce(-sum(l.amount_cents), 0)::text as s
      from journal_entries e join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
     where e.administration_id = ${ctx.administrationId} and e.manual_entry_id is not null and l.vat_component = 'vat'
       and e.vat_date between ${start}::date and ${end}::date
       and not exists (select 1 from vat_corrections c where c.administration_id = e.administration_id and c.entry_id = e.id)`);
  return BigInt(r.rows[0]?.s ?? '0');
}

// ===== Reverse =====

export const reverseManualEntryInput = z.object({ id: uuid, date: z.iso.date(), vatCorrection: z.boolean().optional(), idempotencyKey }).strict();

/**
 * Reverses a posted memoriaal: a journal entry with the opposite lines on `date`, which must lie in an
 * open period (the database refuses a closed one). Its VAT goes out of the quarter of the memoriaal while
 * that takes VAT (B242). When the return of that quarter is closed in the app, or the memoriaal is itself a correction,
 * the reversal is a correction and refuses until `vatCorrection` is given (B254). The memoriaal stays posted and shows
 * its reversal.
 * Not via MCP, like posting.
 */
export async function reverseManualEntry(ctx: Ctx, input: z.input<typeof reverseManualEntryInput>): Promise<ManualEntry> {
  const { idempotencyKey: key, vatCorrection, ...data } = parseInput(reverseManualEntryInput, input);
  return mutate(ctx, { action: 'manual_entry.reverse', entityType: 'manual_entry', input: { ...data, vatCorrection: vatCorrection || undefined }, idempotencyKey: key }, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
    const row = await load(tx, ctx, data.id, true);
    await refusePaired(tx, ctx, row.id);
    if (row.status !== 'posted') throw new ServiceError('validation', 'Alleen een definitieve memoriaalboeking kan worden tegengeboekt.');
    const { reverses, entryNo, correctsQuarter } = await reversePosted(tx, ctx, row, data.date, vatCorrection);
    return { result: await manualEntryView(tx, ctx, row, await suppletionWarnings(tx, ctx, row)), entityId: row.id, summary: { reverses, entryNo, ...(correctsQuarter ? { correctsQuarter } : {}) } };
  });
}

/** Reverses a posted memoriaal inside the caller's transaction, which holds the period guard. */
export async function reversePosted(tx: Tx, ctx: Ctx, row: Row, date: string, vatCorrection?: boolean): Promise<{ reverses: number; entryNo: number; correctsQuarter: QuarterRef | null }> {
  const [original] = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.manualEntryId, row.id), sql`${journalEntries.reversesEntryId} is null`));
  if (!original) throw new Error(`posted manual entry ${row.id} has no journal entry`);
  const entry = await bookReversal(tx, ctx, original, { date, description: `Tegenboeking memoriaal: ${row.description}`.slice(0, 500), vatCorrection });
  return { reverses: original.entryNo, entryNo: entry.entryNo, correctsQuarter: entry.correctsQuarter };
}

/** A document whose open amount now has the wrong sign (paid more than its total) gets a warning. */
async function overpaidWarnings(tx: Tx, ctx: Ctx, refs: Awaited<ReturnType<typeof loadRefs>>): Promise<{ code: string; message: string }[]> {
  const warnings: { code: string; message: string }[] = [];
  const open = async (column: 'sales_invoice_id' | 'purchase_document_id', role: string, id: string) => {
    const r = await tx.execute<{ open: string }>(sql`
      select coalesce(sum(l.amount_cents), 0)::text as open
        from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
       where l.administration_id = ${ctx.administrationId} and ${sql.raw(`l.${column}`)} = ${id}::uuid and a.system_role = ${role}`);
    return Number(r.rows[0]?.open ?? 0);
  };
  for (const s of refs.sales) {
    const o = await open('sales_invoice_id', 'debtors', s.id);
    if ((s.kind === 'credit_note' && o > 0) || (s.kind !== 'credit_note' && o < 0)) {
      warnings.push({ code: 'document_overpaid', message: `Op factuur ${s.number ?? ''} is nu meer betaald of verrekend dan het totaal.` });
    }
  }
  for (const p of refs.purchases) {
    // Creditors are credited with the total: open is normally minus the total (a credit note: positive).
    const o = await open('purchase_document_id', 'creditors', p.id);
    if ((p.totalCents ?? 0) * o > 0) {
      warnings.push({ code: 'document_overpaid', message: `Op inkoopstuk ${p.invoiceNumber ?? ''} is nu meer betaald dan het totaal.` });
    }
  }
  return warnings;
}

