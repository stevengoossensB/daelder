import { and, asc, eq, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { MoneyError, assertCents, formatEuro, sumCents } from '@/core/money';
import { type OpeningAccount, OpeningBalanceError, type OpeningCheck, type OpeningItem, buildOpeningLines, checkOpening, openVatCents, openingAccountRefusal, positionInNumbering } from '@/core/opening-balance';
import { addDays, formatDateNl } from '@/core/sales-invoice';
import { insertJournalEntry } from '@/db/journal-store';
import { administrations, bankAccounts, contacts, journalEntries, ledgerImports, purchaseDocuments, salesInvoices } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { importedAdvancesWarnings } from './advances';
import { type Ctx, ServiceError, notFound } from './context';
import { requireCountry } from './country';
import { type Books, OPENING_BALANCE_FORMAT, loadBooks, normalizeName, sellerSnapshot } from './ledger-import';
import { loadProfile } from './legal-form';
import { todayInNetherlands } from './reports';
import { mutate, parseInput, read, requirePermission } from './run';
import { loadNumbering } from './sales-invoices';
import { loadVatPeriod } from './vat-period';

/**
 * Start without an auditfile (issue #36, B198-B206): the closing balance of the year before is typed over, with the
 * sales and purchase invoices that are still open. Two steps: preview (every check, nothing booked) and confirm.
 * Confirm books in one transaction one opening entry on 1 January, with the open invoices as imported documents on
 * debtors and creditors, as after an auditfile. Their revenue, costs and VAT belong to the previous software and are not
 * booked: they never appear in a result or a VAT return. The database guards the same (0031_opening_balance.sql). Not via MCP.
 */

/** Per side, for one start. */
export const MAX_OPENING_INVOICES = 500;

const uuid = z.uuid();
const cents = z.number().int().refine((n) => Number.isSafeInteger(n) && Math.abs(n) <= 1e13, 'Het bedrag is te groot.');
const isoDate = z.iso.date();
export type OpeningInvoiceSide = 'sales' | 'purchases';

// ===== Input =====

const openingInvoiceInput = z
  .object({
    /** The customer or supplier; a contact with this name is used, and otherwise made. */
    contactName: z.string().trim().max(200),
    invoiceNumber: z.string().trim().max(100),
    invoiceDate: isoDate,
    dueDate: isoDate.nullable().default(null),
    /** Including VAT. */
    totalCents: cents,
    vatCents: cents.default(0),
    /** What was still open on the evening before the start. */
    openCents: cents,
  })
  .strict();

export const openingBalanceInput = z
  .object({
    /** Bookkeeping starts on 1 January of this year. */
    startYear: z.number().int().min(1900).max(9999),
    /** The balances of 31 December before it; debit positive. */
    balances: z.array(z.object({ ledgerAccountId: uuid, amountCents: cents }).strict()).max(1000),
    sales: z.array(openingInvoiceInput).max(MAX_OPENING_INVOICES, `Neem hoogstens ${MAX_OPENING_INVOICES} verkoopfacturen over.`).default([]),
    purchases: z.array(openingInvoiceInput).max(MAX_OPENING_INVOICES, `Neem hoogstens ${MAX_OPENING_INVOICES} inkoopfacturen over.`).default([]),
    /** What stays on debtors and creditors without an invoice (B53), exactly as the preview showed it. */
    acceptedRest: z.object({ debtorsCents: cents.default(0), creditorsCents: cents.default(0) }).strict().default({ debtorsCents: 0, creditorsCents: 0 }),
  })
  .strict();
export type OpeningBalanceInput = z.input<typeof openingBalanceInput>;
type Data = z.output<typeof openingBalanceInput>;

const confirmInput = openingBalanceInput.extend({ idempotencyKey: z.string().min(1).max(200).optional() });

// ===== Output =====

export interface OpeningProblem {
  /** Where to show it: the step, and the row in it (a ledger account, or `sales:0` by place in the input). */
  step: 'start' | 'balance' | OpeningInvoiceSide;
  key: string | null;
  message: string;
}

export interface OpeningInvoiceView {
  key: string;
  number: string;
  date: string;
  dueDate: string | null;
  contactName: string;
  /** The contact it will belong to; null makes a new one. */
  existingContactName: string | null;
  totalCents: number;
  openCents: number;
}

export interface OpeningBalancePreview {
  startDate: string;
  check: OpeningCheck;
  problems: OpeningProblem[];
  warnings: string[];
  sales: OpeningInvoiceView[];
  purchases: OpeningInvoiceView[];
}

export interface OpeningBalanceResult {
  ledgerImportId: string;
  journalEntryId: string;
  startDate: string;
  salesInvoices: number;
  purchaseDocuments: number;
  contactsCreated: number;
  contactsMatched: number;
  warnings: string[];
}

export interface OpeningBalanceSetup {
  /** Why this administration cannot start with an opening balance (any more), whatever the year. */
  blocker: string | null;
  /** The years a start is possible in, newest first. */
  startYears: number[];
  suggestedStartYear: number;
  accounts: { id: string; code: string; name: string; type: 'asset' | 'liability' | 'equity'; systemRole: string | null; bankIban: string | null }[];
  /** Accounts that a trial balance may show and that cannot be used, with where the amount goes. */
  refusedAccounts: string[];
  /** Names to choose from while typing an invoice. */
  contactNames: string[];
  withVat: boolean;
}

// ===== Setup =====

async function loadAdministration(tx: Tx, ctx: Ctx) {
  const [adm] = await tx.select().from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!adm) throw notFound('Administratie');
  return adm;
}

