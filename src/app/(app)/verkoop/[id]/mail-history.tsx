import { formatMoment } from '@/lib/moment';
import type { InvoiceMailWithText } from '@/services/invoice-mail-history';
import { MailStatusBadge } from '../mail-status';

/** What was mailed to the customer about this invoice, newest first. */
export function MailHistory({ mails }: { mails: InvoiceMailWithText[] }) {
  if (mails.length === 0) return null;
  return (
    <section className="mt-4 flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Gemaild</h2>
      <p className="text-sm text-muted-foreground">Verstuurd betekent dat de mailserver de mail heeft aangenomen. Of hij is aangekomen, ziet Daelder niet.</p>
      <ul className="border-t border-rule" data-testid="mail-history">
        {mails.map((m) => (
          <li key={m.id} className="flex flex-col gap-1 border-b py-3 wrap-anywhere" data-testid="mail-history-item">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">{m.to}</span>
              <MailStatusBadge status={m.status} />
              {m.reminder && <span className="text-sm">{m.reminder === 1 ? 'Eerste herinnering' : `Herinnering ${m.reminder}`}</span>}
            </div>
            <p className="text-sm text-muted-foreground">{formatMoment(m.createdAt)}{m.sentBy ? ` door ${m.sentBy}` : ''}{m.eInvoice && ', met de e-factuur'}</p>
            {m.problem && <p className="text-sm text-destructive">{m.problem}</p>}
            <details className="text-sm">
              <summary className="w-fit cursor-pointer underline-offset-4 hover:underline">{m.subject}</summary>
              <p className="mt-2 border-l-4 border-rule pl-4 whitespace-pre-line">{m.body}</p>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
