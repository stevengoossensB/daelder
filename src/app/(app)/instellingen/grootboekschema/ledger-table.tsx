'use client';

import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonGroup } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ActionResult } from '@/lib/action';
import type { LedgerAccount } from '@/services/ledger-accounts';
import { addAccount, removeAccount, renameAccount, setAccountArchived } from './actions';

const TYPES = [
  { value: 'asset', label: 'Activa' },
  { value: 'liability', label: 'Passiva' },
  { value: 'equity', label: 'Eigen vermogen' },
  { value: 'revenue', label: 'Opbrengsten' },
  { value: 'expense', label: 'Kosten' },
] as const;

/** `labels` replaces the names of types that the legal form calls differently. */
export function LedgerTable({ accounts, labels = {} }: { accounts: LedgerAccount[]; labels?: Partial<Record<(typeof TYPES)[number]['value'], string>> }) {
  const typeLabel = (t: string) => labels[t as keyof typeof labels] ?? TYPES.find((x) => x.value === t)?.label ?? t;
  const may = useCan();
  const canCreate = may('ledger_account.create');
  const canUpdate = may('ledger_account.update');
  const canDelete = may('ledger_account.delete');
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState<(typeof TYPES)[number]['value']>('expense');
  const [pending, start] = useTransition();

  function run(fn: () => Promise<ActionResult>, after?: () => void) {
    setError(null);
    start(async () => {
      const r = await fn();
      if (r.ok) after?.();
      else setError(r.error);
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {canCreate && <section className="flex flex-col gap-4 border-t border-rule pt-5">
        <h2 className="text-lg">Rekening toevoegen</h2>
        <form
          className="flex flex-col items-start gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => addAccount({ code, name, type }), () => { setCode(''); setName(''); });
          }}
        >
          <FieldSheet className="self-stretch">
            <Field label="Code" htmlFor="account-code" className="flex-[1_1_8rem]"><Input id="account-code" value={code} onChange={(e) => setCode(e.target.value)} required /></Field>
            <Field label="Naam" htmlFor="account-name" className="flex-[2_1_14rem]"><Input id="account-name" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
            <Field label="Type" htmlFor="account-type" className="flex-[1_1_12rem]">
              <NativeSelect id="account-type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
                {TYPES.map((t) => <option key={t.value} value={t.value}>{typeLabel(t.value)}</option>)}
              </NativeSelect>
            </Field>
          </FieldSheet>
          <Button type="submit" disabled={pending}>Rekening toevoegen</Button>
        </form>
      </section>}
      <FormError error={error} />
      <Table data-testid="ledger-accounts" className="@max-2xl/main:block">
        <TableHeader className="@max-2xl/main:hidden">
          <TableRow>
            <TableHead>Code</TableHead>
            <TableHead>Naam</TableHead>
            <TableHead className="@max-2xl/main:hidden">Type</TableHead>
            {(canUpdate || canDelete) && <TableHead><span className="sr-only">Acties</span></TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody className="@max-2xl/main:block">
          {accounts.map((a) => (
            <TableRow key={a.id} data-testid="ledger-account" className={`@max-2xl/main:flex @max-2xl/main:flex-wrap @max-2xl/main:items-center @max-2xl/main:py-1 ${a.archived ? 'text-muted-foreground' : ''}`}>
              <TableCell className="tabular-nums">{a.code}</TableCell>
              <TableCell className="whitespace-normal @max-2xl/main:min-w-0 @max-2xl/main:flex-1">
                {editing === a.id ? (
                  <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      run(() => renameAccount(a.id, editName), () => setEditing(null));
                    }}
                  >
                    <Input aria-label={`Naam van rekening ${a.code}`} value={editName} onChange={(e) => setEditName(e.target.value)} required />
                    <ButtonGroup>
                      <Button type="submit" variant="outline" disabled={pending}>Opslaan</Button>
                      <Button type="button" variant="outline" onClick={() => setEditing(null)}>Annuleren</Button>
                    </ButtonGroup>
                  </form>
                ) : (
                  <>
                    {a.name} {a.archived && <Badge variant="secondary">Gearchiveerd</Badge>}
                  </>
                )}
              </TableCell>
              <TableCell className="@max-2xl/main:hidden">{typeLabel(a.type)}</TableCell>
              {(canUpdate || canDelete) && <TableCell className="@max-2xl/main:w-full @max-2xl/main:px-0 @max-2xl/main:py-0">
                {/* The accounts of a partner follow the partner and stay. */}
                {!a.partnerId && <div className="flex flex-wrap items-center gap-1 @max-2xl/main:-ml-2.5 @2xl/main:flex-nowrap @2xl/main:justify-end">
                  {canUpdate && <>
                    <Button variant="ghost" size="sm" className="text-sm font-medium max-md:h-10" disabled={pending} onClick={() => { setEditing(a.id); setEditName(a.name); }}>Naam wijzigen</Button>
                    <Button variant="ghost" size="sm" className="text-sm font-medium max-md:h-10" disabled={pending} onClick={() => run(() => setAccountArchived(a.id, !a.archived))}>{a.archived ? 'Herstellen' : 'Archiveren'}</Button>
                  </>}
                  {canDelete && <Button variant="remove" size="icon-sm" className="px-0 max-md:size-10" aria-label="Verwijderen" title="Verwijderen" disabled={pending} onClick={() => run(() => removeAccount(a.id))}><RemoveIcon className="size-4.5" /></Button>}
                </div>}
              </TableCell>}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
