import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Position, currencyMovement, positionOf, valuationOf } from '@/core/belgium/currency';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { MoneyError } from '@/core/money';
import { toEuroCents } from '@/core/purchase';
import { currencyAccounts, currencyMovements, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { isLocked } from '../closing';
import { requireCountry } from '../country';
import { type Ctx, ServiceError, notFound } from '../context';
import { insertManualEntryDraft } from '../manual-entries';
import { mutate, parseInput, read } from '../run';
import { loadYearInput, saveYearInput } from './year-inputs';

/**
 * Bank accounts and loans in a foreign currency beside the journal in euro (docs/beslissingen-belgie.md BE39). Each movement
 * and each valuation is a memoriaal draft; the user makes it final.
 */

const ONLY = 'Vreemde valuta';
const STATEMENTS = 'currency_statements';
const cents = z.number().int();
const [TRANSFER, REALISED, UNREALISED_LOSS, DEFERRED_GAIN] = ['580000', '654000', '655000', '493000'];

const movementSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['opening', 'movement', 'valuation']),
  date: z.string(),
  description: z.string(),
  foreignCents: cents,
  euroCents: cents,
  realisedCents: cents.describe('Gerealiseerd koersverschil; positief is een verlies.'),
  rateE6: z.number().int().nullable().describe('Vreemde eenheden per euro, maal een miljoen.'),
  rateSource: z.string().nullable(),
  manualEntryId: z.uuid().nullable(),
  status: z.enum(['draft', 'posted']),
});
export const currencyYearSchema = z.object({
  year: z.number().int(),
  accounts: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      kind: z.enum(['bank', 'loan']),
      currency: z.string(),
      ledgerAccount: z.string(),
      /** At the end of the year, without the valuation; a debt is negative. */
      foreignCents: cents,
      costCents: cents,
      /** What the ledger says against the final movements; not 0 means somebody booked on the account outside this register. */
      ledgerDifferenceCents: cents,
      statement: z.object({ date: z.string(), foreignCents: cents, differenceCents: cents }).nullable(),
      movements: z.array(movementSchema),
    }),
  ),
  valuations: z.array(z.object({ currency: z.string(), rateE6: z.number().int().nullable(), rateSource: z.string().nullable(), status: z.enum(['open', 'draft', 'posted']), netCents: cents.nullable() })),
  realisedCents: cents,
  warnings: z.array(z.string()),
});
export type CurrencyYear = z.infer<typeof currencyYearSchema>;

interface Movement extends Position {
  id: string;
  accountId: string;
  kind: 'opening' | 'movement' | 'valuation';
  date: string;
  description: string;
  realisedCents: number;
  rateE6: number | null;
  rateSource: string | null;
  manualEntryId: string | null;
  status: 'draft' | 'posted';
}

/** Movements whose entry is still there, oldest first. */
async function loadMovements(tx: Tx, ctx: Ctx): Promise<Movement[]> {
  const r = await tx.execute<Record<string, string | null>>(sql`
    select v.id, v.currency_account_id as account, v.kind, v.date::text as date, v.description, v.foreign_cents::text as foreign_cents, v.euro_cents::text as euro_cents, v.realised_cents::text as realised,
           v.rate_e6::text as rate, v.rate_source, v.manual_entry_id as entry, coalesce(m.status, 'posted') as status
      from currency_movements v left join manual_entries m on m.administration_id = v.administration_id and m.id = v.manual_entry_id
     where v.administration_id = ${ctx.administrationId} and (v.manual_entry_id is null or (m.id is not null
       and not exists (select 1 from journal_entries o join journal_entries x on x.administration_id = o.administration_id and x.reverses_entry_id = o.id where o.administration_id = m.administration_id and o.manual_entry_id = m.id)))
     order by v.date, v.id`);
  return r.rows.map((x) => ({ id: x.id!, accountId: x.account!, kind: x.kind as Movement['kind'], date: x.date!, description: x.description!, foreignCents: Number(x.foreign_cents), euroCents: Number(x.euro_cents), realisedCents: Number(x.realised), rateE6: x.rate === null ? null : Number(x.rate), rateSource: x.rate_source ?? null, manualEntryId: x.entry ?? null, status: x.status as Movement['status'] }));
}

