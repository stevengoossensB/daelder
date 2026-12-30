'use server';

import type { FormOutcome } from '@/components/action-form';
import { COMPANY_FORM_CODES } from '@/core/belgium/annual-accounts';
import { DIVIDEND_KINDS } from '@/core/belgium/dividend';
import { type ActionResult, runAction } from '@/lib/action';
import { optionalCents, optionalInteger, required, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { createDividendDraft, createDividendGrantDraft, saveDividendDocuments } from '@/services/belgium/dividend';

type Result = Promise<ActionResult<FormOutcome>>;

export async function createDividendAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const reserves = [...form.keys()].filter((k) => k.startsWith('to-')).flatMap((k) => {
      const ledgerAccountId = k.slice(3);
      const amountCents = (optionalCents(form, k, 'Naar de reserve') ?? 0) - (optionalCents(form, `from-${ledgerAccountId}`, 'Uit de reserve') ?? 0);
      return amountCents === 0 ? [] : [{ ledgerAccountId, amountCents }];
    });
    await createDividendDraft(ctx, {
      year: Number(text(form, 'year')),
      date: text(form, 'date'),
      legalForm: COMPANY_FORM_CODES.find((f) => f === text(form, 'legalForm')),
      unavailableCents: optionalCents(form, 'unavailable', 'Niet uitkeerbaar') ?? null,
      dividendCents: optionalCents(form, 'dividend', 'Dividend') ?? 0,
      reserves,
    });
    return { message: 'Er staat een conceptboeking klaar bij Memoriaal.' };
  });
}

export async function grantDividendAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const parts = DIVIDEND_KINDS.flatMap((kind) =>
      (kind === 'liquidation_reserve' ? ['-1', '-2'] : ['']).flatMap((n) => {
        const cents = optionalCents(form, `part-${kind}${n}`, 'Deel van het dividend');
        return cents ? [{ kind, cents, reserveYear: kind === 'liquidation_reserve' ? (optionalInteger(form, `reserveYear${n}`, 'Boekjaar van de liquidatiereserve') ?? null) : null }] : [];
      }),
    );
    const statement = text(form, 'statementText');
    const grantedOn = required(form, 'grantedOn', 'Vul de datum van toekenning in.');
    const done = await createDividendGrantDraft(ctx, {
      year: Number(text(form, 'year')),
      id: text(form, 'id'),
      grantedOn,
      parts,
      statement: statement ? { text: statement, name: required(form, 'statementName', 'Vul in wie de liquiditeitstest vaststelde.'), on: required(form, 'statementOn', 'Vul in wanneer de liquiditeitstest is vastgesteld.') } : null,
    });
    return { message: done.grant!.manualEntryId ? 'Er staat een conceptboeking klaar bij Memoriaal.' : 'Bewaard. Er is geen roerende voorheffing te boeken.' };
  });
}

export async function saveDividendDocumentsAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await saveDividendDocuments(ctx, { year: Number(text(form, 'year')), id: text(form, 'id'), ...(form.has('report') ? { report: String(form.get('report')) } : {}), minutes: String(form.get('minutes') ?? '') });
    return { message: 'De teksten zijn bewaard.' };
  });
}
