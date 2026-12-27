'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import type { BankAccount } from '@/services/bank';
import { archiveBankAccount } from './actions';

/** Archived bank accounts, each with a button to bring it back. */
export function ArchivedAccounts({ accounts }: { accounts: BankAccount[] }) {
  const router = useRouter();
  const canRestore = useCan()('bank_account.update');
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  if (accounts.length === 0) return null;
  return (
    <section className="flex flex-col gap-2 border-t border-rule pt-3" aria-labelledby="archived-heading" data-testid="archived-accounts">
      <h3 id="archived-heading" className="text-sm font-bold [font-stretch:normal]">Gearchiveerde rekeningen</h3>
      <ul className="flex flex-col divide-y text-sm">
        {accounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1" data-testid="archived-account">
            <span>{a.name}</span>
            <span className="text-muted-foreground tabular-nums">{a.iban}</span>
            <span className="text-muted-foreground">{a.transactionCount} transacties, {a.unprocessedCount} onverwerkt</span>
            {canRestore && <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto"
              disabled={pending}
              onClick={() => {
                setError(null);
                run(async () => {
                  const r = await archiveBankAccount(a.id, false);
                  if (r.ok) router.refresh();
                  else setError(r.error);
                });
              }}
            >
              Terugzetten
            </Button>}
          </li>
        ))}
      </ul>
      <FormError error={error} />
    </section>
  );
}
