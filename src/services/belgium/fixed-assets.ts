import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type AssetErrorCode,
  AssetError,
  type AssetPlan,
  FIRST_YEAR_RULES,
  assertAssetPlan,
  buildDepreciationEntry,
  buildDisposalEntry,
  chargeOf,
  depreciationCodeFor,
  depreciationSchedule,
  isAssetAccountCode,
} from '@/core/belgium/fixed-assets';
import { FIRST_ENTRY_YEAR, type JournalLineDraft } from '@/core/journal';
import { administrations, fixedAssetBookings, fixedAssets, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { bookkeepingStart, isLocked } from '../closing';
import { type Ctx, ServiceError, notFound } from '../context';
import { requireCountry } from '../country';
import { type ManualEntry, insertManualEntryDraft, manualEntryView } from '../manual-entries';
import { mutate, parseInput, read } from '../run';

/**
 * The register of fixed assets (docs/beslissingen-belgie.md BE30). It holds what the journal does not know: the date
 * in use, the useful life and the residual value. The bookings stay memoriaal entries: this prepares drafts, and the
 * user makes them final in the app. What counts as depreciated comes from the bookings that are final and not reversed.
 */

const ONLY = 'Het activaregister';
const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);
const cents = z.number().int().min(0).max(1e13);
const idempotencyKey = z.string().min(1).max(200).optional();

const MESSAGES: Record<AssetErrorCode, string> = {
  invalid_amount: 'Een bedrag is ongeldig. De aanschafwaarde is groter dan 0.',
  residual_too_high: 'De restwaarde is lager dan de aanschafwaarde.',
  life_or_rate: 'Kies een gebruiksduur of een percentage, niet allebei.',
  invalid_life: 'De gebruiksduur is minstens 12 maanden en hoogstens 100 jaar.',
  invalid_rate: 'Het percentage ligt tussen 1 en 100.',
  invalid_date: 'De datum van ingebruikname is ongeldig.',
  opening_incomplete: 'Vul in tot en met welk jaar al is afgeschreven.',
  opening_too_high: 'Er is al meer afgeschreven dan kan met deze aanschafwaarde en restwaarde.',
  opening_before_use: 'Het jaar tot en met wanneer al is afgeschreven, ligt voor de ingebruikname.',
  depreciated_too_much: 'Er is meer afgeschreven dan de aanschafwaarde.',
};

function checked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof AssetError) throw new ServiceError('validation', MESSAGES[e.code], { code: e.code });
    throw e;
  }
}

const bookingSchema = z.object({
  manualEntryId: z.uuid(),
  kind: z.enum(['depreciation', 'sale', 'scrapping']),
  year: z.number().int(),
  date: z.string(),
  amountCents: z.number().int(),
  status: z.enum(['draft', 'posted', 'reversed']),
});

export const fixedAssetSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  purchaseDocumentId: z.uuid().nullable(),
  /** The purchase it comes from was reversed since. */
  purchaseReversed: z.boolean(),
  assetAccount: z.string(),
  depreciationAccount: z.string(),
  expenseAccount: z.string(),
  costCents: z.number().int(),
  residualCents: z.number().int(),
  inUseOn: z.string(),
  lifeMonths: z.number().int().nullable(),
  rateBps: z.number().int().nullable(),
  firstYear: z.enum(FIRST_YEAR_RULES),
  openingDepreciatedCents: z.number().int(),
  openingYear: z.number().int().nullable(),
  schedule: z.array(z.object({ year: z.number().int(), chargeCents: z.number().int(), accumulatedCents: z.number().int(), bookValueCents: z.number().int(), status: z.enum(['open', 'draft', 'posted']) })),
  /** Booked and final, with what earlier books depreciated. */
  depreciatedCents: z.number().int(),
  bookValueCents: z.number().int(),
  /** Sold or scrapped; the entry may still be a draft. */
  disposal: bookingSchema.nullable(),
  bookings: z.array(bookingSchema),
});
export type FixedAsset = z.infer<typeof fixedAssetSchema>;

