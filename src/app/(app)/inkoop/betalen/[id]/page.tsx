import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getPaymentFile } from '@/services/payment-files';
import { withdraw } from '../actions';
import { PaymentFileBadge } from '../status';

export const metadata: Metadata = { title: 'Betaalbestand' };

export default async function PaymentFilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const ctx = await requireSessionCtx();
  const f = await getPaymentFile(ctx, { id }).catch((e: unknown) => {
    if (e instanceof ServiceError && e.code === 'not_found') notFound();
    throw e;
  });
  const mayDownload = f.status !== 'withdrawn' && (await sessionCan('payment_file.create'));
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title={`Betaalbestand van ${formatEuro(f.totalCents)}`}
        description={`Van ${f.bankAccount} (${f.bankIban}), betaaldatum ${formatDateNl(f.executionDate)}. Valt die in een weekend of op een feestdag, dan betaalt de bank op de volgende werkdag. Kenmerk ${f.messageId}.`}
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/inkoop/betalen" />}>Terug naar betalen</Button>}
      />
      <div className="flex flex-wrap items-center gap-4">
        <PaymentFileBadge status={f.status} />
        {mayDownload && <Button nativeButton={false} render={<a href={`/inkoop/betalen/${f.id}/bestand`} download />}>Bestand downloaden</Button>}
      </div>
      {f.status === 'open' && <p>Upload het bestand bij je bank en onderteken het daar. Vergelijk het totaal en het aantal betalingen ({f.payments.length}) met wat de bank toont.</p>}
      <ul className="border-t border-rule">
        {f.payments.map((p) => (
          <li key={p.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 border-b py-3 wrap-anywhere" data-testid="payment">
            <span className="flex flex-col">
              <span className="flex flex-wrap items-center gap-2 font-semibold">
                {p.name}
                {p.booked && f.status !== 'withdrawn' && <Badge variant="outline">Geboekt</Badge>}
              </span>
              <span className="text-sm text-muted-foreground">{p.iban}, mededeling {p.reference}</span>
              <span className="text-sm">
                {p.documents.map((d, i) => (
                  <span key={d.documentId}>
                    {i > 0 && ', '}
                    <Link className="underline underline-offset-4" href={`/inkoop/${d.documentId}`}>{d.invoiceNumber ?? 'Inkoopstuk'}</Link>
                    {p.documents.length > 1 && ` (${formatEuro(d.amountCents)})`}
                  </span>
                ))}
              </span>
            </span>
            <span className="tabular-nums">{formatEuro(p.amountCents)}</span>
          </li>
        ))}
      </ul>
      {f.status === 'open' && (
        <section className="flex flex-col gap-3">
          <h2 className="text-xl">Intrekken</h2>
          <p className="text-sm text-muted-foreground">Voor een bestand dat niet naar de bank ging of daar is geweigerd. Heb je het al geüpload, verwijder het dan eerst bij de bank: hier intrekken houdt geen betaling tegen.</p>
          <ActionForm action={withdraw} needs="payment_file.withdraw" submit="Betaalbestand intrekken" variant="outline" testId="withdraw-form">
            <input type="hidden" name="id" value={f.id} />
          </ActionForm>
        </section>
      )}
    </div>
  );
}
