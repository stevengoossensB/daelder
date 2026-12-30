import type { Metadata } from 'next';
import { hasPrivateBooking } from '@/core/legal-form-profiles';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { listPeople } from '@/services/advances';
import { listBankAccounts, listBankTransactions } from '@/services/bank';
import { listLoanPaymentOptions } from '@/services/belgium/loans';
import { getLegalFormProfile } from '@/services/legal-form';
import { listPartners } from '@/services/partners';
import { getVatPeriod } from '@/services/vat-period';
import { ProcessFlow } from './process-flow';

export const metadata: Metadata = { title: 'Bank verwerken' };

export default async function VerwerkenPage() {
  const ctx = await requireSessionCtx();
  const [list, accounts, ledger, vatCodes, profile, vatPeriod, partners, people, loans] = await Promise.all([
    listBankTransactions(ctx, { status: 'unprocessed', limit: 100 }),
    listBankAccounts(ctx),
    allLedgerAccounts(ctx),
    allVatCodes(ctx),
    getLegalFormProfile(ctx),
    getVatPeriod(ctx),
    listPartners(ctx),
    listPeople(ctx),
    listLoanPaymentOptions(ctx),
  ]);
  const bankLedgerIds = new Set(accounts.items.map((a) => a.ledgerAccountId));
  const BLOCKED = new Set(['debtors', 'creditors', 'vat_payable', 'vat_receivable', 'advances_payable']);
  const direct = ledger.filter((a) => !a.archived && !bankLedgerIds.has(a.id) && !(a.systemRole && BLOCKED.has(a.systemRole)));
  return (
    <ProcessFlow
      initial={list}
      words={profile.words}
      withVat={vatPeriod !== 'none'}
      canBookPrivate={hasPrivateBooking(profile)}
      partners={partners.items.map((p) => ({ id: p.id, position: p.position, name: p.name }))}
      people={people}
      loans={loans}
      ledgerAccounts={direct.map((a) => ({ id: a.id, code: a.code, name: a.name, defaultVatCodeId: a.defaultVatCodeId }))}
      vatCodes={vatCodes.filter((v) => !v.archived).map((v) => ({ id: v.id, code: v.code, name: v.name, direction: v.direction }))}
    />
  );
}
