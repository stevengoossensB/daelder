import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { getOpeningBalanceSetup } from '@/services/opening-balance';
import { OpeningBalanceFlow } from './flow';

export const metadata: Metadata = { title: 'Beginnen met een beginbalans' };

export default async function OpeningBalancePage() {
  const ctx = await requireSessionCtx();
  // For a Dutch administration only (BE71); a Belgian one imports its past years there.
  if ((await getBookkeepingCountry(ctx)) !== 'NL') redirect('/instellingen/import');
  const canStart = await sessionCan('opening_balance.confirm');
  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageHeader
        title="Beginnen met een beginbalans"
        description="Voor wie overstapt zonder auditfile. Je neemt de balans van 31 december over en vult de facturen in die nog openstaan. Er wordt pas iets geboekt na je bevestiging."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen/import" />}>Terug naar importeren</Button>}
      />
      {canStart ? <OpeningBalanceFlow administrationId={ctx.administrationId} setup={await getOpeningBalanceSetup(ctx)} /> : <RoleNotice />}
    </div>
  );
}
