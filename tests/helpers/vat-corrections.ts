import pg from 'pg';
import { RUBRICS } from '../../src/core/vat';
import { accountId, appClient, asOwner, ownerUrl, vatCodeId } from './db';

/**
 * Corrections on a closed VAT quarter and the closings that declare them, as rows (0042_vat_corrections.sql). The
 * amounts of a closing follow from its corrections, unless a test gives others.
 */

export interface Books {
  userId: string;
  administrationId: string;
}

export const QUARTERS = {
  q1: ['2024-01-01', '2024-03-31'],
  q2: ['2024-04-01', '2024-06-30'],
  q3: ['2024-07-01', '2024-09-30'],
  q4: ['2024-10-01', '2024-12-31'],
} as const;
export type Quarter = keyof typeof QUARTERS;

/** [account code, amount, VAT code, rubric, component] */
export type RawLine = [account: string, amountCents: number, vatCode?: string, rubric?: string, component?: 'base' | 'vat'];

/** A sale with 21% VAT. */
export const sale = (vatCents: number, baseCents = 10000): RawLine[] => [
  ['1190', baseCents + vatCents],
  ['8000', -baseCents, 'V21', '1a', 'base'],
  ['1500', -vatCents, 'V21', '1a', 'vat'],
];
/** A service to a customer in another EU country: only rubric 3b. */
export const euSale = (baseCents: number): RawLine[] => [['1190', baseCents], ['8000', -baseCents, 'VEUD', '3b', 'base']];
export const purchase = (vatCents: number, baseCents = 10000): RawLine[] => [
  ['4200', baseCents],
  ['1400', vatCents, 'I21', '5b', 'vat'],
  ['1190', -baseCents - vatCents],
];
/** A base without VAT, in rubric 1e. */
export const zeroRated = (baseCents: number): RawLine[] => [['1190', baseCents], ['8000', -baseCents, 'V0', '1e', 'base']];

let entryNo = 5_000_000;
const ids = new Map<string, Promise<string>>();
const cached = (key: string, load: () => Promise<string>) => ids.get(key) ?? ids.set(key, load()).get(key)!;

export async function addEntry(
  c: pg.Client,
  t: Books,
  e: { date: string; vatDate?: string; lines: RawLine[]; source?: string; vatReturnId?: string; reverses?: string },
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, vat_return_id, reverses_entry_id, created_via)
     values ($1, $2, $3, $4, 'test', $5, $6, $7, 'system') returning id`,
    [t.administrationId, entryNo++, e.date, e.vatDate ?? e.date, e.source ?? 'manual', e.vatReturnId ?? null, e.reverses ?? null],
  );
  const id = r.rows[0]!.id;
  for (const [i, [account, amount, code, rubric, component]] of e.lines.entries()) {
    const adm = t.administrationId;
    await c.query(
      `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_code_id, vat_rubric, vat_component)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [adm, id, i + 1, await cached(`${adm} ${account}`, () => accountId(adm, account)), amount, code ? await cached(`${adm} vat ${code}`, () => vatCodeId(adm, code)) : null, rubric ?? null, component ?? null],
    );
  }
  return id;
}

export interface CorrectionSpec {
  lines: RawLine[];
  /** The quarter it corrects. */
  on: Quarter;
  date?: string;
  vatDate: string;
  rubric3b?: string | null;
  reverses?: string;
}

/** A journal entry with its correction row. */
export async function addCorrection(c: pg.Client, t: Books, s: CorrectionSpec): Promise<string> {
  const entryId = await addEntry(c, t, { date: s.date ?? s.vatDate, vatDate: s.vatDate, lines: s.lines, reverses: s.reverses });
  const rubric3b = s.rubric3b === undefined ? (s.lines.some((l) => l[3] === '3b') ? QUARTERS[s.on][0] : null) : s.rubric3b;
  await insertCorrection(c, t, entryId, QUARTERS[s.on][0], rubric3b);
  return entryId;
}

