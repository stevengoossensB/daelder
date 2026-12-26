'use client';

import { useState, useTransition } from 'react';
import { FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import type { ExportKind } from '@/services/export';
import { startExport } from './actions';

export function ExportPanel({ years, defaultYear, withVat, belgian = false }: { years: number[]; defaultYear: number; withVat: boolean; belgian?: boolean }) {
  const [year, setYear] = useState(defaultYear);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const [, run] = useTransition();

  function go(kind: ExportKind) {
    setError(null);
    setDone(null);
    setBusy(kind);
    run(async () => {
      const r = await startExport(kind, kind === 'year_overview_pdf' ? year : undefined, crypto.randomUUID());
      setBusy(null);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setDone(`${r.data.filename} wordt gedownload.`);
      window.location.assign(r.data.downloadUrl);
    });
  }

  return (
    <div className="flex max-w-3xl flex-col">
      <section className="flex flex-col gap-3 border-t border-rule pt-4 pb-8">
        <h2 className="text-lg">Alle tabellen als CSV</h2>
        <p className="text-sm text-muted-foreground">Elke tabel van deze administratie als csv-bestand, samen in een zip.</p>
        <div>
          <Button type="button" variant="outline" disabled={busy !== null} onClick={() => go('tables_csv')}>
            {busy === 'tables_csv' ? 'Bezig...' : 'Alle tabellen als CSV (zip)'}
          </Button>
        </div>
      </section>
      <section className="flex flex-col gap-3 border-t border-rule pt-4 pb-8">
        <h2 className="text-lg">Alle documenten</h2>
        <p className="text-sm text-muted-foreground">Facturen, bonnen en bankbestanden zoals ze zijn bewaard, met een overzichtslijst.</p>
        <div>
          <Button type="button" variant="outline" disabled={busy !== null} onClick={() => go('documents_zip')}>
            {busy === 'documents_zip' ? 'Bezig...' : 'Alle documenten als zip'}
          </Button>
        </div>
      </section>
      <section className="flex flex-col gap-3 border-t border-rule pt-4 pb-8">
        <h2 className="text-lg">Jaaroverzicht</h2>
        <p className="text-sm text-muted-foreground">{belgian
            ? 'Winst en verlies, balans per 31 december en de btw per aangifteperiode. De bestanden voor Intervat staan bij Periodes en bij de Klantenlisting.'
            : withVat
              ? 'Winst en verlies, balans per 31 december en de btw per kwartaal.'
              : 'Winst en verlies en de balans per 31 december.'}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="export-year">Jaar</Label>
            <NativeSelect id="export-year" value={year} onChange={(e) => setYear(Number(e.target.value))} className="w-28">
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Button type="button" variant="outline" disabled={busy !== null} onClick={() => go('year_overview_pdf')}>
            {busy === 'year_overview_pdf' ? 'Bezig...' : 'Jaaroverzicht als pdf'}
          </Button>
        </div>
      </section>
      <FormError error={error} />
      <FormSuccess message={done} />
    </div>
  );
}
