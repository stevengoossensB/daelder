'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { createDraft } from '../actions';

export function NewInvoiceForm({ customers }: { customers: { id: string; name: string }[] }) {
  const [contactId, setContactId] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const r = await createDraft({ contactId, invoiceDate });
      if (r && !r.ok) setError(r.error);
    });
  }

  return (
    <form onSubmit={submit} className="flex max-w-xl flex-col gap-5">
      <FieldSheet>
        <Field label="Klant" htmlFor="contactId" className="flex-[2_1_14rem]" hint={customers.length === 0 ? 'Er zijn nog geen klanten. Maak eerst een contact aan.' : undefined}>
          <NativeSelect id="contactId" value={contactId} onChange={(e) => setContactId(e.target.value)} required>
            <option value="">Kies een klant</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Factuurdatum" htmlFor="invoiceDate" hint="Leeg: vandaag." className="flex-[1_1_9rem]">
          <Input id="invoiceDate" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
        </Field>
      </FieldSheet>
      <FormError error={error} />
      <div className="flex flex-wrap items-center gap-2.5">
        <Button type="submit" disabled={pending}>Concept maken</Button>
        <Button variant="link" className="px-0" nativeButton={false} render={<Link href="/verkoop" />}>Annuleren</Button>
      </div>
    </form>
  );
}
