'use client';

import { useState, useTransition } from 'react';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { removeLogoAction, uploadLogoAction } from './actions';
import { SettingsSection } from './section';

export function LogoForm({ hasLogo }: { hasLogo: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    setError(null);
    setDone(null);
    start(async () => {
      const r = await uploadLogoAction(data);
      if (r.ok) {
        setDone('Logo opgeslagen.');
        form.reset();
      } else setError(r.error);
    });
  }

  function remove() {
    setError(null);
    setDone(null);
    start(async () => {
      const r = await removeLogoAction();
      if (r.ok) setDone('Logo verwijderd.');
      else setError(r.error);
    });
  }

  return (
    <SettingsSection title="Logo" description={`${hasLogo ? 'Er is een logo ingesteld; het staat op de factuur-pdf.' : 'Er is nog geen logo ingesteld.'} PNG of JPEG, maximaal 1 MB.`}>
        <form onSubmit={upload} className="flex flex-col gap-3">
          <Field label="Logobestand" htmlFor="logo"><Input id="logo" name="logo" type="file" accept="image/png,image/jpeg" /></Field>
          <FormError error={error} />
          <FormSuccess message={done} />
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" variant="outline" disabled={pending}>Logo uploaden</Button>
            {hasLogo && <Button type="button" variant="remove" className="ml-auto" onClick={remove} disabled={pending}><RemoveIcon className="size-4.5" /> Logo verwijderen</Button>}
          </div>
        </form>
    </SettingsSection>
  );
}
