import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { formatMoment } from '@/lib/moment';
import { type SearchParams, dateParam, uuidParam } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { type AuditLogItem, listAuditLog } from '@/services/audit-log';
import { DateInput, FilterForm, NextPageLink, qs } from '../../rapporten/shared';

export const metadata: Metadata = { title: 'Wie deed wat' };

const CHANNELS: Record<AuditLogItem['source'], string> = { ui: 'in de app', mcp: 'via een gekoppelde app', system: 'script of update op de server' };

/** The records that changed, each with its fields: the old and the new value, or for a deleted one what was in it. */
function Changes({ item: { changes, changeCount } }: { item: AuditLogItem }) {
  if (changes.length === 0) return null;
  const list = (
    <ul className="my-1 flex flex-col gap-2 border-l-4 border-rule pl-4 text-sm">
      {changes.map((c, n) => (
        <li key={n} data-testid="activity-change">
          <p>{c.record}{c.operation === 'delete' && ' (verwijderd)'}</p>
          <dl className="text-muted-foreground">
            {c.fields.map((f) => (
              <div key={f.column}>
                <dt className="inline">{f.name}: </dt>
                <dd className="inline whitespace-pre-line">
                  {c.operation === 'delete' ? (f.oldValue ?? 'onbekend') : f.oldValue === null || f.newValue === null ? 'gewijzigd' : (
                    <>{f.oldValue} <span aria-hidden>→</span><span className="sr-only">wordt</span> <span className="text-foreground">{f.newValue}</span></>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
      {changeCount > changes.length && <li>En nog {changeCount - changes.length}. Alles staat in de export, in record_changes.csv.</li>}
    </ul>
  );
  if (changeCount === 1) return list;
  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer underline-offset-4 hover:underline">{changeCount} gegevens veranderd</summary>
      {list}
    </details>
  );
}

export default async function ActiviteitPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const [from, to] = [dateParam(sp, 'van'), dateParam(sp, 'tot')];
  // A period that ends before it starts is ignored as a whole.
  const [van, tot] = from && to && from > to ? [undefined, undefined] : [from, to];
  const cursor = uuidParam(sp);
  const { items, nextCursor } = await listAuditLog(ctx, { from: van, to: tot, cursor });
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <PageHeader
        title="Wie deed wat"
        description="Alle wijzigingen in deze administratie, de nieuwste eerst."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      <FilterForm testId="activity-filter">
        <DateInput label="Van" name="van" value={van ?? ''} />
        <DateInput label="Tot en met" name="tot" value={tot ?? ''} />
      </FilterForm>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Geen wijzigingen gevonden.</p>
      ) : (
        <ul className="border-t border-rule" data-testid="activity-list">
          {items.map((i) => (
            <li key={i.id} className="border-b py-3 wrap-anywhere" data-testid="activity-item">
              <p className="font-semibold">{i.description}</p>
              {i.details && <p className="text-sm">{i.details}</p>}
              <Changes item={i} />
              <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                <span className="tabular-nums">{formatMoment(i.occurredAt)}</span>
                <span>{i.actorName ?? 'Onbekend'}</span>
                <span>{CHANNELS[i.source]}</span>
              </p>
            </li>
          ))}
        </ul>
      )}
      {nextCursor && <NextPageLink href={`/instellingen/activiteit${qs({ van, tot, cursor: nextCursor })}`} />}
    </div>
  );
}
