import { eq } from 'drizzle-orm';
import { type ExtraLanguage, type InvoiceLanguage, LANGUAGE_NAMES, languageChoices } from '@/core/invoice-language';
import { administrations } from '@/db/schema/public';
import type { Tx } from '@/db/types';
import { ServiceError, notFound } from './context';

/**
 * Which languages an administration uses for its invoices (B215). Dutch is always on. Turning one off changes nothing
 * that exists: it can no longer be chosen, and new invoices to customers who have it are in Dutch.
 */

export async function invoiceLanguagesOf(tx: Tx, administrationId: string): Promise<ExtraLanguage[]> {
  const [row] = await tx.select({ languages: administrations.invoiceLanguages }).from(administrations).where(eq(administrations.id, administrationId));
  if (!row) throw notFound('Administratie');
  return row.languages;
}

/** Refuses a language that is not on, unless `current` is that language already. */
export async function requireLanguageOn(tx: Tx, administrationId: string, language: InvoiceLanguage | undefined, current?: InvoiceLanguage): Promise<void> {
  if (language === undefined || languageChoices([], current).includes(language)) return;
  if (!languageChoices(await invoiceLanguagesOf(tx, administrationId)).includes(language)) {
    throw new ServiceError('validation', `${LANGUAGE_NAMES[language]} staat niet aan voor facturen. Een eigenaar kan die taal toevoegen bij Instellingen, onder Talen voor facturen.`);
  }
}

/** The language of a new invoice to a customer: theirs, or Dutch when that one was turned off. */
export async function languageForCustomer(tx: Tx, administrationId: string, language: InvoiceLanguage): Promise<InvoiceLanguage> {
  return languageChoices(await invoiceLanguagesOf(tx, administrationId)).includes(language) ? language : 'nl';
}