export const fixedAssetsSchema = z.object({
  year: z.number().int(),
  items: z.array(fixedAssetSchema),
  /** The depreciation of the year that has no final booking yet. */
  dueCents: z.number().int(),
  /** Of which a draft is waiting. */
  draftCents: z.number().int(),
  /** Assets of which an earlier year of the bookkeeping has no final depreciation. */
  earlierYearsOpen: z.array(z.object({ year: z.number().int(), amountCents: z.number().int() })),
  /** Per ledger account at the end of the year: the register against the ledger. */
  comparison: z.array(z.object({ account: z.string(), registerCents: z.number().int(), ledgerCents: z.number().int(), differenceCents: z.number().int() })),
  yearClosed: z.boolean(),
});
export type FixedAssets = z.infer<typeof fixedAssetsSchema>;

type Row = typeof fixedAssets.$inferSelect;
type Booking = z.infer<typeof bookingSchema>;
interface Loaded {
  row: Row;
  plan: AssetPlan;
  bookings: Booking[];
  purchaseReversed: boolean;
}

const planOf = (r: Row): AssetPlan => ({
  costCents: r.costCents,
  residualCents: r.residualCents,
  inUseOn: r.inUseOn,
  lifeMonths: r.lifeMonths,
  rateBps: r.rateBps,
  firstYear: r.firstYear,
  openingDepreciatedCents: r.openingDepreciatedCents,
  openingYear: r.openingYear,
});

async function loadAssets(tx: Tx, ctx: Ctx, id?: string): Promise<Loaded[]> {
  const rows = await tx.select().from(fixedAssets).where(and(eq(fixedAssets.administrationId, ctx.administrationId), id ? eq(fixedAssets.id, id) : undefined)).orderBy(asc(fixedAssets.inUseOn), asc(fixedAssets.id));
  if (rows.length === 0) return [];
  const bookings = await tx.execute<{ asset: string; entry: string; kind: Booking['kind']; year: number; date: string; amount: string; status: Booking['status'] }>(sql`
    select b.fixed_asset_id as asset, b.manual_entry_id as entry, b.kind, b.year, m.date::text as date, b.amount_cents::text as amount,
           case when m.status = 'draft' then 'draft'
                when exists (select 1 from journal_entries o join journal_entries r on r.administration_id = o.administration_id and r.reverses_entry_id = o.id
                              where o.administration_id = b.administration_id and o.manual_entry_id = b.manual_entry_id) then 'reversed'
                else 'posted' end as status
      from fixed_asset_bookings b join manual_entries m on m.administration_id = b.administration_id and m.id = b.manual_entry_id
     where b.administration_id = ${ctx.administrationId}
     order by m.date, b.id`);
  const reversed = await tx.execute<{ id: string }>(sql`select id from purchase_documents where administration_id = ${ctx.administrationId} and status = 'reversed'`);
  const gone = new Set(reversed.rows.map((r) => r.id));
  return rows.map((row) => ({
    row,
    plan: planOf(row),
    purchaseReversed: row.purchaseDocumentId !== null && gone.has(row.purchaseDocumentId),
    bookings: bookings.rows.filter((b) => b.asset === row.id).map((b) => ({ manualEntryId: b.entry, kind: b.kind, year: b.year, date: b.date, amountCents: Number(b.amount), status: b.status })),
  }));
}

const active = (a: Loaded, kind: 'depreciation' | 'disposal') => a.bookings.filter((b) => b.status !== 'reversed' && (kind === 'depreciation') === (b.kind === 'depreciation'));
const disposalOf = (a: Loaded): Booking | null => active(a, 'disposal')[0] ?? null;
const depreciationIn = (a: Loaded, y: number): Booking | null => active(a, 'depreciation').find((b) => b.year === y) ?? null;

/** The years of the schedule that are still expected: from the year of a sale or scrapping on there is none (BE30). */
function expectedCharge(a: Loaded, y: number): number {
  const disposal = disposalOf(a);
  return disposal && y >= Number(disposal.date.slice(0, 4)) ? 0 : chargeOf(a.plan, y);
}

/** Final and not reversed, with what earlier books depreciated. */
const depreciated = (a: Loaded, until?: number) =>
  (until === undefined || (a.row.openingYear !== null && until >= a.row.openingYear) ? a.row.openingDepreciatedCents : 0) +
  active(a, 'depreciation').filter((b) => b.status === 'posted' && (until === undefined || b.year <= until)).reduce((n, b) => n + b.amountCents, 0);

