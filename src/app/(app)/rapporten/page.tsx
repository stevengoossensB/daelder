import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { reportLinks } from '@/lib/nav';
import { requireSessionCtx } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { getVatPeriod } from '@/services/vat-period';
import { LinkList } from './shared';

export const metadata: Metadata = { title: 'Rapporten' };

export default async function RapportenPage() {
  const ctx = await requireSessionCtx();
  const [country, vatPeriod] = await Promise.all([getBookkeepingCountry(ctx), getVatPeriod(ctx)]);
  return (
    <div className="max-w-3xl">
      <PageHeader title="Rapporten" description="Alle rapporten lezen rechtstreeks uit het journaal." />
      <LinkList items={reportLinks(vatPeriod, country)} testId="report-cards" />
    </div>
  );
}
