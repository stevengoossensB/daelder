'use server';

import { revalidatePath } from 'next/cache';
import { MoneyError, parseEuro } from '@/core/money';
import { type ActionResult, runAction } from '@/lib/action';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { createResultAppropriationDraft } from '@/services/result-appropriation';

export interface AppropriationValues {
  date: string;
  dividendWithTax: string;
  dividendWithoutTax: string;
  reserves: { ledgerAccountId: string; label: string; amount: string }[];
}

/** An empty field is 0. The amounts become integer cents here; no floating point. */
function amount(label: string, value: string): number {
  if (value.trim() === '') return 0;
  let cents: number;
  try {
    cents = parseEuro(value);
  } catch (e) {
    if (e instanceof MoneyError) throw new ServiceError('validation', `${label}: vul een geldig bedrag in, bijvoorbeeld 1.234,56.`);
    throw e;
  }
  if (cents < 0) throw new ServiceError('validation', `${label}: een bedrag kan niet negatief zijn.`);
  return cents;
}

export async function createAppropriationDraftAction(year: number, v: AppropriationValues): Promise<ActionResult<{ id: string; warnings: { code: string; message: string }[] }>> {
  const ctx = await requireSessionCtx();
  const r = await runAction(async () => {
    if (!v.date) throw new ServiceError('validation', 'Vul de datum van het besluit in.');
    const e = await createResultAppropriationDraft(ctx, {
      year,
      date: v.date,
      dividendWithTaxCents: amount('Dividend met inhouding', v.dividendWithTax),
      dividendWithoutTaxCents: amount('Dividend zonder inhouding', v.dividendWithoutTax),
      reserves: v.reserves
        .map((x) => ({ ledgerAccountId: x.ledgerAccountId, amountCents: amount(x.label, x.amount) }))
        .filter((x) => x.amountCents > 0),
    });
    return { id: e.id, warnings: e.warnings };
  });
  if (r.ok) revalidatePath('/memoriaal');
  return r;
}
