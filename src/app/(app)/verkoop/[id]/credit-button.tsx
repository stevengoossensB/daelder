'use client';

import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { createCreditNote } from '../actions';

export function CreditButton({ invoiceId }: { invoiceId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        type="button"
        variant="link"
        className="px-0"
        disabled={pending}
        onClick={() => {
          setError(null);
          start(async () => {
            const r = await createCreditNote(invoiceId);
            if (r && !r.ok) setError(r.error);
          });
        }}
      >
        Creditnota maken
      </Button>
      <FormError error={error} />
    </>
  );
}
