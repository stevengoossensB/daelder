import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { requireSessionCtx } from '@/lib/session';
import { listRecurringInvoices } from '@/services/recurring-invoices';
import { everyMonths, statusLabel } from './words';

export const metadata: Metadata = { title: 'Terugkerende facturen' };

export default async function RecurringPage() {
  const ctx = await requireSessionCtx();
  const { items } = await listRecurringInvoices(ctx);
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader title="Terugkerende facturen" description="Op de datum zet Daelder een concept klaar bij Verkoop. Jij maakt het definitief; er wordt niets automatisch verstuurd." actions={<Button variant="outline" nativeButton={false} render={<Link href="/verkoop" />}>Terug naar verkoop</Button>} />
      <ul className="border-t border-rule" data-testid="recurring-list">
        {items.length === 0 && <li className="py-3 text-muted-foreground">Nog geen. Open een factuur en kies Laten terugkeren.</li>}
        {items.map((r) => (
          <li key={r.id} className="relative flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b py-3 wrap-anywhere">
            <span className="flex flex-col">
              <Link className="font-semibold underline-offset-4 after:absolute after:inset-0 hover:underline" href={`/verkoop/terugkerend/${r.id}`}>{r.contactName}</Link>
              <span className="text-sm text-muted-foreground">{everyMonths(r.intervalMonths)}{r.lines[0] && `, ${r.lines[0].description}`}</span>
              {r.problem && <span className="text-sm text-destructive">{r.problem}</span>}
            </span>
            <span className="flex flex-col items-end text-sm">
              <span>{formatEuro(r.subtotalCents)} excl. btw</span>
              {r.status === 'active' && !r.ended ? <span className="text-muted-foreground">Volgende: {formatDateNl(r.nextDate)}</span> : <Badge variant="outline">{statusLabel(r)}</Badge>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
