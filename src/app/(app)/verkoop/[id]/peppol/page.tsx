import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/form-bits';
import { Money } from '@/components/money';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { signedAmount } from '@/core/sales-invoice';
import { requireSessionCtx } from '@/lib/session';
import { previewPeppolInvoice } from '@/services/belgium/peppol-send';
import { ServiceError } from '@/services/context';
import { sendPeppol } from './actions';

export const metadata: Metadata = { title: 'Factuur via Peppol versturen' };

/** What goes out, and to whom. Nothing is sent before the button (BE67). */
export default async function PeppolSendPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const p = await previewPeppolInvoice(ctx, id).catch((e: unknown) => {
    if (!(e instanceof ServiceError)) throw e;
    // An address that is no id is a validation error with the details of the check.
    if (e.code === 'not_found' || e.details) notFound();
    return e;
  });
  const back = <Button variant="outline" nativeButton={false} render={<Link href={`/verkoop/${id}`} />}>Terug naar de factuur</Button>;
  if (p instanceof ServiceError) {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <PageHeader title="Via Peppol versturen" />
        <Alert data-testid="peppol-refused"><AlertDescription>{p.message}</AlertDescription></Alert>
        <div>{back}</div>
      </div>
    );
  }
  const what = p.kind === 'credit_note' ? 'Creditfactuur' : 'Factuur';
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={`${what} ${p.number} via Peppol versturen`} />
      {p.environment === 'test' && <Alert data-testid="peppol-test"><AlertDescription>Dit is de testomgeving. De factuur gaat naar je eigen testadres en niet naar je klant.</AlertDescription></Alert>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 border-t border-rule pt-4 wrap-anywhere">
        <dt className="text-muted-foreground">Klant</dt><dd>{p.customer}</dd>
        <dt className="text-muted-foreground">Peppol-adres</dt><dd data-testid="peppol-recipient">{p.recipient}</dd>
        <dt className="text-muted-foreground">Bedrag</dt><dd><Money cents={signedAmount(p.kind, p.totalCents)} /></dd>
        <dt className="text-muted-foreground">Bestand</dt><dd><a className="underline" href={`/verkoop/${id}/e-factuur`}>e-factuur (UBL) met de pdf erin</a></dd>
      </dl>
      <p className="text-sm text-muted-foreground">{p.environment === 'test' ? 'Het testadres kan deze factuur ontvangen.' : 'Je klant kan deze factuur via Peppol ontvangen.'} Een verstuurde factuur kan je niet terughalen of een tweede keer versturen.</p>
      <ActionForm action={sendPeppol} needs="sales_invoice.send_peppol" submit={p.environment === 'test' ? 'Test versturen' : 'Versturen via Peppol'} testId="peppol-send" keepValues>
        <input type="hidden" name="invoiceId" value={id} />
        <input type="hidden" name="environment" value={p.environment} />
        <input type="hidden" name="recipient" value={p.recipient} />
      </ActionForm>
      <div>{back}</div>
    </div>
  );
}
