import { type Ctx } from '../../src/services/context';
import { type OpeningBalanceInput, confirmOpeningBalance } from '../../src/services/opening-balance';
import { accountId } from './db';

export type TypedInvoice = NonNullable<OpeningBalanceInput['sales']>[number];

/** An invoice as it is typed: from December 2024, open for the whole amount. */
export function typedInvoice(invoiceNumber: string, totalCents: number, over: Partial<TypedInvoice> = {}): TypedInvoice {
  return { contactName: 'Klant Zonnebloem B.V.', invoiceNumber, invoiceDate: '2024-12-02', dueDate: '2025-01-01', totalCents, openCents: totalCents, ...over };
}

/** The balances of a trial balance, by account code. */
export async function balancesOf(ctx: Ctx, amounts: Record<string, number>): Promise<OpeningBalanceInput['balances']> {
  return Promise.all(Object.entries(amounts).map(async ([code, amountCents]) => ({ ledgerAccountId: await accountId(ctx.administrationId, code), amountCents })));
}

export async function startWith(ctx: Ctx, startYear: number, amounts: Record<string, number>, more: Partial<OpeningBalanceInput> = {}) {
  return confirmOpeningBalance(ctx, { startYear, balances: await balancesOf(ctx, amounts), ...more });
}
