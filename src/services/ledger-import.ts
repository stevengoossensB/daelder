import { and, asc, eq, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type ResultWords, closesAtYearEnd } from '@/core/legal-form-profiles';
import { formatEuro } from '@/core/money';
import { addDays } from '@/core/sales-invoice';
import { type AccountType, type SystemRole } from '@/core/seed-data';
import { splitQuarterWarning } from '@/core/split-quarter';
import { type VatCodeDef } from '@/core/vat';
import { VAT_ACCOUNT_ROLES, belongsInVatReturn } from '@/core/vat-period';
import {
  type ImportEntry,
  type ImportMapping,
  type XafCustomerSupplier,
  type XafFile,
  type XafOpenItem,
  XafError,
  XafMappingError,
  accountBalances,
  bankAccountsOf,
  buildOpeningEntry,
  buildTransactionEntries,
  deriveOpenItems,
  hasYearEndClosing,
  missingOpeningBalance,
  movesResultOfEarlierYears,
  parseXaf,
  suggestAccountMapping,
  suggestVatCodeMapping,
  usedAccountIds,
  usedVatCodes,
  validateMapping,
  hasVat,
  vatNotes,
} from '@/core/xaf';
import { insertJournalEntry } from '@/db/journal-store';
import { administrations, bankAccounts, contacts, documents, journalEntries, ledgerAccounts, ledgerImports, purchaseDocuments, salesInvoices, vatCodes } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { getStorage } from '@/lib/storage';
import { importedAdvancesWarnings } from './advances';
import { type Ctx, ServiceError, notFound } from './context';
import { requireCountry } from './country';
import { storeDocument } from './documents';
import { loadProfile } from './legal-form';
import { isPrivateAccount } from './ledger-accounts';
import { loadPartners } from './partners';
import { todayInNetherlands } from './reports';
import { mutate, parseInput, read, requirePermission } from './run';
import { loadVatPeriod, noVatCode } from './vat-period';
import { inUploadTurn, limitUploads } from './upload-limit';

/**
 * Import of a Moneybird (or other) auditfile, XAF 3.2 or 4.0 (PLAN.md 5.6, fase 6). Three steps:
 * upload (stores the file as a document of kind ledger_file and returns the preview), preview
 * (summary, suggested mapping of accounts and VAT codes, open items) and confirm (with the mapping
 * the user approved). Confirm books, in one transaction: new ledger accounts, the relations as
 * contacts, the opening balance (source opening_balance) and every transaction (source
 * ledger_import) as journal entries with the ledger import id, and the open debtors and creditors
 * at year end as imported sales invoices and purchase documents, so that later bank payments can be
 * matched. The imported period is read-only afterwards (0007_ledger_import.sql). Not via MCP (PLAN.md 8).
 */

export const MAX_LEDGER_FILE_BYTES = 20 * 1024 * 1024;

/** ledger_imports.format of a start with a typed opening balance (opening-balance.ts). It has no auditfile. */
export const OPENING_BALANCE_FORMAT = 'opening_balance';

const uuid = z.uuid();
const idempotencyKey = z.string().min(1).max(200).optional();
const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;

// ===== Schemas (input and output, for the UI) =====

/** Where an XAF account goes: an existing ledger account, or a new one. */
export const accountTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), ledgerAccountId: uuid }).strict(),
  z
    .object({
      kind: z.literal('new'),
      code: z.string().regex(/^[0-9A-Za-z.-]{1,10}$/, 'Code: 1 tot 10 letters, cijfers, punten of streepjes'),
      name: z.string().trim().min(1).max(200),
      type: z.enum(ACCOUNT_TYPES),
    })
    .strict(),
]);
export type AccountTarget = z.infer<typeof accountTargetSchema>;

export const uploadLedgerFileInput = z
  .object({
    filename: z.string().trim().min(1).max(255),
    bytes: z.custom<Uint8Array>((v) => v instanceof Uint8Array, 'Geen bestand.').refine((b) => b.byteLength > 0 && b.byteLength <= MAX_LEDGER_FILE_BYTES, 'Het bestand is leeg of groter dan 20 MB.'),
    idempotencyKey,
  })
  .strict();

export const previewLedgerImportInput = z.object({ documentId: uuid }).strict();

export const confirmLedgerImportInput = z
  .object({
    documentId: uuid,
    /** XAF account id (accID) to its target. Every used account must be mapped. */
    accountMapping: z.record(z.string().min(1).max(100), accountTargetSchema),
    /** XAF VAT code id (vatID) to the id of one of our VAT codes. Every used VAT code must be mapped. */
    vatCodeMapping: z.record(z.string().min(1).max(100), uuid),
    /** The user knows that every balance starts at zero. Required, and only used, for a file without an opening balance (B248). */
    startsAtZero: z.boolean().optional(),
    idempotencyKey,
  })
  .strict();

const suggestionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), ledgerAccountId: uuid, code: z.string(), name: z.string() }),
  z.object({ kind: z.literal('new'), code: z.string(), name: z.string(), type: z.enum(ACCOUNT_TYPES) }),
]);

export const ledgerImportPreviewSchema = z.object({
  documentId: uuid,
  filename: z.string(),
  format: z.enum(['xaf_3_2', 'xaf_4_0']),
  fiscalYear: z.number().int(),
  periodStart: z.string(),
  periodEnd: z.string(),
  software: z.string().nullable(),
  companyName: z.string().nullable(),
  counts: z.object({
    accounts: z.number().int(),
    usedAccounts: z.number().int(),
    vatCodes: z.number().int(),
    relations: z.number().int(),
    openingLines: z.number().int(),
    journals: z.number().int(),
    transactions: z.number().int(),
    lines: z.number().int(),
  }),
  totals: z.object({ openingDebitCents: z.number().int(), transactionsDebitCents: z.number().int() }),
  accounts: z.array(
    z.object({
      xafId: z.string(),
      description: z.string(),
      kind: z.enum(['balance', 'profit_loss']),
      rgsCode: z.string().nullable(),
      used: z.boolean(),
      openingCents: z.number().int(),
      debitCents: z.number().int(),
      creditCents: z.number().int(),
      closingCents: z.number().int(),
      /** Null for an unused account: it needs no mapping. */
      suggestion: suggestionSchema.nullable(),
    }),
  ),
  vatCodes: z.array(
    z.object({
      xafId: z.string(),
      description: z.string(),
      rubrics: z.array(z.string()),
      used: z.boolean(),
      lineCount: z.number().int(),
      ratesBps: z.array(z.number().int()),
      suggestedVatCodeId: uuid.nullable(),
      suggestedVatCode: z.string().nullable(),
    }),
  ),
  relations: z.array(z.object({ xafId: z.string(), name: z.string(), existingContactId: uuid.nullable(), isCustomer: z.boolean(), isSupplier: z.boolean() })),
  /** Open items at year end with the suggested mapping; the UI recomputes nothing, confirm does. */
  openItems: z.array(z.object({ side: z.enum(['debtors', 'creditors']), relationXafId: z.string().nullable(), relationName: z.string().nullable(), number: z.string(), date: z.string(), openCents: z.number().int() })),
  /** Reasons the import cannot be confirmed at all (already imported, bookings in the period). */
  blockers: z.array(z.string()),
  /** Set for a file without an opening balance: the first warning, and what the user confirms with startsAtZero. */
  missingOpeningBalance: z.object({ warning: z.string(), confirmation: z.string() }).nullable(),
  warnings: z.array(z.string()),
});
export type LedgerImportPreview = z.infer<typeof ledgerImportPreviewSchema>;

