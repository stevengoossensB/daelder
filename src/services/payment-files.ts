import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type BookkeepingCountry } from '@/core/countries';
import { formatEuro } from '@/core/money';
import { MAX_PAYMENTS, PaymentFileError, type PlannedPayment, combinePayments, compactIban, ibanProblem, paymentFileXml, paymentReference, pendingCents, settledPayments, showReference } from '@/core/payment-file';
import { isIsoDate } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { administrations, bankAccounts, paymentFileDocuments, paymentFilePayments, paymentFiles, purchaseDocuments } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { payeeOf } from './purchases';
import { mutate, parseInput, read, requirePermission } from './run';

/**
 * SEPA payment files for purchase invoices, for both countries (docs/beslissingen-belgie.md BE92). The user uploads the
 * file at the bank and signs there. Nothing here is a booking: an invoice is paid once its bank transaction is booked.
 */

const onlyInApp = (ctx: Ctx) => {
  if (ctx.source !== 'ui') throw new ServiceError('forbidden', 'Een betaalbestand maken, ophalen of intrekken kan alleen in de app.');
};

// ===== What can be paid =====

const warningSchema = z.object({ code: z.enum(['already_in_file', 'iban_changed', 'iban_of_other_contact']), message: z.string() });

const payableSchema = z.object({
  documentId: z.uuid(),
  contactId: z.uuid().nullable(),
  supplier: z.string(),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  daysLate: z.number().int().describe('0 als de vervaldatum nog niet voorbij is of ontbreekt.'),
  openCents: z.number().int().describe('Nog te betalen volgens de boeken, na betalingen; negatief is een creditnota die je tegoed hebt.'),
  inFilesCents: z.number().int().describe('Waarvan er al in een betaalbestand zit dat nog niet als betaling is geboekt.'),
  iban: z.string().nullable().describe('Van de factuur, anders het laatste waarop deze leverancier eerder is betaald.'),
  reference: z.string().describe('De mededeling voor de leverancier.'),
  problem: z.string().nullable().describe('Waarom deze niet in een betaalbestand kan; null als het kan.'),
  warnings: z.array(warningSchema),
});
export type Payable = z.infer<typeof payableSchema>;

export const payablesSchema = z.object({
  count: z.number().int(),
  openCents: z.number().int().describe('Alles samen, na aftrek van de creditnota’s.'),
  inFilesCents: z.number().int(),
  accounts: z.array(z.object({ id: z.uuid(), name: z.string(), iban: z.string() })).describe('De eigen bankrekeningen waarmee je kunt betalen.'),
  items: z.array(payableSchema),
});
export type Payables = z.infer<typeof payablesSchema>;

interface Row extends Record<string, unknown> {
  id: string;
  contact_id: string | null;
  supplier: string | null;
  number: string | null;
  date: string | null;
  due: string | null;
  currency: string;
  open: string;
  result: unknown;
}

interface Books {
  country: BookkeepingCountry;
  name: string;
  enterpriseNumber: string | null;
  accounts: { id: string; name: string; iban: string }[];
  /** Every known account, with the contact it belongs to; the latest first. */
  known: { iban: string; contactId: string }[];
}

async function loadBooks(tx: Tx, ctx: Ctx): Promise<Books> {
  const [a] = await tx
    .select({ country: administrations.bookkeepingCountry, name: administrations.name, legalName: administrations.legalName, enterpriseNumber: administrations.enterpriseNumber })
    .from(administrations)
    .where(eq(administrations.id, ctx.administrationId));
  const accounts = await tx
    .select({ id: bankAccounts.id, name: bankAccounts.name, iban: bankAccounts.iban })
    .from(bankAccounts)
    .where(and(eq(bankAccounts.administrationId, ctx.administrationId), sql`${bankAccounts.archivedAt} is null`))
    .orderBy(asc(bankAccounts.name));
  // Paid before, or on the way in a file that was not withdrawn.
  const known = await tx.execute<{ iban: string; contact_id: string }>(sql`
    select iban, contact_id from (
      select iban, contact_id, created_at from contact_ibans where administration_id = ${ctx.administrationId}
      union all
      select p.iban, p.contact_id, f.created_at from payment_file_payments p join payment_files f on f.administration_id = p.administration_id and f.id = p.payment_file_id
       where p.administration_id = ${ctx.administrationId} and p.contact_id is not null and f.withdrawn_at is null) k
     order by created_at desc, iban`);
  return {
    country: a!.country,
    name: a!.legalName ?? a!.name,
    enterpriseNumber: a!.country === 'BE' ? a!.enterpriseNumber : null,
    accounts: accounts.filter((x) => ibanProblem(x.iban) === null),
    known: known.rows.map((r) => ({ iban: r.iban, contactId: r.contact_id })),
  };
}

