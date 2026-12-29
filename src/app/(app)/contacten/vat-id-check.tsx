'use client';

import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { type OfferedAddress, offeredAddress } from '@/core/vies';
import { formatMoment } from '@/lib/moment';
import type { VatIdStatus } from '@/services/vat-id-checks';
import { checkVatId } from './actions';

const WORDS: Partial<Record<VatIdStatus['state'], string>> = {
  valid: 'Geldig volgens VIES.',
  old: 'Was geldig volgens VIES, maar de controle is langer dan 90 dagen geleden. Kijk het nummer opnieuw na.',
  invalid: 'Niet geldig volgens VIES. Kijk het nummer na bij je klant of leverancier.',
};

/** The saved VAT number in VIES. `changed`: the form has another number than the saved one. */
export function VatIdCheck({ contactId, initial, savedVatId, changed, onTake }: { contactId: string; initial: VatIdStatus; savedVatId: string | null; changed: boolean; onTake: (found: { companyName?: string } & Partial<OfferedAddress>) => void }) {
  const [status, setStatus] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const allowed = useCan()('contact.check_vat_id');
  if (!savedVatId || changed) return savedVatId || changed ? <p className="text-sm text-muted-foreground">Sla het contact op om het btw-nummer na te kijken in VIES.</p> : null;

  // Another number was saved after the last check.
  const current = status.vatId === savedVatId ? status : null;
  if (current?.state === 'not_in_vies') return <p className="text-sm text-muted-foreground">VIES kent geen btw-nummers van dit land.</p>;
  const last = current && WORDS[current.state] ? current.checks[0] : undefined;
  const address = last ? offeredAddress(last.address) : null;

  function check() {
    setError(null);
    start(async () => {
      const r = await checkVatId(contactId);
      if (r.ok) setStatus(r.data);
      else setError(r.error);
    });
  }

  return (
    <div className="flex flex-col gap-2.5 text-sm" data-testid="vat-id-check">
      {last ? (
        <>
          <p><span className={current!.state === 'valid' ? undefined : 'font-semibold'}>{WORDS[current!.state]}</span> <span className="text-muted-foreground">Nagekeken op {formatMoment(last.checkedAt)}.</span></p>
          {last.valid && (last.name || last.address ? (
            <p className="whitespace-pre-line rounded-lg border border-rule px-3 py-2">{[last.name, last.address].filter(Boolean).join('\n')}</p>
          ) : <p className="text-muted-foreground">Dit land geeft geen naam en adres.</p>)}
        </>
      ) : <p className="text-muted-foreground">Dit btw-nummer is nog niet nagekeken in VIES, de databank van de Europese Commissie. Alleen het nummer wordt verstuurd.</p>}
      <FormError error={error} />
      {allowed && (
        <div className="flex flex-wrap gap-2.5">
          <Button type="button" variant="outline" onClick={check} disabled={pending}>{pending ? 'Bezig met nakijken' : 'Nakijken in VIES'}</Button>
          {last?.valid && (last.name || address) && <Button type="button" variant="outline" onClick={() => onTake({ ...(last.name ? { companyName: last.name } : {}), ...address })}>{last.name && address ? 'Naam en adres invullen' : address ? 'Adres invullen' : 'Naam invullen'}</Button>}
        </div>
      )}
    </div>
  );
}