export const ledgerImportResultSchema = z.object({
  ledgerImportId: uuid,
  fiscalYear: z.number().int(),
  format: z.enum(['xaf_3_2', 'xaf_4_0']),
  periodStart: z.string(),
  periodEnd: z.string(),
  openingEntryId: uuid.nullable(),
  entryCount: z.number().int(),
  accountsCreated: z.number().int(),
  contactsCreated: z.number().int(),
  contactsMatched: z.number().int(),
  salesInvoicesImported: z.number().int(),
  purchaseDocumentsImported: z.number().int(),
  /** Bank accounts created for the IBANs in the file, on the ledger account each was mapped to (B54). */
  bankAccountsCreated: z.number().int(),
  bookkeepingStartDate: z.string(),
  warnings: z.array(z.string()),
});
export type LedgerImportResult = z.infer<typeof ledgerImportResultSchema>;

export const ledgerImportSummarySchema = z.object({
  id: uuid,
  /** Null for a start with an opening balance. */
  documentId: uuid.nullable(),
  format: z.string(),
  fiscalYear: z.number().int(),
  periodStart: z.string(),
  periodEnd: z.string(),
  entryCount: z.number().int(),
  createdAt: z.string(),
});
export type LedgerImportSummary = z.infer<typeof ledgerImportSummarySchema>;

// ===== Helpers =====

function parseFile(bytes: Uint8Array): XafFile {
  try {
    return parseXaf(bytes);
  } catch (e) {
    if (e instanceof XafError) throw new ServiceError('validation', `De auditfile is niet in orde: ${e.message}`);
    throw e;
  }
}

const formatOf = (f: XafFile) => (f.version === '4.0' ? 'xaf_4_0' : 'xaf_3_2') as 'xaf_3_2' | 'xaf_4_0';

function toDef(c: typeof vatCodes.$inferSelect): VatCodeDef {
  return {
    code: c.code,
    name: c.name,
    direction: c.direction as VatCodeDef['direction'],
    rateBps: c.rateBps,
    mechanism: c.mechanism as VatCodeDef['mechanism'],
    baseRubric: c.baseRubric as VatCodeDef['baseRubric'],
    vatRubric: c.vatRubric as VatCodeDef['vatRubric'],
    deductionRubric: c.deductionRubric as VatCodeDef['deductionRubric'],
    periodBasis: c.periodBasis as VatCodeDef['periodBasis'],
    requiresCustomerVatId: c.requiresCustomerVatId,
    invoiceNote: c.invoiceNote,
  };
}

export async function loadBooks(tx: Tx, administrationId: string) {
  const accounts = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, administrationId)).orderBy(asc(ledgerAccounts.code));
  const codes = await tx.select().from(vatCodes).where(eq(vatCodes.administrationId, administrationId)).orderBy(asc(vatCodes.code));
  const relations = await tx.select().from(contacts).where(eq(contacts.administrationId, administrationId));
  return { accounts, codes, relations };
}
export type Books = Awaited<ReturnType<typeof loadBooks>>;

async function loadFile(tx: Tx, ctx: Ctx, documentId: string) {
  const [doc] = await tx.select().from(documents).where(and(eq(documents.administrationId, ctx.administrationId), eq(documents.id, documentId)));
  if (!doc || doc.kind !== 'ledger_file') throw notFound('Auditfile');
  const bytes = await getStorage().get(doc.storageKey);
  return { doc, file: parseFile(bytes) };
}

export const normalizeName = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(b\.?v\.?|n\.?v\.?|v\.?o\.?f\.?|gmbh|ltd|inc|llc|sarl|sas)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
const normalizeVatId = (s: string | null) => (s ? s.replace(/[\s.]/g, '').toUpperCase() : null);
const externalRef = (xafId: string) => `xaf:${xafId}`.slice(0, 100);

/** Finds the existing contact for a relation: same external reference, VAT id, KVK number or name. */
function contactMatcher(existing: Books['relations']) {
  /** The first contact per value. */
  const index = (valueOf: (c: Books['relations'][number]) => string | null) => {
    const map = new Map<string, Books['relations'][number]>();
    for (const c of existing) {
      const v = valueOf(c);
      if (v && !map.has(v)) map.set(v, c);
    }
    return (v: string | null) => (v ? map.get(v) : undefined);
  };
  const byRef = index((c) => c.externalRef);
  const byVatId = index((c) => normalizeVatId(c.vatId));
  const byKvk = index((c) => c.kvkNumber);
  const byName = index((c) => normalizeName(c.companyName));
  return (r: XafCustomerSupplier) =>
    byRef(externalRef(r.id)) ?? byVatId(normalizeVatId(r.vatId)) ?? byKvk(r.kvkNumber && /^\d{8}$/.test(r.kvkNumber) ? r.kvkNumber : null) ?? byName(normalizeName(r.name));
}

/** Which relations appear on debtors and on creditors, with the given roles. */
function relationUse(file: XafFile, roleOf: (xafAccountId: string) => SystemRole | null) {
  const customers = new Set<string>();
  const suppliers = new Set<string>();
  for (const t of file.transactions) {
    for (const l of t.lines) {
      if (!l.custSupId) continue;
      const role = roleOf(l.accountId);
      if (role === 'debtors') customers.add(l.custSupId);
      if (role === 'creditors') suppliers.add(l.custSupId);
    }
  }
  return (r: XafCustomerSupplier) => {
    const isCustomer = customers.has(r.id) || r.type === 'C' || r.type === 'B';
    const isSupplier = suppliers.has(r.id) || r.type === 'S' || r.type === 'B';
    return { isCustomer: isCustomer || !isSupplier, isSupplier };
  };
}