const accountsOf = (tx: Tx, ctx: Ctx) =>
  tx
    .select({ row: currencyAccounts, code: ledgerAccounts.code, ledgerName: ledgerAccounts.name })
    .from(currencyAccounts)
    .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.administrationId, currencyAccounts.administrationId), eq(ledgerAccounts.id, currencyAccounts.ledgerAccountId)))
    .where(eq(currencyAccounts.administrationId, ctx.administrationId))
    .orderBy(currencyAccounts.id);

async function load(tx: Tx, ctx: Ctx, year: number): Promise<CurrencyYear> {
  const end = `${year}-12-31`;
  const all = await loadMovements(tx, ctx);
  const statements = (await loadYearInput<Record<string, { date: string; foreignCents: number }>>(tx, ctx, STATEMENTS, year)) ?? {};
  const rows = await accountsOf(tx, ctx);
  const ledger = await tx.execute<{ id: string; n: string }>(sql`
    select l.ledger_account_id as id, sum(l.amount_cents)::text as n from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
     where l.administration_id = ${ctx.administrationId} and e.date <= ${end}::date and l.ledger_account_id in (select ledger_account_id from currency_accounts where administration_id = ${ctx.administrationId}) group by 1`);
  const warnings: string[] = [];
  const accounts = rows.map(({ row, code, ledgerName }) => {
    const mine = all.filter((m) => m.accountId === row.id && m.date <= end);
    const position = positionOf(mine.filter((m) => m.kind !== 'valuation'));
    const difference = Number(ledger.rows.find((l) => l.id === row.ledgerAccountId)?.n ?? 0) - mine.filter((m) => m.status === 'posted').reduce((n, m) => n + m.euroCents, 0);
    if (difference !== 0) warnings.push(`Op ${code} staat een ander bedrag in de boeken dan in dit register voor ${row.name}. Boek op deze rekening alleen vanaf deze pagina.`);
    const s = statements[row.id];
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      currency: row.currency,
      ledgerAccount: `${code} ${ledgerName}`,
      foreignCents: position.foreignCents,
      costCents: position.euroCents,
      ledgerDifferenceCents: difference,
      statement: s ? { ...s, differenceCents: s.foreignCents - positionOf(mine.filter((m) => m.date <= s.date)).foreignCents } : null,
      movements: mine.filter((m) => m.date >= `${year}-01-01`).map(({ accountId: _a, ...m }) => m),
    };
  });
  for (const a of accounts) if (a.statement && a.statement.differenceCents !== 0) warnings.push(`Het saldo van ${a.name} klopt niet met het afschrift.`);
  const valuations = [...new Set(accounts.filter((a) => a.foreignCents !== 0).map((a) => a.currency))].map((currency) => {
    const own = accounts.filter((a) => a.currency === currency).flatMap((a) => a.movements.filter((m) => m.kind === 'valuation' && m.date === end));
    const status = own.length === 0 ? ('open' as const) : own.every((m) => m.status === 'posted') ? ('posted' as const) : ('draft' as const);
    return { currency, rateE6: own[0]?.rateE6 ?? null, rateSource: own[0]?.rateSource ?? null, status, netCents: own.length ? own.reduce((n, m) => n + m.euroCents, 0) : null };
  });
  const drafts = accounts.flatMap((a) => a.movements).filter((m) => m.status === 'draft').length;
  if (drafts > 0) warnings.push(`${drafts} ${drafts === 1 ? 'boeking staat' : 'boekingen staan'} nog als concept bij Memoriaal.`);
  return { year, accounts, valuations, realisedCents: accounts.flatMap((a) => a.movements).reduce((n, m) => n + m.realisedCents, 0), warnings };
}