/** The whole administration cannot start (again). */
async function startedBlocker(tx: Tx, ctx: Ctx): Promise<string | null> {
  const [before] = await tx.select({ fiscalYear: ledgerImports.fiscalYear, format: ledgerImports.format }).from(ledgerImports).where(eq(ledgerImports.administrationId, ctx.administrationId));
  if (!before) return null;
  return before.format === OPENING_BALANCE_FORMAT
    ? `Deze administratie is al begonnen met een beginbalans op 1 januari ${before.fiscalYear + 1}.`
    : `Deze administratie heeft al een beginbalans uit de auditfile van ${before.fiscalYear}.`;
}

/** Why it cannot start on 1 January of this year. */
async function yearBlockers(tx: Tx, ctx: Ctx, year: number): Promise<string[]> {
  const start = `${year}-01-01`;
  const out: string[] = [];
  if (year < FIRST_ENTRY_YEAR) return [`Beginnen kan vanaf ${FIRST_ENTRY_YEAR}.`];
  // The balance of a year that is not over is not final (B76).
  if (start > todayInNetherlands()) return [`Beginnen op 1 januari ${year} kan vanaf die dag: eerder is de balans van ${year - 1} niet definitief.`];
  const [entry] = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, ctx.administrationId), or(lt(journalEntries.date, start), lt(journalEntries.vatDate, start))))
    .limit(1);
  if (entry) out.push(`Er staan al boekingen van vóór 1 januari ${year} in deze administratie. Een beginbalans is er voor een administratie waarin daarvoor niets is geboekt.`);
  const locks = await tx.execute<{ start_date: string; end_date: string }>(sql`
    select start_date::text, end_date::text from period_locks
     where administration_id = ${ctx.administrationId} and released_at is null and (end_date >= ${start}::date and (kind = 'full' or start_date <= ${start}::date))
     order by start_date limit 1`);
  for (const l of locks.rows) out.push(`De periode ${formatDateNl(l.start_date)} t/m ${formatDateNl(l.end_date)} is al afgesloten, dus er kan geen beginbalans meer voor worden geboekt.`);
  return out;
}

async function openingAccounts(tx: Tx, ctx: Ctx, books: Books, withVat: boolean) {
  const profile = await loadProfile(tx, ctx.administrationId);
  const accounts = books.accounts.map((a) => ({ ...a, type: a.type as OpeningAccount['type'], systemRole: a.systemRole as OpeningAccount['systemRole'] }));
  const equity = accounts.find((a) => a.systemRole === 'equity');
  if (!equity) throw new ServiceError('validation', 'Kies eerst de rechtsvorm van deze administratie.');
  const equityName = profile.hasPartners ? 'het kapitaal van de vennoten' : `${equity.code} ${equity.name}`;
  return { accounts, refusalOf: (a: OpeningAccount) => openingAccountRefusal(a, { withVat, equityName }) };
}

/** The accounts, the VAT warnings and the start of the first return are Dutch (docs/beslissingen-belgie.md BE71). */
const requireDutch = (tx: Tx, ctx: Ctx) => requireCountry(tx, ctx, 'NL', 'Beginnen met een ingevulde beginbalans');

