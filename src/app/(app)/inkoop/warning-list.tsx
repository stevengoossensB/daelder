import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { PurchaseDocument } from '@/services/purchases';

/** The warnings of a purchase document; a possible duplicate links to the other document, a payment to the bank screen. */
export function WarningList({ warnings }: { warnings: PurchaseDocument['warnings'] }) {
  if (warnings.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2" data-testid="warnings">
      {warnings.map((w) => (
        <li key={w.code + (w.purchaseDocumentId ?? w.bankTransactionId ?? w.message)}>
          <Alert><AlertDescription><WarningText warning={w} /></AlertDescription></Alert>
        </li>
      ))}
    </ul>
  );
}

export function WarningText({ warning: w }: { warning: PurchaseDocument['warnings'][number] }) {
  return (
    <p>
      {w.message}
      {w.purchaseDocumentId && <> <Link className="underline" href={`/inkoop/${w.purchaseDocumentId}`}>Bekijk het andere stuk</Link>.</>}
      {w.bankTransactionId && <> <Link className="underline" href="/bank/verwerken">Naar de banktransacties</Link> (tabblad Verwerkt).</>}
    </p>
  );
}