function view(a: Loaded, label: Map<string, string>): FixedAsset {
  const { row } = a;
  const disposal = disposalOf(a);
  const depreciatedCents = depreciated(a);
  return {
    id: row.id,
    name: row.name,
    purchaseDocumentId: row.purchaseDocumentId,
    purchaseReversed: a.purchaseReversed,
    assetAccount: label.get(row.assetAccountId) ?? '',
    depreciationAccount: label.get(row.depreciationAccountId) ?? '',
    expenseAccount: label.get(row.expenseAccountId) ?? '',
    ...a.plan,
    schedule: depreciationSchedule(a.plan).map((s) => {
      const b = depreciationIn(a, s.year);
      return { ...s, status: b ? (b.status as 'draft' | 'posted') : 'open' };
    }),
    depreciatedCents,
    bookValueCents: disposal?.status === 'posted' ? 0 : row.costCents - depreciatedCents,
    disposal,
    bookings: a.bookings,
  };
}

/** Only a natural person may choose a whole first year (BE30). */
async function isSoleProprietor(tx: Tx, ctx: Ctx): Promise<boolean> {
  const [a] = await tx.select({ form: administrations.legalForm }).from(administrations).where(eq(administrations.id, ctx.administrationId));
  return a?.form === 'sole_proprietorship';
}

async function accountLabels(tx: Tx, ctx: Ctx) {
  const rows = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId));
  return { rows, label: new Map(rows.map((a) => [a.id, `${a.code} ${a.name}`])) };
}

/** Expected depreciation without a final booking, per year up to and including `until`. */
async function openDepreciation(tx: Tx, ctx: Ctx, assets: Loaded[], until: number): Promise<Map<number, number>> {
  const start = await bookkeepingStart(tx, ctx);
  const from = start ? Number(start.slice(0, 4)) : until;
  const open = new Map<number, number>();
  for (const a of assets) {
    for (const s of depreciationSchedule(a.plan)) {
      if (s.year < from || s.year > until) continue;
      const expected = expectedCharge(a, s.year);
      if (expected === 0 || depreciationIn(a, s.year)?.status === 'posted') continue;
      open.set(s.year, (open.get(s.year) ?? 0) + expected);
    }
  }
  return open;
}

/** Per ledger account at the end of the year: what the register says against what is booked. */
async function compare(tx: Tx, ctx: Ctx, assets: Loaded[], rows: (typeof ledgerAccounts.$inferSelect)[], label: Map<string, string>, y: number): Promise<FixedAssets['comparison']> {
  const end = `${y}-12-31`;

  const register = new Map<string, number>();
  const add = (id: string, n: number) => register.set(id, (register.get(id) ?? 0) + n);
  for (const a of assets) {
    const d = disposalOf(a);
    if (a.row.inUseOn > end || (d?.status === 'posted' && d.date <= end)) continue;
    add(a.row.assetAccountId, a.row.costCents);
    add(a.row.depreciationAccountId, -depreciated(a, y));
  }
  const balances = await tx.execute<{ id: string; balance: string }>(sql`
    select l.ledger_account_id as id, sum(l.amount_cents)::text as balance
      from journal_entries e join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
     where e.administration_id = ${ctx.administrationId} and e.date <= ${end}::date
     group by 1`);
  const ledger = new Map(balances.rows.map((b) => [b.id, Number(b.balance)]));
  return rows
    .filter((r) => register.has(r.id) || (/^2[0-7]/.test(r.code) && (ledger.get(r.id) ?? 0) !== 0))
    .sort((x, y) => (x.code < y.code ? -1 : 1))
    .map((r) => {
      const registerCents = register.get(r.id) || 0;
      const ledgerCents = ledger.get(r.id) ?? 0;
      return { account: label.get(r.id)!, registerCents, ledgerCents, differenceCents: ledgerCents - registerCents };
    });
}

