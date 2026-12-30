import { normalizePaymentLink, paymentLinkErrors } from '@/core/payment-link';
import { ServiceError } from './context';

/** The link to pay online (PLAN.md fase 24, B223) as it is stored, or a refusal. */
export function checkedPaymentLink(typed: string | null): string | null {
  const link = normalizePaymentLink(typed ?? '');
  return refuseWrong(link) || null;
}

/** Filled in, a link can be longer than it was typed. */
export function refuseWrong<T extends string | null>(link: T): T {
  const errors = link ? paymentLinkErrors(link) : [];
  if (errors.length > 0) throw new ServiceError('validation', errors.join(' '));
  return link;
}
