import { VAT_ACCOUNT_ROLES } from '@/core/vat-period';
import { type Contact, listContacts } from '@/services/contacts';
import type { Ctx } from '@/services/context';
import { type LedgerAccount, listLedgerAccounts } from '@/services/ledger-accounts';
import { type Product, listProducts } from '@/services/products';
import { listPurchaseDocuments } from '@/services/purchases';
import { type SalesInvoiceSummary, listSalesInvoices } from '@/services/sales-invoices';
import { type VatCode, listVatCodes } from '@/services/vat-codes';
import { getVatPeriod } from '@/services/vat-period';

/**
 * All active ledger accounts (follows the cursor). To choose from, so without the VAT accounts when there are no
 * VAT returns; with `includeArchived` it is every account, to show names.
 */
export async function allLedgerAccounts(ctx: Ctx, includeArchived = false): Promise<LedgerAccount[]> {
  const out: LedgerAccount[] = [];
  let cursor: string | undefined;
  do {
    const page = await listLedgerAccounts(ctx, { includeArchived, cursor });
    out.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  if (includeArchived || (await getVatPeriod(ctx)) !== 'none') return out;
  return out.filter((a) => !VAT_ACCOUNT_ROLES.has(a.systemRole));
}

/**
 * All active VAT codes (follows the cursor); none for an administration without VAT returns. With `includeArchived` it
 * is every code, for a screen where an archived one can still be in use.
 */
export async function allVatCodes(ctx: Ctx, includeArchived = false): Promise<VatCode[]> {
  if ((await getVatPeriod(ctx)) === 'none') return [];
  const out: VatCode[] = [];
  let cursor: string | undefined;
  do {
    const page = await listVatCodes(ctx, { includeArchived, cursor });
    out.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

/** Every item of a paged list. */
async function all<T>(list: (cursor: string | undefined) => Promise<{ items: T[]; nextCursor: string | null }>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await list(cursor);
    out.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

/** All active contacts, or only the customers or suppliers. */
export const allContacts = (ctx: Ctx, role?: 'customer' | 'supplier'): Promise<Contact[]> => all((cursor) => listContacts(ctx, { cursor, role }));

/** All active products. */
export const allProducts = (ctx: Ctx): Promise<Product[]> => all((cursor) => listProducts(ctx, { cursor }));

/** All final sales invoices, newest first. */
export const allFinalInvoices = (ctx: Ctx): Promise<SalesInvoiceSummary[]> => all((cursor) => listSalesInvoices(ctx, { status: 'final', limit: 100, cursor }));

/** All booked purchase documents, newest first. */
export const allBookedPurchases = (ctx: Ctx) => all((cursor) => listPurchaseDocuments(ctx, { status: 'booked', limit: 100, cursor }));
