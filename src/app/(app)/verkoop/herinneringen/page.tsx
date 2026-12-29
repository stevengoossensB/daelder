import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { invoiceMailAvailable } from '@/services/invoice-mails';
import { listPaymentReminders } from '@/services/payment-reminders';
import { BankStateNote } from '../bank-state';

export const metadata: Metadata = { title: 'Herinneringen' };

/** The invoices past their due date, with the reminders that went out (BE78). */
export default async function RemindersPage() {
  const ctx = await requireSessionCtx();
  const r = await listPaymentReminders(ctx, { limit: 200 });
  const available = await invoiceMailAvailable(ctx);
  const canMail = available && (await sessionCan('sales_invoice.mail'));
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Herinneringen"
        description={`Facturen waarvan de vervaldatum voorbij is en waarop nog iets openstaat. De eerste herinnering kan na ${r.firstDays} ${r.firstDays === 1 ? 'dag' : 'dagen'}, een volgende telkens ${r.nextDays} ${r.nextDays === 1 ? 'dag' : 'dagen'} later. Er gaat niets vanzelf weg.`}
        actions={
          <>
            <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/herinneringen" />}>Dagen en teksten</Button>
            <Button variant="outline" nativeButton={false} render={<Link href="/verkoop" />}>Terug naar verkoop</Button>
          </>
        }
      />
      <div className="mb-4 flex flex-col gap-1">
        <p data-testid="reminder-summary">
          {r.count === 0 ? 'Geen enkele factuur is te laat.' : `${r.count === 1 ? '1 factuur is' : `${r.count} facturen zijn`} te laat, samen ${formatEuro(r.openCents)}. ${r.dueCount === 0 ? 'Er is nu geen herinnering aan de beurt.' : r.dueCount === 1 ? 'Er is 1 herinnering aan de beurt.' : `Er zijn ${r.dueCount} herinneringen aan de beurt.`}`}
        </p>
        {r.count > 0 && <BankStateNote bank={r.bank} />}
        {!available && <p className="text-sm text-muted-foreground">Facturen mailen staat op deze installatie niet aan, dus een herinnering stuur je zelf.</p>}
      </div>
      {r.items.length > 0 && (
        <ul className="border-t border-rule" data-testid="reminder-list">
          {r.items.map((i) => (
            <li key={i.invoiceId} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b py-3 wrap-anywhere" data-testid="reminder-item">
              <span className="flex flex-col">
                <span className="flex flex-wrap items-center gap-2">
                  <Link className="font-semibold underline-offset-4 hover:underline" href={`/verkoop/${i.invoiceId}`}>{i.number}</Link>
                  {i.contactName}
                  {i.due && <Badge variant="outline">{i.nextNumber === 1 ? 'Eerste herinnering' : `Herinnering ${i.nextNumber}`} aan de beurt</Badge>}
                </span>
                <span className="text-sm text-muted-foreground">
                  Vervallen op {formatDateNl(i.dueDate)}, {i.daysLate} {i.daysLate === 1 ? 'dag' : 'dagen'} te laat.{' '}
                  {i.lastReminderOn ? `${i.remindersSent === 1 ? '1 herinnering' : `${i.remindersSent} herinneringen`} verstuurd, de laatste op ${formatDateNl(i.lastReminderOn)}.` : 'Nog geen herinnering verstuurd.'}
                  {!i.due && ` De volgende kan vanaf ${formatDateNl(i.from)}.`}
                  {!i.hasPdf && ' Geïmporteerd zonder pdf: stuur de herinnering zelf.'}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-4">
                <span className="tabular-nums">{formatEuro(i.openCents)}{i.openCents !== i.totalCents && <span className="text-sm text-muted-foreground"> van {formatEuro(i.totalCents)}</span>}</span>
                {canMail && i.hasPdf && <Button variant={i.due ? 'default' : 'outline'} nativeButton={false} render={<Link href={`/verkoop/${i.invoiceId}/herinnering`} />}>Herinnering mailen</Button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {r.count > r.items.length && <p className="mt-3 text-sm text-muted-foreground">Dit zijn de {r.items.length} oudste.</p>}
    </div>
  );
}
