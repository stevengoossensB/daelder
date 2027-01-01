import { z } from 'zod';
import { type FilingContact, contactProblems } from '@/core/belgium/filing-contact';
import { normalizeEnterpriseNumber } from '@/core/belgium/identifiers';
import { type Representative } from '@/core/belgium/intervat';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from '../context';
import { requireCountry } from '../country';
import { mutate, parseInput, read } from '../run';
import { todayInNetherlands } from '../reports';
import { loadEarlierYearInput, saveYearInput } from './year-inputs';

/**
 * The contact person for filings (docs/beslissingen-belgie.md BE120), often the accountant. It is kept with what the user
 * fills in per year, under the year it was last changed; the most recent one always counts.
 */

const KIND = 'filing_contact';
const WHAT = 'Een contactpersoon voor aangiften';
const word = (max: number) => z.string().trim().max(max);

export const filingContactSchema = z
  .object({
    office: word(200).describe('Kantoor van de boekhouder, of de onderneming zelf.'),
    enterpriseNumber: word(20).describe('Ondernemingsnummer van het kantoor. Verplicht als filesVat aan staat; anders mag het leeg zijn.'),
    firstName: word(100),
    lastName: word(100),
    position: word(100).describe('Functie, zoals accountant.'),
    street: word(150),
    number: word(40),
    postalCode: word(10),
    city: word(100),
    email: word(200),
    phone: word(20),
    filesVat: z.boolean().describe('Het kantoor dient de aangiften in Intervat in als gevolmachtigde: het komt dan in de bestanden voor Intervat.'),
  })
  .strict();
export const filingContactViewSchema = z.object({ contact: filingContactSchema.nullable() });
export type FilingContactView = z.infer<typeof filingContactViewSchema>;

export async function loadFilingContact(tx: Tx, ctx: Ctx): Promise<FilingContact | null> {
  const row = await loadEarlierYearInput<{ contact: FilingContact | null }>(tx, ctx, KIND, 10_000);
  return row?.contact ?? null;
}

export function getFilingContact(ctx: Ctx): Promise<FilingContactView> {
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', WHAT);
    return { contact: await loadFilingContact(tx, ctx) };
  });
}

export const saveFilingContactInput = z.object({ contact: filingContactSchema.nullable(), idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** Saves the whole contact, or takes it away with null. */
export async function saveFilingContact(ctx: Ctx, input: z.input<typeof saveFilingContactInput>): Promise<FilingContactView> {
  const { contact: typed, idempotencyKey } = parseInput(saveFilingContactInput, input);
  const contact = typed && { ...typed, enterpriseNumber: normalizeEnterpriseNumber(typed.enterpriseNumber) ?? typed.enterpriseNumber };
  return mutate(ctx, { action: 'filing_contact.save', entityType: 'year_inputs', input: { contact }, idempotencyKey }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', WHAT);
    const problems = contact ? contactProblems(contact) : [];
    if (problems.length > 0) throw new ServiceError('validation', problems.join(' '));
    const id = await saveYearInput(tx, ctx, KIND, Number(todayInNetherlands().slice(0, 4)), { contact });
    // The audit log says that there is a contact, not who it is.
    return { result: { contact }, entityId: id, summary: { removed: contact === null, filesVat: contact?.filesVat ?? false } };
  });
}

/** For the files for Intervat: the office, when it files them. */
export async function loadRepresentative(ctx: Ctx): Promise<Representative | null> {
  const c = await read(ctx, (tx) => loadFilingContact(tx, ctx));
  return c?.filesVat ? { enterpriseNumber: c.enterpriseNumber, name: c.office, street: `${c.street} ${c.number}`, postalCode: c.postalCode, city: c.city, email: c.email, phone: c.phone } : null;
}
