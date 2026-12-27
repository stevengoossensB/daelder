import Link from 'next/link';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { env } from '@/env';

const DATE = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });

/** Above every page of an administration in which nothing can be changed (SPEC.md point 14). */
export function ReadOnlyBanner({ since }: { since: string }) {
  const help = env().READ_ONLY_HELP_URL;
  return (
    // Not role="alert": it is on every page and would be read out each time.
    <Alert role="note" className="mb-6 print:hidden" data-testid="read-only-banner">
      <AlertTitle>Alleen-lezen sinds {DATE.format(new Date(since))}</AlertTitle>
      <AlertDescription>
        Je kunt alles bekijken, <Link href="/rapporten/export">exporteren</Link> en downloaden. Boeken en wijzigen kan niet.{' '}
        {help ? <a href={help}>Weer kunnen boeken</a> : 'Wie de server beheert, kan dit opheffen.'}
      </AlertDescription>
    </Alert>
  );
}
