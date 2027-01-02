import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { formatEuro } from '@/core/money';
import { type LegalFormProfile } from '@/core/legal-form-profiles';
import { contacts, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { loadProfile, missingAccount } from './legal-form';
import { read } from './run';

/**
 * What board members and volunteers of a stichting or vereniging paid for it and still get back (B147): one debt
 * account, and the person is the contact on each line. Nothing is kept apart from the journal.
 */

export interface Person {
  id: string;
  name: string;
}

/** The person as given: an existing contact, or in the app the name of a new one. */
export interface PersonInput {
  contactId?: string;
  newPersonName?: string;
}

export const newPersonNameField = z.string().trim().min(1).max(200);

export const NO_PERSON_HERE = 'Een persoon opgeven die iets voorschoot kan alleen bij een stichting of vereniging.';

/** The account for advances of a form that has one. */
export async function advancesAccount(tx: Tx, administrationId: string, profile: LegalFormProfile): Promise<string> {
  if (!profile.advancesAccount) throw new ServiceError('validation', NO_PERSON_HERE);
  const [row] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, administrationId), eq(ledgerAccounts.systemRole, profile.advancesAccount)));
  if (!row) throw missingAccount('voor voorgeschoten bedragen', false);
  return row.id;
}

/** Refuses a person for a legal form that books on an owner. */
export function refusePerson(profile: LegalFormProfile, input: PersonInput): void {
  if (!profile.advancesAccount && (input.contactId || input.newPersonName)) throw new ServiceError('validation', NO_PERSON_HERE);
}

/** Who paid in advance; a new name becomes a contact that is no customer and no supplier. */
export async function requirePerson(tx: Tx, ctx: Ctx, input: PersonInput): Promise<Person> {
  if (input.contactId && input.newPersonName) throw new ServiceError('validation', 'Kies een bestaande persoon of vul een nieuwe naam in, niet beide.');
  if (input.newPersonName) {
    const [same] = await tx
      .select({ archivedAt: contacts.archivedAt })
      .from(contacts)
      .where(and(eq(contacts.administrationId, ctx.administrationId), sql`lower(${contacts.companyName}) = lower(${input.newPersonName})`))
      .orderBy(sql`${contacts.archivedAt} is not null`)
      .limit(1);
    if (same) throw new ServiceError('validation', same.archivedAt ? `Er is een gearchiveerd contact met de naam ${input.newPersonName}. Zet dat contact eerst terug.` : `Er is al een contact met de naam ${input.newPersonName}. Kies dat contact.`);
    const [row] = await tx.insert(contacts).values({ administrationId: ctx.administrationId, companyName: input.newPersonName, isCustomer: false, isSupplier: false }).returning({ id: contacts.id });
    return { id: row!.id, name: input.newPersonName };
  }
  if (!input.contactId) throw new ServiceError('validation', 'Geef op wie dit heeft voorgeschoten.');
  return loadPerson(tx, ctx, input.contactId, true);
}

/** Locks the person, so two repayments cannot both take what is still owed. */
export async function loadPerson(tx: Tx, ctx: Ctx, contactId: string, active = false): Promise<Person> {
  const [row] = await tx
    .select({ id: contacts.id, name: contacts.companyName, archivedAt: contacts.archivedAt })
    .from(contacts)
    .where(and(eq(contacts.administrationId, ctx.administrationId), eq(contacts.id, contactId)))
    .for('no key update');
  if (!row) throw notFound('Contact');
  if (active && row.archivedAt) throw new ServiceError('validation', `${row.name} is gearchiveerd. Zet het contact eerst terug.`);
  return { id: row.id, name: row.name };
}

/**
 * What can still be paid back to a person with an entry on `date`, positive: the lowest balance on that day and every day
 * after it. So a repayment dated before the advance is refused too, and no balance sheet shows somebody paid back too much.
 */
export async function owedTo(tx: Tx, administrationId: string, accountId: string, contactId: string, date: string): Promise<number> {
  const r = await tx.execute<{ owed: string }>(sql`
    with days as (
      select e.date, sum(-sum(l.amount_cents)) over (order by e.date) as owed
        from journal_lines l join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
       where l.administration_id = ${administrationId}::uuid and l.ledger_account_id = ${accountId}::uuid and l.contact_id = ${contactId}::uuid
       group by e.date)
    select least(coalesce((select owed from days where date <= ${date}::date order by date desc limit 1), 0),
                 (select min(owed) from days where date > ${date}::date))::text as owed`);
  return Number(r.rows[0]!.owed);
}

/** The part of the balance that names nobody. */
async function owedWithoutPerson(tx: Tx, administrationId: string, accountId: string): Promise<number> {
  const r = await tx.execute<{ owed: string }>(sql`
    select coalesce(-sum(amount_cents), 0)::text as owed from journal_lines
     where administration_id = ${administrationId}::uuid and ledger_account_id = ${accountId}::uuid and contact_id is null`);
  return Number(r.rows[0]!.owed);
}

/**
 * Call before inserting an entry dated `date`, with all its lines, also those of a reversal. A person never gets back more
 * than they paid, so an advance that is already repaid cannot be reversed. A line without a person only brings a balance
 * without one closer to 0, or takes back an entry that did.
 *
 * Lock order: the period guard, the document or transaction, then the people by id, then the account.
 */
