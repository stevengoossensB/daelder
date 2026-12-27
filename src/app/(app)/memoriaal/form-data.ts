import { allBookedPurchases, allFinalInvoices, allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { type BookkeepingCountry } from '@/core/countries';
import { getBookkeepingCountry } from '@/services/country';
import { listPeople } from '@/services/advances';
import { getVatPeriod } from '@/services/vat-period';

export interface FormOptions {
  country: BookkeepingCountry;
  /** False without VAT returns: no VAT code per line. */
  withVat: boolean;
  accounts: { id: string; label: string; role: string | null }[];
  vatCodes: { id: string; label: string }[];
  salesInvoices: { id: string; label: string }[];
  purchaseDocuments: { id: string; label: string }[];
  /** In a stichting or vereniging: who a line on the account for advances can name. Null elsewhere. */
  people: { id: string; label: string }[] | null;
}

export async function loadFormOptions(): Promise<FormOptions> {
  const ctx = await requireSessionCtx();
  const [accounts, codes, sales, purchases, country, vatPeriod, people] = await Promise.all([
    allLedgerAccounts(ctx),
    allVatCodes(ctx),
    allFinalInvoices(ctx),
    allBookedPurchases(ctx),
    getBookkeepingCountry(ctx),
    getVatPeriod(ctx),
    listPeople(ctx),
  ]);
  return {
    country,
    withVat: vatPeriod !== 'none',
    people: people?.map((p) => ({ id: p.id, label: p.name })) ?? null,
    accounts: accounts.map((a) => ({ id: a.id, label: `${a.code} - ${a.name}`, role: a.systemRole })),
    vatCodes: codes.map((c) => ({ id: c.id, label: `${c.code} - ${c.name}` })),
    salesInvoices: sales.map((s) => ({ id: s.id, label: `${s.number ?? 'Factuur'} - ${s.contactName}` })),
    purchaseDocuments: purchases.map((p) => ({ id: p.id, label: `${p.invoiceNumber ?? 'Bon'} - ${p.contactName ?? 'onbekend'}` })),
  };
}
