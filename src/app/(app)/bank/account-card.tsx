'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { ReadOnly } from '@/components/role-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatDateNl } from '@/core/sales-invoice';
import type { BankAccount } from '@/services/bank';
import { archiveBankAccount, saveBankAccount } from './actions';

export function AccountCard({ account }: { account: BankAccount }) {
  const router = useRouter();
  const [name, setName] = useState(account.name);
  const [start, setStart] = useState(account.importStartDate ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const id = account.id;
  const may = useCan();
  const canSave = may('bank_account.update');
  const canProcess = may('bank_transaction.book') && account.unprocessedCount > 0;
  return (
    <section className="flex flex-col gap-4 py-4 first:pt-1" data-testid="bank-account" aria-labelledby={`account-${id}`}>
      <div className="flex flex-col gap-1">
        <h3 id={`account-${id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-lg">
          <span>{account.name}</span>
          <span className="font-sans text-sm font-normal tracking-normal text-muted-foreground tabular-nums [font-stretch:normal]" data-testid="bank-account-iban">{account.iban}</span>
          <Badge variant="outline" className={account.unprocessedCount > 0 ? 'border-mark bg-mark text-mark-foreground' : undefined} data-testid="unprocessed-count">{account.unprocessedCount} onverwerkt</Badge>
        </h3>
        <p className="text-sm text-muted-foreground">
          {account.transactionCount} transacties, grootboekrekening {account.ledgerAccountCode}
          {account.lastBookingDate ? `, laatste boeking ${formatDateNl(account.lastBookingDate)}` : ''}
        </p>
      </div>
      <div className="flex flex-col gap-3">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSave) return;
            setError(null);
            setSaved(null);
            run(async () => {
              const r = await saveBankAccount(id, name, start);
              if (r.ok) {
                setSaved('Bankrekening opgeslagen.');
                router.refresh();
              } else setError(r.error);
            });
          }}
        >
          <ReadOnly when={!canSave}>
          <div className="grid items-start gap-3 @2xl/main:grid-cols-[minmax(0,16rem)_minmax(0,20rem)]">
            <Field label="Naam" htmlFor={`name-${id}`}>
              <Input id={`name-${id}`} value={name} onChange={(e) => setName(e.target.value)} required />
            </Field>
            <Field label="Importstartdatum" htmlFor={`start-${id}`} hint="Transacties van vóór deze datum worden overgeslagen.">
              <Input id={`start-${id}`} type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </Field>
          </div>
          </ReadOnly>
          {(canSave || canProcess) && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {canSave && <Button type="submit" variant="outline" disabled={pending}>Instellingen opslaan</Button>}
            {canProcess && <Button type="button" variant="link" className="h-10 px-0" nativeButton={false} render={<Link href="/bank/verwerken" />}>Verwerken</Button>}
            {canSave && <Button
              type="button"
              variant="link"
              className="h-10 px-0"
              disabled={pending}
              onClick={() => {
                if (!window.confirm(`Rekening ${account.iban} archiveren? Ze verdwijnt uit dit overzicht en importeert niets meer. Geboekte transacties blijven staan.`)) return;
                setError(null);
                run(async () => {
                  const r = await archiveBankAccount(id, true);
                  if (r.ok) router.refresh();
                  else setError(r.error);
                });
              }}
            >
              Archiveren
            </Button>}
          </div>
          )}
        </form>
        <FormError error={error} />
        <FormSuccess message={saved} />
      </div>
    </section>
  );
}