/**
 * An amount on Debiteuren or Crediteuren that pays or opens no document: an overpayment, a payment
 * without its invoice in the file, or an opening balance on the other side (B53). It stays on the
 * account without a document.
 */
function unallocatedWarning(u: { side: 'debtors' | 'creditors'; amountCents: number }): string {
  const account = u.side === 'debtors' ? 'Debiteuren' : 'Crediteuren';
  return `Een bedrag van ${formatEuro(Math.abs(u.amountCents))} op ${account} (${u.amountCents > 0 ? 'debet' : 'credit'}) hoort bij geen openstaand stuk; het blijft zonder stuk op ${account} staan.`;
}

const MAX_MESSAGES = 500;
/** Thousands of messages help nobody and make the answer very large: the first ones, and how many there are more. */
function firstOf(messages: string[]): string[] {
  return messages.length <= MAX_MESSAGES ? messages : [...messages.slice(0, MAX_MESSAGES), `En nog ${messages.length - MAX_MESSAGES} meldingen zoals deze.`];
}

/** Said in the preview and after the import: the imported year will show no result, or a wrong one (B79). */
function closingWarnings(file: XafFile, mapping: ImportMapping, result: ResultWords): string[] {
  const year = file.header.fiscalYear;
  const closed = hasYearEndClosing(file);
  const statement = result.statement.toLowerCase();
  const profit = result.profit === 'Winst' ? 'de winst' : 'het saldo';
  const accounts = result.profit === 'Winst' ? 'omzet- en kostenrekeningen' : 'rekeningen voor baten en lasten';
  if (movesResultOfEarlierYears(file, (id) => mapping.targetTypes.get(mapping.accounts.get(id) ?? '') === 'equity')) {
    return [
      `De ${statement} van ${year} kan na deze import ${result.profit === 'Winst' ? 'een verkeerde winst' : 'een verkeerd saldo'} tonen. In de beginbalans staat nog resultaat van eerdere jaren, en ${closed ? `de afsluiting van ${year} in de auditfile` : 'een boeking in de auditfile'} haalt dat van de ${accounts} af. De saldi op de balans kloppen wel. Neem ${profit} van ${year} over uit je vorige pakket, of importeer een auditfile van vóór die ${closed ? 'afsluiting' : 'boeking'}.`,
    ];
  }
  if (!closed) return [];
  return [
    `In deze auditfile is boekjaar ${year} al afgesloten: alle ${accounts} eindigen op nul. De ${statement} van ${year} toont daarom EUR 0 resultaat; de balans klopt wel. Wil je ${profit} van dat jaar in Daelder zien, importeer dan een auditfile van vóór de jaarafsluiting.`,
  ];
}

/** Said in the preview and after the import of a file that stops inside a VAT quarter (B258). */
function splitQuarter(file: XafFile, filesVat: boolean): string[] {
  const warning = filesVat ? splitQuarterWarning(file.header.endDate) : null;
  return warning ? [warning] : [];
}

/** Why the file cannot be imported into this administration at all. */
async function blockersFor(tx: Tx, ctx: Ctx, file: XafFile): Promise<{ code: 'conflict' | 'validation'; message: string }[]> {
  const out: { code: 'conflict' | 'validation'; message: string }[] = [];
  const nl = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
  const imports = await tx.select({ fiscalYear: ledgerImports.fiscalYear, format: ledgerImports.format }).from(ledgerImports).where(eq(ledgerImports.administrationId, ctx.administrationId));
  const started = imports.find((i) => i.format === OPENING_BALANCE_FORMAT);
  if (started) {
    out.push({ code: 'conflict', message: `Deze administratie is al begonnen met een beginbalans op 1 januari ${started.fiscalYear + 1}. Een auditfile zou de beginbalans dubbel boeken.` });
  } else if (imports.some((i) => i.fiscalYear === file.header.fiscalYear)) {
    out.push({ code: 'conflict', message: `Boekjaar ${file.header.fiscalYear} is al geïmporteerd.` });
  } else if (imports.length > 0) {
    out.push({ code: 'conflict', message: `Deze administratie heeft al een geïmporteerd boekjaar (${imports.map((i) => i.fiscalYear).join(', ')}). Een tweede import zou de beginbalans dubbel boeken.` });
  }
  const [entry] = await tx
    .select({ date: journalEntries.date })
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, ctx.administrationId), or(lte(journalEntries.date, file.header.endDate), lte(journalEntries.vatDate, file.header.endDate))))
    .limit(1);
  if (hasVat(file) && (await loadVatPeriod(tx, ctx.administrationId)) === 'none') {
    out.push({ code: 'validation', message: 'Deze auditfile heeft boekingen met btw, en deze administratie doet geen btw-aangifte. Zo\'n jaar kan Daelder hier niet overnemen.' });
  }
  if (entry) out.push({ code: 'validation', message: `Er staan al boekingen op of voor ${file.header.endDate}. Een auditfile kan alleen worden geïmporteerd vóór de eerste eigen boeking in of na dat jaar.` });
  // The imported period is read-only for good, so it may not hold days that still need bookings (B76).
  if (file.header.endDate >= todayInNetherlands()) {
    out.push({
      code: 'validation',
      message:
        `De auditfile loopt t/m ${nl(file.header.endDate)} en die periode is nog niet voorbij. Na de import kun je t/m die dag niets meer boeken. ` +
        `Kies een auditfile t/m een dag die al voorbij is, of importeer het vorige boekjaar en boek dit jaar in Daelder.`,
    });
  }
  // A period lock inside the imported year would refuse the import's own entries at confirm (B61).
  const locks = await tx.execute<{ start_date: string; end_date: string }>(sql`
    select start_date::text, end_date::text from period_locks
     where administration_id = ${ctx.administrationId} and released_at is null and start_date <= ${file.header.endDate}::date and end_date >= ${file.header.startDate}::date
     order by start_date`);
  for (const l of locks.rows) {
    out.push({ code: 'validation', message: `Er is al een afgesloten periode ${nl(l.start_date)} t/m ${nl(l.end_date)} in het boekjaar van de auditfile. Geïmporteerde boekingen kunnen daar niet meer bij.` });
  }
  return out;
}

const sumDebit = (amounts: readonly number[]) => amounts.reduce((a, v) => (v > 0 ? a + v : a), 0);

// ===== Preview =====

