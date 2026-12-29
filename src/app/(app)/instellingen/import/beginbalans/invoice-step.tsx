'use client';

import type { Dispatch, SetStateAction } from 'react';
import { Field, FieldSheet } from '@/components/form-bits';
import { PlusIcon, RemoveIcon } from '@/components/icons';
import { Money } from '@/components/money';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatEuro } from '@/core/money';
import type { OpeningBalanceSetup, OpeningInvoiceSide } from '@/services/opening-balance';
import { ProblemList } from './problem-list';
import { type FlowState, type InvoiceRow, type Problem, centsOf, newRow, problemsOf, sideTotals } from './state';

interface Props {
  side: OpeningInvoiceSide;
  state: FlowState;
  setState: Dispatch<SetStateAction<FlowState>>;
  setup: OpeningBalanceSetup;
  problems: Problem[];
}

export function InvoiceStep({ side, state, setState, setup, problems }: Props) {
  const sales = side === 'sales';
  const rows = state[side];
  const totals = sideTotals(state, side, setup.accounts);
  const account = sales ? 'Debiteuren' : 'Crediteuren';
  const setRows = (change: (rows: InvoiceRow[]) => InvoiceRow[]) => setState((s) => ({ ...s, [side]: change(s[side]) }));
  const names = [...new Set([...setup.contactNames, ...state.sales, ...state.purchases].map((n) => (typeof n === 'string' ? n : n.contactName.trim())).filter(Boolean))];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex max-w-3xl flex-col gap-2 text-sm">
        <p>
          {sales ? `Vul de verkoopfacturen in die klanten op 31 december ${state.startYear - 1} nog moesten betalen.` : `Vul de inkoopfacturen in die je op 31 december ${state.startYear - 1} nog moest betalen.`} Je koppelt de betaling later bij Bank. Staat er niets open, ga dan verder.
        </p>
        <p>Is een deel al betaald of verrekend met een creditfactuur, vul dan bij Nog open in wat er overblijft. Een creditfactuur zelf vul je niet in: staat die nog open, dan blijft dat bedrag zonder factuur op {account} staan.</p>
        {sales && !setup.withVat && <p>Stond er btw op een factuur, omdat je toen nog btw-aangifte deed? Vul die dan in bij Waarvan btw.</p>}
        {sales && setup.withVat && (
          <p data-testid="cash-scheme">
            <strong>Gebruik je het kasstelsel?</strong> Dan is de btw op deze facturen nog niet aangegeven. Daelder neemt die btw niet op in je aangifte en ondersteunt het kasstelsel niet. Je moet die btw dan zelf aangeven in het tijdvak waarin de klant betaalt.
          </p>
        )}
      </div>
      <ProblemList problems={problems.filter((p) => p.key === null)} />

      <datalist id="opening-contacts">{names.map((n) => <option key={n} value={n} />)}</datalist>
      {rows.map((r, i) => (
        <Invoice key={r.key} row={r} n={i + 1} side={side} withVat={setup.withVat || sales} messages={problemsOf(problems, side, r)} set={(p) => setRows((all) => all.map((x) => (x.key === r.key ? { ...x, ...p } : x)))} onRemove={() => setRows((all) => all.filter((x) => x.key !== r.key))} />
      ))}
      <div><Button type="button" variant="outline" onClick={() => setRows((all) => [...all, newRow(all)])}><PlusIcon /> Factuur toevoegen</Button></div>

      <dl className="ml-auto w-full max-w-sm text-sm" data-testid={`${side}-totals`} aria-live="polite">
        <div className="flex justify-between gap-4 border-b py-2"><dt>{account} in de beginbalans</dt><dd><Money cents={totals.balanceCents} /></dd></div>
        <div className="flex justify-between gap-4 border-b py-2"><dt>{totals.count} {totals.count === 1 ? 'openstaande factuur' : 'openstaande facturen'}</dt><dd><Money cents={totals.documentsCents} /></dd></div>
        <div className="flex justify-between gap-4 border-b-3 border-double border-rule py-2 font-semibold">
          <dt>Zonder factuur</dt>
          <dd data-testid={`${side}-rest`} className={totals.balanceCents === totals.documentsCents ? 'text-success' : 'text-destructive'}>{formatEuro(totals.balanceCents - totals.documentsCents)}</dd>
        </div>
      </dl>
    </div>
  );
}

function Invoice({ row, n, side, withVat, messages, set, onRemove }: { row: InvoiceRow; n: number; side: OpeningInvoiceSide; withVat: boolean; messages: string[]; set: (p: Partial<InvoiceRow>) => void; onRemove: () => void }) {
  const id = (field: string) => `${side}-${row.key}-${field}`;
  const amount = (field: 'total' | 'vat' | 'open', label: string, placeholder: string) => (
    <Field label={label} htmlFor={id(field)} className="flex-[1_1_9rem]">
      <Input id={id(field)} aria-label={`${label} ${n}`} inputMode="decimal" autoComplete="off" placeholder={placeholder} className="text-right tabular-nums" value={row[field]} aria-invalid={centsOf(row[field]) === null || undefined} onChange={(e) => set({ [field]: e.target.value })} />
    </Field>
  );
  const date = (field: 'invoiceDate' | 'dueDate', label: string) => (
    <Field label={label} htmlFor={id(field)} className="flex-[1_1_9rem]">
      <Input id={id(field)} aria-label={`${label} ${n}`} type="date" value={row[field]} onChange={(e) => set({ [field]: e.target.value })} />
    </Field>
  );
  const contact = side === 'sales' ? 'Klant' : 'Leverancier';
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="opening-invoice">
      <legend className="sr-only">Factuur {n}</legend>
      <div className="flex items-center justify-between gap-4">
        <span aria-hidden className="text-sm font-semibold">Factuur {n}</span>
        <Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-destructive" aria-label={`Factuur ${n} verwijderen`} onClick={onRemove}><RemoveIcon /></Button>
      </div>
      <FieldSheet>
        <Field label={contact} htmlFor={id('contact')} className="flex-[3_1_16rem]">
          <Input id={id('contact')} aria-label={`${contact} ${n}`} list="opening-contacts" autoComplete="off" maxLength={200} placeholder="Kies of typ een naam" value={row.contactName} onChange={(e) => set({ contactName: e.target.value })} />
        </Field>
        <Field label="Factuurnummer" htmlFor={id('number')} className="flex-[2_1_10rem]">
          <Input id={id('number')} aria-label={`Factuurnummer ${n}`} autoComplete="off" maxLength={100} value={row.invoiceNumber} onChange={(e) => set({ invoiceNumber: e.target.value })} />
        </Field>
        {date('invoiceDate', 'Factuurdatum')}
        {date('dueDate', 'Vervaldatum')}
        {amount('total', 'Totaal incl. btw (EUR)', '0,00')}
        {withVat && amount('vat', 'Waarvan btw (EUR)', 'niet verplicht')}
        {amount('open', 'Nog open (EUR)', 'alles')}
      </FieldSheet>
      {messages.length > 0 && <ul className="list-disc pl-5 text-sm text-destructive" data-testid="invoice-problems">{messages.map((m) => <li key={m}>{m}</li>)}</ul>}
    </fieldset>
  );
}
