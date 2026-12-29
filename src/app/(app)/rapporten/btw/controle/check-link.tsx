import Link from 'next/link';
import { type VatCheckView } from '@/services/vat-check';
import { qs } from '../../shared';

/** To the check before the return (BE77), with what is still open between two dates. `period` is "k2", "m5" or "jaar". */
export function VatCheckLink({ check, year, period, from, to }: { check: VatCheckView; year: number; period: string; from?: string; to?: string }) {
  const open = check.findings.filter((f) => !f.explanation && (!from || f.date >= from) && (!to || f.date <= to)).length;
  return (
    <Link className="inline-flex min-h-10 items-center self-start text-sm underline underline-offset-4" href={`/rapporten/btw/controle${qs({ jaar: year, periode: period })}`} data-testid={`vat-check-link-${period}`}>
      Controle voor de aangifte: {open === 0 ? 'niets na te kijken' : open === 1 ? '1 punt na te kijken' : `${open} punten na te kijken`}
    </Link>
  );
}
