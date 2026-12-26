'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalBps, optionalCents, optionalInteger, required, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { createAssetDisposalDraft, createDepreciationDraft, createFixedAsset, deleteFixedAsset } from '@/services/belgium/fixed-assets';
import { ServiceError } from '@/services/context';

type Result = Promise<ActionResult<FormOutcome>>;

export async function createAssetAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    // A purchase is `document|account`; without one the account is chosen by itself.
    const [purchaseDocumentId, sourceAccount] = text(form, 'source').split('|');
    const years = optionalInteger(form, 'years', 'Gebruiksduur');
    await createFixedAsset(ctx, {
      name: required(form, 'name', 'Vul een naam in.'),
      purchaseDocumentId: purchaseDocumentId || null,
      assetAccountId: sourceAccount ?? required(form, 'account', 'Kies een inkoopstuk of een rekening.'),
      costCents: optionalCents(form, 'cost', 'Aanschafwaarde'),
      residualCents: optionalCents(form, 'residual', 'Restwaarde') ?? 0,
      inUseOn: required(form, 'inUseOn', 'Vul de datum van ingebruikname in.'),
      lifeMonths: years === undefined ? null : years * 12,
      rateBps: optionalBps(form, 'rate', 'Percentage') ?? null,
      firstYear: text(form, 'firstYear') === 'full' ? 'full' : 'pro_rata',
      openingDepreciatedCents: optionalCents(form, 'opening', 'Al afgeschreven') ?? 0,
      openingYear: optionalInteger(form, 'openingYear', 'Tot en met jaar') ?? null,
    });
    return { href: '/rapporten/jaareinde/activa' };
  });
}

export async function createDepreciationAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => ({ href: `/memoriaal/${(await createDepreciationDraft(ctx, { year: Number(text(form, 'year')) })).id}` }));
}

export async function disposeAssetAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const kind = text(form, 'kind');
    if (kind !== 'sale' && kind !== 'scrapping') throw new ServiceError('validation', 'Kies verkoop of buitengebruikstelling.');
    const entry = await createAssetDisposalDraft(ctx, {
      id: text(form, 'id'),
      kind,
      date: required(form, 'date', 'Vul de datum in.'),
      proceedsCents: optionalCents(form, 'proceeds', 'Opbrengst') ?? 0,
      proceedsAccountId: optional(form, 'proceedsAccount'),
    });
    return { href: `/memoriaal/${entry.id}` };
  });
}

export async function deleteAssetAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await deleteFixedAsset(ctx, { id: text(form, 'id') });
    return {};
  });
}
