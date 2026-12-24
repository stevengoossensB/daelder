'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { startIntervatExport } from '../export/actions';
import { type PeriodRef, closeVatPeriodAction, closeYearAction, setFiledOnAction } from './actions';

const idOf = (p: PeriodRef) => `${p.kind === 'month' ? 'm' : 'k'}${p.number}`;

export function ClosePeriodButton({ period, label, canClose, payableLabel }: { period: PeriodRef; label: string; canClose: boolean; payableLabel: string }) {
  const id = idOf(period);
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
          <Button type="button" variant={canClose ? 'default' : 'outline'} disabled={!canClose || pending} onClick={() => setAsking(true)} data-testid={`close-period-${id}`}>
            Periode afsluiten
          </Button>
        </div>
      )}
      {asking && (
        <div role="alertdialog" aria-label={`${label} afsluiten`} className="flex flex-col gap-3 border-y border-rule py-4" data-testid={`close-period-confirm-${id}`}>
          <p className="text-sm">
            {label} afsluiten? De aangifte ({payableLabel}) wordt vastgelegd, de afsluitpost wordt geboekt en de periode gaat op slot voor boekingen met btw. Dit kan in de app niet ongedaan worden gemaakt.
          </p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`filed-${id}`}>Aangifte gedaan op (optioneel)</Label>
            <Input id={`filed-${id}`} type="date" value={filedOn} onChange={(e) => setFiledOn(e.target.value)} className="w-44" />
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Button
              type="button"
              disabled={pending}
              onClick={() => {
                setError(null);
                run(async () => {
                  const r = await closeVatPeriodAction(period, filedOn || null);
                  if (r.ok) {
                    setAsking(false);
                    router.refresh();
                  } else setError(r.error);
                });
              }}
            >
              Ja, periode afsluiten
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

export function CloseYearButton({ year, disabled, company }: { year: number; disabled: boolean; company: boolean }) {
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
          <p className="text-sm">Boekjaar {year} afsluiten? {company ? 'Het resultaat wordt naar overgedragen winst of verlies geboekt' : 'Het resultaat en de privérekeningen worden naar het kapitaal geboekt'} en het hele jaar gaat op slot. Dit kan in de app niet ongedaan worden gemaakt.</p>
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

export function SetFiledOnButton({ vatReturnId, period }: { vatReturnId: string; period: PeriodRef }) {
  const id = idOf(period);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [filedOn, setFiledOn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  if (!open) {
    return (
      <div>
        <Button type="button" variant="outline" onClick={() => setOpen(true)} data-testid={`set-filed-on-${id}`}>
          Aangiftedatum vastleggen
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid={`filed-on-form-${id}`}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`filed-on-${id}`}>Aangifte ingediend op</Label>
        <Input id={`filed-on-${id}`} type="date" value={filedOn} onChange={(e) => setFiledOn(e.target.value)} className="w-44" />
        <p className="text-xs text-muted-foreground">Dit kan één keer en pas na afloop van de periode.</p>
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

/** The files the user uploads to Intervat for a closed period (BE12). */
export function IntervatButtons({ period, credit, lastOfYear, hasIntra }: { period: PeriodRef; credit: boolean; lastOfYear: boolean; hasIntra: boolean }) {
  const id = idOf(period);
  const [askRefund, setAskRefund] = useState(false);
  const [noClients, setNoClients] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const ref = { year: period.year, ...(period.kind === 'month' ? { month: period.number } : { quarter: period.number }) };

  function download(kind: 'intervat_vat_return' | 'intervat_intra_listing') {
    setError(null);
    run(async () => {
      const options = kind === 'intervat_vat_return' ? { ...ref, askRefund, noClientListing: noClients } : ref;
      const r = await startIntervatExport(kind, options, crypto.randomUUID());
      if (r.ok) window.location.assign(r.data.downloadUrl);
      else setError(r.error);
    });
  }

  return (
    <div className="flex flex-col gap-2 text-sm" data-testid={`intervat-${id}`}>
      <p className="font-medium">Bestanden voor Intervat</p>
      {credit && (
        <label className="flex min-h-8 items-center gap-2">
          <input type="checkbox" className="size-4" checked={askRefund} onChange={(e) => setAskRefund(e.target.checked)} />
          Teruggaaf vragen van het tegoed
        </label>
      )}
      {lastOfYear && (
        <label className="flex min-h-8 items-center gap-2">
          <input type="checkbox" className="size-4" checked={noClients} onChange={(e) => setNoClients(e.target.checked)} />
          Er zijn geen klanten voor de klantenlisting
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={() => download('intervat_vat_return')}>
          Btw-aangifte (xml)
        </Button>
        {hasIntra && (
          <Button type="button" variant="outline" disabled={pending} onClick={() => download('intervat_intra_listing')}>
            Intracommunautaire opgave (xml)
          </Button>
        )}
      </div>
      <FormError error={error} />
    </div>
  );
}