/** What the screen needs to begin. */
export async function getOpeningBalanceSetup(ctx: Ctx): Promise<OpeningBalanceSetup> {
  return read(ctx, async (tx) => {
    await requireDutch(tx, ctx);
    const books = await loadBooks(tx, ctx.administrationId);
    const withVat = (await loadVatPeriod(tx, ctx.administrationId)) !== 'none';
    const adm = await loadAdministration(tx, ctx);
    const { accounts, refusalOf } = await openingAccounts(tx, ctx, books, withVat);
    const banks = await tx.execute<{ ledger_account_id: string; iban: string }>(sql`select ledger_account_id, iban from bank_accounts where administration_id = ${ctx.administrationId}`);
    const ibans = new Map(banks.rows.map((b) => [b.ledger_account_id, b.iban]));
    const active = accounts.filter((a) => !a.archivedAt);
    const thisYear = Number(todayInNetherlands().slice(0, 4));
    const startYears = [0, 1, 2, 3, 4].map((n) => thisYear - n);
    const wanted = Number(adm.bookkeepingStartDate?.slice(0, 4));
    return {
      blocker: await startedBlocker(tx, ctx),
      startYears,
      suggestedStartYear: startYears.includes(wanted) ? wanted : thisYear,
      accounts: active
        .filter((a) => refusalOf(a) === null)
        .map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type as 'asset' | 'liability' | 'equity', systemRole: a.systemRole, bankIban: ibans.get(a.id) ?? null })),
      refusedAccounts: active.filter((a) => a.type !== 'revenue' && a.type !== 'expense').flatMap((a) => refusalOf(a) ?? []),
      contactNames: [...new Set(books.relations.filter((c) => !c.archivedAt).map((c) => c.companyName))].sort((a, b) => a.localeCompare(b, 'nl')),
      withVat,
    };
  });
}

// ===== Checking =====

type Contact = Books['relations'][number];

interface PreparedInvoice {
  key: string;
  number: string;
  date: string;
  dueDate: string | null;
  contactName: string;
  /** Two invoices with the same key belong to the same contact, also when it is new. */
  contactKey: string;
  contact: Contact | null;
  vatCents: number;
  totalCents: number;
  openCents: number;
}

interface Prepared {
  start: string;
  accounts: OpeningAccount[];
  sales: PreparedInvoice[];
  purchases: PreparedInvoice[];
  items: OpeningItem[];
  check: OpeningCheck;
  problems: OpeningProblem[];
  warnings: string[];
  /** What only helps before booking: nothing can be done about it afterwards, or it is said again with the result. */
  warningsBefore: string[];
}

/** The contacts that a typed name can mean: the same name, or else one that differs in capitals, punctuation or legal form (as with an auditfile). */
function contactsNamed(relations: readonly Contact[]): (name: string) => Contact[] {
  const index = (keyOf: (name: string) => string) => {
    const map = new Map<string, Contact[]>();
    for (const c of relations) {
      const key = keyOf(c.companyName);
      if (key) map.set(key, [...(map.get(key) ?? []), c]);
    }
    return (name: string) => map.get(keyOf(name)) ?? [];
  };
  const exact = index((n) => n.trim().toLowerCase());
  const alike = index(normalizeName);
  return (name) => {
    const same = exact(name);
    const found = same.length > 0 ? same : alike(name);
    const active = found.filter((c) => !c.archivedAt);
    return active.length > 0 ? active : found;
  };
}

const sameNumber = (n: string) => n.trim().toLowerCase();

/** Numbers that our own numbering would give once more: that invoice could then not be made final (B204). */
async function numberingWarnings(tx: Tx, ctx: Ctx, numbers: readonly string[], start: string): Promise<string[]> {
  const { format } = await loadNumbering(tx, ctx, start);
  const highest = new Map<string, { number: string; value: number }>();
  for (const number of numbers) {
    const p = positionInNumbering(format, number, Number(start.slice(0, 4)));
    if (p && (p.seriesKey === 'all' || p.seriesKey >= start.slice(0, 4)) && p.value > (highest.get(p.seriesKey)?.value ?? 0)) highest.set(p.seriesKey, { number, value: p.value });
  }
  const out: string[] = [];
  for (const [seriesKey, { number, value }] of highest) {
    const own = await loadNumbering(tx, ctx, seriesKey === 'all' ? start : `${seriesKey}-01-01`);
    if (value < own.nextValue) continue;
    out.push(
      `Factuurnummer ${number} past in je nummering in Daelder, die nu verdergaat met ${own.nextNumber}. ` +
        (own.editable
          ? `Zet bij Instellingen het eerstvolgende nummer op ${value + 1} of hoger voordat je een factuur definitief maakt, of kies een ander nummerformaat.`
          : 'Kies bij Instellingen een ander nummerformaat.') +
        ' Anders komt Daelder uit bij een nummer dat al bestaat, en kun je geen facturen meer definitief maken.',
    );
  }
  return out;
}

/** New names that differ only in punctuation or legal form: two contacts (B203), unless one of them is a typing error. */
function alikeWarnings(invoices: readonly PreparedInvoice[]): string[] {
  const names = new Map<string, Map<string, string>>();
  for (const i of invoices) {
    const alike = normalizeName(i.contactName);
    if (i.contact || !alike) continue;
    const group = names.get(alike) ?? new Map<string, string>();
    if (!group.has(i.contactKey)) group.set(i.contactKey, i.contactName);
    names.set(alike, group);
  }
  return [...names.values()]
    .filter((g) => g.size > 1)
    .map((g) => `Deze namen lijken op elkaar, maar worden aparte nieuwe contacten: ${[...g.values()].join(', ')}. Is het hetzelfde bedrijf, schrijf de naam dan overal hetzelfde.`);
}

