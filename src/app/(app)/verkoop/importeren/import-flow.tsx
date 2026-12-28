'use client';

import Link from 'next/link';
import { useRef, useState, useTransition } from 'react';
import { Field, FormError } from '@/components/form-bits';
import { Money } from '@/components/money';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateNl, signedAmount } from '@/core/sales-invoice';
import type { ErrorDetail } from '@/lib/action';
import type { SalesImportPreview, SalesImportResult, SalesImportRow } from '@/services/belgium/sales-import';
import { type ImportOptions, confirmImport, previewImport } from './actions';

type Option = { id: string; label: string };
const TREATMENTS: Record<SalesImportRow['treatment'], string> = { reference: 'Bewaren', open: 'Bewaren, nog open', booked: 'Boeken', existing: 'Staat er al', refused: 'Geweigerd' };
const NO_OPTIONS: ImportOptions = { mapping: null, revenueAccountId: '', zeroVatCode: '' };

const euros = (cents: number) => `${Math.trunc(cents / 100)},${String(cents % 100).padStart(2, '0')}`;
/** What can be chosen: not a refused row, and a known one only for its PDF. */
const selectable = (r: SalesImportRow) => r.number !== null && r.treatment !== 'refused' && (r.treatment !== 'existing' || r.hasPdf);
const inOldBooks = (r: SalesImportRow) => r.treatment === 'reference' || r.treatment === 'open';

