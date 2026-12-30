import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { BudgetTotals } from '@/core/budget';
import { requireSessionCtx } from '@/lib/session';
import { type Budget, getBudget, listBudgetAccounts } from '@/services/budget';
import { getLegalFormProfile } from '@/services/legal-form';
import { FilterField, FilterForm, Money, ReportHeader, YearSelect, param, parseYear } from '../shared';
import { startBudgetAction } from './actions';
import { MONTHS } from './months';

export const metadata: Metadata = { title: 'Budget' };

export default async function BudgetPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  const asked = Number(param(sp, 'maand'));
  const month = Number.isInteger(asked) && asked >= 1 && asked <= 12 ? asked : undefined;
  const [b, accounts, { words }] = await Promise.all([getBudget(ctx, { year, throughMonth: month }), listBudgetAccounts(ctx), getLegalFormProfile(ctx)]);
  const amounts = (t: BudgetTotals, testId?: string) =>
    (['budgetCents', 'actualCents', 'differenceCents', 'yearCents', ...(b.hasLastYear ? (['lastYearCents'] as const) : [])] as const).map((k) => (
      <TableCell key={k} className="text-right" data-testid={testId && `${testId}-${k}`}><Money cents={t[k]} bare /></TableCell>
    ));
  const columns = b.hasLastYear ? 6 : 5;
  const section = (title: string, rows: Budget['revenue'], total: BudgetTotals, testId: string) => (
    <>
      <TableRow className="border-rule hover:bg-transparent"><TableCell colSpan={columns} className="pt-6 font-semibold">{title}</TableCell></TableRow>
      {rows.length === 0 && <TableRow><TableCell colSpan={columns} className="text-muted-foreground">Geen budget en geen boekingen.</TableCell></TableRow>}
      {rows.map((r) => (
        <TableRow key={r.accountId} data-testid="budget-row">
          <TableCell className="whitespace-normal">
            <Link className="underline-offset-4 hover:underline" href={`/rapporten/budget/rekening?jaar=${year}&rekening=${r.accountId}`}>{r.code} {r.name}</Link>
            {!r.monthCents && <span className="text-muted-foreground"> (geen budget)</span>}
          </TableCell>
          {amounts(r)}
        </TableRow>
      ))}
      <TableRow className="font-semibold"><TableCell>{`Totaal ${title.toLowerCase()}`}</TableCell>{amounts(total, testId)}</TableRow>
    </>
  );
  return (
    <div className="max-w-5xl">
      <ReportHeader title={`Budget ${year}`} description="Je plan naast wat er geboekt is. Een budget is geen boeking en telt in geen ander rapport mee. Bedragen in EUR.">
        <FilterForm testId="budget-filter">
          <YearSelect year={year} />
          <FilterField label="Tot en met" htmlFor="maand">
            <NativeSelect id="maand" name="maand" defaultValue={String(b.throughMonth)} className="w-36">
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </NativeSelect>
          </FilterField>
        </FilterForm>
      </ReportHeader>
      <Table data-testid="budget">
        <TableHeader>
          <TableRow>
            <TableHead>Rekening</TableHead>
            <TableHead className="text-right">Budget tot en met {MONTHS[b.throughMonth - 1]}</TableHead>
            <TableHead className="text-right">Geboekt</TableHead>
            <TableHead className="text-right">Verschil</TableHead>
            <TableHead className="text-right">Budget heel jaar</TableHead>
            {b.hasLastYear && <TableHead className="text-right">{year - 1}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {section(words.result.revenue, b.revenue, b.revenueTotals, 'budget-revenue')}
          {section(words.result.expenses, b.expenses, b.expenseTotals, 'budget-expenses')}
        </TableBody>
        <TableFooter>
          <TableRow><TableCell>Resultaat voor belasting</TableCell>{amounts(b.resultTotals, 'budget-result')}</TableRow>
        </TableFooter>
      </Table>
      <p className="mt-3 text-sm text-muted-foreground">
        Verschil is geboekt min budget.{b.hasLastYear && !b.lastYearComplete && ` De cijfers van ${year - 1} zijn niet volledig.`}
      </p>

      <div className="mt-10 grid items-start gap-10 @3xl/main:grid-cols-2">
        <section>
          <h2 className="mb-3 text-lg">Budget van een rekening</h2>
          <form method="get" action="/rapporten/budget/rekening" className="flex flex-col gap-5 border-t border-rule pt-5 text-sm">
            <input type="hidden" name="jaar" value={year} />
            <Field label="Rekening" htmlFor="budget-account">
              <NativeSelect id="budget-account" name="rekening">{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</NativeSelect>
            </Field>
            <div><Button type="submit" variant="outline">Bekijken</Button></div>
          </form>
        </section>
        {b.hasLastYear && (
          <section>
            <h2 className="mb-3 text-lg">Beginnen met {year - 1}</h2>
            <ActionForm action={startBudgetAction} needs="budget.save" submit="Budget invullen" testId="budget-start" className="flex flex-col gap-5 border-t border-rule pt-5 text-sm">
              <input type="hidden" name="year" value={year} />
              <Field label="Meer of minder (%)" htmlFor="budget-change" hint="Bijvoorbeeld 5 of -10. Rekeningen die al een budget hebben, blijven zoals ze zijn."><Input id="budget-change" name="change" defaultValue="0" inputMode="text" className="text-right" /></Field>
            </ActionForm>
          </section>
        )}
      </div>
    </div>
  );
}
