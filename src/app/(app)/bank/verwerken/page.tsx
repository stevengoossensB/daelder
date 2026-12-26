import type { Metadata } from 'next';
import { ownerBooking } from '@/core/legal-form-profiles';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { listBankAccounts, listBankTransactions } from '@/services/bank';
import { getLegalFormProfile } from '@/services/legal-form';
import { listPartners } from '@/services/partners';
import { getVatPeriod } from '@/services/vat-period';
import { ProcessFlow } from './process-flow';

export const metadata: Metadata = { title: 'Bank verwerken' };

export default async function VerwerkenPage() {
  const ctx = await requireSessionCtx();
  const [list, accounts, ledger, vatCodes, profile, vatPeriod, partners] = await Promise.all([
    listBankTransactions(ctx, { status: 'unprocessed', limit: 100 }),
    listBankAccounts(ctx),
    allLedgerAccounts(ctx),
    allVatCodes(ctx),
    getLegalFormProfile(ctx),
    getVatPeriod(ctx),
    listPartners(ctx),
  ]);
  const bankLedgerIds = new Set(accounts.items.map((a) => a.ledgerAccountId));
  const BLOCKED = new Set(['debtors', 'creditors', 'vat_payable', 'vat_receivable']);
  const direct = ledger.filter((a) => !a.archived && !bankLedgerIds.has(a.id) && !(a.systemRole && BLOCKED.has(a.systemRole)));
  return (
    <ProcessFlow
      initial={list}
      words={profile.words}
      withVat={vatPeriod !== 'none'}
      canBookPrivate={profile.hasPartners || ownerBooking(profile) !== null}
      partners={partners.items.map((p) => ({ id: p.id, position: p.position, name: p.name }))}
      ledgerAccounts={direct.map((a) => ({ id: a.id, code: a.code, name: a.name, defaultVatCodeId: a.defaultVatCodeId }))}
      vatCodes={vatCodes.filter((v) => !v.archived).map((v) => ({ id: v.id, code: v.code, name: v.name, direction: v.direction }))}
    />
  );
}
