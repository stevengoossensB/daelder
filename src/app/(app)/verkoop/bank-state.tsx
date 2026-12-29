import Link from 'next/link';
import { formatDateNl } from '@/core/sales-invoice';
import type { BankState } from '@/services/payment-reminders';

/** Until when the app knows the payments: before a customer hears about one that is already there (BE78). */
export function BankStateNote({ bank }: { bank: BankState }) {
  return (
    <p className="text-sm text-muted-foreground" data-testid="bank-state">
      {bank.until ? `De bank is bijgewerkt tot ${formatDateNl(bank.until)}. Betalingen daarna kent Daelder nog niet.` : 'Er zijn nog geen bankgegevens. Kijk zelf na of er al is betaald.'}
      {bank.unprocessed > 0 && (
        <>
          {' '}
          <Link className="underline underline-offset-4" href="/bank/verwerken">
            {bank.unprocessed === 1 ? '1 ontvangst is' : `${bank.unprocessed} ontvangsten zijn`} nog niet verwerkt.
          </Link>
        </>
      )}
    </p>
  );
}
