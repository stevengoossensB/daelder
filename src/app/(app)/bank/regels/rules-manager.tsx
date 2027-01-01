'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateNl } from '@/core/sales-invoice';
import { codeLabel, selectableCodes } from '@/lib/vat-code-form';
import type { BookingRule } from '@/services/bank';
import type { RuleSuggestion } from '@/services/rule-suggestions';
import { type RuleValues, dismissSuggestion, removeRule, saveRule, setRuleActive } from '../actions';

interface Props {
  rules: BookingRule[];
  suggestions: RuleSuggestion[];
  ledgerAccounts: { id: string; code: string; name: string }[];
  /** `refusal`: why a rule cannot use the code (B245). It is not offered, and only shown on a rule that has it. */
  vatCodes: { id: string; code: string; name: string; archived: boolean; refusal: string | null }[];
  privateLabel: string;
  canBookPrivate: boolean;
  /** The partners of a vof or maatschap; a private rule names one. Empty elsewhere. */
  partners: { id: string; name: string }[];
  withVat: boolean;
}

const FIELD_LABELS: Record<BookingRule['matchField'], string> = {
  counterparty_name: 'Naam tegenpartij',
  counterparty_iban: 'IBAN tegenpartij',
  description: 'Omschrijving',
};
const OPERATOR_LABELS: Record<BookingRule['matchOperator'], string> = { contains: 'bevat', equals: 'is gelijk aan' };
const DIRECTION_LABELS: Record<BookingRule['direction'], string> = { in: 'Ontvangst', out: 'Betaling', any: 'Beide' };

/** A suggestion as the fields of a rule. */
const asRule = (s: RuleSuggestion): RuleValues => ({ name: s.name, priority: 100, matchField: s.matchField, matchOperator: 'equals', matchValue: s.matchValue, direction: s.direction, action: s.action, ledgerAccountId: s.ledgerAccountId, vatCodeId: s.vatCodeId, partnerId: s.partnerId, isActive: true });

const EMPTY: RuleValues = {
  name: '',
  priority: 100,
  matchField: 'counterparty_name',
  matchOperator: 'contains',
  matchValue: '',
  direction: 'any',
  action: 'book',
  ledgerAccountId: null,
  vatCodeId: null,
  partnerId: null,
  isActive: true,
};

