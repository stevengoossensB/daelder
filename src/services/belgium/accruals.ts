import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ACCRUAL_DIRECTIONS, AccrualError, accrualAccountCode, accrualYear, buildAccrual, partAfter } from '@/core/belgium/accruals';
import { FIRST_ENTRY_YEAR, type JournalLineDraft } from '@/core/journal';
import { accruals, ledgerAccounts, manualEntries } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { isLocked } from '../closing';
import { type Ctx, ServiceError, notFound } from '../context';
import { requireCountry } from '../country';
import { insertManualEntryDraft, postDraft, reversePosted } from '../manual-entries';
import { mutate, parseInput, read } from '../run';

/**
 * Costs and income spread over two years (docs/beslissingen-belgie.md BE31). From a booking it prepares two memoriaal
 * drafts: one on 31 December and its mirror image on 1 January. They are made final, reversed and deleted together.
 */

const ONLY = 'Een bedrag over twee jaren verdelen';
const PAGE = 'Rapporten, Jaareinde, Over twee jaren';
/** What an accrual can start from: a booked purchase, a sales invoice or a bank transaction. */
const SOURCES = ['purchase_document', 'sales_invoice', 'bank_transaction'];
const idempotencyKey = z.string().min(1).max(200).optional();
const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);

const manualLine = (l: JournalLineDraft) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: null, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null });

export const accrualSchema = z.object({
  id: z.uuid(),
  /** `next`: the part belongs to the year after the booking. `previous`: to the year before it. */
  direction: z.enum(ACCRUAL_DIRECTIONS),
  /** The first entry is on 31 December of this year, the second on 1 January after it. */
  year: z.number().int(),
  amountCents: z.number().int(),
  account: z.string(),
  description: z.string(),
  status: z.enum(['draft', 'posted', 'reversed']),
  source: z.object({ journalEntryId: z.uuid(), entryNo: z.number().int(), date: z.string(), description: z.string(), sourceType: z.string(), sourceId: z.uuid().nullable() }),
  /** The source was reversed or credited since: the accrual then moves an amount that is not there any more. */
  sourceReversed: z.boolean(),
  firstManualEntryId: z.uuid(),
  secondManualEntryId: z.uuid(),
});
export type Accrual = z.infer<typeof accrualSchema>;

/** For `s`, an entry: whether it was reversed, or its sales invoice credited. */
const reversedSql = sql`(exists (select 1 from journal_entries r where r.administration_id = s.administration_id and r.reverses_entry_id = s.id)
  or (s.source_type = 'sales_invoice' and exists (select 1 from sales_invoices c where c.administration_id = s.administration_id and c.credited_invoice_id = s.sales_invoice_id and c.status = 'final')))`;

export async function loadAccruals(tx: Tx, ctx: Ctx, filter: { year?: number; id?: string; sourceId?: string } = {}): Promise<Accrual[]> {
  const r = await tx.execute<Record<string, string> & { year: number; entry_no: string; source_reversed: boolean }>(sql`
    select x.id, x.direction, x.year, x.amount_cents::text as amount, a.code || ' ' || a.name as account, m.description, m.status,
           exists (select 1 from journal_entries o join journal_entries v on v.administration_id = o.administration_id and v.reverses_entry_id = o.id
                    where o.administration_id = x.administration_id and o.manual_entry_id = x.first_manual_entry_id)::text as reversed,
           s.id as source, s.entry_no::text as entry_no, s.date::text as source_date, s.description as source_description, s.source_type,
           coalesce(s.purchase_document_id, s.sales_invoice_id, s.bank_transaction_id) as source_id, ${reversedSql} as source_reversed,
           x.first_manual_entry_id as first, x.second_manual_entry_id as second
      from accruals x
      join ledger_accounts a on a.administration_id = x.administration_id and a.id = x.ledger_account_id
      join manual_entries m on m.administration_id = x.administration_id and m.id = x.first_manual_entry_id
      join journal_entries s on s.administration_id = x.administration_id and s.id = x.source_entry_id
     where x.administration_id = ${ctx.administrationId}
       ${filter.year === undefined ? sql`` : sql`and x.year = ${filter.year}`}
       ${filter.id === undefined ? sql`` : sql`and x.id = ${filter.id}`}
       ${filter.sourceId === undefined ? sql`` : sql`and x.source_entry_id = ${filter.sourceId}`}
     order by x.id`);
  return r.rows.map((x) => ({
    id: x.id!,
    direction: x.direction as Accrual['direction'],
    year: x.year,
    amountCents: Number(x.amount),
    account: x.account!,
    description: x.description!,
    status: x.reversed === 'true' ? 'reversed' : (x.status as 'draft' | 'posted'),
    source: { journalEntryId: x.source!, entryNo: Number(x.entry_no), date: x.source_date!, description: x.source_description!, sourceType: x.source_type!, sourceId: x.source_id ?? null },
    sourceReversed: x.source_reversed,
    firstManualEntryId: x.first!,
    secondManualEntryId: x.second!,
  }));
}

