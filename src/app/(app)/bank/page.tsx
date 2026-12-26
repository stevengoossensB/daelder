import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { requireSessionCtx } from '@/lib/session';
import { listBankAccounts } from '@/services/bank';
import { getBookkeepingCountry } from '@/services/country';
import { AccountCard } from './account-card';
import { ArchivedAccounts } from './archived-accounts';
import { ConfirmAll } from './confirm-all';
import { ImportArea } from './import-area';

export const metadata: Metadata = { title: 'Bank' };

export default async function BankPage() {
  const ctx = await requireSessionCtx();
  const { items: all } = await listBankAccounts(ctx, { includeArchived: true });
  const belgian = (await getBookkeepingCountry(ctx)) === 'BE';
  const items = all.filter((a) => !a.archived);
  const unprocessed = items.reduce((n, a) => n + a.unprocessedCount, 0);
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Bank"
        description={belgian ? 'Importeer je bankafschriften (CODA, CAMT.053, csv, Excel of pdf) en boek de transacties.' : 'Importeer je bankafschriften (CAMT.053 of ING-csv) en boek de transacties.'}
        actions={
          <>
            {belgian && <Button variant="link" className="h-10 px-0 mr-3" nativeButton={false} render={<Link href="/bank/betaaldiensten" />}>Stripe en Pleo</Button>}
            <Button variant="link" className="h-10 px-0 mr-3" nativeButton={false} render={<Link href="/bank/regels" />}>Boekingsregels</Button>
            <Button nativeButton={false} render={<Link href="/bank/verwerken" />}>Transacties verwerken ({unprocessed})</Button>
          </>
        }
      />
      <ImportArea belgian={belgian} />
      <section className="mt-5 flex flex-col gap-3" aria-labelledby="accounts-heading">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-rule pb-2">
          <h2 id="accounts-heading" className="text-lg leading-10">Bankrekeningen</h2>
          {unprocessed > 0 && <ConfirmAll />}
        </div>
        {items.length === 0 && <p className="text-sm text-muted-foreground" data-testid="no-accounts">Nog geen bankrekeningen. Een rekening wordt aangemaakt bij de eerste import.</p>}
        <div className="flex flex-col divide-y" data-testid="bank-accounts">
          {items.map((a) => (
            <AccountCard key={a.id} account={a} />
          ))}
        </div>
        <ArchivedAccounts accounts={all.filter((a) => a.archived)} />
      </section>
    </div>
  );
}