export function RulesManager({ rules, suggestions, ledgerAccounts, vatCodes, privateLabel, canBookPrivate, partners, withVat }: Props) {
  const actionLabels: Record<BookingRule['action'], string> = { book: 'Boeken op rekening', private: privateLabel };
  const router = useRouter();
  const may = useCan();
  const canCreate = may('booking_rule.create');
  const canUpdate = may('booking_rule.update');
  const canDelete = may('booking_rule.delete');
  const canManage = canUpdate || canDelete;
  const [editing, setEditing] = useState<string | null>(null);
  const [values, setValues] = useState<RuleValues>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const set = <K extends keyof RuleValues>(k: K, v: RuleValues[K]) => setValues((s) => ({ ...s, [k]: v }));
  const accountName = (id: string | null) => {
    const a = ledgerAccounts.find((x) => x.id === id);
    return a ? `${a.code} ${a.name}` : '';
  };

  type Shown = Pick<BookingRule, 'direction' | 'matchField' | 'matchOperator' | 'matchValue' | 'action' | 'ledgerAccountId' | 'vatCodeId'> & { partnerId?: string | null };
  const condition = (r: Shown) => `${DIRECTION_LABELS[r.direction]}: ${FIELD_LABELS[r.matchField].toLowerCase()} ${OPERATOR_LABELS[r.matchOperator]} "${r.matchValue}"`;
  const partnerName = (id: string) => partners.find((p) => p.id === id)?.name;
  const privateOutcome = (r: Shown) => (r.partnerId ? `${privateLabel} van ${partnerName(r.partnerId) ?? 'een vennoot'}` : privateLabel);
  const outcome = (r: Shown) =>
    `${r.action === 'private' ? privateOutcome(r) : accountName(r.ledgerAccountId) || 'Boeken'}${r.vatCodeId ? ` (${vatCodes.find((v) => v.id === r.vatCodeId)?.code ?? 'btw'})` : ''}`;

  function startEdit(r: BookingRule) {
    setEditing(r.id);
    setError(null);
    setValues({ name: r.name, priority: r.priority, matchField: r.matchField, matchOperator: r.matchOperator, matchValue: r.matchValue, direction: r.direction, action: r.action, ledgerAccountId: r.ledgerAccountId, vatCodeId: r.vatCodeId, partnerId: r.partnerId ?? null, isActive: r.isActive });
    document.getElementById('rule-name')?.focus();
  }

  function reset() {
    setEditing(null);
    setValues(EMPTY);
    setError(null);
  }

  function act(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError(null);
    run(async () => {
      const r = await fn();
      if (r.ok) {
        after?.();
        router.refresh();
      } else setError(r.error ?? 'Er ging iets mis.');
    });
  }

  return (
    <div className="flex flex-col gap-8">
      {suggestions.length > 0 && (
        <section className="flex flex-col gap-1" aria-labelledby="suggestions-heading" data-testid="rule-suggestions">
          <h2 id="suggestions-heading" className="text-lg">Voorgestelde regels</h2>
          <p className="text-sm text-muted-foreground">Deze tegenpartijen heb je telkens op dezelfde manier geboekt, en er is nog geen regel voor.</p>
          <ul className="flex flex-col divide-y">
            {suggestions.map((s) => (
              <li key={`${s.direction}:${s.matchField}:${s.matchValue}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 text-sm" data-testid="rule-suggestion">
                <div className="min-w-0 flex-[1_1_20rem]">
                  <p className="font-semibold">{s.name}</p>
                  <p>{condition(asRule(s))}. {outcome(asRule(s))}.</p>
                  <p className="text-muted-foreground">Op basis van {s.count} boekingen, de laatste op {formatDateNl(s.lastDate)}.</p>
                </div>
                {canCreate && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" size="sm" className="max-md:h-10" disabled={pending} onClick={() => act(() => saveRule(null, asRule(s)))}>Regel maken</Button>
                    <Button type="button" variant="ghost" size="sm" className="max-md:h-10" disabled={pending} onClick={() => {
                      reset();
                      setValues(asRule(s));
                      document.getElementById('rule-name')?.focus();
                    }}>Aanpassen</Button>
                    <Button type="button" variant="ghost" size="sm" className="max-md:h-10" disabled={pending} onClick={() => act(() => dismissSuggestion(s))}>Niet meer voorstellen</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Table data-testid="rule-list">
        <TableHeader>
          <TableRow>
            <TableHead className="max-md:hidden">Volgorde</TableHead>
            <TableHead>Naam</TableHead>
            <TableHead className="max-md:hidden">Voorwaarde</TableHead>
            <TableHead className="max-md:hidden">Actie</TableHead>
            <TableHead>Status</TableHead>
            {canManage && <TableHead><span className="flex justify-end">Beheer</span></TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rules.length === 0 && <TableRow><TableCell colSpan={canManage ? 6 : 5} className="text-muted-foreground">Nog geen boekingsregels.</TableCell></TableRow>}
          {rules.map((r) => (
            <TableRow key={r.id} data-testid="rule-row">
              <TableCell className="tabular-nums max-md:hidden">{r.priority}</TableCell>
              <TableCell className="font-semibold whitespace-normal">
                {r.name}
                <span className="block text-xs font-normal text-muted-foreground md:hidden">{condition(r)}. {outcome(r)}</span>
              </TableCell>
              <TableCell className="whitespace-normal max-md:hidden">
                {condition(r)}
              </TableCell>
              <TableCell className="whitespace-normal max-md:hidden">{outcome(r)}</TableCell>
              <TableCell>{r.isActive ? <Badge variant="outline">Aan</Badge> : <Badge variant="secondary">Uit</Badge>}</TableCell>
              {canManage && <TableCell>
                <div className="flex items-center justify-end gap-1 max-md:flex-col max-md:items-end">
                  {canUpdate && (
                    <div className="flex max-md:flex-col max-md:items-end">
                      <Button type="button" variant="ghost" size="sm" className="text-sm font-medium max-md:h-10" disabled={pending} onClick={() => startEdit(r)}>Wijzigen</Button>
                      <Button type="button" variant="ghost" size="sm" className="text-sm font-medium max-md:h-10" disabled={pending} onClick={() => act(() => setRuleActive(r.id, !r.isActive))}>{r.isActive ? 'Uitzetten' : 'Aanzetten'}</Button>
                    </div>
                  )}
                  {!canDelete ? null : deleting === r.id ? (
                    <>
                      <Button type="button" variant="destructive" size="sm" disabled={pending} onClick={() => act(() => removeRule(r.id), () => setDeleting(null))}>Ja, verwijderen</Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => setDeleting(null)}>Annuleren</Button>
                    </>
                  ) : (
                    <Button type="button" variant="remove" size="icon-sm" className="px-0 max-md:size-10" aria-label="Verwijderen" title="Verwijderen" disabled={pending} onClick={() => setDeleting(r.id)}><RemoveIcon className="size-4.5" /></Button>
                  )}
                </div>
              </TableCell>}
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {(editing ? canUpdate : canCreate) && <section className="flex flex-col gap-4 border-t border-rule pt-4" aria-labelledby="rule-form-heading">
          <h2 id="rule-form-heading" className="text-lg">{editing ? 'Regel wijzigen' : 'Nieuwe regel'}</h2>
        <form
          className="flex flex-col gap-3"
          data-testid="rule-form"
          onSubmit={(e) => {
            e.preventDefault();
            act(() => saveRule(editing, values), reset);
          }}
        >
          <FieldSheet>
            <Field label="Naam" htmlFor="rule-name" className="flex-[2_1_14rem]"><Input id="rule-name" value={values.name} onChange={(e) => set('name', e.target.value)} required /></Field>
            <Field label="Volgnummer" htmlFor="rule-priority" className="flex-[1_1_8rem]" hint="Laagste eerst.">
              <Input id="rule-priority" type="number" min={0} max={10000} value={values.priority} onChange={(e) => set('priority', Number(e.target.value))} required />
            </Field>
            <Field label="Richting" htmlFor="rule-direction" className="flex-[1_1_9rem]">
              <NativeSelect id="rule-direction" value={values.direction} onChange={(e) => set('direction', e.target.value as RuleValues['direction'])}>
                {(Object.keys(DIRECTION_LABELS) as BookingRule['direction'][]).map((d) => <option key={d} value={d}>{DIRECTION_LABELS[d]}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Veld" htmlFor="rule-field" className="flex-[1_1_12rem]">
              <NativeSelect id="rule-field" value={values.matchField} onChange={(e) => set('matchField', e.target.value as RuleValues['matchField'])}>
                {(Object.keys(FIELD_LABELS) as BookingRule['matchField'][]).map((f) => <option key={f} value={f}>{FIELD_LABELS[f]}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Voorwaarde" htmlFor="rule-operator" className="flex-[1_1_9rem]">
              <NativeSelect id="rule-operator" value={values.matchOperator} onChange={(e) => set('matchOperator', e.target.value as RuleValues['matchOperator'])}>
                {(Object.keys(OPERATOR_LABELS) as BookingRule['matchOperator'][]).map((o) => <option key={o} value={o}>{OPERATOR_LABELS[o]}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Waarde" htmlFor="rule-value" className="flex-[2_1_14rem]"><Input id="rule-value" value={values.matchValue} onChange={(e) => set('matchValue', e.target.value)} required /></Field>
            <Field label="Actie" htmlFor="rule-action" className="flex-[1_1_12rem]">
              <NativeSelect id="rule-action" value={values.action} onChange={(e) => set('action', e.target.value as RuleValues['action'])}>
                {(Object.keys(actionLabels) as BookingRule['action'][]).filter((a) => a !== 'private' || canBookPrivate).map((a) => <option key={a} value={a}>{actionLabels[a]}</option>)}
              </NativeSelect>
            </Field>
            {values.action === 'private' && partners.length > 0 && (
              <Field label="Vennoot" htmlFor="rule-partner" className="flex-[1_1_12rem]">
                <NativeSelect id="rule-partner" value={values.partnerId ?? ''} onChange={(e) => set('partnerId', e.target.value || null)} required>
                  <option value="">Kies een vennoot</option>
                  {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </NativeSelect>
              </Field>
            )}
            {values.action === 'book' && (
              <>
                <Field label="Grootboekrekening" htmlFor="rule-account" className="flex-[2_1_14rem]">
                  <NativeSelect id="rule-account" value={values.ledgerAccountId ?? ''} onChange={(e) => set('ledgerAccountId', e.target.value || null)} required>
                    <option value="">Kies een rekening</option>
                    {ledgerAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
                  </NativeSelect>
                </Field>
                {withVat && (
                  <Field label="Btw-code" htmlFor="rule-vat" hint={vatCodes.find((v) => v.id === values.vatCodeId)?.refusal ?? undefined} className="flex-[1_1_12rem]">
                    <NativeSelect id="rule-vat" value={values.vatCodeId ?? ''} onChange={(e) => set('vatCodeId', e.target.value || null)}>
                      <option value="">Geen btw</option>
                      {selectableCodes(vatCodes.filter((v) => !v.refusal || v.id === values.vatCodeId), values.vatCodeId).map((v) => <option key={v.id} value={v.id}>{codeLabel(v)}</option>)}
                    </NativeSelect>
                  </Field>
                )}
              </>
            )}
          </FieldSheet>
          <label className="flex min-h-10 items-center gap-2 self-start text-sm">
            <Choice type="checkbox" className="size-4 accent-primary" checked={values.isActive} onChange={(e) => set('isActive', e.target.checked)} /> Regel is actief
          </label>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" disabled={pending}>{editing ? 'Regel opslaan' : 'Regel toevoegen'}</Button>
            {editing && <Button type="button" variant="outline" onClick={reset}>Annuleren</Button>}
          </div>
        </form>
        <FormError error={error} />
      </section>}
    </div>
  );
}
