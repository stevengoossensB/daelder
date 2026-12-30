import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { listPayables, listPaymentFiles } from '@/services/payment-files';
import { PaymentForm } from './payment-form';
import { PaymentFileBadge } from './status';

export const metadata: Metadata = { title: 'Betalen' };

/** Open purchase invoices, to pay with one file at the bank (BE92). */
export default async function PayPage() {
  const ctx = await requireSessionCtx();
  const [open, files, mayPay] = await Promise.all([listPayables(ctx), listPaymentFiles(ctx), sessionCan('payment_file.create')]);
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title="Betalen"
        description="Kies de facturen die je wilt betalen en maak er één SEPA-bestand van. Dat upload en onderteken je zelf bij je bank. Een factuur is pas betaald als de afschrijving hier uit de bank is geboekt."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/inkoop" />}>Terug naar inkoop</Button>}
      />
      {open.count === 0 ? (
        <p data-testid="nothing-to-pay">Er staat geen enkele inkoopfactuur open.</p>
      ) : (
        <>
          <p data-testid="payable-summary">
            {open.count === 1 ? '1 stuk staat' : `${open.count} stukken staan`} open, samen {formatEuro(open.openCents)}.{open.inFilesCents !== 0 && ` Daarvan zit ${formatEuro(open.inFilesCents)} al in een betaalbestand.`}
          </p>
          {mayPay && open.accounts.length === 0 && (
            <p>
              Om te betalen is een eigen bankrekening nodig. Voeg er een toe bij <Link className="underline underline-offset-4" href="/bank">Bank</Link>.
            </p>
          )}
          <PaymentForm key={files[0]?.id ?? 'none'} items={open.items} accounts={open.accounts} firstDate={today()} mayPay={mayPay && open.accounts.length > 0} />
          {open.count > open.items.length && <p className="text-sm text-muted-foreground">Dit zijn de {open.items.length} die het eerst vervallen.</p>}
        </>
      )}
      {files.length > 0 && (
        <section>
          <h2 className="mb-3 text-xl">Betaalbestanden</h2>
          <ul className="border-t border-rule" data-testid="payment-files">
            {files.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b py-3">
                <span className="flex flex-wrap items-center gap-2">
                  <Link className="font-semibold underline-offset-4 hover:underline" href={`/inkoop/betalen/${f.id}`}>Betaaldatum {formatDateNl(f.executionDate)}</Link>
                  {f.payments.length === 1 ? '1 betaling' : `${f.payments.length} betalingen`}
                  <PaymentFileBadge status={f.status} />
                </span>
                <span className="tabular-nums">{formatEuro(f.totalCents)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
