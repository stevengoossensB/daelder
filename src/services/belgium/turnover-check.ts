import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { GRIDS } from '@/core/belgium/grids';
import { vatPeriodName } from '@/core/belgium/periods';
import { CREDIT_NOTE_GRIDS, TURNOVER_GRIDS, TURNOVER_REASONS, TURNOVER_REASON_TITLES, type TurnoverCheck, type TurnoverLine, turnoverCheck } from '@/core/belgium/turnover-check';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { today } from '@/core/today';
import { type VatComponent, type VatTag } from '@/core/vat';
import { type Tx } from '@/db/types';
import { isLocked } from '../closing';
import { type Ctx } from '../context';
import { requireCountry } from '../country';
import { parseInput, read } from '../run';
import { loadVatPeriods } from './periods';

/** The turnover in the books beside the VAT returns of a year (docs/beslissingen-belgie.md BE91). Reads only. */

const MAX_ITEMS = 100;

export const turnoverCheckSchema = z.object({
  year: z.number().int(),
  /** Years from Expert/M have no VAT codes (BE58), so there is nothing to compare. */
  comparable: z.boolean().describe('false: het jaar is overgenomen uit een ander programma en heeft geen btw-codes; de bedragen zijn dan 0.'),
  notices: z.array(z.string()),
  booksCents: z.number().int().describe('Omzet in de boeken: rekeningen 70, op boekingsdatum.'),
  returnsCents: z.number().int().describe('Omzet in de aangiften, op btw-datum: roosters 00 tot en met 47 min de creditnota’s in 48 en 49.'),
  differenceCents: z.number().int().describe('Boeken min aangiften: precies explainedCents plus openCents.'),
  explainedCents: z.number().int(),
  openCents: z.number().int().describe('Het deel dat iemand moet nakijken.'),
  grids: z.partialRecord(z.enum(GRIDS), z.number().int()),
  periods: z.array(z.object({ label: z.string(), start: z.string(), end: z.string(), closed: z.boolean(), booksCents: z.number().int(), returnsCents: z.number().int() })),
  groups: z.array(
    z.object({
      reason: z.enum(TURNOVER_REASONS),
      title: z.string(),
      account: z.string(),
      explained: z.boolean(),
      differenceCents: z.number().int(),
      itemCount: z.number().int(),
      items: z
        .array(
          z.object({
            entryId: z.uuid(),
            entryNo: z.number().int(),
            date: z.string(),
            vatDate: z.string(),
            sourceType: z.string(),
            sourceId: z.uuid().nullable(),
            description: z.string(),
            differenceCents: z.number().int(),
          }),
        )
        .describe(`De eerste ${MAX_ITEMS} boekingen.`),
    }),
  ),
});
export type TurnoverCheckView = z.infer<typeof turnoverCheckSchema>;

const SALES_TAGS = sql.join([...TURNOVER_GRIDS, ...CREDIT_NOTE_GRIDS].map((g) => sql`${g}`), sql`, `);

/** The comparison of a year, or null when its bookings were taken over from another program. */
export async function loadTurnoverCheck(tx: Tx, ctx: Ctx, year: number): Promise<TurnoverCheck | null> {
  const [first, last] = [`${year}-01-01`, `${year}-12-31`];
  const imported = await tx.execute(sql`select 1 from journal_entries where administration_id = ${ctx.administrationId} and source_type = 'ledger_import' and date between ${first}::date and ${last}::date limit 1`);
  if (imported.rows.length > 0) return null;
  const r = await tx.execute<Record<string, string | null> & { code_without_grid: boolean }>(sql`
    select e.id, e.entry_no::text as entry_no, e.date::text as date, e.vat_date::text as vat_date, e.source_type, e.description,
           coalesce(e.sales_invoice_id, e.purchase_document_id, e.bank_transaction_id, e.manual_entry_id) as source_id,
           a.code, a.name, l.amount_cents::text as amount, l.vat_rubric, l.vat_component,
           coalesce(v.direction = 'sales' and v.base_rubric is null, false) as code_without_grid,
           -- A reversal has no manual entry of its own, so it follows the entry that it reverses.
           case when m.manual_entry_id is null then null
                when exists (select 1 from accruals x where x.administration_id = e.administration_id and m.manual_entry_id in (x.first_manual_entry_id, x.second_manual_entry_id)) then 'accrual'
                when exists (select 1 from fixed_asset_bookings x where x.administration_id = e.administration_id and x.manual_entry_id = m.manual_entry_id) then 'asset_sale' end as moves
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      left join journal_entries m on m.administration_id = e.administration_id and m.id = coalesce(e.reverses_entry_id, e.id)
      left join vat_codes v on v.administration_id = l.administration_id and v.id = l.vat_code_id
     where l.administration_id = ${ctx.administrationId}
       and ((a.code like '70%' and e.date between ${first}::date and ${last}::date)
         or (l.vat_component = 'base' and l.vat_rubric in (${SALES_TAGS}) and e.vat_date between ${first}::date and ${last}::date))
     order by e.entry_no, l.line_no`);
  const lines = r.rows.map(
    (x): TurnoverLine => ({
      entryId: x.id!,
      entryNo: Number(x.entry_no),
      date: x.date!,
      vatDate: x.vat_date!,
      sourceType: x.source_type!,
      sourceId: x.source_id ?? null,
      description: x.description!,
      accountCode: x.code!,
      accountName: x.name!,
      amountCents: Number(x.amount),
      codeWithoutGrid: x.code_without_grid,
      vatRubric: x.vat_rubric as VatTag | null,
      vatComponent: x.vat_component as VatComponent | null,
      moves: x.moves as TurnoverLine['moves'],
    }),
  );
  return turnoverCheck(year, lines, await loadVatPeriods(tx, ctx, year));
}

/** Turnover in the books and on the VAT returns of a year, with a reason for every difference. */
export async function getTurnoverCheck(ctx: Ctx, input: { year: number }): Promise<TurnoverCheckView> {
  const { year } = parseInput(z.object({ year: z.number().int().min(FIRST_ENTRY_YEAR).max(2999) }).strict(), input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', 'De vergelijking van de omzet met de btw-aangiften');
    const c = await loadTurnoverCheck(tx, ctx, year);
    if (!c) {
      return { year, comparable: false, notices: [`De boekingen van ${year} komen uit een ander programma en hebben geen btw-codes. De aangiften van dat jaar zijn daar gedaan, dus er is hier niets te vergelijken.`], booksCents: 0, returnsCents: 0, differenceCents: 0, explainedCents: 0, openCents: 0, grids: {}, periods: [], groups: [] };
    }
    const names = await loadVatPeriods(tx, ctx, year);
    const periods = [];
    for (const [i, p] of c.periods.entries()) periods.push({ ...p, label: vatPeriodName(names[i]!), closed: await isLocked(tx, ctx, p.end, ['vat', 'full']) });
    const notices: string[] = [];
    if (today() <= `${year}-12-31`) notices.push(`${year} is nog niet voorbij: de cijfers lopen tot en met vandaag.`);
    if (periods.some((p) => !p.closed)) notices.push('Nog niet elke btw-periode is afgesloten. Voor een open periode telt wat er nu in de aangifte zou staan.');
    return {
      ...c,
      comparable: true,
      notices,
      periods,
      groups: c.groups.map((g) => ({ ...g, title: TURNOVER_REASON_TITLES[g.reason], itemCount: g.items.length, items: g.items.slice(0, MAX_ITEMS) })),
    };
  });
}
