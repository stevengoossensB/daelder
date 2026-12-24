'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { closeQuarterAction, closeYearAction, setFiledOnAction } from './actions';

export function CloseQuarterButton({ year, quarter, canClose, payableLabel }: { year: number; quarter: number; canClose: boolean; payableLabel: string }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [filedOn, setFiledOn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  return (
    <div className="flex flex-col gap-2">
      {!asking && (
        <div>
          {/* Solid only when it can be done: one main action on the screen. */}
          <Button type="button" variant={canClose ? 'default' : 'outline'} disabled={!canClose || pending} onClick={() => setAsking(true)} data-testid={`close-quarter-${quarter}`}>
            Kwartaal afsluiten
          </Button>
        </div>
      )}
      {asking && (
        <div role="alertdialog" aria-label={`Kwartaal ${quarter} afsluiten`} className="flex flex-col gap-3 border-y border-rule py-4" data-testid={`close-quarter-confirm-${quarter}`}>
          <p className="text-sm">
            Kwartaal {quarter} {year} afsluiten? De aangifte ({payableLabel}) wordt vastgelegd, de afsluitpost wordt geboekt en het kwartaal gaat op slot voor boekingen met btw. Dit kan in de app niet ongedaan worden gemaakt.
          </p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`filed-${quarter}`}>Aangifte gedaan op (optioneel)</Label>
            <Input id={`filed-${quarter}`} type="date" value={filedOn} onChange={(e) => setFiledOn(e.target.value)} className="w-44" />
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Button
              type="button"
              disabled={pending}
              onClick={() => {
                setError(null);
                run(async () => {
                  const r = await closeQuarterAction(year, quarter, filedOn || null);
                  if (r.ok) {
                    setAsking(false);
                    router.refresh();
                  } else setError(r.error);
                });
              }}
            >
              Ja, kwartaal afsluiten
            </Button>
            <Button type="button" variant="link" className="px-0" onClick={() => setAsking(false)}>
              Annuleren
            </Button>
          </div>
        </div>
      )}
      <FormError error={error} />
    </div>
  );
}

/** `company`: a Belgian company, which has no private accounts and keeps its capital (docs/beslissingen-belgie.md BE7). */
export function CloseYearButton({ year, disabled, company = false }: { year: number; disabled: boolean; company?: boolean }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  return (
    <div className="flex flex-col gap-2">
      {!asking && (
        <div>
          <Button type="button" variant="outline" disabled={disabled || pending} onClick={() => setAsking(true)} data-testid="close-year">
            Jaar afsluiten
          </Button>
        </div>
      )}
      {asking && (
        <div role="alertdialog" aria-label={`Jaar ${year} afsluiten`} className="flex flex-col gap-3 border-y border-rule py-4" data-testid="close-year-confirm">
          <p className="text-sm">Boekjaar {year} afsluiten? {company ? 'Het resultaat wordt naar overgedragen winst of verlies geboekt' : 'Het resultaat en de privérekeningen worden naar eigen vermogen geboekt'} en het hele jaar gaat op slot. Dit kan in de app niet ongedaan worden gemaakt.</p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Button
              type="button"
              disabled={pending}
              onClick={() => {
                setError(null);
                run(async () => {
                  const r = await closeYearAction(year);
                  if (r.ok) {
                    setAsking(false);
                    router.refresh();
                  } else setError(r.error);
                });
              }}
            >
              Ja, jaar afsluiten
            </Button>
            <Button type="button" variant="link" className="px-0" onClick={() => setAsking(false)}>
              Annuleren
            </Button>
          </div>
        </div>
      )}
      <FormError error={error} />
    </div>
  );
}

export function SetFiledOnButton({ vatReturnId, quarter }: { vatReturnId: string; quarter: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [filedOn, setFiledOn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  if (!open) {
    return (
      <div>
        <Button type="button" variant="outline" onClick={() => setOpen(true)} data-testid={`set-filed-on-${quarter}`}>
          Aangiftedatum vastleggen
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid={`filed-on-form-${quarter}`}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`filed-on-${quarter}`}>Aangifte ingediend op</Label>
        <Input id={`filed-on-${quarter}`} type="date" value={filedOn} onChange={(e) => setFiledOn(e.target.value)} className="w-44" />
        <p className="text-xs text-muted-foreground">Dit kan één keer en pas na afloop van het kwartaal.</p>
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Button
          type="button"
          disabled={pending || !filedOn}
          onClick={() => {
            setError(null);
            run(async () => {
              const r = await setFiledOnAction(vatReturnId, filedOn);
              if (r.ok) router.refresh();
              else setError(r.error);
            });
          }}
        >
          Vastleggen
        </Button>
        <Button type="button" variant="link" className="px-0" onClick={() => setOpen(false)}>
          Annuleren
        </Button>
      </div>
      <FormError error={error} />
    </div>
  );
}