/** Booked purchase documents with something open; with `ids` those, whatever is open. */
async function loadOpen(tx: Tx, ctx: Ctx, ids?: readonly string[]): Promise<Row[]> {
  const only = ids ? sql`and d.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`and o.open <> 0`;
  const r = await tx.execute<Row>(sql`
    select d.id, d.contact_id, c.company_name as supplier, d.invoice_number as number, d.invoice_date::text as date, d.due_date::text as due, d.currency, o.open::text, e.result
      from purchase_documents d
      left join contacts c on c.administration_id = d.administration_id and c.id = d.contact_id
      left join extractions e on e.administration_id = d.administration_id and e.id = d.extraction_id
      cross join lateral (
        select coalesce(-sum(l.amount_cents), 0) as open from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
         where l.administration_id = d.administration_id and l.purchase_document_id = d.id and a.system_role = 'creditors') o
     where d.administration_id = ${ctx.administrationId} and d.status = 'booked' ${only}
     order by d.due_date nulls last, d.invoice_date, d.id`);
  return r.rows;
}

interface Planned extends PlannedPayment {
  fileId: string;
  paymentId: string;
  madeOn: string;
}

/** What the files that were not withdrawn pay, for each document in the order they were made. */
async function loadPlanned(tx: Tx, ctx: Ctx, documentIds: readonly string[]): Promise<Map<string, Planned[]>> {
  const out = new Map<string, Planned[]>();
  if (documentIds.length === 0) return out;
  const rows = await tx
    .select({ documentId: paymentFileDocuments.purchaseDocumentId, paymentId: paymentFilePayments.id, fileId: paymentFiles.id, createdAt: paymentFiles.createdAt, amountCents: paymentFileDocuments.amountCents, openCents: paymentFileDocuments.openCents })
    .from(paymentFileDocuments)
    .innerJoin(paymentFilePayments, and(eq(paymentFilePayments.administrationId, paymentFileDocuments.administrationId), eq(paymentFilePayments.id, paymentFileDocuments.paymentId)))
    .innerJoin(paymentFiles, and(eq(paymentFiles.administrationId, paymentFilePayments.administrationId), eq(paymentFiles.id, paymentFilePayments.paymentFileId)))
    .where(and(eq(paymentFileDocuments.administrationId, ctx.administrationId), inArray(paymentFileDocuments.purchaseDocumentId, [...documentIds]), sql`${paymentFiles.withdrawnAt} is null`))
    .orderBy(asc(paymentFiles.createdAt), asc(paymentFiles.id));
  for (const r of rows) {
    const { documentId, createdAt, ...rest } = r;
    out.set(documentId, [...(out.get(documentId) ?? []), { ...rest, madeOn: today(createdAt) }]);
  }
  return out;
}

const dutch = (iso: string) => iso.split('-').reverse().join('-');

/** An account that is not the one of before is how invoice fraud works, so it is always said. */
function ibanWarnings(books: Books, contactId: string | null, supplier: string, iban: string): Payable['warnings'] {
  if (iban === '' || !contactId) return [];
  const own = books.known.filter((k) => k.contactId === contactId).map((k) => k.iban);
  const other = books.known.some((k) => k.iban === iban && k.contactId !== contactId);
  return [
    ...(own.length > 0 && !own.includes(iban) ? [{ code: 'iban_changed' as const, message: `${supplier} kreeg eerder geld op ${own[0]}, en nu staat er ${iban}. Bel de leverancier op een nummer dat je al had, voor je betaalt.` }] : []),
    ...(other && !own.includes(iban) ? [{ code: 'iban_of_other_contact' as const, message: `${iban} hoort in je boekhouding bij een ander contact dan ${supplier}. Kijk na of dit klopt.` }] : []),
  ];
}

function payable(r: Row, books: Books, planned: readonly Planned[]): Payable {
  const openCents = Number(r.open);
  const read = payeeOf(r.result, books.country);
  const mine = books.accounts.map((a) => a.iban);
  const found = compactIban(read.iban);
  const iban = found !== '' && !mine.includes(found) ? found : (books.known.find((k) => k.contactId === r.contact_id)?.iban ?? null);
  const inFilesCents = pendingCents(planned, openCents);
  const settled = settledPayments(planned, openCents);
  const waiting = planned.filter((_, i) => !settled[i]);
  const credit = openCents < 0;
  const supplier = r.supplier ?? 'Onbekende leverancier';
  const problem =
    r.currency !== 'EUR'
      ? `Deze factuur is in ${r.currency}. Een SEPA-betaling is altijd in euro: betaal haar bij je bank zelf.`
      : !r.supplier
        ? 'Dit stuk heeft geen leverancier.'
        : null;
  return {
    documentId: r.id,
    contactId: r.contact_id,
    supplier,
    invoiceNumber: r.number,
    invoiceDate: r.date,
    dueDate: r.due,
    daysLate: r.due && !credit ? Math.max(0, Math.round((Date.parse(today()) - Date.parse(r.due)) / 86_400_000)) : 0,
    openCents,
    inFilesCents,
    iban,
    reference: credit ? (r.number ?? '') : showReference(paymentReference(read.reference ?? r.number ?? '')),
    problem,
    warnings: [
      ...waiting.map((w) => ({ code: 'already_in_file' as const, message: `${[supplier, r.number].filter(Boolean).join(' ')} zit al voor ${formatEuro(w.amountCents)} in het betaalbestand van ${dutch(w.madeOn)}, en die betaling is nog niet geboekt.` })),
      ...(credit ? [] : ibanWarnings(books, r.contact_id, supplier, iban ?? '')),
    ],
  };
}

/** The booked purchase invoices and credit notes with something open, the first due date first. */
export async function listPayables(ctx: Ctx, input: { limit?: number } = {}): Promise<Payables> {
  const { limit } = parseInput(z.object({ limit: z.number().int().min(1).max(MAX_PAYMENTS).default(200) }).strict(), input);
  return read(ctx, async (tx) => {
    const books = await loadBooks(tx, ctx);
    const rows = await loadOpen(tx, ctx);
    const planned = await loadPlanned(tx, ctx, rows.map((r) => r.id));
    const all = rows.map((r) => payable(r, books, planned.get(r.id) ?? []));
    return { count: all.length, openCents: all.reduce((n, i) => n + i.openCents, 0), inFilesCents: all.reduce((n, i) => n + i.inFilesCents, 0), accounts: books.accounts, items: all.slice(0, limit) };
  });
}

// ===== Making a file =====

export const createPaymentFileInput = z
  .object({
    bankAccountId: z.uuid(),
    executionDate: z.string().refine(isIsoDate, 'Vul een geldige datum in.'),
    items: z
      .array(
        z
          .object({
            documentId: z.uuid(),
            /** What is paid now, at most what is open; negative for a credit note that is settled. */
            amountCents: z.number().int(),
            iban: z.string().max(60).optional(),
            reference: z.string().max(200).optional(),
          })
          .strict(),
      )
      .min(1, 'Kies minstens één factuur.')
      .max(MAX_PAYMENTS),
    /** The user saw the warnings and wants the file anyway. */
    confirmed: z.boolean().default(false),
  })
  .strict();

const oneYearLater = (iso: string) => `${Number(iso.slice(0, 4)) + 1}${iso.slice(4)}`;

export async function createPaymentFile(ctx: Ctx, input: z.input<typeof createPaymentFileInput>): Promise<{ id: string }> {
  onlyInApp(ctx);
  const data = parseInput(createPaymentFileInput, input);
  return mutate(ctx, { action: 'payment_file.create', entityType: 'payment_file', input: data }, async (tx) => {
    const now = today();
    if (data.executionDate < now) throw new ServiceError('validation', 'De betaaldatum ligt in het verleden.');
    if (data.executionDate > oneYearLater(now)) throw new ServiceError('validation', 'De bank neemt een betaaldatum tot een jaar vooruit aan.');
    const ids = [...new Set(data.items.map((i) => i.documentId))].sort();
    // Two files at the same moment would both miss that the other one pays this invoice.
    await tx.select({ id: purchaseDocuments.id }).from(purchaseDocuments).where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), inArray(purchaseDocuments.id, ids))).orderBy(asc(purchaseDocuments.id)).for('update');
    const books = await loadBooks(tx, ctx);
    const account = books.accounts.find((a) => a.id === data.bankAccountId);
    if (!account) throw notFound('Bankrekening');
    const planned = await loadPlanned(tx, ctx, ids);
    const rows = new Map((await loadOpen(tx, ctx, ids)).map((r) => [r.id, r]));

    const warnings: Payable['warnings'] = [];
    const chosen = data.items.map((i) => {
      const row = rows.get(i.documentId);
      if (!row) throw notFound('Inkoopfactuur');
      const p = payable(row, books, planned.get(row.id) ?? []);
      const what = [p.supplier, p.invoiceNumber].filter(Boolean).join(' ');
      if (p.problem) throw new ServiceError('validation', `${what}: ${p.problem}`);
      if (p.openCents === 0) throw new ServiceError('conflict', `${what} is al betaald.`);
      if (i.amountCents === 0 || Math.sign(i.amountCents) !== Math.sign(p.openCents) || Math.abs(i.amountCents) > Math.abs(p.openCents)) throw new ServiceError('validation', `${what}: er staat ${formatEuro(p.openCents)} open, en meer dan dat betalen of verrekenen kan niet.`);
      return { p, amountCents: i.amountCents, iban: compactIban(i.iban ?? p.iban), reference: i.reference ?? p.reference };
    });
    // A credit note has no account of its own: it goes with the invoices of its supplier.
    for (const c of chosen.filter((x) => x.amountCents < 0)) {
      const accounts = new Set(chosen.filter((x) => x.amountCents > 0 && x.p.contactId === c.p.contactId).map((x) => x.iban));
      if (accounts.size !== 1) throw new ServiceError('validation', accounts.size === 0 ? `Een creditnota verreken je met een factuur: kies ook een factuur van ${c.p.supplier}.` : `Kies voor de facturen van ${c.p.supplier} hetzelfde IBAN, zodat de creditnota er af kan.`);
      c.iban = [...accounts][0]!;
    }
    for (const c of chosen) {
      if (Math.abs(c.amountCents) > Math.abs(c.p.openCents) - Math.abs(c.p.inFilesCents)) warnings.push(...c.p.warnings.filter((w) => w.code === 'already_in_file'));
      if (c.amountCents > 0 && ibanProblem(c.iban) === null) warnings.push(...ibanWarnings(books, c.p.contactId, c.p.supplier, c.iban));
    }

    const messageId = `BET-${now.replace(/-/g, '')}-${randomBytes(4).toString('hex')}`;
    let payments;
    let xml;
    try {
      payments = combinePayments(chosen.map((c) => ({ documentId: c.p.documentId, contactId: c.p.contactId, supplier: c.p.supplier, number: c.p.invoiceNumber, iban: c.iban, reference: c.reference, amountCents: c.amountCents })));
      const createdAt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Brussels', dateStyle: 'short', timeStyle: 'medium' }).format(new Date()).replace(' ', 'T');
      xml = paymentFileXml({ messageId, createdAt, executionDate: data.executionDate, debtor: { name: books.name, iban: account.iban, enterpriseNumber: books.enterpriseNumber }, payments });
    } catch (e) {
      if (e instanceof PaymentFileError) throw new ServiceError('validation', e.message);
      throw e;
    }
    if (warnings.length > 0 && !data.confirmed) {
      throw new ServiceError('conflict', 'Kijk dit eerst na. Klopt het toch, maak het bestand dan zo.', [...new Map(warnings.map((w) => [w.message, w])).values()]);
    }

    const mine = { administrationId: ctx.administrationId };
    const totalCents = payments.reduce((n, p) => n + p.amountCents, 0);
    const [file] = await tx.insert(paymentFiles).values({ ...mine, bankAccountId: account.id, messageId, executionDate: data.executionDate, totalCents, xml, createdByUserId: ctx.userId }).returning({ id: paymentFiles.id });
    const stored = await tx
      .insert(paymentFilePayments)
      .values(payments.map((p, position) => ({ ...mine, paymentFileId: file!.id, position, contactId: p.contactId, name: p.name, iban: p.iban, amountCents: p.amountCents, referenceKind: p.reference.kind, reference: p.reference.value })))
      .returning({ id: paymentFilePayments.id, position: paymentFilePayments.position });
    const paymentIds = new Map(stored.map((s) => [s.position, s.id]));
    const open = new Map(chosen.map((c) => [c.p.documentId, c.p.openCents]));
    await tx.insert(paymentFileDocuments).values(payments.flatMap((p, i) => p.documents.map((d) => ({ ...mine, paymentId: paymentIds.get(i)!, purchaseDocumentId: d.documentId, amountCents: d.amountCents, openCents: open.get(d.documentId)! }))));
    return { result: { id: file!.id }, entityId: file!.id, summary: { payments: payments.length, totalCents, executionDate: data.executionDate, warnings: warnings.map((w) => w.code) } };
  });
}

// ===== The files that were made =====

export const paymentFileSchema = z.object({
  id: z.uuid(),
  messageId: z.string().describe('Het kenmerk van het bestand, ook op het rekeninguittreksel.'),
  status: z.enum(['open', 'partly_booked', 'booked', 'withdrawn']).describe('open: nog geen betaling geboekt. booked: alles is geboekt vanuit de bank. withdrawn: ingetrokken.'),
  bankAccount: z.string(),
  bankIban: z.string(),
  executionDate: z.string(),
  totalCents: z.number().int(),
  createdAt: z.string(),
  withdrawnAt: z.string().nullable(),
  payments: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      iban: z.string(),
      amountCents: z.number().int(),
      reference: z.string(),
      booked: z.boolean().describe('De betaling staat in de boeken.'),
      documents: z.array(z.object({ documentId: z.uuid(), invoiceNumber: z.string().nullable(), amountCents: z.number().int() })),
    }),
  ),
});
export type PaymentFileView = z.infer<typeof paymentFileSchema>;

async function loadFiles(tx: Tx, ctx: Ctx, where: { id: string } | { limit: number }): Promise<PaymentFileView[]> {
  const files = await tx
    .select({ f: paymentFiles, account: bankAccounts.name, iban: bankAccounts.iban })
    .from(paymentFiles)
    .innerJoin(bankAccounts, and(eq(bankAccounts.administrationId, paymentFiles.administrationId), eq(bankAccounts.id, paymentFiles.bankAccountId)))
    .where(and(eq(paymentFiles.administrationId, ctx.administrationId), 'id' in where ? eq(paymentFiles.id, where.id) : undefined))
    .orderBy(desc(paymentFiles.createdAt), desc(paymentFiles.id))
    .limit('id' in where ? 1 : where.limit);
  if (files.length === 0) return [];
  const rows = await tx
    .select({ p: paymentFilePayments, documentId: paymentFileDocuments.purchaseDocumentId, amountCents: paymentFileDocuments.amountCents, invoiceNumber: purchaseDocuments.invoiceNumber })
    .from(paymentFilePayments)
    .innerJoin(paymentFileDocuments, and(eq(paymentFileDocuments.administrationId, paymentFilePayments.administrationId), eq(paymentFileDocuments.paymentId, paymentFilePayments.id)))
    .innerJoin(purchaseDocuments, and(eq(purchaseDocuments.administrationId, paymentFileDocuments.administrationId), eq(purchaseDocuments.id, paymentFileDocuments.purchaseDocumentId)))
    .where(and(eq(paymentFilePayments.administrationId, ctx.administrationId), inArray(paymentFilePayments.paymentFileId, files.map((x) => x.f.id))))
    .orderBy(asc(paymentFilePayments.position), asc(paymentFileDocuments.id));
  const ids = [...new Set(rows.map((r) => r.documentId))];
  const planned = await loadPlanned(tx, ctx, ids);
  // A document that was reversed since is not in this list any more and has nothing open.
  const open = new Map((await loadOpen(tx, ctx, ids)).map((r) => [r.id, Number(r.open)]));
  const booked = (paymentId: string, documentId: string) => {
    const all = planned.get(documentId) ?? [];
    return settledPayments(all, open.get(documentId) ?? 0)[all.findIndex((x) => x.paymentId === paymentId)] ?? false;
  };
  return files.map(({ f, account, iban }) => {
    const payments = new Map<string, PaymentFileView['payments'][number]>();
    for (const r of rows.filter((x) => x.p.paymentFileId === f.id)) {
      const p = payments.get(r.p.id) ?? { id: r.p.id, name: r.p.name, iban: r.p.iban, amountCents: r.p.amountCents, reference: showReference({ kind: r.p.referenceKind, value: r.p.reference }), booked: true, documents: [] };
      p.documents.push({ documentId: r.documentId, invoiceNumber: r.invoiceNumber, amountCents: r.amountCents });
      p.booked &&= booked(r.p.id, r.documentId);
      payments.set(r.p.id, p);
    }
    const list = [...payments.values()];
    const done = list.filter((p) => p.booked).length;
    return {
      id: f.id,
      messageId: f.messageId,
      status: f.withdrawnAt ? 'withdrawn' : done === list.length ? 'booked' : done > 0 ? 'partly_booked' : 'open',
      bankAccount: account,
      bankIban: iban,
      executionDate: f.executionDate,
      totalCents: f.totalCents,
      createdAt: f.createdAt.toISOString(),
      withdrawnAt: f.withdrawnAt?.toISOString() ?? null,
      payments: list,
    };
  });
}

export function listPaymentFiles(ctx: Ctx, input: { limit?: number } = {}): Promise<PaymentFileView[]> {
  const { limit } = parseInput(z.object({ limit: z.number().int().min(1).max(100).default(20) }).strict(), input);
  return read(ctx, (tx) => loadFiles(tx, ctx, { limit }));
}

export function getPaymentFile(ctx: Ctx, input: { id: string }): Promise<PaymentFileView> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return read(ctx, async (tx) => {
    const [file] = await loadFiles(tx, ctx, { id });
    if (!file) throw notFound('Betaalbestand');
    return file;
  });
}

/** The file for the bank: always the one that was made, so that the bank recognises it when it is uploaded twice. */
export async function downloadPaymentFile(ctx: Ctx, input: { id: string }): Promise<{ filename: string; xml: string }> {
  onlyInApp(ctx);
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  await requirePermission(ctx, 'payment_file.create');
  return read(ctx, async (tx) => {
    const [f] = await tx.select({ messageId: paymentFiles.messageId, xml: paymentFiles.xml, withdrawnAt: paymentFiles.withdrawnAt }).from(paymentFiles).where(and(eq(paymentFiles.administrationId, ctx.administrationId), eq(paymentFiles.id, id)));
    if (!f) throw notFound('Betaalbestand');
    if (f.withdrawnAt) throw new ServiceError('conflict', 'Dit betaalbestand is ingetrokken.');
    return { filename: `${f.messageId}.xml`, xml: f.xml };
  });
}

/** For a file that did not go to the bank or was refused there. Its invoices can go in another file. */
export async function withdrawPaymentFile(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  onlyInApp(ctx);
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'payment_file.withdraw', entityType: 'payment_file', input: { id } }, async (tx) => {
    const [f] = await tx.select({ withdrawnAt: paymentFiles.withdrawnAt }).from(paymentFiles).where(and(eq(paymentFiles.administrationId, ctx.administrationId), eq(paymentFiles.id, id))).for('update');
    if (!f) throw notFound('Betaalbestand');
    if (f.withdrawnAt) throw new ServiceError('conflict', 'Dit betaalbestand is al ingetrokken.');
    const [view] = await loadFiles(tx, ctx, { id });
    if (view!.payments.some((p) => p.booked)) throw new ServiceError('conflict', 'Een betaling uit dit bestand is al geboekt, dus de bank heeft het uitgevoerd. Intrekken kan niet meer.');
    await tx.update(paymentFiles).set({ withdrawnAt: new Date(), withdrawnByUserId: ctx.userId }).where(and(eq(paymentFiles.administrationId, ctx.administrationId), eq(paymentFiles.id, id)));
    return { result: { id }, entityId: id, summary: { totalCents: view!.totalCents } };
  });
}
