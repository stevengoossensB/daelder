import type { Metadata } from 'next';
import { directCodeRefusal } from '@/core/bank-booking';
import { hasPrivateBooking } from '@/core/legal-form-profiles';
import { today } from '@/core/today';
import { shiftDate } from '@/core/vat-closing';
import { isCorrectable } from '@/core/vat-correction';
import { belongsInVatReturn } from '@/core/vat-period';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { listPeople } from '@/services/advances';
import { type BankTransaction, getBankTransaction, listBankAccounts, listBankTransactions } from '@/services/bank';
import { listLoanPaymentOptions } from '@/services/belgium/loans';
import { type Ctx, ServiceError } from '@/services/context';
import { getLegalFormProfile } from '@/services/legal-form';
import { listPartners } from '@/services/partners';
import { getClosedVatRanges, getVatPeriod } from '@/services/vat-period';
import { ProcessFlow } from './process-flow';

export const metadata: Metadata = { title: 'Bank verwerken' };

/** The transaction that a link asks for; null when it is not there. */
async function linkedTransaction(ctx: Ctx, id: string | string[] | undefined): Promise<BankTransaction | null> {
  if (typeof id !== 'string') return null;
  try {
    return await getBankTransaction(ctx, id);
  } catch (e) {
    if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) return null;
    throw e;
  }
}

export default async function VerwerkenPage({ searchParams }: { searchParams: Promise<{ transactie?: string | string[] }> }) {
  const ctx = await requireSessionCtx();
  const { transactie } = await searchParams;
  const [linked, unprocessed, accounts, ledger, vatCodes, profile, vatPeriod, partners, people, loans, closedVatRanges] = await Promise.all([
    linkedTransaction(ctx, transactie),
    listBankTransactions(ctx, { status: 'unprocessed', limit: 100 }),
    listBankAccounts(ctx),
    allLedgerAccounts(ctx),
    allVatCodes(ctx),
    getLegalFormProfile(ctx),
    getVatPeriod(ctx),
    listPartners(ctx),
    listPeople(ctx),
    listLoanPaymentOptions(ctx),
    getClosedVatRanges(ctx),
  ]);
  const lists = { unprocessed, processed: linked?.status === 'processed' ? await listBankTransactions(ctx, { status: 'processed', limit: 100 }) : { items: [], nextCursor: null } };
  // A linked transaction that is further down its list comes in front.
  if (linked && !lists[linked.status].items.some((t) => t.id === linked.id)) lists[linked.status] = { ...lists[linked.status], items: [linked, ...lists[linked.status].items] };
  const bankLedgerIds = new Set(accounts.items.map((a) => a.ledgerAccountId));
  const BLOCKED = new Set(['debtors', 'creditors', 'vat_payable', 'vat_receivable', 'advances_payable']);
  const direct = ledger.filter((a) => !a.archived && !bankLedgerIds.has(a.id) && !(a.systemRole && BLOCKED.has(a.systemRole)));
  // A closed fiscal year takes no entry at all, so nothing there can become a correction either.
  const correctable = closedVatRanges
    .filter((q) => q.isReturn && isCorrectable(q.to, today()) && !closedVatRanges.some((r) => !r.isReturn && r.from <= q.from && q.to <= r.to))
    // Nor can anything up to the end of an import that stops inside the quarter; only an imported period has a first day.
    .map((q) => ({ from: [q.from, ...closedVatRanges.filter((r) => !r.isReturn && r.from && q.from <= r.to && r.to < q.to).map((r) => shiftDate(r.to, 1))].sort().at(-1)!, to: q.to }));
  return (
    <ProcessFlow
      // A link from one transaction to another starts again with that one.
      key={String(transactie ?? '')}
      initial={lists}
      linked={linked && { id: linked.id, tab: linked.status }}
      words={profile.words}
      withVat={vatPeriod !== 'none'}
      canBookPrivate={hasPrivateBooking(profile)}
      partners={partners.items.map((p) => ({ id: p.id, position: p.position, name: p.name }))}
      people={people}
      loans={loans}
      ledgerAccounts={direct.map((a) => ({ id: a.id, code: a.code, name: a.name, defaultVatCodeId: a.defaultVatCodeId }))}
      vatCodes={vatCodes.filter((v) => !v.archived && !directCodeRefusal(v, 'any')).map((v) => ({ id: v.id, code: v.code, name: v.name, direction: v.direction, inReturn: belongsInVatReturn(v) }))}
      closedQuarters={correctable}
    />
  );
}