export async function insertCorrection(c: pg.Client, t: Books, entryId: string, periodStart: string, rubric3b: string | null = null): Promise<void> {
  await c.query('insert into vat_corrections (administration_id, entry_id, period_start, rubric_3b_period_start) values ($1, $2, $3, $4)', [t.administrationId, entryId, periodStart, rubric3b]);
}

export async function declare(c: pg.Client, t: Books, entryIds: string[], vatReturnId: string | null): Promise<number> {
  const r = await c.query('update vat_corrections set declared_in_vat_return_id = $3 where administration_id = $1 and entry_id = any($2)', [t.administrationId, entryIds, vatReturnId]);
  return r.rowCount ?? 0;
}

/** The closing entry that empties the VAT accounts of `entryIds`: what is on them, the payable amount, and the rest as rounding. */
async function closingLines(c: pg.Client, t: Books, entryIds: string[], payableCents: number): Promise<RawLine[]> {
  const r = await c.query<{ code: string; cents: string }>(
    `select a.code, sum(l.amount_cents)::text as cents from journal_lines l
       join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      where l.administration_id = $1 and l.entry_id = any($2) and a.system_role in ('vat_payable', 'vat_receivable') group by a.code`,
    [t.administrationId, entryIds],
  );
  const lines: RawLine[] = r.rows.map((x) => [x.code, -Number(x.cents)]);
  lines.push(['1550', -payableCents]);
  lines.push(['4930', -lines.reduce((s, l) => s + l[1], 0)]);
  return lines.filter((l) => l[1] !== 0);
}

export interface ReturnSpec {
  over: Quarter;
  corrections: string[];
  /** Ordinary entries of the quarter that the closing entry empties too. */
  own?: string[];
  payableCents: number;
  lines?: RawLine[];
}

/** Closes a quarter that takes these corrections along: the return, its entry and its lock. */
export async function closeQuarter(c: pg.Client, t: Books, s: ReturnSpec): Promise<string> {
  const [start, end] = QUARTERS[s.over];
  const r = await c.query<{ id: string }>(
    `insert into vat_returns (administration_id, period_start, period_end, rubrics, payable_cents, created_via) values ($1, $2, $3, '{}', $4, 'system') returning id`,
    [t.administrationId, start, end, s.payableCents],
  );
  const id = r.rows[0]!.id;
  await declare(c, t, s.corrections, id);
  const lines = s.lines ?? (await closingLines(c, t, [...s.corrections, ...(s.own ?? [])], s.payableCents));
  if (lines.length > 0) await addEntry(c, t, { date: end, lines, source: 'vat_return', vatReturnId: id });
  await c.query(`insert into period_locks (administration_id, kind, start_date, end_date, vat_return_id) values ($1, 'vat', $2, $3, $4)`, [t.administrationId, start, end, id]);
  return id;
}

export interface SupplementSpec extends Omit<ReturnSpec, 'own'> {
  /** The day of closing. */
  date: string;
  priorCents: number;
  /** The rounded total in the stored rubrics. */
  totalCents?: number;
  vatDate?: string;
}

/** Complete rubrics as the app stores them, all 0 except the rounded total. */
function storedRubrics(totalCents: number): string {
  const [amounts, none] = [{ baseCents: 0, vatCents: 0 }, { exactCents: 0, roundedCents: 0 }];
  const rubrics = Object.fromEntries(RUBRICS.map((r) => [r, { exact: amounts, rounded: amounts }]));
  return JSON.stringify({ rubrics, due5a: none, input5b: none, total: { ...none, roundedCents: totalCents }, roundingCents: 0 });
}

