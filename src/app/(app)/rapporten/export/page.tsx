import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { requireSessionCtx } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { getLegalFormProfile } from '@/services/legal-form';
import { getVatPeriod } from '@/services/vat-period';
import { currentYear, yearChoices } from '../shared';
import { ExportPanel } from './export-panel';

export const metadata: Metadata = { title: 'Export' };

export default async function ExportPage() {
  const ctx = await requireSessionCtx();
  const [country, vatPeriod, { words }] = await Promise.all([getBookkeepingCountry(ctx), getVatPeriod(ctx), getLegalFormProfile(ctx)]);
  const year = currentYear();
  return (
    <div>
      <PageHeader title="Export" description="Je gegevens zijn van jou: neem ze mee wanneer je wilt. De downloadlink is vijf minuten geldig." />
      <ExportPanel resultTitle={words.result.title} withVat={vatPeriod !== 'none'} years={yearChoices(year)} defaultYear={year} belgian={country === 'BE'} />
    </div>
  );
}