/** For the yearly check: depreciation that is not booked, and where the register and the ledger differ. */
export async function registerAgainstLedger(tx: Tx, ctx: Ctx, y: number): Promise<{ missingCents: number; differences: { account: string; differenceCents: number }[] }> {
  const assets = await loadAssets(tx, ctx);
  const { rows, label } = await accountLabels(tx, ctx);
  const open = await openDepreciation(tx, ctx, assets, y);
  const comparison = await compare(tx, ctx, assets, rows, label, y);
  return { missingCents: [...open.values()].reduce((a, b) => a + b, 0), differences: comparison.filter((c) => c.differenceCents !== 0).map((c) => ({ account: c.account, differenceCents: c.differenceCents })) };
}

export const listFixedAssetsInput = z.object({ year }).strict();

/** The register with its schedules, what is still to book for the year, and the register against the ledger. */
export async function listFixedAssets(ctx: Ctx, input: z.input<typeof listFixedAssetsInput>): Promise<FixedAssets> {
  const q = parseInput(listFixedAssetsInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const assets = await loadAssets(tx, ctx);
    const { rows, label } = await accountLabels(tx, ctx);
    const open = await openDepreciation(tx, ctx, assets, q.year);
    const comparison = await compare(tx, ctx, assets, rows, label, q.year);
    return {
      year: q.year,
      items: assets.map((a) => view(a, label)),
      dueCents: open.get(q.year) ?? 0,
      draftCents: assets.reduce((n, a) => n + (depreciationIn(a, q.year)?.status === 'draft' ? depreciationIn(a, q.year)!.amountCents : 0), 0),
      earlierYearsOpen: [...open].filter(([y]) => y < q.year).sort(([x], [y]) => x - y).map(([y, amountCents]) => ({ year: y, amountCents })),
      comparison,
      yearClosed: await isLocked(tx, ctx, `${q.year}-12-31`, ['full']),
    };
  });
}

export interface AssetSource {
  purchaseDocumentId: string;
  ledgerAccountId: string;
  label: string;
  date: string;
  description: string;
  /** Booked on the asset account, with the VAT that is not deductible, minus what is already in the register. */
  openCents: number;
}

/** Purchases booked on an asset account that are not completely in the register yet. */
async function assetSources(tx: Tx, ctx: Ctx): Promise<AssetSource[]> {
  const r = await tx.execute<{ doc: string; account: string; code: string; name: string; supplier: string | null; no: string | null; description: string | null; date: string; open: string }>(sql`
    select d.id as doc, a.id as account, a.code, a.name, c.company_name as supplier, d.invoice_number as no, d.description, min(e.date)::text as date,
           (sum(l.amount_cents) - coalesce((select sum(f.cost_cents) from fixed_assets f where f.administration_id = d.administration_id and f.purchase_document_id = d.id and f.asset_account_id = a.id), 0))::text as open
      from purchase_documents d
      join journal_entries e on e.administration_id = d.administration_id and e.purchase_document_id = d.id
      join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      left join contacts c on c.administration_id = d.administration_id and c.id = d.contact_id
     where d.administration_id = ${ctx.administrationId} and d.status = 'booked' and a.code like '2%'
     group by d.administration_id, d.id, a.id, a.code, a.name, c.company_name, d.invoice_number, d.description
     order by min(e.date) desc`);
  return r.rows
    .filter((s) => isAssetAccountCode(s.code) && Number(s.open) > 0)
    .map((s) => ({ purchaseDocumentId: s.doc, ledgerAccountId: s.account, label: `${s.supplier ?? 'Onbekend'} ${s.no ?? ''} (${s.code} ${s.name})`.replace('  ', ' '), date: s.date, description: s.description ?? '', openCents: Number(s.open) }));
}

/** What the form for a new asset starts with. */
export async function getAssetForm(ctx: Ctx): Promise<{ sources: AssetSource[]; accounts: { id: string; code: string; name: string; depreciationAccountId: string | null }[]; canUseFullFirstYear: boolean }> {
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const { rows } = await accountLabels(tx, ctx);
    return {
      sources: await assetSources(tx, ctx),
      accounts: rows
        .filter((a) => a.type === 'asset' && !a.archivedAt && isAssetAccountCode(a.code))
        .sort((x, y) => (x.code < y.code ? -1 : 1))
        .map((a) => ({ id: a.id, code: a.code, name: a.name, depreciationAccountId: rows.find((d) => d.code === depreciationCodeFor(a.code))?.id ?? null })),
      canUseFullFirstYear: await isSoleProprietor(tx, ctx),
    };
  });
}

