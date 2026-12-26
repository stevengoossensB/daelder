import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { RoleNotice } from '@/components/role-notice';
import { allLedgerAccounts } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { listBankAccounts } from '@/services/bank';
import { getBookkeepingCountry } from '@/services/country';
import { todayInNetherlands } from '@/services/reports';
import { ReportHeader } from '../../shared';
import { CorrectionForm } from './correction-form';

export const metadata: Metadata = { title: 'Btw-regularisatie' };

/** Accounts that are booked through their own documents, or that hold the VAT itself. */
const EXCLUDED = new Set(['vat_payable', 'vat_receivable', 'debtors', 'creditors']);

/** A VAT correction in grid 61 or 62: Belgium only (BE28). */
export default async function RegularisatiePage() {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const [accounts, banks] = await Promise.all([allLedgerAccounts(ctx), listBankAccounts(ctx, { includeArchived: true })]);
  const bankLedgers = new Set(banks.items.map((b) => b.ledgerAccountId));
  return (
    <div className="max-w-2xl">
      <ReportHeader title="Btw-regularisatie" description="Een btw-correctie die uit geen factuur volgt, in rooster 61 of 62 van de aangifte. Bedragen in EUR." />
      {(await sessionCan('vat_correction.create_draft')) ? (
        <CorrectionForm
          today={todayInNetherlands()}
          accounts={accounts.filter((a) => !(a.systemRole && EXCLUDED.has(a.systemRole)) && !bankLedgers.has(a.id)).map((a) => ({ id: a.id, label: `${a.code} - ${a.name}` }))}
        />
      ) : (
        <RoleNotice back={{ href: '/rapporten/btw', label: 'Terug naar het btw-overzicht' }} />
      )}
    </div>
  );
}