/** Closes a supplement over a quarter with these corrections: the row and its entry. */
export async function closeSupplement(c: pg.Client, t: Books, s: SupplementSpec): Promise<string> {
  const [start, end] = QUARTERS[s.over];
  const r = await c.query<{ id: string }>(
    `insert into vat_returns (administration_id, kind, period_start, period_end, rubrics, payable_cents, prior_payable_cents, created_via)
     values ($1, 'supplement', $2, $3, $4::jsonb, $5, $6, 'system') returning id`,
    [t.administrationId, start, end, storedRubrics(s.totalCents ?? s.priorCents + s.payableCents), s.payableCents, s.priorCents],
  );
  const id = r.rows[0]!.id;
  await declare(c, t, s.corrections, id);
  const lines = s.lines ?? (await closingLines(c, t, s.corrections, s.payableCents));
  if (lines.length > 0) await addEntry(c, t, { date: s.date, vatDate: s.vatDate ?? end, lines, source: 'vat_return', vatReturnId: id });
  return id;
}

/** What reopening does as the owner role; each step can be left out. */
export async function reopenReturn(c: pg.Client, t: Books, id: string, skip: { release?: true; reversal?: true; corrections?: true; reversalDate?: string } = {}): Promise<void> {
  await c.query(`update vat_returns set reopened_at = now(), reopened_by_user_id = 'x', reopen_reason = 'test' where id = $1`, [id]);
  if (!skip.release) await c.query(`update period_locks set released_at = now(), released_by_user_id = 'x' where vat_return_id = $1`, [id]);
  if (!skip.corrections) await c.query('update vat_corrections set declared_in_vat_return_id = null where declared_in_vat_return_id = $1', [id]);
  if (skip.reversal) return;
  const reversal = await c.query<{ id: string }>(
    `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, vat_return_id, reverses_entry_id, created_via)
     select administration_id, $2, coalesce($3::date, date), vat_date, 'test', source_type, vat_return_id, id, 'system' from journal_entries where vat_return_id = $1 and reverses_entry_id is null returning id`,
    [id, entryNo++, skip.reversalDate ?? null],
  );
  if (!reversal.rows[0]) return;
  await c.query(
    `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents)
     select l.administration_id, $2, l.line_no, l.ledger_account_id, -l.amount_cents from journal_lines l
       join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      where e.vat_return_id = $1 and e.administration_id = $3 and e.reverses_entry_id is null`,
    [id, reversal.rows[0].id, t.administrationId],
  );
}

/** Runs the checks of a commit on what was done so far, so that what follows counts as a later step. */
export async function settle(c: pg.Client): Promise<void> {
  await c.query('set constraints all immediate');
  await c.query('set constraints all deferred');
}

type Role = 'app' | 'owner';

async function transaction<T>(t: Books, role: Role, keep: boolean, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = role === 'app' ? await appClient() : new pg.Client({ connectionString: ownerUrl() });
  if (role === 'owner') await c.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [t.userId, t.administrationId]);
    const result = await fn(c);
    // Everything that is checked at commit.
    await c.query('set constraints all immediate');
    await c.query(keep ? 'commit' : 'rollback');
    return result;
  } finally {
    await c.end();
  }
}

/** In one transaction, committed. */
export const keep = <T>(t: Books, fn: (c: pg.Client) => Promise<T>, role: Role = 'app') => transaction(t, role, true, fn);

/** In one transaction with all checks of a commit, then rolled back: the message it is refused with, or 'allowed'. */
export const attempt = (t: Books, fn: (c: pg.Client) => Promise<unknown>, role: Role = 'app'): Promise<string> =>
  transaction(t, role, false, fn).then(() => 'allowed', (e: Error) => e.message);

/** Where the corrections of an administration are declared, by entry. */
export async function declaredIn(t: Books): Promise<Record<string, string | null>> {
  const r = await asOwner<{ entry: string; ret: string | null }>('select entry_id as entry, declared_in_vat_return_id as ret from vat_corrections where administration_id = $1', [t.administrationId]);
  return Object.fromEntries(r.rows.map((x) => [x.entry, x.ret]));
}
