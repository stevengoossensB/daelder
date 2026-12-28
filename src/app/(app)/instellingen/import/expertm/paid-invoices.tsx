'use client';

import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { addPaidInvoices } from './actions';

const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const both = (c: { sales: number; purchases: number }) => `${count(c.purchases, 'inkoopfactuur', 'inkoopfacturen')} en ${count(c.sales, 'verkoopfactuur', 'verkoopfacturen')}`;

/** Adds the paid invoices to years that were imported before they came along (BE62). */
export function PaidInvoices({ missing, canImport }: { missing: { sales: number; purchases: number }; canImport: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<{ sales: number; purchases: number } | null>(null);
  if (added) return <p role="status" data-testid="paid-invoices">{both(added)} toegevoegd aan Inkoop en Verkoop.</p>;
  if (!canImport || missing.sales + missing.purchases === 0) return null;
  return (
    <div className="flex flex-col items-start gap-3" data-testid="paid-invoices">
      <p>In deze jaren staan nog {both(missing)} die niet bij Inkoop en Verkoop staan. Meestal zijn ze al betaald. Voeg ze toe om ze in de lijsten te zien. Er wordt niets geboekt: hun boekingen zijn al geïmporteerd.</p>
      <Button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await addPaidInvoices();
            if (r.ok) setAdded(r.data);
            else setError(r.error);
          })
        }
      >
        {pending ? 'Bezig...' : 'Facturen toevoegen'}
      </Button>
      <FormError error={error} />
    </div>
  );
}