export const accrualsSchema = z.object({ year: z.number().int(), items: z.array(accrualSchema) });

/** The accruals over the end of a year. */
export async function listAccruals(ctx: Ctx, input: { year: number }): Promise<{ year: number; items: Accrual[] }> {
  const q = parseInput(z.object({ year }).strict(), input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    return { year: q.year, items: await loadAccruals(tx, ctx, { year: q.year }) };
  });
}

export interface AccrualSource {
  journalEntryId: string;
  entryNo: number;
  date: string;
  description: string;
  reversed: boolean;
  /** The cost and income accounts of the booking; the amount is without deductible VAT, debit is positive. */
  accounts: { id: string; code: string; name: string; type: 'expense' | 'revenue'; bookedCents: number; openCents: number }[];
}

async function loadSource(tx: Tx, ctx: Ctx, id: string): Promise<AccrualSource> {
  const s = await tx.execute<{ id: string; entry_no: string; date: string; description: string; source_type: string; reversal: boolean; reversed: boolean }>(sql`
    select s.id, s.entry_no::text as entry_no, s.date::text as date, s.description, s.source_type, s.reverses_entry_id is not null as reversal, ${reversedSql} as reversed
      from journal_entries s where s.administration_id = ${ctx.administrationId} and s.id = ${id}`);
  const entry = s.rows[0];
  if (!entry) throw notFound('Boeking');
  if (!SOURCES.includes(entry.source_type) || entry.reversal) throw new ServiceError('validation', 'Verdelen kan vanaf een geboekt inkoopstuk, een verkoopfactuur of een banktransactie.');
  const lines = await tx.execute<{ id: string; code: string; name: string; type: 'expense' | 'revenue'; n: string }>(sql`
    select a.id, a.code, a.name, a.type, sum(l.amount_cents)::text as n
      from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where l.administration_id = ${ctx.administrationId} and l.entry_id = ${id} and a.type in ('expense', 'revenue')
     group by a.id having sum(l.amount_cents) <> 0 order by a.code`);
  const earlier = (await loadAccruals(tx, ctx, { sourceId: id })).filter((x) => x.status !== 'reversed');
  return {
    journalEntryId: entry.id,
    entryNo: Number(entry.entry_no),
    date: entry.date,
    description: entry.description,
    reversed: entry.reversed,
    accounts: lines.rows.map((a) => {
      const moved = earlier.filter((x) => x.account.startsWith(`${a.code} `)).reduce((n, x) => n + x.amountCents, 0);
      const open = Math.max(0, Math.abs(Number(a.n)) - moved);
      return { id: a.id, code: a.code, name: a.name, type: a.type, bookedCents: Number(a.n), openCents: open };
    }),
  };
}

/** What the form starts with: the cost and income accounts of one booking. */
export async function getAccrualSource(ctx: Ctx, id: string): Promise<AccrualSource> {
  const entryId = parseInput(z.uuid(), id);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    return loadSource(tx, ctx, entryId);
  });
}