export const createFixedAssetInput = z
  .object({
    name: z.string().trim().min(2).max(200),
    /** The booked purchase with the cost; without it the asset comes from earlier books. */
    purchaseDocumentId: z.uuid().nullable().default(null),
    assetAccountId: z.uuid(),
    /** Left out: the account of the standard chart that goes with the asset account, such as 240109 with 240100. */
    depreciationAccountId: z.uuid().optional(),
    /** Left out: 630200. */
    expenseAccountId: z.uuid().optional(),
    /** Left out: everything of the purchase that is not in the register yet, with the VAT that is not deductible. */
    costCents: cents.optional(),
    residualCents: cents.default(0),
    inUseOn: z.iso.date(),
    lifeMonths: z.number().int().nullable().default(null),
    rateBps: z.number().int().nullable().default(null),
    firstYear: z.enum(FIRST_YEAR_RULES).default('pro_rata'),
    openingDepreciatedCents: cents.default(0),
    openingYear: year.nullable().default(null),
    idempotencyKey,
  })
  .strict();

/** One change of the register at a time, so that two calls cannot register or depreciate the same amount twice. */
async function lockRegister(tx: Tx, ctx: Ctx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('fixed_assets:' || ${ctx.administrationId}, 0))`);
}

async function one(tx: Tx, ctx: Ctx, id: string): Promise<Loaded> {
  const [a] = await loadAssets(tx, ctx, id);
  if (!a) throw notFound('Het activum');
  return a;
}

export async function createFixedAsset(ctx: Ctx, input: z.input<typeof createFixedAssetInput>): Promise<FixedAsset> {
  const { idempotencyKey: key, ...data } = parseInput(createFixedAssetInput, input);
  return mutate(ctx, { action: 'fixed_asset.create', entityType: 'fixed_asset', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lockRegister(tx, ctx);
    const { rows, label } = await accountLabels(tx, ctx);
    const usable = (id: string | undefined, type: 'asset' | 'expense') => rows.find((a) => a.id === id && a.type === type && !a.archivedAt);
    const asset = usable(data.assetAccountId, 'asset');
    if (!asset || !isAssetAccountCode(asset.code)) throw new ServiceError('validation', 'Kies een rekening voor vaste activa (20 tot 27), niet de rekening met de afschrijvingen.');
    const depreciation = data.depreciationAccountId ? usable(data.depreciationAccountId, 'asset') : rows.find((a) => a.code === depreciationCodeFor(asset.code) && !a.archivedAt);
    if (!depreciation || depreciation.id === asset.id || !depreciation.code.startsWith('2')) throw new ServiceError('validation', `Kies een rekening voor de afschrijvingen, zoals ${depreciationCodeFor(asset.code)}. Bestaat die niet, maak ze dan eerst aan bij Grootboek.`);
    const expense = data.expenseAccountId ? usable(data.expenseAccountId, 'expense') : rows.find((a) => a.code === '630200' && !a.archivedAt);
    if (!expense) throw new ServiceError('validation', 'Kies een kostenrekening voor de afschrijving, zoals 630200.');
    if (data.firstYear === 'full' && !(await isSoleProprietor(tx, ctx))) {
      throw new ServiceError('validation', 'Een vennootschap schrijft het eerste jaar af per dag vanaf de ingebruikname (BE30). Een volledig eerste jaar kan alleen bij een eenmanszaak.');
    }
    const start = await bookkeepingStart(tx, ctx);
    if (start && data.openingYear === null && Number(data.inUseOn.slice(0, 4)) < Number(start.slice(0, 4))) {
      throw new ServiceError('validation', `De boekhouding begint in ${start.slice(0, 4)}, na de ingebruikname. Vul in hoeveel er in de vorige boekhouding al is afgeschreven, en tot en met welk jaar.`);
    }
    let costCents = data.costCents;
    if (data.purchaseDocumentId) {
      const source = (await assetSources(tx, ctx)).find((s) => s.purchaseDocumentId === data.purchaseDocumentId && s.ledgerAccountId === asset.id);
      if (!source) throw new ServiceError('validation', `Dit inkoopstuk is niet geboekt op ${asset.code} ${asset.name}, of het staat al volledig in het register.`);
      costCents ??= source.openCents;
      if (costCents > source.openCents) throw new ServiceError('validation', 'De aanschafwaarde is hoger dan wat er van dit inkoopstuk nog niet in het register staat.');
    }
    if (costCents === undefined) throw new ServiceError('validation', 'Vul de aanschafwaarde in.');
    const values = {
      name: data.name,
      purchaseDocumentId: data.purchaseDocumentId,
      assetAccountId: asset.id,
      depreciationAccountId: depreciation.id,
      expenseAccountId: expense.id,
      costCents,
      residualCents: data.residualCents,
      inUseOn: data.inUseOn,
      lifeMonths: data.lifeMonths,
      rateBps: data.rateBps,
      firstYear: data.firstYear,
      openingDepreciatedCents: data.openingDepreciatedCents,
      openingYear: data.openingYear,
    };
    checked(() => assertAssetPlan(values));
    const [row] = await tx.insert(fixedAssets).values({ ...values, administrationId: ctx.administrationId, createdByUserId: ctx.userId, createdVia: ctx.source }).returning({ id: fixedAssets.id });
    if (!row) throw new Error('fixed asset insert returned nothing');
    return { result: view(await one(tx, ctx, row.id), label), entityId: row.id, summary: { costCents, inUseOn: data.inUseOn } };
  });
}

/** Takes an asset out of the register while nothing is booked for it: to register it again with other details. App only. */
export async function deleteFixedAsset(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'fixed_asset.delete', entityType: 'fixed_asset', input: { id } }, async (tx) => {
    await lockRegister(tx, ctx);
    const a = await one(tx, ctx, id);
    if (a.bookings.length > 0) throw new ServiceError('conflict', 'Er is al geboekt voor dit activum. Verwijder eerst het memoriaalconcept; na een definitieve boeking blijft het in het register.');
    await tx.delete(fixedAssets).where(and(eq(fixedAssets.administrationId, ctx.administrationId), eq(fixedAssets.id, id)));
    return { result: { id }, entityId: id };
  });
}

const toManualLines = (lines: readonly JournalLineDraft[]) => lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: null, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null }));

async function requireOpen(tx: Tx, ctx: Ctx, date: string): Promise<void> {
  if (await isLocked(tx, ctx, date, ['full'])) throw new ServiceError('validation', `Boekjaar ${date.slice(0, 4)} is afgesloten.`);
}

export const createDepreciationDraftInput = z.object({ year, idempotencyKey }).strict();

/** One memoriaal draft on 31 December with the depreciation of every asset that has none for the year yet. */
export async function createDepreciationDraft(ctx: Ctx, input: z.input<typeof createDepreciationDraftInput>): Promise<ManualEntry> {
  const { idempotencyKey: key, ...data } = parseInput(createDepreciationDraftInput, input);
  return mutate(ctx, { action: 'fixed_asset.create_depreciation_draft', entityType: 'manual_entry', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lockRegister(tx, ctx);
    const date = `${data.year}-12-31`;
    await requireOpen(tx, ctx, date);
    const due = (await loadAssets(tx, ctx)).map((a) => ({ a, amountCents: depreciationIn(a, data.year) ? 0 : expectedCharge(a, data.year) })).filter((d) => d.amountCents > 0);
    if (due.length === 0) throw new ServiceError('validation', `Er is voor ${data.year} geen afschrijving meer te boeken. Staat er al een concept, maak dat dan definitief bij Memoriaal.`);
    const lines = buildDepreciationEntry(due.map((d) => ({ amountCents: d.amountCents, expenseAccountId: d.a.row.expenseAccountId, depreciationAccountId: d.a.row.depreciationAccountId })));
    const entry = await insertManualEntryDraft(tx, ctx, { date, description: `Afschrijvingen ${data.year}`, lines: toManualLines(lines) });
    await tx.insert(fixedAssetBookings).values(due.map((d) => ({ administrationId: ctx.administrationId, fixedAssetId: d.a.row.id, manualEntryId: entry.id, kind: 'depreciation' as const, year: data.year, amountCents: d.amountCents })));
    return { result: await manualEntryView(tx, ctx, entry), entityId: entry.id, summary: { year: data.year, assets: due.length, amountCents: due.reduce((n, d) => n + d.amountCents, 0) } };
  });
}

export const createAssetDisposalDraftInput = z
  .object({
    id: z.uuid(),
    kind: z.enum(['sale', 'scrapping']),
    date: z.iso.date(),
    /** What the sale brought in, without VAT; the invoice books it on `proceedsAccountId`. */
    proceedsCents: cents.default(0),
    /** Left out: 743000. */
    proceedsAccountId: z.uuid().optional(),
    idempotencyKey,
  })
  .strict();

/** A memoriaal draft that takes a sold or scrapped asset off the books, with the gain or the loss. */
export async function createAssetDisposalDraft(ctx: Ctx, input: z.input<typeof createAssetDisposalDraftInput>): Promise<ManualEntry> {
  const { idempotencyKey: key, ...data } = parseInput(createAssetDisposalDraftInput, input);
  return mutate(ctx, { action: 'fixed_asset.create_disposal_draft', entityType: 'manual_entry', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    await lockRegister(tx, ctx);
    const a = await one(tx, ctx, data.id);
    await requireOpen(tx, ctx, data.date);
    if (data.date < a.row.inUseOn) throw new ServiceError('validation', 'De datum ligt voor de ingebruikname.');
    if (disposalOf(a)) throw new ServiceError('conflict', 'Voor dit activum staat al een verkoop of buitengebruikstelling klaar.');
    if (data.kind === 'scrapping' && data.proceedsCents > 0) throw new ServiceError('validation', 'Een buitengebruikstelling brengt niets op. Kies verkoop.');
    const y = Number(data.date.slice(0, 4));
    const later = active(a, 'depreciation').find((b) => b.status === 'draft' || b.year > y);
    if (later) throw new ServiceError('validation', `Er is een afschrijving van ${later.year} ${later.status === 'draft' ? 'als concept. Maak die eerst definitief of verwijder ze' : 'geboekt. Boek die eerst tegen'}.`);
    const missing = [...(await openDepreciation(tx, ctx, [a], y - 1)).keys()].sort((p, q) => p - q);
    if (missing.length > 0) throw new ServiceError('validation', `Boek eerst de afschrijving van ${missing.join(', ')}. Pas dan klopt de boekwaarde.`);

    const rows = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), inArray(ledgerAccounts.type, ['revenue', 'expense'])));
    const byCode = (code: string) => {
      const r = rows.find((x) => x.code === code);
      if (!r) throw new ServiceError('validation', `Rekening ${code} ontbreekt in het rekeningschema.`);
      return r.id;
    };
    const proceeds = data.proceedsAccountId ? rows.find((r) => r.id === data.proceedsAccountId)?.id : byCode('743000');
    if (!proceeds) throw new ServiceError('validation', 'Kies de opbrengstenrekening waarop de verkoopfactuur is geboekt.');
    const { gainCents, lines } = checked(() =>
      buildDisposalEntry({
        costCents: a.row.costCents,
        accumulatedCents: depreciated(a),
        proceedsCents: data.proceedsCents,
        accounts: { asset: a.row.assetAccountId, depreciation: a.row.depreciationAccountId, proceeds, gain: byCode('741000'), loss: byCode('641000') },
      }),
    );
    const entry = await insertManualEntryDraft(tx, ctx, { date: data.date, description: `${data.kind === 'sale' ? 'Verkoop' : 'Buitengebruikstelling'} ${a.row.name}`, lines: toManualLines(lines) });
    await tx.insert(fixedAssetBookings).values({ administrationId: ctx.administrationId, fixedAssetId: a.row.id, manualEntryId: entry.id, kind: data.kind, year: y, amountCents: data.proceedsCents });
    return { result: await manualEntryView(tx, ctx, entry), entityId: entry.id, summary: { fixedAssetId: a.row.id, kind: data.kind, gainCents } };
  });
}