type LinkedBank = Awaited<ReturnType<typeof linkedBanks>>[number];

/** The bank accounts with their ledger account, and their balance on the evening before the start as far as a bank file says it. */
async function linkedBanks(tx: Tx, ctx: Ctx, start: string) {
  const banks = await tx
    .select({ id: bankAccounts.id, iban: bankAccounts.iban, ledgerAccountId: bankAccounts.ledgerAccountId, importStartDate: bankAccounts.importStartDate, archivedAt: bankAccounts.archivedAt })
    .from(bankAccounts)
    .where(eq(bankAccounts.administrationId, ctx.administrationId))
    .orderBy(asc(bankAccounts.iban));
  // The opening balance of a file that reaches the start, with its transactions of before the start.
  const known = await tx.execute<{ bank_account_id: string; cents: string }>(sql`
    select distinct on (i.bank_account_id) i.bank_account_id,
           (i.opening_balance_cents + (select coalesce(sum(t.amount_cents), 0) from bank_transactions t
              where t.administration_id = i.administration_id and t.bank_account_id = i.bank_account_id and t.duplicate_of_id is null and t.booking_date >= i.period_start and t.booking_date < ${start}::date))::text as cents
      from bank_imports i
     where i.administration_id = ${ctx.administrationId} and i.opening_balance_cents is not null and i.warnings = '[]'::jsonb
       and i.period_start <= ${start}::date and i.period_end >= ${start}::date - 1
     order by i.bank_account_id, i.period_start desc, i.created_at desc`);
  const balanceOf = new Map(known.rows.map((r) => [r.bank_account_id, Number(r.cents)]));
  return banks.map((b) => ({ ...b, statementCents: balanceOf.get(b.id) ?? null }));
}

/**
 * The balance of a bank account cannot be corrected after the start: its ledger account only moves through its
 * transactions (0004_bank.sql). So say it before, for every account that is not the same as in a bank file we have.
 */
function bankWarnings(banks: readonly LinkedBank[], accounts: readonly OpeningAccount[], amountOf: ReadonlyMap<string, number>, start: string): string[] {
  return banks.flatMap((b) => {
    const a = accounts.find((x) => x.id === b.ledgerAccountId);
    const typed = amountOf.get(b.ledgerAccountId) ?? 0;
    if (!a || (b.archivedAt && typed === 0 && !b.statementCents) || b.statementCents === typed) return [];
    const account = `${a.code} ${a.name} (${b.iban}) ${typed === 0 ? 'heeft geen saldo' : `staat op ${formatEuro(typed)}`}`;
    const day = formatDateNl(addDays(start, -1));
    return b.statementCents === null
      ? [`${account}. Vergelijk dat met je bankafschrift van ${day}: na het boeken kan het saldo van een bankrekening niet meer worden verbeterd.`]
      : [`${account}, maar volgens het ingelezen bankbestand was het op ${day} ${formatEuro(b.statementCents)}: een verschil van ${formatEuro(Math.abs(b.statementCents - typed))}. Zoek dat eerst uit: na het boeken kan het saldo van een bankrekening niet meer worden verbeterd.`];
  });
}

/** Whether this account follows the start of the bookkeeping: it got that date when it was made, and nobody changed it. */
const followsStart = (b: { importStartDate: string | null }, bookkeepingStart: string | null) => b.importStartDate === bookkeepingStart;

/** Daelder was set up, and maybe used, from a later day than the balance: what lies between them must come in as well. */
function startDateWarnings(banks: readonly LinkedBank[], before: string | null, start: string): string[] {
  const out: string[] = [];
  const day = formatDateNl(start);
  if (before && before > start) {
    out.push(
      `Je boekhouding begint nu op ${formatDateNl(before)} en gaat naar ${day}. Alles vanaf ${day} hoort dan in Daelder: boek ook wat er tussen die twee datums is gebeurd.` +
        (banks.some((b) => !b.archivedAt && followsStart(b, before)) ? ` De bankbestanden lees je bij Bank opnieuw in, vanaf ${day}: transacties van voor ${formatDateNl(before)} zijn toen overgeslagen. Wat er al staat komt niet dubbel.` : ''),
    );
  }
  for (const b of banks) {
    if (!b.archivedAt && !followsStart(b, before) && b.importStartDate !== null && b.importStartDate > start) {
      out.push(`Bankrekening ${b.iban} slaat transacties van voor ${formatDateNl(b.importStartDate)} over. Zet bij Bank de importstartdatum op ${day} en lees de bestanden vanaf die dag in.`);
    }
  }
  return out;
}

