import { AI_PRICES } from './document-review';

/**
 * How much a batch of documents may cost to read with AI (docs/beslissingen-belgie.md BE83). Everything is in whole
 * millionths of a dollar: a token of a model at 4 dollars per million costs exactly 4 of them.
 */

export const hasPrice = (model: string): boolean => AI_PRICES[model] !== undefined;

export function costMicroUsd(model: string, tokens: { input: number; output: number }): number {
  const price = AI_PRICES[model];
  if (!price) throw new Error(`No price for ${model}`);
  return tokens.input * price.input + tokens.output * price.output;
}

export const toUsdCents = (microUsd: number): number => Math.ceil(microUsd / 10_000);

export type Refusal = { reason: 'money'; needsUsdCents: number } | { reason: 'documents' };

/**
 * Holds back the most a request can cost before it starts, so requests that still run count too. With a price the limit is
 * money; without one (a ChatGPT plan, a model the app does not know) it is a number of documents.
 */
export class ReadingBudget {
  private spent = 0;
  private held = 0;
  private started = 0;

  constructor(private readonly limit: { maxUsdCents: number } | { maxDocuments: number }) {}

  /** Null when the request may start; otherwise why not. */
  reserve(mostMicroUsd: number): Refusal | null {
    if ('maxDocuments' in this.limit) {
      if (this.started >= this.limit.maxDocuments) return { reason: 'documents' };
    } else if (this.spent + this.held + mostMicroUsd > this.limit.maxUsdCents * 10_000) return { reason: 'money', needsUsdCents: toUsdCents(mostMicroUsd) };
    this.started++;
    this.held += mostMicroUsd;
    return null;
  }

  /** `actual` null: the request failed without saying what it used, so all that was held back counts as spent. */
  settle(mostMicroUsd: number, actual: number | null): void {
    this.held -= mostMicroUsd;
    this.spent += actual ?? mostMicroUsd;
  }

  get spentMicroUsd(): number {
    return this.spent + this.held;
  }
}
