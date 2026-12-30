'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useEarlyInput } from '@/components/ui/early-input';
import { CheckIcon } from '@/components/icons';
import { formatDateNl } from '@/core/sales-invoice';
import { type ImportOutcome, importFile } from './actions';

const MAX_BYTES = 10 * 1024 * 1024;
const BELGIAN_FORMATS = 'CODA, CAMT.053 (xml of zip), csv, Excel van Argenta of Pleo, of pdf van je Belfius-kredietkaart';
const BELGIAN_HINT = 'Sleep je bankbestanden hierheen: CODA, CAMT.053 (xml of zip), csv van KBC/CBC, Belfius, ING of bunq, Excel van Argenta, de export van Pleo, of de pdf-uitgavenstaat van je Belfius-kredietkaart (maximaal 10 MB per bestand).';

/** With more files than this, the round shows one total instead of a block per file. */
const MAX_LISTED = 5;

type Warning = NonNullable<ImportOutcome['result']>['warnings'][number];

/**
 * `round`: on "Bank bijwerken", which says less: one line per file, or one for many files. The balance of each account
 * says how things stand now, so the warning about that from the moment of one file is left out (B220).
 */
export function ImportArea({ round = false, belgian = false }: { round?: boolean; belgian?: boolean }) {
  const router = useRouter();
  const [dragging, setDragging] = useState(false);
  const [outcomes, setOutcomes] = useState<ImportOutcome[]>([]);
  const [fileCount, setFileCount] = useState(0);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const inputRef = useEarlyInput(input, {});

  function upload(files: FileList | File[] | null | undefined) {
    // In the order of the names, so that files with a date in their name go in oldest first.
    const list = files ? Array.from(files).sort((a, b) => a.name.localeCompare(b.name, 'nl', { numeric: true })) : [];
    if (list.length === 0) return;
    setOutcomes([]);
    setFileCount(list.length);
    start(async () => {
      const done: ImportOutcome[] = [];
      for (const file of list) {
        if (file.size > MAX_BYTES) {
          done.push({ filename: file.name, result: null, error: 'Het bestand is groter dan 10 MB.' });
          continue;
        }
        const data = new FormData();
        data.set('file', file);
        done.push(...(await importFile(data)));
        setOutcomes([...done]);
      }
      router.refresh();
    });
  }

  const summed = round && fileCount > MAX_LISTED;
  const warningsOf = (o: ImportOutcome) => (o.result?.warnings ?? []).filter((w) => !round || w.code !== 'continuity_mismatch');

  return (
    <div className="flex flex-col gap-3">
      <div
        data-testid="import-area"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          upload(e.dataTransfer.files);
        }}
        className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border border-dashed p-4 transition-colors ${dragging ? 'border-rule bg-muted' : 'border-input'}`}
      >
        {pending ? (
          <p className="text-sm text-muted-foreground">Bezig met importeren...</p>
        ) : round ? (
          <p className="flex flex-col">
            <span>Sleep je bankbestand hierheen</span>
            <span className="text-xs text-muted-foreground">{belgian ? BELGIAN_FORMATS : 'Zip, xml, of csv van ING of bunq'}</span>
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{belgian ? BELGIAN_HINT : 'Sleep een bankbestand hierheen: CAMT.053 (xml of zip), of csv van ING of bunq, maximaal 10 MB.'}</p>
        )}
        <Button type="button" variant="outline" disabled={pending} onClick={() => input.current?.click()}>Bestand kiezen</Button>
        <input
          ref={inputRef}
          data-testid="import-input"
          aria-label="Bankbestand importeren"
          className="sr-only"
          type="file"
          multiple
            // CODA files have many extensions (.cod, .cd2, a number), so a Belgian administration can pick any file.
            accept={belgian ? undefined : '.csv,.xml,.zip,text/csv,text/xml,application/xml,application/zip,application/x-zip-compressed'}
          disabled={pending}
          tabIndex={-1}
          onChange={(e) => {
            upload(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      <div className="flex flex-col gap-3" data-testid="import-results" aria-live="polite">
        {summed && <Summary outcomes={outcomes} warningsOf={warningsOf} />}
        {outcomes.map((o, i) => {
          if (summed && !o.error) return null;
          const warnings = warningsOf(o);
          if (round && o.result) return <Line key={`${o.filename}-${i}`} testId="import-result" title={o.iban ? `${o.filename}, rekening ${o.iban}` : o.filename} results={[o.result]} warnings={warnings} />;
          return (
            <Alert key={`${o.filename}-${i}`} variant={o.error ? 'destructive' : 'default'} data-testid={o.error ? 'import-error' : 'import-result'}>
              <AlertDescription className="min-w-0 wrap-anywhere">
                <p className="font-medium">
                  {o.filename}
                  {o.iban && `, rekening ${o.iban}`}
                </p>
                {o.error && <p>{o.error}</p>}
                {o.result && (
                  <>
                    <p>
                      Periode {formatDateNl(o.result.periodStart)} t/m {formatDateNl(o.result.periodEnd)}
                      {o.result.bankAccountCreated ? ' (nieuwe bankrekening aangemaakt)' : ''}
                    </p>
                    <Counts inserted={o.result.insertedCount} duplicate={o.result.duplicateCount} skipped={o.result.skippedCount} />
                    {warnings.length > 0 && <Warnings items={warnings} />}
                  </>
                )}
              </AlertDescription>
            </Alert>
          );
        })}
      </div>
    </div>
  );
}

function Counts({ inserted, duplicate, skipped }: { inserted: number; duplicate: number; skipped: number }) {
  return (
    <ul className="mt-1 flex flex-wrap gap-x-4" data-testid="import-counts">
      <li><span data-testid="count-new">{inserted}</span> nieuw</li>
      <li><span data-testid="count-duplicate">{duplicate}</span> dubbel</li>
      <li><span data-testid="count-skipped">{skipped}</span> overgeslagen</li>
    </ul>
  );
}

function Warnings({ items }: { items: Warning[] }) {
  return (
    <ul className="mt-1 list-disc pl-5" data-testid="import-warnings">
      {items.map((w, j) => (
        <li key={`${w.code}-${j}`} data-code={w.code} className={w.code === 'locked_period' || w.code === 'vat_period_closed' ? 'text-warning' : undefined}>
          {w.code === 'locked_period' && <strong>Afgesloten periode: </strong>}
          {w.code === 'vat_period_closed' && <strong>Btw afgesloten: </strong>}
          {w.message}
        </li>
      ))}
    </ul>
  );
}

/** What came of one or more files, in one line; zeros are left out. Warnings stay whole. */
function Line({ testId, title, results, warnings }: { testId: string; title: string; results: NonNullable<ImportOutcome['result']>[]; warnings: Warning[] }) {
  const sum = (key: 'insertedCount' | 'duplicateCount' | 'skippedCount') => results.reduce((n, r) => n + r[key], 0);
  const counts = [
    { id: 'count-new', n: sum('insertedCount'), label: 'nieuw' },
    { id: 'count-duplicate', n: sum('duplicateCount'), label: 'dubbel' },
    { id: 'count-skipped', n: sum('skippedCount'), label: 'overgeslagen' },
  ].filter((c) => c.n > 0);
  return (
    <div className="flex items-start gap-2 text-sm" data-testid={testId}>
      <CheckIcon className="mt-px text-success" />
      <div className="min-w-0 wrap-anywhere">
        <p>
          <span className="font-semibold">{title}</span>:{' '}
          {counts.length === 0
            ? 'geen nieuwe transacties'
            : counts.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && ', '}
                  <span data-testid={c.id}>{c.n}</span> {c.label}
                </span>
              ))}
        </p>
        {warnings.length > 0 && <Warnings items={warnings} />}
      </div>
    </div>
  );
}

/** One line for many files, with the warnings, each message once. Errors keep their own block. */
function Summary({ outcomes, warningsOf }: { outcomes: ImportOutcome[]; warningsOf: (o: ImportOutcome) => Warning[] }) {
  const done = outcomes.flatMap((o) => (o.result ? [o.result] : []));
  if (done.length === 0) return null;
  const warnings = [...new Map(outcomes.flatMap(warningsOf).map((w) => [w.message, w])).values()];
  return <Line testId="import-summary" title={done.length === 1 ? '1 bestand' : `${done.length} bestanden`} results={done} warnings={warnings} />;
}