/** Every check, for the preview and again inside the transaction of confirm. */
async function prepare(tx: Tx, ctx: Ctx, data: Data): Promise<Prepared> {
  try {
    return await checkAll(tx, ctx, data);
  } catch (e) {
    if (e instanceof MoneyError) throw new ServiceError('validation', 'De bedragen zijn bij elkaar opgeteld te groot.');
    throw e;
  }
}

async function checkAll(tx: Tx, ctx: Ctx, data: Data): Promise<Prepared> {
  await requireDutch(tx, ctx);
  const start = `${data.startYear}-01-01`;
  const problems: OpeningProblem[] = [];
  const problem = (step: OpeningProblem['step'], key: string | null, message: string) => problems.push({ step, key, message });
  const started = await startedBlocker(tx, ctx);
  for (const m of started ? [started] : await yearBlockers(tx, ctx, data.startYear)) problem('start', null, m);

  const books = await loadBooks(tx, ctx.administrationId);
  const withVat = (await loadVatPeriod(tx, ctx.administrationId)) !== 'none';
  const adm = await loadAdministration(tx, ctx);
  if (problems.length === 0 && adm.bookkeepingStartDate && adm.bookkeepingStartDate > start) {
    const locks = await tx.execute(sql`select 1 from period_locks where administration_id = ${ctx.administrationId} and released_at is null limit 1`);
    if (locks.rows.length > 0) {
      problem('start', null, `Je boekhouding in Daelder begint op ${formatDateNl(adm.bookkeepingStartDate)}, en er is al een periode afgesloten. Met een beginbalans per ${formatDateNl(start)} zou ze eerder beginnen, terwijl de tijd daartussen al met je vorige pakket is verwerkt en aangegeven.`);
    }
  }
  const { accounts, refusalOf } = await openingAccounts(tx, ctx, books, withVat);
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const typed = data.balances.map((b) => ({ accountId: b.ledgerAccountId, amountCents: b.amountCents }));
  const balances = typed.filter((b) => b.amountCents !== 0);
  const seen = new Set<string>();
  for (const b of typed) {
    const a = accountById.get(b.accountId);
    if (!a) throw new ServiceError('validation', 'Een grootboekrekening uit de beginbalans bestaat niet in deze administratie.');
    const refusal = a.archivedAt ? `${a.code} ${a.name} is gearchiveerd.` : refusalOf(a);
    if (refusal && b.amountCents !== 0) problem('balance', a.id, refusal);
    if (seen.has(a.id)) problem('balance', a.id, `${a.code} ${a.name} staat twee keer in de beginbalans.`);
    seen.add(a.id);
  }
  if (balances.length === 0) problem('balance', null, 'Vul de beginbalans in.');

  const named = contactsNamed(books.relations);
  const invoices = (side: OpeningInvoiceSide): PreparedInvoice[] =>
    data[side].flatMap((i, n) => {
      const key = `${side}:${n}`;
      const wrong = (message: string) => problem(side, key, message);
      if (!i.contactName || !i.invoiceNumber) {
        wrong(`Vul de ${side === 'sales' ? 'klant' : 'leverancier'} en het factuurnummer in.`);
        return [];
      }
      const name = `factuur ${i.invoiceNumber}`;
      const found = named(i.contactName);
      if (found.length > 1) wrong(`Er zijn ${found.length} contacten met de naam ${found[0]!.companyName}. Geef ze bij Contacten een verschillende naam, dan is duidelijk bij wie ${name} hoort.`);
      const contact = found[0] ?? null;
      if (i.invoiceDate >= start) wrong(`Factuur ${i.invoiceNumber} is van ${formatDateNl(i.invoiceDate)}. Alleen facturen van vóór de start horen bij de beginbalans; boek deze daarna in Daelder.`);
      if (i.dueDate && i.dueDate < i.invoiceDate) wrong(`De vervaldatum van ${name} ligt voor de factuurdatum.`);
      if (i.totalCents <= 0) wrong(`Het totaal van ${name} is meer dan EUR 0,00.`);
      else if (i.openCents <= 0 || i.openCents > i.totalCents) wrong(`Het openstaande bedrag van ${name} is meer dan EUR 0,00 en hoogstens ${formatEuro(i.totalCents)}.`);
      if (i.vatCents < 0 || (i.totalCents > 0 && i.vatCents > i.totalCents)) wrong(`De btw van ${name} is hoogstens het totaal.`);
      return [
        {
          key, number: i.invoiceNumber, date: i.invoiceDate,
          // A purchase invoice without a due date has none, as after an auditfile.
          dueDate: i.dueDate ?? (side === 'sales' ? addDays(i.invoiceDate, contact?.paymentTermDays ?? adm.defaultPaymentTermDays) : null),
          contactName: i.contactName, contact, contactKey: contact?.id ?? `new:${i.contactName.toLowerCase()}`,
          // Without VAT returns the VAT on a bill is part of the costs (B111). What we charged ourselves was VAT, also then.
          vatCents: withVat || side === 'sales' ? i.vatCents : 0, totalCents: i.totalCents, openCents: i.openCents,
        },
      ];
    });
  /** A number that is already there, or typed twice. */
  const checkNumbers = (side: OpeningInvoiceSide, list: PreparedInvoice[], known: ReadonlySet<string>, keyOf: (p: PreparedInvoice) => string, nameOf: (p: PreparedInvoice) => string) => {
    const typed = new Set<string>();
    for (const p of list) {
      const k = keyOf(p);
      if (known.has(k)) problem(side, p.key, `${nameOf(p)} staat al in Daelder.`);
      else if (typed.has(k)) problem(side, p.key, `${nameOf(p)} komt twee keer voor. Laat er een weg.`);
      typed.add(k);
    }
  };

  const sales = invoices('sales');
  const own = await tx.select({ number: salesInvoices.number }).from(salesInvoices).where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.status, 'final')));
  checkNumbers('sales', sales, new Set(own.map((r) => sameNumber(r.number ?? ''))), (p) => sameNumber(p.number), (p) => `Factuur ${p.number}`);

  const purchases = invoices('purchases');
  const booked = await tx
    .select({ contactId: purchaseDocuments.contactId, number: purchaseDocuments.invoiceNumber })
    .from(purchaseDocuments)
    .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), ne(purchaseDocuments.status, 'reversed')));
  const purchaseKey = (contact: string, number: string) => `${contact}|${sameNumber(number)}`;
  checkNumbers('purchases', purchases, new Set(booked.map((b) => purchaseKey(b.contactId ?? '', b.number ?? ''))), (p) => purchaseKey(p.contactKey, p.number), (p) => `Factuur ${p.number} van ${p.contactName}`);

  const item = (side: OpeningItem['side']) => (p: PreparedInvoice): OpeningItem => ({ ref: p.key, side, description: `Factuur ${p.number} ${p.contactName}`.slice(0, 500), totalCents: p.totalCents, openCents: p.openCents });
  const items = [...sales.map(item('debtors')), ...purchases.map(item('creditors'))];
  const check = checkOpening(balances, accounts, items);
  if (check.differenceCents !== 0) problem('balance', null, `De beginbalans is niet in evenwicht: debet is ${formatEuro(check.debitCents)} en credit ${formatEuro(check.creditCents)}, een verschil van ${formatEuro(Math.abs(check.differenceCents))}.`);

  const banks = await linkedBanks(tx, ctx, start);
  const warnings = [...startDateWarnings(banks, adm.bookkeepingStartDate, start), ...(await numberingWarnings(tx, ctx, sales.map((s) => s.number), start))];
  // Under the cash accounting scheme this VAT still has to be declared, and Daelder does not know (B202).
  const vat = sumCents(sales.filter((s) => s.openCents > 0 && s.openCents <= s.totalCents).map(openVatCents));
  if (!withVat && vat > 0) {
    warnings.push(
      `In het openstaande bedrag van de verkoopfacturen zit volgens je invoer ongeveer ${formatEuro(vat)} btw. Die hoort bij een aangifte over de tijd voor de start. Gebruikte je toen het kasstelsel, dan is ze nog niet aangegeven. Betaalt een klant niet of crediteer je zo'n factuur, dan regel je de teruggaaf van die btw zelf met de Belastingdienst: deze administratie doet geen btw-aangifte, dus een creditfactuur gaat hier helemaal van de omzet af.`,
    );
  }
  if (withVat && sales.length > 0) {
    warnings.push(
      `${vat > 0 ? `In het openstaande bedrag van de verkoopfacturen zit volgens je invoer ongeveer ${formatEuro(vat)} btw.` : 'In het openstaande bedrag van de verkoopfacturen kan btw zitten.'} Daelder gaat ervan uit dat je die al op de factuurdatum hebt aangegeven (factuurstelsel) en neemt die niet op in je aangiftes. Gebruikte je tot nu toe het kasstelsel, dan is die btw nog niet aangegeven: je doet dat zelf, in het tijdvak waarin de klant betaalt. Daelder ondersteunt het kasstelsel niet en rekent dit niet voor je uit.`,
    );
  }
  for (const [side, name] of [['debtors', 'Debiteuren'], ['creditors', 'Crediteuren']] as const) {
    const rest = check[side].restCents;
    if (rest !== 0) warnings.push(`${formatEuro(Math.abs(rest))} op ${name} (${rest > 0 ? 'debet' : 'credit'}) hoort bij geen factuur; het blijft zonder factuur op ${name} staan.`);
  }
  const warningsBefore = [...bankWarnings(banks, accounts, new Map(balances.map((b) => [b.accountId, b.amountCents])), start), ...alikeWarnings([...sales, ...purchases])];
  if (balances.some((b) => accountById.get(b.accountId)?.systemRole === 'advances_payable')) warningsBefore.push(ADVANCES_WARNING);
  return { start, accounts, sales, purchases, items, check, problems, warnings, warningsBefore };
}