async function buildPreview(tx: Tx, ctx: Ctx, doc: typeof documents.$inferSelect, file: XafFile): Promise<LedgerImportPreview> {
  const books = await loadBooks(tx, ctx.administrationId);
  const activeAccounts = books.accounts.filter((a) => !a.archivedAt);
  const bankLedgers = new Set((await tx.select({ id: bankAccounts.ledgerAccountId }).from(bankAccounts).where(eq(bankAccounts.administrationId, ctx.administrationId))).map((b) => b.id));
  const partners = await loadPartners(tx, ctx.administrationId);
  const partnerOf = (a: (typeof activeAccounts)[number]) => {
    const p = partners.find((x) => x.id === a.partnerId);
    return p ? { partner: { position: p.position, name: p.name, role: a.partnerRole! } } : {};
  };
  const chart = activeAccounts.map((a) => ({ code: a.code, name: a.name, type: a.type as AccountType, systemRole: a.systemRole as SystemRole | null, bankAccount: bankLedgers.has(a.id), ...partnerOf(a) }));
  const accountByCode = new Map(activeAccounts.map((a) => [a.code, a]));
  const activeCodes = books.codes.filter((c) => !c.archivedAt);
  const codeByCode = new Map(activeCodes.map((c) => [c.code, c]));
  const profile = await loadProfile(tx, ctx.administrationId);
  const suggestion = suggestAccountMapping(file, chart, profile);
  // Without VAT returns every code of the file becomes the code without VAT; a line with VAT is refused after that.
  const withoutVat = (await loadVatPeriod(tx, ctx.administrationId)) === 'none' ? noVatCode(activeCodes, 'purchase').code : null;
  const vatSuggestion = withoutVat ? new Map([...usedVatCodes(file).keys()].map((id) => [id, withoutVat])) : suggestVatCodeMapping(file, activeCodes.map(toDef));
  // The VAT accounts are not used then (B115): which account it must be is up to the user.
  if (withoutVat) for (const [id, s] of suggestion) if (VAT_ACCOUNT_ROLES.has(accountByCode.get(s.code)?.systemRole ?? null)) suggestion.delete(id);
  const balances = accountBalances(file);
  const used = usedAccountIds(file);
  const usedVat = usedVatCodes(file);
  const warnings: string[] = [];
  if (partners.length > 0) {
    // Whose capital it is decides what each partner gets out of the books, so the user checks it (B143).
    warnings.push('Controleer bij elke rekening van het eigen vermogen of de juiste vennoot is gekozen.');
    for (const a of file.accounts) {
      const s = suggestion.get(a.id);
      const type = s?.kind === 'new' ? s.type : s && accountByCode.get(s.code)?.partnerId === null ? accountByCode.get(s.code)!.type : null;
      if (type === 'equity') warnings.push(`Rekening ${a.id} ${a.description} is eigen vermogen, maar van geen vennoot. Hoort ze bij een vennoot, kies dan de rekening van die vennoot.`);
    }
  }

  if (profile.advancesAccount) {
    warnings.push('Wat bestuursleden en vrijwilligers voorschoten, staat in een auditfile vaak zonder naam. Koppel je een rekening daarvan aan de rekening voor voorgeschoten bedragen, dan zie je na de import welk bedrag je nog over personen moet verdelen.');
  }

  // Open items and relation use with the suggested mapping.
  const targetRoles = new Map<string, SystemRole | null>(activeAccounts.map((a) => [a.code, a.systemRole as SystemRole | null]));
  const targetTypes = new Map<string, AccountType>(activeAccounts.map((a) => [a.code, a.type as AccountType]));
  const accounts = new Map<string, string>();
  for (const [id, s] of suggestion) {
    accounts.set(id, s.code);
    if (s.kind === 'new') {
      targetRoles.set(s.code, null);
      targetTypes.set(s.code, s.type);
    }
  }
  const vatDefs = new Map<string, VatCodeDef>();
  for (const [id, code] of vatSuggestion) if (code) vatDefs.set(id, toDef(codeByCode.get(code)!));
  const mapping: ImportMapping = { accounts, targetRoles, targetTypes, vatCodes: vatDefs };
  const roleOf = (xafAccountId: string) => targetRoles.get(accounts.get(xafAccountId) ?? '') ?? null;
  const problems = validateMapping(file, mapping);
  const missingOpening = missingOpeningBalance(file);
  warnings.unshift(...(missingOpening ? [missingOpening.warning] : []), ...closingWarnings(file, mapping, profile.words.result), ...splitQuarter(file, withoutVat === null));
  warnings.push(...firstOf(problems.map((p) => `Voorstel: ${p.message}`)));
  let openItems: LedgerImportPreview['openItems'] = [];
  if (problems.length === 0) {
    warnings.push(...firstOf(vatNotes(file, mapping)));
    const open = deriveOpenItems(file, mapping);
    const names = new Map(file.customersSuppliers.map((r) => [r.id, r.name]));
    openItems = open.items.map((i) => ({ side: i.side, relationXafId: i.contactRef, relationName: i.contactRef ? (names.get(i.contactRef) ?? null) : null, number: i.number, date: i.date, openCents: i.openCents }));
    warnings.push(...firstOf(open.unallocated.map(unallocatedWarning)));
  }
  for (const [id, u] of usedVat) {
    const code = vatSuggestion.get(id);
    const def = code ? codeByCode.get(code) : undefined;
    if (def && u.rates.some((r) => r !== def.rateBps && !(def.mechanism === 'none' && r === 0))) warnings.push(`Btw-code ${id} gebruikt een ander tarief dan ${def.code}.`);
  }
  const usage = relationUse(file, roleOf);
  const matchContact = contactMatcher(books.relations);
  const blockers = (await blockersFor(tx, ctx, file)).map((b) => b.message);
  const lineCount = file.transactions.reduce((a, t) => a + t.lines.length, 0);
  return ledgerImportPreviewSchema.parse({
    documentId: doc.id,
    filename: doc.originalFilename,
    format: formatOf(file),
    fiscalYear: file.header.fiscalYear,
    periodStart: file.header.startDate,
    periodEnd: file.header.endDate,
    software: [file.header.softwareDesc, file.header.softwareVersion].filter(Boolean).join(' ') || null,
    companyName: file.company.name,
    counts: {
      accounts: file.accounts.length,
      usedAccounts: used.size,
      vatCodes: file.vatCodes.length,
      relations: file.customersSuppliers.length,
      openingLines: file.opening?.lines.length ?? 0,
      journals: file.journals.length,
      transactions: file.transactions.length,
      lines: lineCount,
    },
    totals: {
      openingDebitCents: sumDebit((file.opening?.lines ?? []).map((l) => l.amountCents)),
      transactionsDebitCents: sumDebit(file.transactions.flatMap((t) => t.lines.map((l) => l.amountCents))),
    },
    accounts: file.accounts.map((a) => {
      const b = balances.get(a.id)!;
      const s = suggestion.get(a.id);
      const existing = s?.kind === 'existing' ? accountByCode.get(s.code)! : null;
      return {
        xafId: a.id,
        description: a.description,
        kind: a.kind,
        rgsCode: a.rgsCode,
        used: used.has(a.id),
        openingCents: b.openingCents,
        debitCents: b.debitCents,
        creditCents: b.creditCents,
        closingCents: b.closingCents,
        suggestion: !s ? null : existing ? { kind: 'existing', ledgerAccountId: existing.id, code: existing.code, name: existing.name } : s,
      };
    }),
    vatCodes: file.vatCodes.map((v) => {
      const code = vatSuggestion.get(v.id) ?? null;
      return {
        xafId: v.id,
        description: v.description,
        rubrics: v.rubrics,
        used: usedVat.has(v.id),
        lineCount: usedVat.get(v.id)?.lineCount ?? 0,
        ratesBps: usedVat.get(v.id)?.rates ?? [],
        suggestedVatCodeId: code ? codeByCode.get(code)!.id : null,
        suggestedVatCode: code,
      };
    }),
    relations: file.customersSuppliers.map((r) => ({ xafId: r.id, name: r.name, existingContactId: matchContact(r)?.id ?? null, ...usage(r) })),
    openItems,
    blockers,
    missingOpeningBalance: missingOpening && { warning: missingOpening.warning, confirmation: missingOpening.confirmation },
    warnings,
  });
}