export const createAccrualDraftInput = z
  .object({
    /** The booking of the purchase, the sales invoice or the bank transaction. */
    journalEntryId: z.uuid(),
    direction: z.enum(ACCRUAL_DIRECTIONS),
    /** Left out when the booking has only one cost or income account. */
    ledgerAccountId: z.uuid().optional(),
    /** The part for the other year, without deductible VAT. Or give the period the amount is about. */
    amountCents: z.number().int().min(1).max(1e13).optional(),
    period: z.object({ from: z.iso.date(), to: z.iso.date() }).strict().optional(),
    idempotencyKey,
  })
  .strict();

/** Prepares both memoriaal drafts. Refused when 31 December or 1 January lies in a closed year. */
export async function createAccrualDraft(ctx: Ctx, input: z.input<typeof createAccrualDraftInput>): Promise<Accrual> {
  const { idempotencyKey: key, ...data } = parseInput(createAccrualDraftInput, input);
  if ((data.amountCents === undefined) === (data.period === undefined)) throw new ServiceError('validation', 'Geef een bedrag of de periode waarover het bedrag gaat.');
  return mutate(ctx, { action: 'accrual.create_draft', entityType: 'accrual', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    // One accrual of a booking at a time, so that two calls cannot move the same amount twice.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('accrual:' || ${data.journalEntryId}, 0))`);
    const source = await loadSource(tx, ctx, data.journalEntryId);
    if (source.reversed) throw new ServiceError('validation', 'Deze boeking is tegengeboekt of gecrediteerd.');
    if (source.accounts.length === 0) throw new ServiceError('validation', 'Deze boeking heeft geen kosten- of opbrengstenrekening.');
    if (!data.ledgerAccountId && source.accounts.length > 1) throw new ServiceError('validation', 'Deze boeking heeft meer kosten- of opbrengstenrekeningen. Kies er een.');
    const account = data.ledgerAccountId ? source.accounts.find((a) => a.id === data.ledgerAccountId) : source.accounts[0];
    if (!account) throw new ServiceError('validation', 'Deze rekening komt niet voor in de boeking.');
    const y = accrualYear(source.date, data.direction);
    for (const date of [`${y}-12-31`, `${y + 1}-01-01`]) {
      if (await isLocked(tx, ctx, date, ['full'])) throw new ServiceError('validation', `Boekjaar ${date.slice(0, 4)} is afgesloten.`);
    }
    const code = accrualAccountCode(account.type, data.direction);
    const [accrual] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.code, code)));
    if (!accrual || accrual.archivedAt) throw new ServiceError('validation', `Rekening ${code} ontbreekt in het rekeningschema of is gearchiveerd.`);

    let built: ReturnType<typeof buildAccrual>;
    let amountCents = data.amountCents;
    try {
      if (amountCents === undefined) {
        const after = partAfter(Math.abs(account.bookedCents), data.period!.from, data.period!.to, `${y}-12-31`);
        amountCents = data.direction === 'next' ? after : Math.abs(account.bookedCents) - after;
        if (amountCents === 0) throw new ServiceError('validation', 'De hele periode valt in het jaar van de boeking. Er is niets te verdelen.');
      }
      built = buildAccrual({ direction: data.direction, bookedOn: source.date, bookedCents: account.bookedCents, movedCents: Math.abs(account.bookedCents) - account.openCents, amountCents, accountId: account.id, accrualAccountId: accrual.id });
    } catch (e) {
      if (!(e instanceof AccrualError)) throw e;
      throw new ServiceError('validation', e.code === 'too_much' ? 'Het bedrag is hoger dan wat er op deze rekening nog te verdelen is.' : 'Het bedrag of de periode is ongeldig.');
    }
    const what = `${account.type === 'expense' ? 'kosten' : 'opbrengst'} ${data.direction === 'next' ? y + 1 : y}`;
    const description = `Overlopende ${what}: ${source.description}`.slice(0, 480);
    const first = await insertManualEntryDraft(tx, ctx, { date: built.first.date, description, lines: built.first.lines.map(manualLine) });
    const second = await insertManualEntryDraft(tx, ctx, { date: built.second.date, description: `${description} (terugname)`, lines: built.second.lines.map(manualLine) });
    const [row] = await tx
      .insert(accruals)
      .values({ administrationId: ctx.administrationId, sourceEntryId: source.journalEntryId, ledgerAccountId: account.id, direction: data.direction, year: y, amountCents, firstManualEntryId: first.id, secondManualEntryId: second.id })
      .returning({ id: accruals.id });
    return { result: (await loadAccruals(tx, ctx, { id: row!.id }))[0]!, entityId: row!.id, summary: { year: y, direction: data.direction, amountCents } };
  });
}

