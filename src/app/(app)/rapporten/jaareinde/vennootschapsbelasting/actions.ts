'use server';

import type { FormOutcome } from '@/components/action-form';
import type { AdjustmentCode, InvestmentCategory } from '@/core/belgium/corporate-tax';
import { type ActionResult, runAction } from '@/lib/action';
import { optionalCents, requiredCents, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { saveCorporateTax } from '@/services/belgium/corporate-tax';

export async function saveCorporateTaxAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const choice = (name: string) => ({ yes: true, no: false })[text(form, name)] ?? null;
    const euro = (name: string, label: string) => optionalCents(form, name, label) ?? null;
    const advance = [1, 2, 3, 4].map((q) => euro(`advance${q}`, `Voorafbetaling kwartaal ${q}`));
    const rows = Array.from({ length: Math.min(Number(text(form, 'adjustmentRows')) || 0, 100) }, (_, n) => n).filter((n) => text(form, `adjustment${n}.amount`));
    const assets = form.getAll('asset').filter((v): v is string => typeof v === 'string' && text(form, `category.${v}`) !== '');
    const saved = await saveCorporateTax(ctx, {
      year: Number(text(form, 'year')),
      details: {
        smallCompany: choice('smallCompany'),
        smallReason: text(form, 'smallReason'),
        reducedRate: choice('reducedRate'),
        reducedReason: text(form, 'reducedReason'),
        surchargeExempt: choice('surchargeExempt'),
        lossLimitExempt: form.get('lossLimitExempt') !== null,
        advanceCents: advance.every((a) => a === null) ? null : [advance[0] ?? 0, advance[1] ?? 0, advance[2] ?? 0, advance[3] ?? 0],
        withholdingCents: euro('withholding', 'Roerende voorheffing') ?? 0,
        restaurantCents: euro('restaurant', 'Restaurant'),
        openingLossCents: euro('openingLoss', 'Verliezen van vorige jaren'),
        openingInvestmentCents: euro('openingInvestment', 'Overgedragen investeringsaftrek'),
        openingInvestmentLapsingCents: euro('openingInvestmentLapsing', 'Deel dat vervalt') ?? 0,
        investments: Object.fromEntries(assets.map((id) => [id, { category: text(form, `category.${id}`) as InvestmentCategory, reason: text(form, `reason.${id}`) }])),
        adjustments: rows.map((n) => ({ code: text(form, `adjustment${n}.code`) as AdjustmentCode, cents: requiredCents(form, `adjustment${n}.amount`, 'Correctie'), reason: text(form, `adjustment${n}.reason`) })),
      },
    });
    return { message: saved.provisional.length ? 'Bewaard. Bovenaan staat wat nog voorlopig is.' : 'Bewaard.' };
  });
}