/** After booking, importedAdvancesWarnings names the amount. */
const ADVANCES_WARNING = 'Het saldo op de rekening voor voorgeschoten bedragen heeft nog geen persoon. Verdeel het na de start met een memoriaal over de personen.';

const toView = (p: PreparedInvoice): OpeningInvoiceView => ({ key: p.key, number: p.number, date: p.date, dueDate: p.dueDate, contactName: p.contactName, existingContactName: p.contact?.companyName ?? null, totalCents: p.totalCents, openCents: p.openCents });

/** Everything that would be booked, and everything that is still wrong. Books nothing. */
export async function previewOpeningBalance(ctx: Ctx, input: OpeningBalanceInput): Promise<OpeningBalancePreview> {
  const data = parseInput(openingBalanceInput, input);
  await requirePermission(ctx, 'opening_balance.confirm');
  return read(ctx, async (tx) => {
    const p = await prepare(tx, ctx, data);
    return { startDate: p.start, check: p.check, problems: p.problems, warnings: [...p.warningsBefore, ...p.warnings], sales: p.sales.map(toView), purchases: p.purchases.map(toView) };
  });
}

// ===== Confirming =====

/** The contact of every invoice, by contactKey: a new one, or an existing one that also becomes a customer or supplier (B203). */
async function resolveContacts(tx: Tx, ctx: Ctx, sales: readonly PreparedInvoice[], purchases: readonly PreparedInvoice[]) {
  const byKey = new Map<string, Contact>();
  const customers = new Set(sales.map((p) => p.contactKey));
  const suppliers = new Set(purchases.map((p) => p.contactKey));
  let created = 0;
  for (const p of [...sales, ...purchases]) {
    if (byKey.has(p.contactKey)) continue;
    const roles = { isCustomer: customers.has(p.contactKey), isSupplier: suppliers.has(p.contactKey) };
    const known = p.contact;
    if (!known) {
      const [row] = await tx.insert(contacts).values({ administrationId: ctx.administrationId, companyName: p.contactName, ...roles }).returning();
      byKey.set(p.contactKey, row!);
      created++;
      continue;
    }
    byKey.set(p.contactKey, known);
    if ((roles.isCustomer && !known.isCustomer) || (roles.isSupplier && !known.isSupplier)) {
      await tx
        .update(contacts)
        .set({ isCustomer: known.isCustomer || roles.isCustomer, isSupplier: known.isSupplier || roles.isSupplier })
        .where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, known.id)));
    }
  }
  return { byKey, created, matched: byKey.size - created };
}

