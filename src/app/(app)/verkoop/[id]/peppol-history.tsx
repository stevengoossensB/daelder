import { ActionForm } from '@/components/action-form';
import { Badge } from '@/components/ui/badge';
import { PEPPOL_STATUS_NAMES, type PeppolStatus } from '@/core/belgium/peppol';
import { formatMoment } from '@/lib/moment';
import type { PeppolDelivery } from '@/services/belgium/peppol-send';
import { refreshPeppol } from './peppol/actions';

const VARIANTS = { sending: 'outline', accepted: 'outline', sent: 'secondary', failed: 'destructive', unknown: 'destructive' } as const;
const EXPLAINED: Record<PeppolStatus, string | null> = {
  sending: null,
  accepted: 'Je Peppol-aanbieder heeft de factuur en bezorgt ze bij je klant.',
  sent: 'Aangekomen bij de Peppol-aanbieder van je klant.',
  failed: 'Je klant heeft deze factuur niet gekregen. Je kan ze opnieuw versturen.',
  unknown: 'Het is niet zeker of de factuur vertrokken is. Vernieuw de status voor je iets anders doet.',
};

/** What was sent through Peppol about this invoice, newest first. */
export function PeppolHistory({ invoiceId, deliveries, canRefresh }: { invoiceId: string; deliveries: PeppolDelivery[]; canRefresh: boolean }) {
  if (deliveries.length === 0) return null;
  return (
    <section className="mt-4 flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Via Peppol</h2>
      <ul className="border-t border-rule" data-testid="peppol-history">
        {deliveries.map((d) => (
          <li key={d.id} className="flex flex-col gap-1 border-b py-3 wrap-anywhere" data-testid="peppol-history-item">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">{d.recipient}</span>
              <Badge variant={VARIANTS[d.status]}>{PEPPOL_STATUS_NAMES[d.status]}</Badge>
              {d.environment === 'test' && <Badge variant="outline">Test</Badge>}
            </div>
            <p className="text-sm text-muted-foreground">{formatMoment(d.createdAt)}{d.sentBy ? ` door ${d.sentBy}` : ''}</p>
            {EXPLAINED[d.status] && <p className="text-sm">{EXPLAINED[d.status]}</p>}
            {d.problem && <p className="text-sm text-destructive">{d.problem}</p>}
          </li>
        ))}
      </ul>
      {canRefresh && deliveries.some((d) => d.status === 'accepted' || d.status === 'unknown') && (
        <ActionForm action={refreshPeppol} needs="sales_invoice.send_peppol" submit="Status vernieuwen" testId="peppol-refresh" variant="outline" keepValues>
          <input type="hidden" name="invoiceId" value={invoiceId} />
        </ActionForm>
      )}
    </section>
  );
}