/**
 * Stores an auditfile as a document (kind ledger_file) and returns the preview. A file that does not
 * parse is refused and stores nothing.
 */
export async function uploadLedgerFile(ctx: Ctx, input: z.input<typeof uploadLedgerFileInput>): Promise<LedgerImportPreview> {
  const { idempotencyKey: key, ...data } = parseInput(uploadLedgerFileInput, input);
  limitUploads(ctx);
  const documentId = await inUploadTurn(ctx, () => storeLedgerFile(ctx, data, key));
  return previewLedgerImport(ctx, { documentId });
}

async function storeLedgerFile(ctx: Ctx, data: Omit<z.output<typeof uploadLedgerFileInput>, 'idempotencyKey'>, key: string | undefined): Promise<string> {
  await requirePermission(ctx, 'ledger_file.upload');
  const file = parseFile(data.bytes);
  return mutate(ctx, { action: 'ledger_file.upload', entityType: 'document', input: { filename: data.filename, size: data.bytes.byteLength, fiscalYear: file.header.fiscalYear }, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'NL', 'De import van een auditfile (XAF)');
    const doc = await storeDocument(tx, ctx, { kind: 'ledger_file', filename: data.filename, mimeType: 'application/xml', bytes: data.bytes });
    if (doc.kind !== 'ledger_file') throw new ServiceError('validation', 'Dit bestand is al als ander soort document opgeslagen.');
    return { result: doc.id, entityId: doc.id, summary: { fiscalYear: file.header.fiscalYear, format: formatOf(file) } };
  });
}

/** Summary of the stored auditfile, suggested mapping, open items, and what blocks the import. */
export async function previewLedgerImport(ctx: Ctx, input: z.input<typeof previewLedgerImportInput>): Promise<LedgerImportPreview> {
  const { documentId } = parseInput(previewLedgerImportInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'NL', 'De import van een auditfile (XAF)');
    const { doc, file } = await loadFile(tx, ctx, documentId);
    return buildPreview(tx, ctx, doc, file);
  });
}

// ===== Confirm =====

interface Resolved {
  mapping: ImportMapping;
  /** XAF account id to ledger account id, as stored in ledger_imports.account_mapping. */
  accountIds: Record<string, string>;
  vatCodeIds: Record<string, string>;
  vatIdByCode: Map<string, string>;
  created: number;
}