export function ImportFlow({ columns, revenueAccounts, openAccounts, zeroVatCodes }: { columns: { key: string; label: string }[]; revenueAccounts: (Option & { code: string })[]; openAccounts: (Option & { code: string })[]; zeroVatCodes: Option[] }) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [options, setOptions] = useState<ImportOptions>(NO_OPTIONS);
  const [preview, setPreview] = useState<SalesImportPreview | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Record<string, string>>({});
  const [openAccountId, setOpenAccountId] = useState(openAccounts.find((a) => a.code === '400900')?.id ?? '');
  const [result, setResult] = useState<SalesImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [asking, setAsking] = useState(false);
  const [pending, run] = useTransition();

  const formOf = (list: File[]) => {
    const form = new FormData();
    for (const f of list) form.append('files', f);
    return form;
  };
  function fail(r: { error: string; details?: ErrorDetail[] }) {
    setError(r.error);
    setDetails(r.details);
  }

  function load(list: File[], next: ImportOptions) {
    setError(null);
    setDetails(undefined);
    setAsking(false);
    setOptions(next);
    run(async () => {
      const r = await previewImport(formOf(list), next);
      if (!r.ok) return fail(r);
      setPreview(r.data);
      setChosen(new Set(r.data.rows.filter((x) => selectable(x) && !x.attention).map((x) => x.number!)));
      setOpen(Object.fromEntries(r.data.rows.filter((x) => x.treatment === 'open').map((x) => [x.number!, euros(x.openCents)])));
    });
  }
  function onFiles(list: File[]) {
    if (list.length === 0) return;
    setResult(null);
    setPreview(null);
    setFiles(list);
    load(list, NO_OPTIONS);
  }
  function restart() {
    setPreview(null);
    setFiles([]);
    setError(null);
    setDetails(undefined);
    if (input.current) input.current.value = '';
  }
  function confirm() {
    if (!preview) return;
    setError(null);
    setDetails(undefined);
    run(async () => {
      const old = new Set(preview.rows.filter(inOldBooks).map((r) => r.number!));
      const r = await confirmImport(formOf(files), options, { token: preview.token, numbers: [...chosen], open: Object.fromEntries(Object.entries(open).filter(([n]) => chosen.has(n) && old.has(n))), openAccountId });
      setAsking(false);
      if (!r.ok) return fail(r);
      setResult(r.data);
      restart();
    });
  }

  const rows = preview?.rows ?? [];
  const pickable = rows.filter(selectable);
  const blocked = (preview?.blockers.length ?? 0) > 0;
  const refused = rows.filter((r) => r.treatment === 'refused').length;
  const anyOpen = rows.some((r) => inOldBooks(r) && chosen.has(r.number!) && /[1-9]/.test(open[r.number!] ?? ''));
  const anyBooked = rows.some((r) => r.treatment === 'booked');
  const anyWithoutVat = rows.some((r) => r.vatCents === 0 && r.totalCents > 0);

  return (
    <div className="flex flex-col gap-6 text-sm">
      <section className="flex max-w-2xl flex-col gap-4 border-t border-rule pt-5">
        <p>Kies e-facturen (UBL), of één tabel met een factuur per rij (csv of Excel, met titels op de eerste rij). Kies de pdf’s er meteen bij: Daelder zoekt de factuur bij elke pdf aan het factuurnummer in de bestandsnaam.</p>
        <Field label="Bestanden" htmlFor="import-files" hint="Samen tot 20 MB. Je ziet eerst een voorbeeld, er wordt nog niets bewaard.">
          <Input id="import-files" ref={input} type="file" multiple accept=".xml,.csv,.txt,.xlsx,.pdf" disabled={pending} onChange={(e) => onFiles([...(e.target.files ?? [])])} />
        </Field>
        {pending && !preview && <p className="text-muted-foreground" role="status">Bestanden worden gelezen...</p>}
      </section>

      <FormError error={error} details={details} />

      {result && (
        <Alert data-testid="import-result">
          <AlertTitle>Ingelezen</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-5">
              <li>{result.reference} betaald, bewaard zonder boeking</li>
              <li>{result.open} nog open{result.openEntryId && <>, gekoppeld met een <Link className="underline underline-offset-4" href={`/memoriaal/${result.openEntryId}`}>memoriaalboeking</Link></>}</li>
              <li>{result.booked} geboekt</li>
              <li>{result.pdfs} pdf’s en {result.contactsCreated} nieuwe klanten</li>
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {preview && (
        <div className="flex flex-col gap-6" data-testid="import-preview">
          {preview.blockers.length > 0 && (
            <Alert variant="destructive" data-testid="preview-blockers">
              <AlertTitle>Inlezen kan nog niet</AlertTitle>
              <AlertDescription><ul className="list-disc pl-5">{preview.blockers.map((b) => <li key={b}>{b}</li>)}</ul></AlertDescription>
            </Alert>
          )}
          {preview.warnings.length > 0 && (
            <Alert data-testid="preview-warnings">
              <AlertTitle>Let op</AlertTitle>
              <AlertDescription><ul className="list-disc pl-5">{preview.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription>
            </Alert>
          )}

          {preview.table && (
            <details open={preview.table && rows.length === 0} className="border-t border-rule pt-5">
              <summary className="mb-3 cursor-pointer underline underline-offset-4">Kolommen van {preview.table.filename}</summary>
              <div className="grid gap-3 @2xl/main:grid-cols-3" data-testid="column-mapping">
                {columns.map((c) => (
                  <Field key={c.key} label={c.label} htmlFor={`column-${c.key}`}>
                    <NativeSelect
                      id={`column-${c.key}`}
                      disabled={pending}
                      value={(preview.table!.mapping as Record<string, number>)[c.key] ?? ''}
                      onChange={(e) => {
                        const mapping: Record<string, number> = { ...preview.table!.mapping };
                        if (e.target.value === '') delete mapping[c.key];
                        else mapping[c.key] = Number(e.target.value);
                        load(files, { ...options, mapping });
                      }}
                    >
                      <option value="">Staat er niet in</option>
                      {preview.table!.header.map((h, i) => <option key={i} value={i}>{h || `Kolom ${i + 1}`}</option>)}
                    </NativeSelect>
                  </Field>
                ))}
              </div>
            </details>
          )}

          {(anyBooked || anyWithoutVat || anyOpen) && (
            <div className="grid gap-3 @2xl/main:grid-cols-3">
              {anyBooked && (
                <Field label="Omzetrekening" htmlFor="import-revenue" hint="Voor de facturen die geboekt worden.">
                  <NativeSelect id="import-revenue" disabled={pending} value={options.revenueAccountId || (revenueAccounts.find((a) => a.code === '700000')?.id ?? '')} onChange={(e) => load(files, { ...options, revenueAccountId: e.target.value })}>
                    {revenueAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  </NativeSelect>
                </Field>
              )}
              {anyWithoutVat && (
                <Field label="Facturen zonder btw" htmlFor="import-zero" hint="Waarom ze geen btw hebben, als het bestand dat niet zegt.">
                  <NativeSelect id="import-zero" disabled={pending} value={options.zeroVatCode} onChange={(e) => load(files, { ...options, zeroVatCode: e.target.value })}>
                    <option value="">Kies</option>
                    {zeroVatCodes.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </NativeSelect>
                </Field>
              )}
              {anyOpen && (
                <Field label="Openstaand volgens de beginbalans" htmlFor="import-open-account" hint="Van deze rekening gaan de open bedragen naar Handelsdebiteuren.">
                  <NativeSelect id="import-open-account" disabled={pending} value={openAccountId} onChange={(e) => setOpenAccountId(e.target.value)}>
                    <option value="">Kies</option>
                    {openAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  </NativeSelect>
                </Field>
              )}
            </div>
          )}

          {preview.years.length > 0 && (
            <section className="flex flex-col gap-3 border-t border-rule pt-5">
              <h2 className="text-lg">Totalen per jaar</h2>
              <p className="text-muted-foreground">Vergelijk ze met je vorige programma. Geweigerde facturen tellen niet mee.</p>
              <Table data-testid="import-years">
                <TableHeader><TableRow><TableHead>Jaar</TableHead><TableHead className="text-right">Facturen</TableHead><TableHead className="text-right">Creditnota’s</TableHead><TableHead className="text-right max-md:hidden">Zonder btw (EUR)</TableHead><TableHead className="text-right max-md:hidden">Btw (EUR)</TableHead><TableHead className="text-right">Totaal (EUR)</TableHead></TableRow></TableHeader>
                <TableBody>
                  {preview.years.map((y) => (
                    <TableRow key={y.year}>
                      <TableCell>{y.year}</TableCell><TableCell className="text-right tabular-nums">{y.invoices}</TableCell><TableCell className="text-right tabular-nums">{y.creditNotes}</TableCell>
                      <TableCell className="text-right max-md:hidden"><Money cents={y.subtotalCents} bare /></TableCell><TableCell className="text-right max-md:hidden"><Money cents={y.vatCents} bare /></TableCell><TableCell className="text-right"><Money cents={y.totalCents} bare /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}

          {rows.length > 0 && (
            <section className="flex flex-col gap-3 border-t border-rule pt-5">
              <h2 className="text-lg">Facturen</h2>
              <p className="text-muted-foreground">
                {preview.bookkeepingStart && <>Je boekhouding in Daelder begint op {formatDateNl(preview.bookkeepingStart)}. Oudere facturen worden bewaard zonder boeking, want hun omzet en btw staan al in je vorige boekhouding. </>}
                Vul bij een oude factuur in wat de klant nog moet betalen.
              </p>
              <Table data-testid="import-rows">
                <TableHeader>
                  <TableRow>
                    <TableHead><Choice type="checkbox" aria-label="Alles kiezen" disabled={pickable.length === 0} checked={pickable.length > 0 && pickable.every((r) => chosen.has(r.number!))} onChange={(e) => setChosen(new Set(e.target.checked ? pickable.map((r) => r.number!) : []))} /></TableHead>
                    <TableHead>Factuur</TableHead>
                    <TableHead>Klant</TableHead>
                    <TableHead className="text-right">Totaal (EUR)</TableHead>
                    <TableHead className="text-right">Nog open (EUR)</TableHead>
                    <TableHead>Wat gebeurt er</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r, i) => (
                    <TableRow key={`${r.source}-${i}`} data-testid="import-row">
                      <TableCell className="align-top">
                        {selectable(r) && (
                          <Choice
                            type="checkbox"
                            aria-label={`Factuur ${r.number} kiezen`}
                            checked={chosen.has(r.number!)}
                            onChange={(e) => {
                              const next = new Set(chosen);
                              if (e.target.checked) next.add(r.number!);
                              else next.delete(r.number!);
                              setChosen(next);
                            }}
                          />
                        )}
                      </TableCell>
                      <TableCell className="align-top whitespace-normal">
                        <span className="font-medium">{r.number ?? r.source}</span>
                        <span className="block text-xs text-muted-foreground">{r.invoiceDate && formatDateNl(r.invoiceDate)}{r.kind === 'credit_note' && ' creditnota'}</span>
                      </TableCell>
                      <TableCell className="align-top whitespace-normal">{r.customer ?? '-'}{r.newContact && r.treatment !== 'refused' && <span className="block text-xs text-muted-foreground">Nieuwe klant</span>}</TableCell>
                      <TableCell className="text-right align-top">{r.kind ? <Money cents={signedAmount(r.kind, r.totalCents)} bare /> : '-'}</TableCell>
                      <TableCell className="text-right align-top">
                        {inOldBooks(r) && <Input aria-label={`Nog open van factuur ${r.number}`} inputMode="decimal" className="ml-auto w-28 text-right" placeholder="0,00" value={open[r.number!] ?? ''} onChange={(e) => setOpen((o) => ({ ...o, [r.number!]: e.target.value }))} />}
                      </TableCell>
                      <TableCell className="align-top whitespace-normal">
                        <span className="flex flex-wrap gap-1"><Badge variant={r.treatment === 'refused' ? 'destructive' : 'outline'}>{TREATMENTS[r.treatment === 'refused' || !inOldBooks(r) ? r.treatment : /[1-9]/.test(open[r.number!] ?? '') ? 'open' : 'reference']}</Badge>{r.hasPdf && <Badge variant="outline">Pdf</Badge>}</span>
                        {r.reason && <span className="mt-1 block text-xs">{r.reason}</span>}
                        {r.notes.map((n) => <span key={n} className={`mt-1 block text-xs ${r.attention ? 'text-destructive' : 'text-muted-foreground'}`}>{n}</span>)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}

          <section className="flex flex-col gap-3 border-t border-rule pt-5">
            <p>
              Een ingelezen factuur kan je niet meer wijzigen of verwijderen.
              {refused > 0 && ` ${refused === 1 ? 'Eén factuur wordt' : `${refused} facturen worden`} niet ingelezen, met de reden erbij.`}
            </p>
            {!asking && (
              <div className="flex flex-wrap gap-2.5">
                <Button type="button" data-testid="import-confirm" disabled={blocked || pending || chosen.size === 0} onClick={() => setAsking(true)}>{pending ? 'Bezig...' : `${chosen.size} inlezen`}</Button>
                <Button type="button" variant="outline" disabled={pending} onClick={restart}>Andere bestanden kiezen</Button>
              </div>
            )}
            {asking && (
              <div role="alertdialog" aria-label="Inlezen bevestigen" className="flex flex-wrap items-center gap-2.5 border-y border-rule py-4">
                <span>{chosen.size === 1 ? 'Deze factuur' : `Deze ${chosen.size} facturen`} nu inlezen?</span>
                <Button type="button" disabled={pending} onClick={confirm}>{pending ? 'Bezig...' : 'Ja, inlezen'}</Button>
                <Button type="button" variant="outline" disabled={pending} onClick={() => setAsking(false)}>Annuleren</Button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
