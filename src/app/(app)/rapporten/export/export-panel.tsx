'use client';

import { useState, useTransition } from 'react';
import { FormError, FormSuccess } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import type { ExportKind } from '@/services/export';
import { startExport } from './actions';

export function ExportPanel({ years, defaultYear, withVat, resultTitle, belgian = false }: { years: number[]; defaultYear: number; withVat: boolean; resultTitle: string; belgian?: boolean }) {
  const [year, setYear] = useState(defaultYear);
  // A year that has not started has no books; `defaultYear` is this year.
  const auditYears = years.filter((y) => y <= defaultYear);
  const [auditYear, setAuditYear] = useState(auditYears.includes(defaultYear - 1) ? defaultYear - 1 : defaultYear);
  const [notices, setNotices] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const [, run] = useTransition();

  function go(kind: ExportKind) {
    setError(null);
    setDone(null);
    setNotices([]);
    setBusy(kind);
    run(async () => {
      const chosenYear = kind === 'year_overview_pdf' ? year : kind === 'auditfile_xaf' || kind === 'year_workbook_xlsx' ? auditYear : undefined;
      const r = await startExport(kind, chosenYear, crypto.randomUUID());
      setBusy(null);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setDone(`${r.data.filename} wordt gedownload.`);
      setNotices(r.data.notices ?? []);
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
        <p className="text-sm text-muted-foreground">Facturen, bonnen en bankbestanden zoals ze zijn bewaard, met een overzichtslijst. Is van een definitieve verkoopfactuur nog geen pdf gemaakt, dan gebeurt dat eerst. Dat kan een halve minuut duren.</p>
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
              ? `${resultTitle}, balans per 31 december en de btw per kwartaal.`
              : `${resultTitle} en de balans per 31 december.`}</p>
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
      {/* The auditfile is Dutch: the format of the Belastingdienst. */}
      {!belgian && (
        <section className="flex flex-col gap-3 border-t border-rule pt-4 pb-8">
          <h2 className="text-lg">Auditfile (XAF 4.0)</h2>
          <p className="text-sm text-muted-foreground">
            Een bestand met de boekhouding van een boekjaar (beginbalans, alle boekingen, {withVat ? 'relaties, btw-codes en rekeningen' : 'relaties en rekeningen'}) voor je accountant, de Belastingdienst
            of een ander boekhoudpakket. Een jaar dat nog niet is afgesloten, kan nog veranderen.
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-2">
              {/* Not "Boekjaar": label lookups match on a part of the text, and "Jaar" above must stay the only one. */}
              <Label htmlFor="export-audit-year">Periode</Label>
              <NativeSelect id="export-audit-year" value={auditYear} onChange={(e) => setAuditYear(Number(e.target.value))} className="w-28">
                {auditYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => go('auditfile_xaf')}>
              {busy === 'auditfile_xaf' ? 'Bezig...' : 'Auditfile downloaden'}
            </Button>
          </div>
        </section>
      )}
      {/* For the accountant of a Belgian administration (BE82). */}
      {belgian && (
        <section className="flex flex-col gap-3 border-t border-rule pt-4 pb-8">
          <h2 className="text-lg">Boekhouding als Excel</h2>
          <p className="text-sm text-muted-foreground">Een werkboek met de kolommenbalans, het grootboek, het journaal, de klanten en de leveranciers van een jaar, voor je boekhouder. Een jaar dat nog niet is afgesloten, kan nog veranderen.</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="export-workbook-year">Periode</Label>
              <NativeSelect id="export-workbook-year" value={auditYear} onChange={(e) => setAuditYear(Number(e.target.value))} className="w-28">
                {auditYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => go('year_workbook_xlsx')}>
              {busy === 'year_workbook_xlsx' ? 'Bezig...' : 'Excel downloaden'}
            </Button>
          </div>
        </section>
      )}
      <FormError error={error} />
      <FormSuccess message={done} />
      {notices.length > 0 && (
        <Alert role="status" className="mt-3" data-testid="export-notices">
          <AlertDescription>
            {notices.map((n) => (
              <p key={n}>{n}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