/** Checks the mapping against the file and the books, and creates the new ledger accounts. */
async function resolveMapping(tx: Tx, ctx: Ctx, file: XafFile, books: Books, input: z.output<typeof confirmLedgerImportInput>): Promise<Resolved> {
  const problems: string[] = [];
  const known = new Set(file.accounts.map((a) => a.id));
  for (const id of Object.keys(input.accountMapping)) if (!known.has(id)) problems.push(`Grootboekrekening ${id} staat niet in de auditfile.`);
  const knownVat = new Set(file.vatCodes.map((v) => v.id));
  for (const id of Object.keys(input.vatCodeMapping)) if (!knownVat.has(id)) problems.push(`Btw-code ${id} staat niet in de auditfile.`);
  for (const id of usedAccountIds(file)) if (!input.accountMapping[id]) problems.push(`Grootboekrekening ${id} is niet gekoppeld.`);
  for (const id of usedVatCodes(file).keys()) if (!input.vatCodeMapping[id]) problems.push(`Btw-code ${id} is niet gekoppeld.`);

  const byId = new Map(books.accounts.map((a) => [a.id, a]));
  const codes = new Set(books.accounts.map((a) => a.code));
  const newAccounts = new Map<string, { name: string; type: AccountType }>();
  for (const [id, t] of Object.entries(input.accountMapping)) {
    if (t.kind === 'existing') {
      const a = byId.get(t.ledgerAccountId);
      if (!a) problems.push(`De rekening voor ${id} bestaat niet in deze administratie.`);
      else if (a.archivedAt) problems.push(`De rekening ${a.code} voor ${id} is gearchiveerd.`);
    } else if (codes.has(t.code)) {
      problems.push(`Rekeningcode ${t.code} (voor ${id}) bestaat al; kies die rekening of een andere code.`);
    } else {
      const prev = newAccounts.get(t.code);
      if (prev && prev.type !== t.type) problems.push(`Nieuwe rekening ${t.code} heeft twee verschillende soorten.`);
      if (!prev) newAccounts.set(t.code, { name: t.name, type: t.type });
    }
  }
  const codeById = new Map(books.codes.map((c) => [c.id, c]));
  const vatPeriod = await loadVatPeriod(tx, ctx.administrationId);
  if (vatPeriod === 'none') {
    for (const id of usedAccountIds(file)) {
      const t = input.accountMapping[id];
      const a = t?.kind === 'existing' ? byId.get(t.ledgerAccountId) : undefined;
      if (a && VAT_ACCOUNT_ROLES.has(a.systemRole)) problems.push(`Deze administratie doet geen btw-aangifte, dus ${id} kan niet aan ${a.code} ${a.name} worden gekoppeld. Kies een andere balansrekening. Staat daar btw op die bij de kosten hoort, boek die na de import met een memoriaalboeking naar de kosten.`);
    }
  }
  for (const [id, vatCodeId] of Object.entries(input.vatCodeMapping)) {
    const c = codeById.get(vatCodeId);
    if (!c) problems.push(`De btw-code voor ${id} bestaat niet in deze administratie.`);
    else if (c.archivedAt) problems.push(`De btw-code ${c.code} voor ${id} is gearchiveerd.`);
    else if (vatPeriod === 'none' && belongsInVatReturn(c)) problems.push(`Deze administratie doet geen btw-aangifte, dus ${id} kan niet aan btw-code ${c.code} worden gekoppeld.`);
  }
  if (problems.length) throw new ServiceError('validation', problems.join(' '), problems);

  const newIds = new Map<string, string>();
  const profile = await loadProfile(tx, ctx.administrationId);
  const own = [...newAccounts].filter(([, a]) => isPrivateAccount(profile, a)).map(([code, a]) => `Een stichting of vereniging heeft geen privé, dus rekening ${code} ${a.name} wordt niet aangemaakt. Koppel die aan een andere rekening, bijvoorbeeld het vrije vermogen.`);
  if (own.length) throw new ServiceError('validation', own.join(' '), own);
  for (const [code, a] of newAccounts) {
    const [row] = await tx.insert(ledgerAccounts).values({ administrationId: ctx.administrationId, code, name: a.name, type: a.type, closesAtYearEnd: closesAtYearEnd(profile, a.type) }).returning({ id: ledgerAccounts.id });
    newIds.set(code, row!.id);
  }
  const accountIds: Record<string, string> = {};
  for (const [id, t] of Object.entries(input.accountMapping)) accountIds[id] = t.kind === 'existing' ? t.ledgerAccountId : newIds.get(t.code)!;
  const targetRoles = new Map<string, SystemRole | null>(books.accounts.map((a) => [a.id, a.systemRole as SystemRole | null]));
  const targetTypes = new Map<string, AccountType>(books.accounts.map((a) => [a.id, a.type as AccountType]));
  for (const [code, id] of newIds) {
    targetRoles.set(id, null);
    targetTypes.set(id, newAccounts.get(code)!.type);
  }
  const vatDefs = new Map<string, VatCodeDef>(Object.entries(input.vatCodeMapping).map(([id, vatCodeId]) => [id, toDef(codeById.get(vatCodeId)!)]));
  const mapping: ImportMapping = { accounts: new Map(Object.entries(accountIds)), targetRoles, targetTypes, vatCodes: vatDefs };
  const mappingProblems = validateMapping(file, mapping);
  if (mappingProblems.length) throw new ServiceError('validation', mappingProblems.map((p) => p.message).join(' '), mappingProblems);
  return { mapping, accountIds, vatCodeIds: { ...input.vatCodeMapping }, vatIdByCode: new Map(books.codes.map((c) => [c.code, c.id])), created: newIds.size };
}

const text = (s: string | null | undefined, max: number) => {
  const t = (s ?? '').trim();
  return t ? t.slice(0, max) : null;
};

/** Imports the relations as contacts (or matches existing ones); returns XAF id to contact id. */
async function importContacts(tx: Tx, ctx: Ctx, file: XafFile, books: Books, roleOf: (xafAccountId: string) => SystemRole | null) {
  const usage = relationUse(file, roleOf);
  const matchContact = contactMatcher(books.relations);
  const ids = new Map<string, string>();
  let created = 0;
  let matched = 0;
  for (const r of file.customersSuppliers) {
    const found = matchContact(r);
    if (found) {
      ids.set(r.id, found.id);
      matched++;
      continue;
    }
    const country = [r.taxCountry, r.address?.country].map((c) => c?.trim().toUpperCase()).find((c) => c && /^[A-Z]{2}$/.test(c)) ?? 'NL';
    const vatId = normalizeVatId(r.vatId);
    const [row] = await tx
      .insert(contacts)
      .values({
        administrationId: ctx.administrationId,
        ...usage(r),
        companyName: text(r.name, 200) ?? `Relatie ${r.id}`,
        attention: text(r.contactPerson, 200),
        addressLine1: text(r.address?.street, 200),
        postalCode: text(r.address?.postalCode, 20),
        city: text(r.address?.city, 100),
        countryCode: country,
        email: r.email && z.email().safeParse(r.email.trim()).success ? r.email.trim() : null,
        phone: text(r.phone, 40),
        kvkNumber: r.kvkNumber && /^\d{8}$/.test(r.kvkNumber.trim()) ? r.kvkNumber.trim() : null,
        vatId: vatId && /^[A-Z]{2}[0-9A-Z+*]{2,13}$/.test(vatId) ? vatId : null,
        externalRef: externalRef(r.id),
      })
      .returning({ id: contacts.id });
    ids.set(r.id, row!.id);
    created++;
  }
  return { ids, created, matched };
}

/** The company on an imported invoice. */
export const sellerSnapshot = (adm: typeof administrations.$inferSelect) => ({
  name: adm.legalName ?? adm.name,
  addressLine1: adm.addressLine1,
  addressLine2: adm.addressLine2,
  postalCode: adm.postalCode,
  city: adm.city,
  countryCode: adm.countryCode,
  kvkNumber: adm.kvkNumber,
  vatId: adm.vatId,
  iban: adm.iban,
  email: adm.email,
  phone: adm.phone,
  invoiceFooter: adm.invoiceFooter,
  logoDocumentId: adm.logoDocumentId,
});

