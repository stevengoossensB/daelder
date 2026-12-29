'use client';

import type { Dispatch, SetStateAction } from 'react';
import { Field } from '@/components/form-bits';
import { LineSheet, LineSheetFooter } from '@/components/line-sheet';
import { Money } from '@/components/money';
import { LINE_CONTROL } from '@/components/ui/control';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatEuro } from '@/core/money';
import type { OpeningBalanceSetup } from '@/services/opening-balance';
import { ProblemList } from './problem-list';
import { type FlowState, type Problem, balanceOf, centsOf } from './state';

type Account = OpeningBalanceSetup['accounts'][number];
const GROUPS: [Account['type'], string][] = [['asset', 'Bezittingen'], ['liability', 'Schulden'], ['equity', 'Eigen vermogen']];

// Below @xl every account becomes a small grid with its own labels; above it, a table.
const LINE_CELL = 'block min-w-0 bg-field p-0 align-middle whitespace-normal @xl/main:table-cell @xl/main:border-l @xl/main:bg-transparent @xl/main:first:border-l-0';
const CELL_FIELD = `${LINE_CONTROL} @xl/main:h-11 @xl/main:pb-0`;
const HEAD = 'h-10 px-3 whitespace-normal first:pl-3';

function hint(a: Account): string | null {
  if (a.bankIban) return a.bankIban;
  switch (a.systemRole) {
    case 'debtors':
      return 'Wat klanten je nog moeten betalen.';
    case 'creditors':
      return 'Wat je leveranciers nog moet betalen.';
    case 'vat_settlement':
      return 'Btw over de laatste aangifte: nog te betalen is credit, nog terug te krijgen debet.';
    case 'equity':
      return 'Met het resultaat van eerdere jaren.';
    default:
      return null;
  }
}

