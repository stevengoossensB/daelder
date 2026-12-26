'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useEarlyInput } from '@/components/ui/early-input';
import { formatDateNl } from '@/core/sales-invoice';
import { type ImportOutcome, importFile } from './actions';

const MAX_BYTES = 10 * 1024 * 1024;
const HINT = 'Sleep een bankbestand hierheen (CAMT.053 xml of ING-csv, maximaal 10 MB).';
const BELGIAN_HINT = 'Sleep je bankbestanden hierheen: CODA, CAMT.053, csv van KBC/CBC, Belfius of ING, Excel van Argenta, de export van Pleo, of de pdf-uitgavenstaat van je Belfius-kredietkaart (maximaal 10 MB per bestand).';

export function ImportArea({ belgian = false }: { belgian?: boolean }) {
  const router = useRouter();
  const [dragging, setDragging] = useState(false);
  const [outcomes, setOutcomes] = useState<ImportOutcome[]>([]);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const inputRef = useEarlyInput(input, {});

  function upload(files: FileList | File[] | null | undefined) {
    const list = files ? Array.from(files) : [];
    if (list.length === 0) return;
    setOutcomes([]);
    start(async () => {
      const done: ImportOutcome[] = [];
      for (const file of list) {
        if (file.size > MAX_BYTES) {
          done.push({ filename: file.name, result: null, error: 'Het bestand is groter dan 10 MB.' });
          continue;
        }
        const data = new FormData();
        data.set('file', file);
        done.push(await importFile(data));
        setOutcomes([...done]);
      }
      router.refresh();
    });
  }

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
        <p className="text-sm text-muted-foreground">{pending ? 'Bezig met importeren...' : belgian ? BELGIAN_HINT : HINT}</p>
        <Button type="button" variant="outline" disabled={pending} onClick={() => input.current?.click()}>Bestand kiezen</Button>
        <input
          ref={inputRef}
          data-testid="import-input"
          aria-label="Bankbestand importeren"
          className="sr-only"
          type="file"
          multiple
          // CODA files have many extensions (.cod, .cd2, a number), so a Belgian administration can pick any file.
          accept={belgian ? undefined : '.csv,.xml,text/csv,text/xml,application/xml'}
          disabled={pending}
          tabIndex={-1}
          onChange={(e) => {
            upload(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      <div className="flex flex-col gap-3" data-testid="import-results" aria-live="polite">
        {outcomes.map((o, i) => (
          <Alert key={`${o.filename}-${i}`} variant={o.error ? 'destructive' : 'default'} data-testid={o.error ? 'import-error' : 'import-result'}>
            <AlertDescription>
              <p className="font-medium">{o.filename}</p>
              {o.error && <p>{o.error}</p>}
              {o.result && [o.result, ...(o.result.otherAccounts ?? [])].map((r) => (
                <div key={r.importId} data-testid="import-account">
                  {'accountIban' in r && <p className="mt-2 font-medium">{r.accountIban}</p>}
                  <p>
                    Periode {formatDateNl(r.periodStart)} t/m {formatDateNl(r.periodEnd)}
                    {r.bankAccountCreated ? ' (nieuwe bankrekening aangemaakt)' : ''}
                  </p>
                  <ul className="mt-1 flex flex-wrap gap-x-4" data-testid="import-counts">
                    <li><span data-testid="count-new">{r.insertedCount}</span> nieuw</li>
                    <li><span data-testid="count-duplicate">{r.duplicateCount}</span> dubbel</li>
                    <li><span data-testid="count-skipped">{r.skippedCount}</span> overgeslagen</li>
                  </ul>
                  {r.warnings.length > 0 && (
                    <ul className="mt-1 list-disc pl-5" data-testid="import-warnings">
                      {r.warnings.map((w, j) => (
                        <li key={`${w.code}-${j}`} data-code={w.code} className={w.code === 'locked_period' || w.code === 'vat_period_closed' ? 'text-warning' : undefined}>
                          {w.code === 'locked_period' && <strong>Afgesloten periode: </strong>}
                          {w.code === 'vat_period_closed' && <strong>Btw afgesloten: </strong>}
                          {w.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </AlertDescription>
          </Alert>
        ))}
      </div>
    </div>
  );
}
