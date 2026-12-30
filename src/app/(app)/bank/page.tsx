import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { listBankAccounts } from '@/services/bank';
import { listRuleSuggestions } from '@/services/rule-suggestions';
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
  const [canImport, canAddAccount, canBook, canConfirm] = await Promise.all([
    sessionCan('bank_file.import'),
    sessionCan('bank_account.create'),
    sessionCan('bank_transaction.book'),
    sessionCan('bank_transaction.confirm_proposals'),
  ]);
  const suggested = (await sessionCan('booking_rule.create')) ? (await listRuleSuggestions(ctx)).items.length : 0;
  const formats = belgian ? '(CODA, CAMT.053, csv, Excel of pdf)' : '(CAMT.053, of csv van ING of bunq)';
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Bank"
        description={canBook ? `Importeer je bankafschriften ${formats} en boek de transacties.` : canImport ? `Importeer je bankafschriften ${formats}.` : 'Bankrekeningen en transacties.'}
        actions={
          <>
            {belgian && <Button variant="link" className="h-10 px-0 mr-3" nativeButton={false} render={<Link href="/bank/betaaldiensten" />}>Stripe en Pleo</Button>}
            <Button variant="link" className="h-10 px-0 mr-3" nativeButton={false} render={<Link href="/bank/regels" />}>Boekingsregels</Button>
            {canImport && <Button variant="outline" nativeButton={false} render={<Link href="/bank/bijwerken" />}>Bank bijwerken</Button>}
            <Button nativeButton={false} render={<Link href="/bank/verwerken" />}>Transacties {canBook ? 'verwerken' : 'bekijken'} ({unprocessed})</Button>
          </>
        }
      />
      {canImport && <ImportArea belgian={belgian} />}
      {suggested > 0 && <p className="mt-4 text-sm" data-testid="suggested-rules"><Link className="underline underline-offset-4" href="/bank/regels">{suggested === 1 ? '1 voorgestelde boekingsregel' : `${suggested} voorgestelde boekingsregels`}</Link> op basis van je eerdere boekingen.</p>}
      <section className="mt-5 flex flex-col gap-3" aria-labelledby="accounts-heading">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-rule pb-2">
          <h2 id="accounts-heading" className="text-lg leading-10">Bankrekeningen</h2>
          {unprocessed > 0 && canConfirm && <ConfirmAll />}
        </div>
        {items.length === 0 && <p className="text-sm text-muted-foreground" data-testid="no-accounts">Nog geen bankrekeningen.{canAddAccount ? ' Een rekening wordt aangemaakt bij de eerste import.' : canImport ? ' Een rekening wordt aangemaakt bij de eerste import door iemand met de rol Volledig of de eigenaar.' : ''}</p>}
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
