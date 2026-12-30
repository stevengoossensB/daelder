import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { belgianBankGuide } from '@/core/belgium/bank-guides';
import { getBankRound } from '@/services/bank-round';
import { ImportArea } from '../import-area';
import { AccountRound } from './account-round';
import { BankChoice } from './bank-choice';
import { GuideSteps } from './guide';

export const metadata: Metadata = { title: 'Bank bijwerken' };

export default async function BankRoundPage() {
  const ctx = await requireSessionCtx();
  const [{ items }, country] = await Promise.all([getBankRound(ctx), getBookkeepingCountry(ctx)]);
  const belgian = country === 'BE';
  const [canImport, canAddAccount, canBook] = await Promise.all([sessionCan('bank_file.import'), sessionCan('bank_account.create'), sessionCan('bank_transaction.book')]);
  const unprocessed = items.reduce((n, a) => n + a.unprocessedCount, 0);
  const proposals = items.some((a) => a.proposalCount === null) ? null : items.reduce((n, a) => n + a.proposalCount!, 0);
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Bank bijwerken"
        description={canImport ? undefined : 'Tot welke dag je bank is bijgewerkt.'}
        actions={<Button variant="link" className="h-10 px-0" nativeButton={false} render={<Link href="/bank" />}>Naar Bank</Button>}
      />
      {canImport ? <ImportArea round belgian={belgian} /> : <RoleNotice>Je rol mag geen bankbestanden inlezen. Een eigenaar kan je rol wijzigen.</RoleNotice>}
      {items.length === 0 ? (
        <div className="mt-5 flex flex-col gap-3">
          {canImport && !canAddAccount && <p className="text-sm text-muted-foreground">Een rekening wordt aangemaakt bij de eerste import door iemand met de rol Volledig of de eigenaar.</p>}
          {canImport ? belgian ? <GuideSteps guide={belgianBankGuide(null)} /> : <BankChoice /> : <p className="text-sm text-muted-foreground">Nog geen bankrekeningen.</p>}
        </div>
      ) : (
        <>
          <div className="mt-5 flex flex-col divide-y border-t border-rule">
            {items.map((a) => (
              <AccountRound key={a.id} account={a} />
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-rule pt-3" data-testid="round-total">
            <p>
              {unprocessed === 0 ? (
                'Alles is verwerkt.'
              ) : (
                <>
                  {unprocessed} {unprocessed === 1 ? 'transactie' : 'transacties'} te verwerken
                  {!!proposals && `, waarvan ${proposals} met een voorstel`}
                </>
              )}
            </p>
            {unprocessed > 0 && <Button nativeButton={false} render={<Link href="/bank/verwerken" />}>Transacties {canBook ? 'verwerken' : 'bekijken'}</Button>}
          </div>
        </>
      )}
    </div>
  );
}
