import { requireSessionCtx } from '@/lib/session';
import { type BookkeepingCountry } from '@/core/countries';
import { getBookkeepingCountry } from '@/services/country';
import { listLedgerAccounts } from '@/services/ledger-accounts';
import { listPurchaseDocuments } from '@/services/purchases';
import { listSalesInvoices } from '@/services/sales-invoices';
import { listVatCodes } from '@/services/vat-codes';

export interface FormOptions {
  country: BookkeepingCountry;
  accounts: { id: string; label: string; role: string | null }[];
  vatCodes: { id: string; label: string }[];
  salesInvoices: { id: string; label: string }[];
  purchaseDocuments: { id: string; label: string }[];
}

export async function loadFormOptions(): Promise<FormOptions> {
  const ctx = await requireSessionCtx();
  const [accounts, codes, sales, purchases, country] = await Promise.all([
    listLedgerAccounts(ctx, {}),
    listVatCodes(ctx, {}),
    listSalesInvoices(ctx, { status: 'final', limit: 100 }),
    listPurchaseDocuments(ctx, { status: 'booked', limit: 100 }),
    getBookkeepingCountry(ctx),
  ]);
  return {
    country,
    accounts: accounts.items.map((a) => ({ id: a.id, label: `${a.code} - ${a.name}`, role: a.systemRole })),
    vatCodes: codes.items.map((c) => ({ id: c.id, label: `${c.code} - ${c.name}` })),
    salesInvoices: sales.items.map((s) => ({ id: s.id, label: `${s.number ?? 'Factuur'} - ${s.contactName}` })),
    purchaseDocuments: purchases.items.map((p) => ({ id: p.id, label: `${p.invoiceNumber ?? 'Bon'} - ${p.contactName ?? 'onbekend'}` })),
  };
}