/** The open items as imported sales invoices and purchase documents; returns open item ref to document. */
async function importOpenItems(
  tx: Tx,
  ctx: Ctx,
  file: XafFile,
  items: readonly XafOpenItem[],
  ledgerImportId: string,
  contactIds: Map<string, string>,
  vatDefs: Map<string, VatCodeDef>,
) {
  const [adm] = await tx.select().from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!adm) throw notFound('Administratie');
  const refs = new Map<string, { kind: 'sales' | 'purchase'; id: string; contactId: string }>();
  const note = `Geïmporteerd uit de auditfile ${file.header.fiscalYear}`;
  // Open items without a relation: from the opening balance (an auditfile has no relations there),
  // or a document line without custSupID. One placeholder per side and origin (B36, B55).
  const placeholders = new Map<string, string>();
  const placeholderFor = async (side: 'debtors' | 'creditors', fromOpening: boolean) => {
    const key = `${side}:${fromOpening}`;
    const known = placeholders.get(key);
    if (known) return known;
    const sideName = side === 'debtors' ? 'debiteuren' : 'crediteuren';
    const [row] = await tx
      .insert(contacts)
      .values({
        administrationId: ctx.administrationId,
        isCustomer: side === 'debtors',
        isSupplier: side === 'creditors',
        companyName: fromOpening ? `Onbekend (beginbalans ${file.header.fiscalYear}, ${sideName})` : `Onbekend (zonder relatie in de auditfile ${file.header.fiscalYear}, ${sideName})`,
        externalRef: fromOpening ? `xaf:beginbalans:${file.header.fiscalYear}:${side}` : `xaf:zonder-relatie:${file.header.fiscalYear}:${side}`,
      })
      .returning({ id: contacts.id });
    placeholders.set(key, row!.id);
    return row!.id;
  };
  const existingNumbers = new Set((await tx.select({ number: salesInvoices.number }).from(salesInvoices).where(eq(salesInvoices.administrationId, ctx.administrationId))).map((r) => r.number));
  /** Per number: the last suffix given, so that thousands of equal numbers do not all count from 2. */
  const suffixes = new Map<string, number>();
  let sales = 0;
  let purchases = 0;
  for (const item of items) {
    const contactId = item.contactRef ? contactIds.get(item.contactRef)! : await placeholderFor(item.side, item.ref.startsWith('opening:'));
    const total = item.subtotalCents + item.vatCents;
    if (item.side === 'debtors') {
      let number = item.number.slice(0, 100) || `XAF-${file.header.fiscalYear}-${sales + 1}`;
      const base = item.number.slice(0, 90);
      while (existingNumbers.has(number)) {
        const n = (suffixes.get(base) ?? 1) + 1;
        suffixes.set(base, n);
        number = `${base} (${n})`;
      }
      existingNumbers.add(number);
      const [contact] = await tx.select().from(contacts).where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, contactId)));
      const [row] = await tx
        .insert(salesInvoices)
        .values({
          administrationId: ctx.administrationId,
          kind: 'invoice',
          status: 'final',
          number,
          contactId,
          invoiceDate: item.date,
          dueDate: addDays(item.date, contact?.paymentTermDays ?? adm.defaultPaymentTermDays),
          notes: note,
          subtotalCents: item.subtotalCents,
          vatCents: item.vatCents,
          totalCents: total,
          sellerSnapshot: sellerSnapshot(adm),
          buyerSnapshot: {
            companyName: contact!.companyName,
            attention: contact!.attention,
            addressLine1: contact!.addressLine1,
            addressLine2: contact!.addressLine2,
            postalCode: contact!.postalCode,
            city: contact!.city,
            countryCode: contact!.countryCode,
            vatId: contact!.vatId,
            kvkNumber: contact!.kvkNumber,
          },
          vatSnapshot: {
            perCode: item.vatByCode.map((v) => {
              const d = [...vatDefs.values()].find((x) => x.code === v.vatCode);
              return { code: v.vatCode, name: d?.name ?? v.vatCode, rateBps: d?.rateBps ?? 0, mechanism: d?.mechanism ?? 'charged', baseCents: v.baseCents, vatCents: v.vatCents, note: d?.invoiceNote ?? null };
            }),
            credited: null,
          },
          isImported: true,
          ledgerImportId,
          finalizedAt: new Date(),
          finalizedByUserId: ctx.userId,
        })
        .returning({ id: salesInvoices.id });
      refs.set(item.ref, { kind: 'sales', id: row!.id, contactId });
      sales++;
    } else {
      const [row] = await tx
        .insert(purchaseDocuments)
        .values({
          administrationId: ctx.administrationId,
          status: 'booked',
          contactId,
          invoiceNumber: item.number.slice(0, 100),
          invoiceDate: item.date,
          description: note,
          currency: 'EUR',
          subtotalCents: item.subtotalCents,
          vatCents: item.vatCents,
          totalCents: total,
          isImported: true,
          ledgerImportId,
          bookedAt: new Date(),
          bookedByUserId: ctx.userId,
        })
        .returning({ id: purchaseDocuments.id });
      refs.set(item.ref, { kind: 'purchase', id: row!.id, contactId });
      purchases++;
    }
  }
  return { refs, sales, purchases };
}

/**
 * Books the auditfile with the given mapping. Refused when this year (or any year) is already
 * imported, or when there are journal entries on or before the end of the imported year. A file without an
 * opening balance also needs `startsAtZero`, because the balances cannot be put right by a second import (B248).
 */
