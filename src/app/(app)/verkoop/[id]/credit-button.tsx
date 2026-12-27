'use client';

import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button, ButtonGroup } from '@/components/ui/button';
import { createCreditNote } from '../actions';

/** Makes the credit note; `children` are the quiet actions that share its bar. */
export function CreditButton({ invoiceId, children }: { invoiceId: string; children?: React.ReactNode }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <ButtonGroup>
        {children}
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => {
            setError(null);
            start(async () => {
              const r = await createCreditNote(invoiceId);
              if (r && !r.ok) setError(r.error);
            });
          }}
        >
          Creditfactuur maken
        </Button>
      </ButtonGroup>
      <FormError error={error} />
    </>
  );
}
