import Link from 'next/link';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import type { CorrectionGroup } from '@/services/vat-corrections';

/** How the screens list the corrections on a VAT quarter and name their amounts (B250, B251, B256). */

type CorrectionEntry = CorrectionGroup['entries'][number];

/** An amount of VAT with its direction, without a minus: "EUR 84,00 terug". */
export function netVatText(cents: number): string {
  return cents === 0 ? 'geen btw' : `${formatEuro(Math.abs(cents))} ${cents > 0 ? 'te betalen' : 'terug'}`;
}

export const bookings = (count: number) => `${count} ${count === 1 ? 'boeking' : 'boekingen'}`;

function entryHref(e: CorrectionEntry): string | null {
  if (e.salesInvoiceId) return `/verkoop/${e.salesInvoiceId}`;
  if (e.purchaseDocumentId) return `/inkoop/${e.purchaseDocumentId}`;
  if (e.manualEntryId) return `/memoriaal/${e.manualEntryId}`;
  if (e.bankTransactionId) return `/bank/verwerken?transactie=${e.bankTransactionId}`;
  return null;
}

function effectText({ rubric, baseCents, vatCents }: CorrectionEntry['rubrics'][number]): string {
  return `${rubric}: ${[baseCents !== 0 && `omzet ${formatEuro(baseCents)}`, vatCents !== 0 && `btw ${formatEuro(vatCents)}`].filter(Boolean).join(', ')}`;
}

/** What to ask first when the term for correcting the quarter has passed; the text comes from the service (B250). */
export function TermNotice({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p data-testid="term-notice">
      <span className="font-semibold text-warning">Let op.</span> {text}
    </p>
  );
}

/** The bookings of a group: date, description and what each changes per rubric. */
export function CorrectionEntries({ entries }: { entries: readonly CorrectionEntry[] }) {
  return (
    <ul className="border-t text-sm">
      {entries.map((e) => {
        const href = entryHref(e);
        return (
          <li key={e.journalEntryId} className="border-b py-2 wrap-anywhere" data-testid="correction-entry">
            <span className="tabular-nums">{formatDateNl(e.date)}</span>{' '}
            {href ? (
              <Link className="font-semibold underline underline-offset-4 hover:decoration-2" href={href}>
                {e.description}
              </Link>
            ) : (
              <span className="font-semibold">{e.description}</span>
            )}
            {e.rubrics.length === 0 && <span className="block text-muted-foreground">Geen effect op een rubriek</span>}
            {e.rubrics.map((r) => (
              <span key={r.rubric} className="block text-muted-foreground tabular-nums">
                {effectText(r)}
              </span>
            ))}
          </li>
        );
      })}
    </ul>
  );
}