/** Books the opening balance with its open invoices: everything, or nothing. */
export async function confirmOpeningBalance(ctx: Ctx, input: z.input<typeof confirmInput>): Promise<OpeningBalanceResult> {
  const { idempotencyKey, ...data } = parseInput(confirmInput, input);
  return mutate(ctx, { action: 'opening_balance.confirm', entityType: 'ledger_import', input: data, idempotencyKey }, async (tx) => {
    // Exclusive period guard first, as closing does, so no booking runs during the start.
    await tx.execute(sql`select app.lock_periods_for_closing()`);
    const p = await prepare(tx, ctx, data);
    if (p.problems.length === 0) {
      for (const [side, name] of [['debtors', 'Debiteuren'], ['creditors', 'Crediteuren']] as const) {
        if (p.check[side].restCents !== data.acceptedRest[`${side}Cents`]) {
          p.problems.push({ step: 'start', key: null, message: `Op ${name} staat ${formatEuro(Math.abs(p.check[side].restCents))} zonder factuur. Bevestig dat eerst, of pas de facturen aan.` });
        }
      }
    }
    if (p.problems.length > 0) throw new ServiceError(p.problems.some((x) => x.step === 'start') ? 'conflict' : 'validation', 'De beginbalans kan nog niet worden geboekt.', p.problems.map((x) => ({ code: x.step, message: x.message })));

    const adm = await loadAdministration(tx, ctx);
    const people = await resolveContacts(tx, ctx, p.sales, p.purchases);
    // The database ties the entry and the documents to the transaction that inserted this row (created_xact and xmin),
    // so never in a nested transaction, as with an auditfile.
    const [start] = await tx
      .insert(ledgerImports)
      .values({
        administrationId: ctx.administrationId, documentId: null, format: OPENING_BALANCE_FORMAT, fiscalYear: data.startYear - 1, periodStart: `${data.startYear - 1}-01-01`, periodEnd: `${data.startYear - 1}-12-31`,
        accountMapping: {}, vatCodeMapping: {}, entryCount: 0, createdByUserId: ctx.userId, createdVia: ctx.source,
      })
      .returning({ id: ledgerImports.id });
    const ledgerImportId = start!.id;

    const refs = new Map<string, { salesInvoiceId?: string; purchaseDocumentId?: string; contactId: string }>();
    const notes = `Openstaand bij de start in Daelder op ${formatDateNl(p.start)}`;
    for (const s of p.sales) {
      const c = people.byKey.get(s.contactKey)!;
      const [r] = await tx
        .insert(salesInvoices)
        .values({
          administrationId: ctx.administrationId, kind: 'invoice', status: 'final', number: s.number, contactId: c.id, invoiceDate: s.date, dueDate: s.dueDate, notes,
          subtotalCents: sumCents([s.totalCents, -s.vatCents]), vatCents: s.vatCents, totalCents: s.totalCents,
          sellerSnapshot: sellerSnapshot(adm),
          buyerSnapshot: { companyName: c.companyName, attention: c.attention, addressLine1: c.addressLine1, addressLine2: c.addressLine2, postalCode: c.postalCode, city: c.city, countryCode: c.countryCode, vatId: c.vatId, kvkNumber: c.kvkNumber },
          // Without the VAT per code, as for an open item from an earlier year in an auditfile: a credit note is checked against the total (B77).
          vatSnapshot: { perCode: [], credited: null },
          isImported: true, ledgerImportId, finalizedAt: new Date(), finalizedByUserId: ctx.userId,
        })
        .returning({ id: salesInvoices.id });
      refs.set(s.key, { salesInvoiceId: r!.id, contactId: c.id });
    }
    for (const d of p.purchases) {
      const contactId = people.byKey.get(d.contactKey)!.id;
      const [r] = await tx
        .insert(purchaseDocuments)
        .values({
          administrationId: ctx.administrationId, status: 'booked', contactId, invoiceNumber: d.number, invoiceDate: d.date, dueDate: d.dueDate, description: notes, currency: 'EUR',
          subtotalCents: sumCents([d.totalCents, -d.vatCents]), vatCents: d.vatCents, totalCents: d.totalCents, isImported: true, ledgerImportId, bookedAt: new Date(), bookedByUserId: ctx.userId,
        })
        .returning({ id: purchaseDocuments.id });
      refs.set(d.key, { purchaseDocumentId: r!.id, contactId });
    }

    let entry: { id: string };
    try {
      const lines = buildOpeningLines(data.balances.map((b) => ({ accountId: b.ledgerAccountId, amountCents: b.amountCents })), p.accounts, p.items);
      entry = await insertJournalEntry(tx, ctx.administrationId, {
        date: p.start,
        vatDate: p.start,
        description: `Beginbalans per ${formatDateNl(p.start)}`,
        sourceType: 'opening_balance',
        ledgerImportId,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: lines.map((l) => {
          assertCents(l.amountCents);
          const ref = l.ref ? refs.get(l.ref)! : undefined;
          return { ledgerAccountId: l.accountId, amountCents: l.amountCents, description: l.description, contactId: ref?.contactId ?? null, salesInvoiceId: ref?.salesInvoiceId ?? null, purchaseDocumentId: ref?.purchaseDocumentId ?? null };
        }),
      });
    } catch (e) {
      if (e instanceof OpeningBalanceError || e instanceof MoneyError) throw new ServiceError('validation', e.message);
      throw e;
    }

    // Reports and closing begin here, and bank files skip what came before: also for the bank accounts that got the old
    // start date when they were made (bank.ts). A date that somebody chose stays, with a warning if it is too late.
    if (adm.bookkeepingStartDate !== p.start) {
      await tx.update(administrations).set({ bookkeepingStartDate: p.start }).where(eq(administrations.id, ctx.administrationId));
      await tx
        .update(bankAccounts)
        .set({ importStartDate: p.start })
        .where(and(eq(bankAccounts.administrationId, ctx.administrationId), sql`${bankAccounts.importStartDate} is not distinct from ${adm.bookkeepingStartDate}::date`));
    }

    const result: OpeningBalanceResult = {
      ledgerImportId,
      journalEntryId: entry.id,
      startDate: p.start,
      salesInvoices: p.sales.length,
      purchaseDocuments: p.purchases.length,
      contactsCreated: people.created,
      contactsMatched: people.matched,
      warnings: [...p.warnings, ...(await importedAdvancesWarnings(tx, ctx.administrationId))],
    };
    return { result, entityId: ledgerImportId, summary: { startDate: p.start, salesInvoices: result.salesInvoices, purchaseDocuments: result.purchaseDocuments, contactsCreated: people.created } };
  });
}