const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);
const idempotencyKey = z.string().min(1).max(200).optional();
const yearInput = z.object({ year }).strict();
const lock = (tx: Tx, ctx: Ctx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`currency:${ctx.administrationId}`}, 0))`);

export async function listCurrencyAccounts(ctx: Ctx, input: z.input<typeof yearInput>): Promise<CurrencyYear> {
  const q = parseInput(yearInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    return load(tx, ctx, q.year);
  });
}

export const createCurrencyAccountInput = z
  .object({
    name: z.string().trim().min(2).max(80),
    kind: z.enum(['bank', 'loan']),
    currency: z.string().regex(/^[A-Z]{3}$/).refine((c) => c !== 'EUR'),
    /** What was there before the first movement here, and its value in the books. A debt is positive here too. */
    opening: z.object({ date: z.iso.date(), foreignCents: z.number().int().min(1).max(1e13), euroCents: z.number().int().min(1).max(1e13) }).strict().optional(),
    /** An account of the chart that is only for this; without it a new one is made. */
    ledgerAccountId: z.uuid().optional(),
    idempotencyKey,
  })
  .strict();

/** The first free code: 5505xx for a bank account, 1735xx for a loan. */
async function newLedgerAccount(tx: Tx, ctx: Ctx, kind: 'bank' | 'loan', name: string, currency: string): Promise<string> {
  const codes = new Set((await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId))).map((a) => a.code));
  const first = kind === 'bank' ? 550501 : 173501;
  const code = Array.from({ length: 99 }, (_, n) => String(first + n)).find((c) => !codes.has(c));
  if (!code) throw new ServiceError('validation', 'Er is geen vrije rekeningcode meer voor vreemde valuta.');
  const [row] = await tx
    .insert(ledgerAccounts)
    .values({ administrationId: ctx.administrationId, code, name: `${name} (${currency})`, type: kind === 'bank' ? 'asset' : 'liability', closesAtYearEnd: false })
    .returning({ id: ledgerAccounts.id });
  return row!.id;
}

export async function createCurrencyAccount(ctx: Ctx, input: z.input<typeof createCurrencyAccountInput>): Promise<{ id: string }> {
  const { idempotencyKey: key, ...data } = parseInput(createCurrencyAccountInput, input);
  return mutate(ctx, { action: 'currency.create_account', entityType: 'currency_account', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    if (data.opening && !data.ledgerAccountId) throw new ServiceError('validation', 'Kies de rekening waarop het beginsaldo al in de boeken staat.');
    if (data.ledgerAccountId) {
      const [a] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, data.ledgerAccountId)));
      if (!a) throw notFound('Grootboekrekening');
      const used = await tx.execute(sql`select 1 from bank_accounts where administration_id = ${ctx.administrationId} and ledger_account_id = ${a.id} union all select 1 from currency_accounts where administration_id = ${ctx.administrationId} and ledger_account_id = ${a.id}`);
      if (a.type !== (data.kind === 'bank' ? 'asset' : 'liability') || a.systemRole || a.archivedAt || used.rows.length > 0) throw new ServiceError('validation', 'Kies een vrije rekening: een actief voor een bankrekening, een schuld voor een lening.');
    }
    const ledgerAccountId = data.ledgerAccountId ?? (await newLedgerAccount(tx, ctx, data.kind, data.name, data.currency));
    const [row] = await tx.insert(currencyAccounts).values({ administrationId: ctx.administrationId, name: data.name, kind: data.kind, currency: data.currency, ledgerAccountId, createdByUserId: ctx.userId }).returning({ id: currencyAccounts.id });
    if (data.opening) {
      const sign = data.kind === 'bank' ? 1 : -1;
      await tx.insert(currencyMovements).values({ administrationId: ctx.administrationId, currencyAccountId: row!.id, kind: 'opening', date: data.opening.date, description: 'Beginsaldo', foreignCents: sign * data.opening.foreignCents, euroCents: sign * data.opening.euroCents, createdByUserId: ctx.userId });
    }
    return { result: row!, entityId: row!.id, summary: { kind: data.kind, currency: data.currency } };
  });
}

const rate = z.object({ rateE6: z.number().int().min(1).max(1e12), source: z.string().trim().min(2).max(100) }).strict();
export const createCurrencyMovementInput = z
  .object({
    accountId: z.uuid(),
    date: z.iso.date(),
    description: z.string().trim().min(2).max(400),
    /** in: money comes on the account, or a loan is repaid. out: money leaves, or more is borrowed. */
    direction: z.enum(['in', 'out']),
    foreignCents: z.number().int().min(1).max(1e13),
    counterpart: z.discriminatedUnion('type', [
      /** To or from an own account, over 580000: with the euro amount the bank gave, or with a rate. */
      z.object({ type: z.literal('transfer') }).strict(),
      z.object({ type: z.literal('account'), ledgerAccountId: z.uuid() }).strict(),
      /** Pays a purchase invoice in this currency in full. */
      z.object({ type: z.literal('purchase'), purchaseDocumentId: z.uuid() }).strict(),
    ]),
    euroCents: z.number().int().min(1).max(1e13).optional(),
    rate: rate.optional(),
    idempotencyKey,
  })
  .strict();

async function codeId(tx: Tx, ctx: Ctx, code: string): Promise<string> {
  const [a] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.code, code)));
  if (!a) throw new ServiceError('validation', `Rekening ${code} ontbreekt in het rekeningschema.`);
  return a.id;
}

/** What is still to pay on a booked purchase in this currency. */
async function openPurchase(tx: Tx, ctx: Ctx, id: string, currency: string): Promise<{ openCents: number; creditorsId: string }> {
  const r = await tx.execute<{ currency: string; open: string; account: string }>(sql`
    select d.currency, (0 - sum(l.amount_cents))::text as open, a.id as account
      from purchase_documents d join journal_lines l on l.administration_id = d.administration_id and l.purchase_document_id = d.id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id and a.system_role = 'creditors'
     where d.administration_id = ${ctx.administrationId} and d.id = ${id} and d.status = 'booked' group by d.currency, a.id`);
  const d = r.rows[0];
  if (!d) throw notFound('Geboekt inkoopstuk');
  if (d.currency !== currency) throw new ServiceError('validation', `Dit inkoopstuk staat in ${d.currency}, de rekening in ${currency}.`);
  if (Number(d.open) <= 0) throw new ServiceError('conflict', 'Dit inkoopstuk is al betaald.');
  return { openCents: Number(d.open), creditorsId: d.account };
}

const line = (ledgerAccountId: string, amountCents: number, purchaseDocumentId: string | null = null) => ({ ledgerAccountId, amountCents, description: null, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId });

/** Prepares the entry of one movement, with the realised difference on 654. */
export async function createCurrencyMovement(ctx: Ctx, input: z.input<typeof createCurrencyMovementInput>): Promise<CurrencyYear> {
  const { idempotencyKey: key, ...data } = parseInput(createCurrencyMovementInput, input);
  const known = data.counterpart.type === 'purchase' ? 0 : Number(data.euroCents !== undefined) + Number(data.rate !== undefined);
  if (data.counterpart.type !== 'purchase' && known !== 1) throw new ServiceError('validation', 'Geef het bedrag in euro, of de koers met haar bron.');
  if (data.counterpart.type === 'purchase' && (data.direction !== 'out' || data.euroCents !== undefined || data.rate !== undefined)) throw new ServiceError('validation', 'Bij de betaling van een inkoopstuk komt de waarde in euro uit het stuk zelf.');
  return mutate(ctx, { action: 'currency.movement', entityType: 'currency_account', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const account = (await accountsOf(tx, ctx)).find((a) => a.row.id === data.accountId)?.row;
    if (!account) throw notFound('Rekening in vreemde valuta');
    const earlier = (await loadMovements(tx, ctx)).filter((m) => m.accountId === account.id && m.kind !== 'valuation');
    if (earlier.some((m) => m.date > data.date)) throw new ServiceError('validation', 'Er staat al een latere beweging op deze rekening. Vul de bewegingen in volgorde van datum in, want de gemiddelde kostprijs hangt ervan af.');
    const sign = data.direction === 'in' ? 1 : -1;
    const foreign = sign * data.foreignCents;
    const position = positionOf(earlier);
    if (position.foreignCents === 0 && (account.kind === 'bank') !== (sign === 1)) throw new ServiceError('validation', account.kind === 'bank' ? 'Er staat nog niets op deze rekening.' : 'Er is nog niets geleend.');
    const purchase = data.counterpart.type === 'purchase' ? await openPurchase(tx, ctx, data.counterpart.purchaseDocumentId, account.currency) : null;
    const value = sign * (purchase?.openCents ?? data.euroCents ?? toEuroCents(data.foreignCents, data.rate!.rateE6));
    let booked: ReturnType<typeof currencyMovement>;
    try {
      booked = currencyMovement(position, foreign, value);
    } catch (e) {
      if (e instanceof MoneyError) throw new ServiceError('validation', e.message);
      throw e;
    }
    if (data.counterpart.type === 'account' && data.counterpart.ledgerAccountId === account.ledgerAccountId) throw new ServiceError('validation', 'Kies een andere tegenrekening.');
    const other = data.counterpart.type === 'account' ? line(data.counterpart.ledgerAccountId, 0 - value) : data.counterpart.type === 'purchase' ? line(purchase!.creditorsId, 0 - value, data.counterpart.purchaseDocumentId) : line(await codeId(tx, ctx, TRANSFER!), 0 - value);
    const draft = await insertManualEntryDraft(tx, ctx, {
      date: data.date,
      description: `${data.description} (${account.currency})`,
      lines: [line(account.ledgerAccountId, booked.euroCents), other, ...(booked.realisedCents !== 0 ? [line(await codeId(tx, ctx, REALISED!), booked.realisedCents)] : [])],
    });
    await tx.insert(currencyMovements).values({ administrationId: ctx.administrationId, currencyAccountId: account.id, kind: 'movement', date: data.date, description: data.description, foreignCents: foreign, euroCents: booked.euroCents, realisedCents: booked.realisedCents, rateE6: data.rate?.rateE6 ?? null, rateSource: data.rate?.source ?? null, manualEntryId: draft.id, createdByUserId: ctx.userId });
    return { result: await load(tx, ctx, Number(data.date.slice(0, 4))), entityId: account.id, summary: { currency: account.currency, direction: data.direction } };
  });
}

export const setCurrencyStatementInput = z.object({ accountId: z.uuid(), date: z.iso.date(), foreignCents: z.number().int().min(0).max(1e13), idempotencyKey }).strict();

/** The balance on the statement of the bank, to compare with. A debt is given as a positive amount. */
export async function setCurrencyStatement(ctx: Ctx, input: z.input<typeof setCurrencyStatementInput>): Promise<CurrencyYear> {
  const { idempotencyKey: key, ...data } = parseInput(setCurrencyStatementInput, input);
  const y = Number(data.date.slice(0, 4));
  return mutate(ctx, { action: 'currency.statement', entityType: 'currency_account', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    const account = (await accountsOf(tx, ctx)).find((a) => a.row.id === data.accountId)?.row;
    if (!account) throw notFound('Rekening in vreemde valuta');
    const now = (await loadYearInput<object>(tx, ctx, STATEMENTS, y)) ?? {};
    await saveYearInput(tx, ctx, STATEMENTS, y, { ...now, [account.id]: { date: data.date, foreignCents: account.kind === 'bank' || data.foreignCents === 0 ? data.foreignCents : -data.foreignCents } });
    return { result: await load(tx, ctx, y), entityId: account.id, summary: { date: data.date } };
  });
}

export const createCurrencyValuationInput = z.object({ year, currency: z.string().regex(/^[A-Z]{3}$/), rate, idempotencyKey }).strict();

/** Prepares the valuation at the closing rate on 31 December and its mirror image on 1 January. */
export async function createCurrencyValuation(ctx: Ctx, input: z.input<typeof createCurrencyValuationInput>): Promise<CurrencyYear> {
  const { idempotencyKey: key, ...data } = parseInput(createCurrencyValuationInput, input);
  const [end, start] = [`${data.year}-12-31`, `${data.year + 1}-01-01`];
  return mutate(ctx, { action: 'currency.valuation', entityType: 'currency_account', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lock(tx, ctx);
    for (const date of [end, start]) if (await isLocked(tx, ctx, date, ['full'])) throw new ServiceError('validation', `Boekjaar ${date.slice(0, 4)} is afgesloten.`);
    const accounts = (await accountsOf(tx, ctx)).map((a) => a.row).filter((a) => a.currency === data.currency);
    const all = (await loadMovements(tx, ctx)).filter((m) => accounts.some((a) => a.id === m.accountId));
    if (all.some((m) => m.kind === 'valuation' && (m.date === end || m.date === start))) throw new ServiceError('conflict', 'Deze waardering bestaat al. Verwijder beide concepten bij Memoriaal, of boek beide boekingen tegen, en maak ze dan opnieuw.');
    const positions = accounts.map((a) => ({ key: a.id, ...positionOf(all.filter((m) => m.accountId === a.id && m.kind !== 'valuation' && m.date <= end)) })).filter((p) => p.foreignCents !== 0);
    if (positions.length === 0) throw new ServiceError('validation', `Er is op 31 december geen saldo in ${data.currency}.`);
    const v = valuationOf(positions, data.rate.rateE6);
    const adjustments = v.adjustments.filter((a) => a.differenceCents !== 0);
    if (adjustments.length === 0) throw new ServiceError('validation', 'De waarde tegen deze koers is gelijk aan de boekwaarde. Er is niets te boeken.');
    const lines = adjustments.map((a) => line(accounts.find((x) => x.id === a.key)!.ledgerAccountId, a.differenceCents));
    if (v.netCents !== 0) lines.push(line(await codeId(tx, ctx, v.netCents < 0 ? UNREALISED_LOSS! : DEFERRED_GAIN!), 0 - v.netCents));
    for (const [date, sign, description] of [[end, 1, `Waardering ${data.currency} ${data.year}`], [start, -1, `Waardering ${data.currency} ${data.year} (terugname)`]] as const) {
      const draft = await insertManualEntryDraft(tx, ctx, { date, description, lines: lines.map((l) => ({ ...l, amountCents: sign * l.amountCents })) });
      for (const a of adjustments) await tx.insert(currencyMovements).values({ administrationId: ctx.administrationId, currencyAccountId: a.key, kind: 'valuation', date, description, foreignCents: 0, euroCents: sign * a.differenceCents, rateE6: data.rate.rateE6, rateSource: data.rate.source, manualEntryId: draft.id, createdByUserId: ctx.userId });
    }
    return { result: await load(tx, ctx, data.year), entityId: accounts[0]!.id, summary: { year: data.year, currency: data.currency } };
  });
}

/** Booked purchases in a foreign currency that are still open, for the form. */
export async function listOpenForeignPurchases(ctx: Ctx): Promise<{ id: string; label: string; currency: string }[]> {
  return read(ctx, async (tx) => {
    const r = await tx.execute<{ id: string; currency: string; label: string }>(sql`
      select d.id, d.currency, c.company_name || ', ' || coalesce(d.invoice_number, '') as label
        from purchase_documents d join contacts c on c.administration_id = d.administration_id and c.id = d.contact_id
        join journal_lines l on l.administration_id = d.administration_id and l.purchase_document_id = d.id
        join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id and a.system_role = 'creditors'
       where d.administration_id = ${ctx.administrationId} and d.status = 'booked' and d.currency <> 'EUR' group by d.id, c.company_name having sum(l.amount_cents) < 0 order by d.invoice_date`);
    return r.rows;
  });
}