export async function checkAdvanceLines(tx: Tx, ctx: Ctx, date: string, lines: readonly { ledgerAccountId: string; amountCents: number; contactId?: string | null }[], opts: { reversal?: boolean } = {}): Promise<void> {
  const [account] = await tx
    .select({ id: ledgerAccounts.id })
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.systemRole, 'advances_payable'), inArray(ledgerAccounts.id, [...new Set(lines.map((l) => l.ledgerAccountId))])));
  if (!account) return;
  const change = new Map<string | null, number>();
  for (const l of lines) if (l.ledgerAccountId === account.id) change.set(l.contactId ?? null, (change.get(l.contactId ?? null) ?? 0) - l.amountCents);
  const people = [...change.keys()].filter((id) => id !== null).sort();
  for (const id of people) {
    const person = await loadPerson(tx, ctx, id);
    const delta = change.get(id)!;
    if (delta >= 0) continue;
    const owed = await owedTo(tx, ctx.administrationId, account.id, id, date);
    if (owed + delta < 0) {
      throw new ServiceError('validation', `Vanaf ${dutchDate(date)} is aan ${person.name} nog ${formatEuro(Math.max(owed, 0))} terug te betalen, en deze boeking haalt daar ${formatEuro(-delta)} af. Is er al terugbetaald, draai dan eerst die terugbetaling terug.`);
    }
  }
  const loose = change.get(null) ?? 0;
  if (loose === 0 || opts.reversal) return;
  // Only one booking at a time may take from the balance without a person.
  await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, account.id))).for('no key update');
  const before = await owedWithoutPerson(tx, ctx.administrationId, account.id);
  const after = before + loose;
  if (Math.abs(after) > Math.abs(before) || Math.sign(after) === -Math.sign(before)) {
    throw new ServiceError('validation', 'Kies bij elke regel op de rekening voor voorgeschoten bedragen de persoon. Zonder persoon kan alleen om een bedrag te verdelen dat zonder persoon is geïmporteerd.');
  }
}

const dutchDate = (d: string) => d.split('-').reverse().join('-');

/** After an import: what an auditfile leaves without a person, and who seems to be paid back too much because of it (B151). */
export async function importedAdvancesWarnings(tx: Tx, administrationId: string): Promise<string[]> {
  const { withoutPersonCents, people } = await loadAdvances(tx, administrationId);
  const negative = people.filter((p) => p.openCents < 0);
  if (withoutPersonCents === 0 && negative.length === 0) return [];
  return [
    `Op de rekening voor voorgeschoten bedragen staat ${formatEuro(withoutPersonCents)} zonder persoon.${negative.length ? ` Te veel terugbetaald lijkt aan: ${negative.map((p) => `${p.name} (${formatEuro(-p.openCents)})`).join(', ')}.` : ''} Verdeel het met een memoriaal over de personen.`,
  ];
}

export const advancesSchema = z
  .object({
    totalCents: z.number().int().describe('Samen nog terug te betalen.'),
    people: z.array(z.object({ contactId: z.uuid(), name: z.string(), openCents: z.number().int().describe('Nog terug te betalen; negatief is te veel terugbetaald.') })),
    withoutPersonCents: z.number().int().describe('Saldo zonder persoon, bijvoorbeeld een geïmporteerd beginsaldo. Verdeel het met een memoriaal.'),
  })
  .describe('Wat bestuursleden en vrijwilligers voorschoten en nog terugkrijgen, per persoon.');
export type AdvancesView = z.infer<typeof advancesSchema>;

/** Per person what is still to be paid back on a date. */
export async function loadAdvances(tx: Tx, administrationId: string, asOf?: string): Promise<AdvancesView> {
  const r = await tx.execute<{ contact_id: string | null; name: string | null; owed: string }>(sql`
    select l.contact_id, c.company_name as name, (-sum(l.amount_cents))::text as owed
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      left join contacts c on c.administration_id = l.administration_id and c.id = l.contact_id
     where l.administration_id = ${administrationId}::uuid and a.system_role = 'advances_payable' ${asOf ? sql`and e.date <= ${asOf}::date` : sql``}
     group by l.contact_id, c.company_name having sum(l.amount_cents) <> 0
     order by lower(c.company_name), l.contact_id`);
  const rows = r.rows.map((x) => ({ contactId: x.contact_id, name: x.name ?? '', openCents: Number(x.owed) }));
  return {
    totalCents: rows.reduce((a, x) => a + x.openCents, 0),
    people: rows.flatMap((x) => (x.contactId ? [{ ...x, contactId: x.contactId }] : [])),
    withoutPersonCents: rows.find((x) => x.contactId === null)?.openCents ?? 0,
  };
}

export interface PersonOption {
  id: string;
  name: string;
  /** What is still to be paid back. */
  openCents: number;
}

/** For the screens: the contacts to choose from, by name, each with what is still owed. Null for a legal form without advances. */
export async function listPeople(ctx: Ctx): Promise<PersonOption[] | null> {
  return read(ctx, async (tx) => ((await loadProfile(tx, ctx.administrationId)).advancesAccount ? loadPeople(tx, ctx.administrationId) : null));
}

async function loadPeople(tx: Tx, administrationId: string): Promise<PersonOption[]> {
  const open = new Map((await loadAdvances(tx, administrationId)).people.map((p) => [p.contactId, p.openCents]));
  const rows = await tx.select({ id: contacts.id, name: contacts.companyName, archivedAt: contacts.archivedAt }).from(contacts).where(eq(contacts.administrationId, administrationId)).orderBy(asc(sql`lower(${contacts.companyName})`), asc(contacts.id));
  return rows.filter((c) => !c.archivedAt || open.has(c.id)).map((c) => ({ id: c.id, name: c.name, openCents: open.get(c.id) ?? 0 }));
}