export async function confirmLedgerImport(ctx: Ctx, input: z.input<typeof confirmLedgerImportInput>): Promise<LedgerImportResult> {
  const { idempotencyKey: key, ...data } = parseInput(confirmLedgerImportInput, input);
  limitUploads(ctx);
  return mutate(ctx, { action: 'ledger_import.confirm', entityType: 'ledger_import', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'NL', 'De import van een auditfile (XAF)');
    // Exclusive period guard first, as closing does, so no booking runs during the import.
    await tx.execute(sql`select app.lock_periods_for_closing()`);
    const { doc, file } = await loadFile(tx, ctx, data.documentId);
    const blockers = await blockersFor(tx, ctx, file);
    if (blockers.length) throw new ServiceError(blockers[0]!.code, blockers.map((b) => b.message).join(' '));
    const missingOpening = missingOpeningBalance(file);
    if (missingOpening && !data.startsAtZero) throw new ServiceError('validation', missingOpening.refusal);

    const books = await loadBooks(tx, ctx.administrationId);
    const resolved = await resolveMapping(tx, ctx, file, books, data);
    const { mapping } = resolved;
    const roleOf = (xafAccountId: string) => mapping.targetRoles.get(mapping.accounts.get(xafAccountId) ?? '') ?? null;

    let open: ReturnType<typeof deriveOpenItems>;
    let opening: ImportEntry | null;
    let entries: ImportEntry[];
    try {
      open = deriveOpenItems(file, mapping);
      opening = buildOpeningEntry(file, mapping, open);
      entries = buildTransactionEntries(file, mapping, open);
    } catch (e) {
      if (e instanceof XafMappingError || e instanceof XafError) throw new ServiceError('validation', e.message);
      throw e;
    }

    const people = await importContacts(tx, ctx, file, books, roleOf);
    // The database ties the import's entries and documents to the transaction that inserted this row
    // (created_xact and xmin, 0009/0010). That holds only without savepoints: never run the import in a
    // nested transaction (tx.transaction), or the rows get a subtransaction id and are refused (X-N5).
    const [imp] = await tx
      .insert(ledgerImports)
      .values({
        administrationId: ctx.administrationId,
        documentId: doc.id,
        format: formatOf(file),
        fiscalYear: file.header.fiscalYear,
        periodStart: file.header.startDate,
        periodEnd: file.header.endDate,
        accountMapping: resolved.accountIds,
        vatCodeMapping: resolved.vatCodeIds,
        entryCount: entries.length,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
      })
      .returning({ id: ledgerImports.id });
    const ledgerImportId = imp!.id;
    const docs = await importOpenItems(tx, ctx, file, open.items, ledgerImportId, people.ids, new Map(mapping.vatCodes));

    const store = async (e: ImportEntry) =>
      insertJournalEntry(tx, ctx.administrationId, {
        date: e.date,
        vatDate: e.date,
        description: e.description,
        sourceType: e.kind === 'opening_balance' ? 'opening_balance' : 'ledger_import',
        ledgerImportId,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: e.lines.map((l) => {
          const ref = l.openItemRef ? docs.refs.get(l.openItemRef) : undefined;
          return {
            ledgerAccountId: l.accountId,
            amountCents: l.amountCents,
            description: l.description ?? null,
            vatCodeId: l.vatCode ? resolved.vatIdByCode.get(l.vatCode)! : null,
            vatRubric: l.vatRubric ?? null,
            vatComponent: l.vatComponent ?? null,
            contactId: ref?.contactId ?? (l.contactRef ? (people.ids.get(l.contactRef) ?? null) : null),
            salesInvoiceId: ref?.kind === 'sales' ? ref.id : null,
            purchaseDocumentId: ref?.kind === 'purchase' ? ref.id : null,
          };
        }),
      });
    const openingEntry = opening ? await store(opening) : null;
    for (const e of entries) await store(e);

    // Bookkeeping in Daelder starts after the imported year (bank imports skip what came before).
    const start = addDays(file.header.endDate, 1);

    // Each IBAN in the file becomes a bank account on the ledger account it was mapped to (B54), so a
    // later bank file of that IBAN continues the imported balance. Skipped when the IBAN or the ledger
    // account is already a bank account, or the ledger account cannot be one (not a plain asset).
    const existingBanks = await tx.select({ iban: bankAccounts.iban, ledgerAccountId: bankAccounts.ledgerAccountId }).from(bankAccounts).where(eq(bankAccounts.administrationId, ctx.administrationId));
    const takenIbans = new Set(existingBanks.map((b) => b.iban));
    const takenLedgers = new Set(existingBanks.map((b) => b.ledgerAccountId));
    let bankAccountsCreated = 0;
    const skippedBanks: string[] = [];
    for (const b of bankAccountsOf(file)) {
      const ledgerAccountId = resolved.accountIds[b.accountId];
      if (!ledgerAccountId) continue;
      if (takenIbans.has(b.iban) || takenLedgers.has(ledgerAccountId) || mapping.targetTypes.get(ledgerAccountId) !== 'asset' || mapping.targetRoles.get(ledgerAccountId)) {
        // Said out loud (B64): a bank file of this IBAN would otherwise land on another ledger account.
        skippedBanks.push(
          takenIbans.has(b.iban)
            ? `Bankrekening ${b.iban} bestond al; de geïmporteerde rekening ${b.accountId} is er niet aan gekoppeld.`
            : `Rekening ${b.accountId} (${b.iban}) is niet als bankrekening aangemaakt: de gekoppelde grootboekrekening is al van een andere bankrekening of geen gewone activarekening.`,
        );
        continue;
      }
      await tx.insert(bankAccounts).values({ administrationId: ctx.administrationId, iban: b.iban, name: (b.name ?? `Bank ${b.iban}`).slice(0, 100), ledgerAccountId, importStartDate: start });
      takenIbans.add(b.iban);
      takenLedgers.add(ledgerAccountId);
      bankAccountsCreated++;
    }
    const [adm] = await tx.select({ start: administrations.bookkeepingStartDate }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    const bookkeepingStartDate = adm?.start && adm.start > start ? adm.start : start;
    if (bookkeepingStartDate !== adm?.start) await tx.update(administrations).set({ bookkeepingStartDate }).where(eq(administrations.id, ctx.administrationId));

    const warnings = [
      ...(missingOpening ? [missingOpening.afterImport] : []),
      ...closingWarnings(file, mapping, (await loadProfile(tx, ctx.administrationId)).words.result),
      ...splitQuarter(file, (await loadVatPeriod(tx, ctx.administrationId)) !== 'none'),
      ...firstOf(vatNotes(file, mapping)),
      ...firstOf(open.unallocated.map(unallocatedWarning)),
      ...skippedBanks,
      ...(await importedAdvancesWarnings(tx, ctx.administrationId)),
    ];
    const result: LedgerImportResult = {
      ledgerImportId,
      fiscalYear: file.header.fiscalYear,
      format: formatOf(file),
      periodStart: file.header.startDate,
      periodEnd: file.header.endDate,
      openingEntryId: openingEntry?.id ?? null,
      entryCount: entries.length,
      accountsCreated: resolved.created,
      contactsCreated: people.created,
      contactsMatched: people.matched,
      salesInvoicesImported: docs.sales,
      purchaseDocumentsImported: docs.purchases,
      bankAccountsCreated,
      bookkeepingStartDate,
      warnings,
    };
    return { result, entityId: ledgerImportId, summary: { fiscalYear: result.fiscalYear, format: result.format, entries: result.entryCount, openItems: docs.sales + docs.purchases, ...(missingOpening ? { startsAtZero: true } : {}) } };
  });
}

/** How this administration started: the imported auditfile or the opening balance. */
export async function listLedgerImports(ctx: Ctx): Promise<{ items: LedgerImportSummary[] }> {
  return read(ctx, async (tx) => {
    const rows = await tx.select().from(ledgerImports).where(eq(ledgerImports.administrationId, ctx.administrationId)).orderBy(sql`${ledgerImports.fiscalYear} desc`);
    return { items: rows.map((r) => ({ id: r.id, documentId: r.documentId, format: r.format, fiscalYear: r.fiscalYear, periodStart: r.periodStart, periodEnd: r.periodEnd, entryCount: r.entryCount, createdAt: r.createdAt.toISOString() })) };
  });
}