const idInput = z.object({ id: z.uuid(), idempotencyKey }).strict();

/** Both memoriaal rows, locked in the order of their dates. */
async function lockPair(tx: Tx, ctx: Ctx, id: string) {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
  const [a] = await loadAccruals(tx, ctx, { id });
  if (!a) throw notFound('Verdeling');
  const rows = await tx.select().from(manualEntries).where(and(eq(manualEntries.administrationId, ctx.administrationId), inArray(manualEntries.id, [a.firstManualEntryId, a.secondManualEntryId]))).orderBy(asc(manualEntries.date)).for('update');
  return { a, rows };
}

/** Makes both entries final. App only, like every memoriaal. */
export async function postAccrual(ctx: Ctx, input: z.input<typeof idInput>): Promise<Accrual> {
  const { id, idempotencyKey: key } = parseInput(idInput, input);
  return mutate(ctx, { action: 'accrual.post', entityType: 'accrual', input: { id }, idempotencyKey: key }, async (tx) => {
    const { a, rows } = await lockPair(tx, ctx, id);
    if (a.status !== 'draft') throw new ServiceError('conflict', 'Deze boekingen zijn al definitief.');
    if (a.sourceReversed) throw new ServiceError('validation', 'De oorspronkelijke boeking is intussen tegengeboekt of gecrediteerd. Verwijder dit concept.');
    for (const row of rows) await postDraft(tx, ctx, row);
    return { result: { ...a, status: 'posted' }, entityId: id };
  });
}

/** Reverses both entries, each on its own date. App only. */
export async function reverseAccrual(ctx: Ctx, input: z.input<typeof idInput>): Promise<Accrual> {
  const { id, idempotencyKey: key } = parseInput(idInput, input);
  return mutate(ctx, { action: 'accrual.reverse', entityType: 'accrual', input: { id }, idempotencyKey: key }, async (tx) => {
    const { a, rows } = await lockPair(tx, ctx, id);
    if (a.status !== 'posted') throw new ServiceError('validation', 'Alleen definitieve boekingen die nog niet zijn tegengeboekt, kan je tegenboeken.');
    for (const row of rows) {
      if (await isLocked(tx, ctx, row.date, ['full'])) throw new ServiceError('validation', `Boekjaar ${row.date.slice(0, 4)} is afgesloten: dan blijven beide boekingen staan. Corrigeer met een memoriaalboeking in een open jaar.`);
    }
    for (const row of rows) await reversePosted(tx, ctx, row, row.date);
    return { result: { ...a, status: 'reversed' }, entityId: id };
  });
}

/** Deletes both drafts. App only. */
export async function deleteAccrualDraft(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'accrual.delete_draft', entityType: 'accrual', input: { id } }, async (tx) => {
    const { a, rows } = await lockPair(tx, ctx, id);
    if (a.status !== 'draft') throw new ServiceError('validation', `Definitieve boekingen verwijder je niet; boek ze tegen bij ${PAGE}.`);
    await tx.delete(accruals).where(and(eq(accruals.administrationId, ctx.administrationId), eq(accruals.id, id)));
    await tx.delete(manualEntries).where(and(eq(manualEntries.administrationId, ctx.administrationId), inArray(manualEntries.id, rows.map((r) => r.id))));
    return { result: { id }, entityId: id };
  });
}