export function BalanceStep({ state, setState, setup, problems }: { state: FlowState; setState: Dispatch<SetStateAction<FlowState>>; setup: OpeningBalanceSetup; problems: Problem[] }) {
  const set = (id: string, side: 'debit' | 'credit', value: string) =>
    setState((s) => {
      const old = s.amounts[id] ?? { debit: '', credit: '' };
      // An amount is on one side.
      return { ...s, amounts: { ...s.amounts, [id]: side === 'debit' ? { debit: value, credit: value ? '' : old.credit } : { credit: value, debit: value ? '' : old.debit } } };
    });
  const amounts = setup.accounts.map((a) => balanceOf(state.amounts[a.id]) ?? 0);
  const debit = amounts.reduce((sum, c) => sum + (c > 0 ? c : 0), 0);
  const credit = amounts.reduce((sum, c) => sum + (c < 0 ? -c : 0), 0);

  return (
    <div className="flex flex-col gap-5">
      <ProblemList problems={problems} />
      <Field label="Beginnen op" htmlFor="start-year" hint={`Kies een jaar dat je vorige pakket helemaal heeft afgesloten tot en met 31 december ${state.startYear - 1}. Je boekt in Daelder alles vanaf 1 januari ${state.startYear}.`} className="max-w-xl">
        <NativeSelect id="start-year" className="max-w-56" value={state.startYear} onChange={(e) => setState((s) => ({ ...s, startYear: Number(e.target.value) }))}>
          {setup.startYears.map((y) => <option key={y} value={y}>1 januari {y}</option>)}
        </NativeSelect>
      </Field>
      <div className="flex max-w-3xl flex-col gap-2 text-sm">
        <p>Neem de saldi over van de balans per 31 december {state.startYear - 1} in je vorige pakket. Vul per rekening het bedrag in onder debet of credit; rekeningen zonder saldo laat je leeg.</p>
        <p>Vergelijk het saldo van elke bankrekening met het bankafschrift van 31 december {state.startYear - 1}. Dat saldo kun je na het boeken niet meer verbeteren.</p>
        <details>
          <summary className="cursor-pointer underline underline-offset-4">Een rekening staat er niet bij</summary>
          <div className="mt-2 flex flex-col gap-2">
            <p>Omzet, kosten en privé van eerdere jaren neem je niet over: die zitten in het eigen vermogen. Heb je een andere bezitting of schuld, voeg de rekening dan eerst toe bij Instellingen, Grootboekschema. Voor een extra bankrekening doe je dat bij Bank. Wat je hier hebt ingevuld blijft staan.</p>
            <ul className="list-disc pl-5 text-muted-foreground">{setup.refusedAccounts.map((r) => <li key={r}>{r}</li>)}</ul>
          </div>
        </details>
      </div>
      <LineSheet>
        <Table data-testid="opening-accounts" className="block @xl/main:table">
          <TableHeader className="hidden bg-field-off @xl/main:table-header-group [&_tr]:border-border">
            <TableRow>
              <TableHead className={HEAD}>Rekening</TableHead>
              <TableHead className={`${HEAD} w-44 text-end`}>Debet (EUR)</TableHead>
              <TableHead className={`${HEAD} w-44 text-end`}>Credit (EUR)</TableHead>
            </TableRow>
          </TableHeader>
          {GROUPS.map(([type, title]) => {
            const accounts = setup.accounts.filter((a) => a.type === type);
            return accounts.length === 0 ? null : (
              <TableBody key={type} className="block border-border @xl/main:table-row-group">
                <TableRow className="block bg-field-off hover:bg-field-off @xl/main:table-row">
                  <TableHead scope="rowgroup" colSpan={3} className={`${HEAD} flex items-center font-semibold text-foreground @xl/main:table-cell`}>{title}</TableHead>
                </TableRow>
                {accounts.map((a) => {
                  const value = state.amounts[a.id] ?? { debit: '', credit: '' };
                  const note = hint(a);
                  return (
                    <TableRow key={a.id} data-testid="opening-account" className="grid grid-cols-2 gap-px bg-border hover:bg-border @xl/main:table-row @xl/main:bg-transparent @xl/main:hover:bg-transparent">
                      <TableCell className={`${LINE_CELL} col-span-2 px-3 py-2 first:pl-3`}>
                        <span className="tabular-nums">{a.code}</span> {a.name}
                        {note && <span className="block text-xs text-muted-foreground">{note}</span>}
                      </TableCell>
                      {(['debit', 'credit'] as const).map((side) => {
                        const label = side === 'debit' ? 'Debet' : 'Credit';
                        return (
                          <TableCell key={side} className={LINE_CELL}>
                            <span aria-hidden className="block px-3 pt-2 text-xs text-muted-foreground @xl/main:hidden">{label} (EUR)</span>
                            <Input aria-label={`${label} ${a.code} ${a.name}`} inputMode="decimal" autoComplete="off" className={`${CELL_FIELD} text-right tabular-nums`} value={value[side]} aria-invalid={centsOf(value[side]) === null || undefined} onChange={(e) => set(a.id, side, e.target.value)} />
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  );
                })}
              </TableBody>
            );
          })}
        </Table>
        <LineSheetFooter>
          <dl className="ml-auto w-full max-w-sm text-sm" data-testid="opening-totals" aria-live="polite">
            <div className="flex justify-between gap-4 border-b py-2"><dt>Totaal debet</dt><dd><Money cents={debit} /></dd></div>
            <div className="flex justify-between gap-4 border-b py-2"><dt>Totaal credit</dt><dd><Money cents={credit} /></dd></div>
            <div className="flex justify-between gap-4 border-b-3 border-double border-rule py-2 font-semibold">
              <dt>Verschil</dt>
              <dd data-testid="opening-difference" className={debit === credit ? 'text-success' : 'text-destructive'}>{formatEuro(debit - credit)}</dd>
            </div>
          </dl>
        </LineSheetFooter>
      </LineSheet>
    </div>
  );
}
