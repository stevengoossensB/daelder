'use client';

import Link from 'next/link';
import { useRef, useState, useTransition } from 'react';
import { Field, FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatEuro, parseEuro } from '@/core/money';
import type { BatchResult, ReadingBatch } from '@/services/belgium/purchase-batch';
import { readBatch } from './actions';

const dollars = (cents: number) => formatEuro(cents).slice(4);
const OUTCOMES = { ai: 'Gelezen met AI', here: 'Gelezen door de app, gratis', failed: 'Niet gelukt', waiting: 'Nog niet gelezen' } as const;

/** Documents that wait to be read, and how much AI may cost for them (BE83). */
export function BatchPanel({ batch }: { batch: ReadingBatch }) {
  const byMoney = batch.limitBy === 'money';
  const [limit, setLimit] = useState(byMoney ? dollars(Math.max(100, Math.ceil((batch.estimatedUsdCents ?? 0) / 100) * 100)) : String(Math.max(1, batch.waiting)));
  const [items, setItems] = useState<BatchResult['items']>([]);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const stop = useRef(false);

  if (batch.waiting === 0 && items.length === 0 && !pending) return null;

  function read() {
    setError(null);
    setSummary(null);
    setItems([]);
    let left: number;
    try {
      left = byMoney ? parseEuro(limit) : /^\d{1,4}$/.test(limit.trim()) ? Number(limit) : Number.NaN;
    } catch {
      left = Number.NaN;
    }
    if (!Number.isInteger(left) || left < 0) return setError(byMoney ? 'Vul een bedrag in, bijvoorbeeld 2,00.' : 'Vul een heel aantal in.');
    stop.current = false;
    start(async () => {
      const all: BatchResult['items'] = [];
      let spent = 0;
      let why: string | null = null;
      for (;;) {
        const r = await readBatch(!batch.available ? {} : byMoney ? { maxUsdCents: left } : { maxDocuments: left }, all.map((i) => i.id));
        if (!r.ok) {
          setError(r.error);
          break;
        }
        all.push(...r.data.items);
        setItems([...all]);
        const used = byMoney ? (r.data.spentUsdCents ?? 0) : r.data.aiDocuments;
        left -= used;
        spent += used;
        why = r.data.stopped;
        if (why || r.data.items.length === 0 || stop.current) break;
      }
      setSummary(`${byMoney ? `Hoogstens ${dollars(spent)} dollar besteed.` : `${spent} ${spent === 1 ? 'stuk' : 'stukken'} met AI gelezen.`}${why ? ` Gestopt. ${why}` : ''}`);
    });
  }

  return (
    <section className="flex flex-col gap-4 border px-4 py-4" data-testid="reading-batch">
      <h2 className="text-lg">Stukken lezen</h2>
      {batch.waiting > 0 && (
        <p className="text-sm" data-testid="batch-estimate">
          {batch.waiting} {batch.waiting === 1 ? 'stuk wacht' : 'stukken wachten'} om gelezen te worden.{' '}
          {!batch.available
            ? 'De app leest ze zelf, zonder kosten.'
            : batch.estimatedUsdCents !== null
              ? `Als AI ze allemaal moet lezen, kost dat ongeveer ${dollars(batch.estimatedUsdCents)} dollar (${batch.model}). Wat de app zelf goed kan lezen, is gratis.`
              : `De prijs van ${batch.model} is niet bekend, dus het maximum is een aantal stukken.`}
        </p>
      )}
      {(batch.waiting > 0 || pending) && (
        <div className="flex flex-wrap items-end gap-3">
          {batch.available && (
            <Field label={byMoney ? 'Hoogstens uitgeven (dollar)' : 'Hoogstens met AI lezen (stukken)'} htmlFor="batch-limit" className="w-60">
              <Input id="batch-limit" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} disabled={pending} className="text-right" />
            </Field>
          )}
          <Button type="button" disabled={pending} onClick={read}>{pending ? 'Bezig met lezen...' : 'Lezen'}</Button>
          {pending && <Button type="button" variant="outline" onClick={() => { stop.current = true; }}>Stoppen</Button>}
        </div>
      )}
      {batch.available && byMoney && batch.waiting > 0 && <p className="text-xs text-muted-foreground">Voor elk stuk houdt de app eerst het duurste geval apart, ook al kost het meestal veel minder. Het lezen stopt dus voor het maximum bereikt is. Wat overblijft, blijft wachten.</p>}
      <FormError error={error} />
      {summary && <p className="text-sm" role="status" data-testid="batch-summary">{summary}</p>}
      {items.length > 0 && (
        <ul className="flex flex-col divide-y border text-sm" data-testid="batch-results">
          {items.map((i) => (
            <li key={i.id} data-testid="batch-result" data-outcome={i.outcome} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2">
              <Link className="min-w-0 font-medium break-all underline underline-offset-4" href={`/inkoop/${i.id}`}>{i.filename}</Link>
              <span className={i.outcome === 'failed' ? 'text-destructive' : undefined}>{OUTCOMES[i.outcome]}{i.reason ? `. ${i.reason}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
