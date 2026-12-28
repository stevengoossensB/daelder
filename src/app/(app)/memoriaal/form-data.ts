import { allBookedPurchases, allFinalInvoices, allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { type BookkeepingCountry } from '@/core/countries';
import { getBookkeepingCountry } from '@/services/country';
import { listPeople } from '@/services/advances';
import { getVatPeriod } from '@/services/vat-period';

/** Old invoices that are only listed would fill the choice with settled documents (BE55, BE62). */
const selectable = (d: { importTreatment: string | null; openCents: number | null }) => d.openCents !== 0 || (d.importTreatment !== 'reference' && d.importTreatment !== 'unsettled');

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
    salesInvoices: sales.filter(selectable).map((s) => ({ id: s.id, label: `${s.number ?? 'Factuur'} - ${s.contactName}` })),
    purchaseDocuments: purchases.filter(selectable).map((p) => ({ id: p.id, label: `${p.invoiceNumber ?? 'Bon'} - ${p.contactName ?? 'onbekend'}` })),
  };
}
