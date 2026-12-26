import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { YEAR_END_LINKS } from '@/lib/nav';
import { requireSessionCtx } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { LinkList, ReportHeader } from '../shared';

export const metadata: Metadata = { title: 'Jaareinde' };

/** What a Belgian administration does at the end of the year, before and after closing it. */
export default async function JaareindePage() {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  return (
    <div className="max-w-3xl">
      <ReportHeader title="Jaareinde" description="Wat er bij het einde van een boekjaar nog te boeken en na te kijken is." />
      <LinkList items={YEAR_END_LINKS} testId="year-end-links" />
    </div>
  );
}
