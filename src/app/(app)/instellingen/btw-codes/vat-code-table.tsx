'use client';

import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonGroup } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { isStandardCodeWithoutVat } from '@/core/vat-period';
import type { ActionResult } from '@/lib/action';
import { DIRECTION_LABELS, formatRate, mechanismText, missesReverseChargeText, rateText, rubricsText } from '@/lib/vat-code-form';
import type { VatCode } from '@/services/vat-codes';
import { type VatCodeChanges, changeVatCode } from './actions';

const WIDE = '@max-3xl/main:hidden';

/** The columns in one text, for a narrow screen. */
const summary = (c: VatCode, belgian: boolean) =>
  [DIRECTION_LABELS[c.direction], mechanismText(c).toLowerCase(), rateText(c) !== '-' && `tarief ${rateText(c)}`, rubricsText(c) !== '-' && `${belgian ? 'rooster' : 'rubriek'} ${rubricsText(c)}`].filter(Boolean).join(', ');

export function VatCodeTable({ codes, belgian = false }: { codes: VatCode[]; belgian?: boolean }) {
  const canUpdate = useCan()('vat_code.update');
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function run(fn: () => Promise<ActionResult>, message: string) {
    setError(null);
    setSaved(null);
    start(async () => {
      const r = await fn();
      if (r.ok) {
        setEditing(null);
        setSaved(message);
      } else setError(r.error);
    });
  }

  function edit(id: string | null) {
    setError(null);
    setSaved(null);
    setEditing(id);
  }

  function archive(c: VatCode) {
    setEditing(null);
    run(() => changeVatCode(c.id, { archived: !c.archived }), c.archived ? `Btw-code ${c.code} is hersteld.` : `Btw-code ${c.code} is gearchiveerd. Op nieuwe regels is hij niet meer te kiezen.`);
  }

  return (
    <div className="flex flex-col gap-3">
      {editing === null && <FormError error={error} />}
      <FormSuccess message={saved} />
      <Table data-testid="vat-codes" className="@max-3xl/main:block">
        <TableHeader className={WIDE}>
          <TableRow>
            <TableHead>Code</TableHead>
            <TableHead>Naam</TableHead>
            <TableHead>Soort</TableHead>
            <TableHead className="text-right">Tarief</TableHead>
            <TableHead>Btw</TableHead>
            <TableHead>{belgian ? 'Rooster' : 'Rubriek'}</TableHead>
            {canUpdate && <TableHead><span className="sr-only">Acties</span></TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody className="@max-3xl/main:block">
          {codes.map((c) =>
            editing === c.id ? (
              <TableRow key={c.id} data-testid="vat-code" className="@max-3xl/main:block">
                <TableCell colSpan={7} className="whitespace-normal @max-3xl/main:block @max-3xl/main:px-0">
                  <EditForm code={c} belgian={belgian} error={error} pending={pending} onCancel={() => edit(null)} onSave={(changes) => run(() => changeVatCode(c.id, changes), `Btw-code ${c.code} opgeslagen.`)} />
                </TableCell>
              </TableRow>
            ) : (
              <TableRow key={c.id} data-testid="vat-code" className={`@max-3xl/main:flex @max-3xl/main:flex-wrap @max-3xl/main:py-1 ${c.archived ? 'text-muted-foreground' : ''}`}>
                <TableCell className="font-medium @max-3xl/main:w-28">{c.code}</TableCell>
                <TableCell className="whitespace-normal @max-3xl/main:min-w-0 @max-3xl/main:flex-1">
                  {c.name} {c.archived && <Badge variant="secondary">Gearchiveerd</Badge>}
                  <span className="block text-muted-foreground @3xl/main:hidden">
                    {summary(c, belgian)}
                  </span>
                  {c.invoiceNote && <span className="block text-muted-foreground">Op de factuur: {c.invoiceNote}</span>}
                  {missesReverseChargeText(c) && <span className="block text-destructive">De tekst &quot;btw verlegd&quot; ontbreekt. Een factuur met deze code kan pas definitief als die er staat.</span>}
                </TableCell>
                <TableCell className={WIDE}>{DIRECTION_LABELS[c.direction]}</TableCell>
                <TableCell className={`text-right tabular-nums ${WIDE}`}>{rateText(c)}</TableCell>
                <TableCell className={`whitespace-normal ${WIDE}`}>{mechanismText(c)}</TableCell>
                <TableCell className={WIDE}>{rubricsText(c)}</TableCell>
                {canUpdate && (
                  <TableCell className="@max-3xl/main:w-full @max-3xl/main:px-0 @max-3xl/main:py-0">
                    <div className="flex items-center gap-1 @max-3xl/main:-ml-2.5 @3xl/main:justify-end">
                      <Button variant="ghost" size="sm" className="text-sm font-medium max-md:h-10" aria-label={`${c.code} wijzigen`} disabled={pending} onClick={() => edit(c.id)}>Wijzigen</Button>
                      {(c.archived || !isStandardCodeWithoutVat(c.code)) && (
                        <Button variant="ghost" size="sm" className="text-sm font-medium max-md:h-10" aria-label={`${c.code} ${c.archived ? 'herstellen' : 'archiveren'}`} disabled={pending} onClick={() => archive(c)}>{c.archived ? 'Herstellen' : 'Archiveren'}</Button>
                      )}
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ),
          )}
        </TableBody>
      </Table>
    </div>
  );
}

function EditForm({ code: c, belgian, error, pending, onSave, onCancel }: { code: VatCode; belgian: boolean; error: string | null; pending: boolean; onSave: (changes: VatCodeChanges) => void; onCancel: () => void }) {
  const before = { name: c.name, rate: formatRate(c.rateBps), invoiceNote: c.invoiceNote ?? '' };
  const [v, setV] = useState(before);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV((p) => ({ ...p, [k]: e.target.value }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const changes = Object.fromEntries(Object.entries(v).filter(([k, value]) => value !== before[k as keyof typeof v]));
    if (Object.keys(changes).length === 0) onCancel();
    else onSave(changes);
  }

  return (
    <form className="flex flex-col items-start gap-3 py-1" aria-label={`Btw-code ${c.code} wijzigen`} onSubmit={submit}>
      <p className="font-medium">{c.code}</p>
      <FieldSheet className="self-stretch">
        <Field label="Naam" htmlFor="edit-vat-name" className="flex-[3_1_16rem]"><Input id="edit-vat-name" value={v.name} onChange={set('name')} maxLength={200} required autoFocus /></Field>
        {c.mechanism !== 'none' && (
          <Field label="Tarief (%)" htmlFor="edit-vat-rate" className="flex-[1_1_12rem]" hint="Ligt vast zodra de code in een boeking staat."><Input id="edit-vat-rate" className="text-right" value={v.rate} onChange={set('rate')} inputMode="decimal" required /></Field>
        )}
        {c.direction === 'sales' && (
          <Field label="Tekst op de factuur" htmlFor="edit-vat-note" className="w-full" hint={missesReverseChargeText({ ...c, invoiceNote: v.invoiceNote }) ? 'De btw is verlegd: de wet vraagt hier de woorden "btw verlegd".' : 'Een definitieve factuur houdt de tekst die er toen stond.'}>
            <Input id="edit-vat-note" value={v.invoiceNote} onChange={set('invoiceNote')} maxLength={belgian ? 1000 : 200} />
          </Field>
        )}
      </FieldSheet>
      <FormError error={error} />
      <ButtonGroup>
        <Button type="submit" variant="outline" disabled={pending}>Opslaan</Button>
        <Button type="button" variant="outline" onClick={onCancel}>Annuleren</Button>
      </ButtonGroup>
    </form>
  );
}
