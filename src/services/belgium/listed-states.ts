import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { type AddedState, GLOBAL_FORUM_HINTS, LISTED_STATES_CHECKED_ON, LISTED_STATES_FIRST_YEAR, LISTED_STATES_THRESHOLD_CENTS, STATE_LISTS, formState, listedInYear, listedOn, payeeTotals } from '@/core/belgium/listed-states';
import { countryName } from '@/core/invoice-language';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from '../context';
import { mutate, parseInput, read } from '../run';
import { requireBelgianCompany } from './company';
import { loadYearInput, saveYearInput } from './year-inputs';

/**
 * Payments to listed States in a year and whether form 275F is due (docs/beslissingen-belgie.md BE81). Everything comes from
 * the journal; the user confirms the country of each payee. Nothing is submitted.
 */

const ONLY = 'Het formulier 275F';
const KIND = 'listed_states';
const cents = z.number().int();

interface Decision {
  country: string;
  nature: string;
  address: string;
}
interface Saved {
  decisions: Record<string, Decision>;
  added: AddedState[];
}

export const listedStatesSchema = z.object({
  year: z.number().int(),
  state: z.enum(['due', 'check', 'below']).describe('due: formulier nodig; check: nodig als de voorgestelde landen kloppen; below: onder de grens.'),
  thresholdCents: cents,
  confirmedCents: cents.describe('Telt mee bij begunstigden met een bevestigd land.'),
  openCents: cents.describe('Telt mee als de voorgestelde landen kloppen.'),
  payees: z.array(
    z.object({
      key: z.string().describe('Sleutel om het land te bevestigen.'),
      name: z.string(),
      contactId: z.uuid().nullable(),
      contactCountry: z.string().nullable(),
      bankCountries: z.array(z.string()),
      confirmed: z.object({ country: z.string(), nature: z.string(), address: z.string() }).nullable(),
      address: z.string().describe('Bevestigd adres, anders dat van de relatie.'),
      paidCents: cents,
      debtIncreaseCents: cents.describe('Hoeveel de openstaande schuld in het jaar gegroeid is.'),
      countingCents: cents,
      payments: z.array(z.object({ date: z.string(), amountCents: cents, description: z.string().nullable(), lists: z.array(z.string()).describe('be, eu of added; leeg telt niet mee.') })),
      missing: z.array(z.string()),
    }),
  ),
  otherCountries: z.array(z.object({ country: z.string(), name: z.string(), paidCents: cents, askGlobalForum: z.boolean() })).describe('Betalingen naar andere landen dan België, die nu niet meetellen.'),
  added: z.array(z.object({ country: z.string(), from: z.string(), until: z.string(), source: z.string() })),
  lists: z.array(z.object({ list: z.string(), from: z.string(), until: z.string().nullable(), source: z.string(), countries: z.array(z.string()) })),
  warnings: z.array(z.string()),
});
export type ListedStates = z.infer<typeof listedStatesSchema>;

const NAME = (code: string) => countryName('nl', code);

const saved = async (tx: Tx, ctx: Ctx, year: number): Promise<Saved> => (await loadYearInput<Saved>(tx, ctx, KIND, year)) ?? { decisions: {}, added: [] };

/** A payee without a contact is known by its account number and name; the key does not show either. */
const payeeKey = (contactId: string | null, iban: string | null, name: string | null) => contactId ?? createHash('sha256').update(`${iban ?? ''}|${(name ?? '').trim().toLowerCase()}`).digest('hex').slice(0, 32);

interface Payee {
  key: string;
  name: string;
  contactId: string | null;
  contactCountry: string | null;
  contactAddress: string;
  bankCountries: Set<string>;
  payments: { date: string; amountCents: number; description: string | null }[];
  debtStartCents: number;
  debtEndCents: number;
}

async function payeesOf(tx: Tx, ctx: Ctx, year: number): Promise<Payee[]> {
  const [from, to] = [`${year}-01-01`, `${year}-12-31`];
  const payees = new Map<string, Payee>();
  const payee = (key: string, name: string, contactId: string | null): Payee => {
    const found = payees.get(key) ?? { key, name, contactId, contactCountry: null, contactAddress: '', bankCountries: new Set<string>(), payments: [], debtStartCents: 0, debtEndCents: 0 };
    payees.set(key, found);
    return found;
  };
  // Money that left a bank account. The payee is the contact of the document that was paid, else of the account number or the exact name.
  const bank = await tx.execute<{ date: string; name: string | null; iban: string | null; description: string | null; amount: string; contact: string | null; contact_name: string | null }>(sql`
    select min(e.date)::text as date, t.counterparty_name as name, t.counterparty_iban as iban, t.description, (-sum(l.amount_cents))::text as amount, c.id as contact, c.company_name as contact_name
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join bank_transactions t on t.administration_id = e.administration_id and t.id = e.bank_transaction_id
      join bank_accounts b on b.administration_id = t.administration_id and b.id = t.bank_account_id and b.ledger_account_id = l.ledger_account_id
      left join contacts c on c.administration_id = t.administration_id and c.id = coalesce(
        (select min(d.contact_id::text)::uuid from journal_lines p join journal_entries pe on pe.administration_id = p.administration_id and pe.id = p.entry_id
           join purchase_documents d on d.administration_id = p.administration_id and d.id = p.purchase_document_id
          where p.administration_id = t.administration_id and pe.bank_transaction_id = t.id having count(distinct d.contact_id) = 1),
        (select i.contact_id from contact_ibans i where i.administration_id = t.administration_id and i.iban = t.counterparty_iban),
        (select min(n.id::text)::uuid from contacts n where n.administration_id = t.administration_id and n.archived_at is null and lower(n.company_name) = lower(t.counterparty_name) having count(*) = 1))
     where l.administration_id = ${ctx.administrationId} and e.date between ${from}::date and ${to}::date
     group by t.id, t.counterparty_name, t.counterparty_iban, t.description, c.id, c.company_name having sum(l.amount_cents) < 0
     order by 1, t.id`);
  for (const t of bank.rows) {
    const p = payee(payeeKey(t.contact, t.iban, t.name), t.contact_name ?? t.name ?? 'Zonder naam', t.contact);
    if (t.iban && /^[A-Z]{2}\d{2}/.test(t.iban)) p.bankCountries.add(t.iban.slice(0, 2));
    p.payments.push({ date: t.date, amountCents: Number(t.amount), description: t.description });
  }
  // What somebody else advanced for the company, and what was owed per supplier before and after the year.
  const suppliers = await tx.execute<{ contact: string; name: string; start: string; end: string; private: string; private_date: string | null }>(sql`
    select c.id as contact, c.company_name as name,
           coalesce(-sum(l.amount_cents) filter (where e.date < ${from}::date), 0)::text as start,
           coalesce(-sum(l.amount_cents), 0)::text as end,
           coalesce(sum(l.amount_cents) filter (where e.source_type = 'private_payment' and e.date >= ${from}::date), 0)::text as private,
           (max(e.date) filter (where e.source_type = 'private_payment' and e.date >= ${from}::date))::text as private_date
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      join purchase_documents d on d.administration_id = l.administration_id and d.id = l.purchase_document_id
      join contacts c on c.administration_id = d.administration_id and c.id = d.contact_id
     where l.administration_id = ${ctx.administrationId} and a.system_role = 'creditors' and e.date <= ${to}::date
     group by c.id, c.company_name`);
  for (const s of suppliers.rows) {
    if (s.start === s.end && s.private === '0' && !payees.has(s.contact)) continue;
    const p = payee(s.contact, s.name, s.contact);
    [p.debtStartCents, p.debtEndCents] = [Number(s.start), Number(s.end)];
    if (Number(s.private) > 0) p.payments.push({ date: s.private_date!, amountCents: Number(s.private), description: 'Betaald door iemand anders voor de onderneming' });
  }
  const ids = [...payees.values()].flatMap((p) => (p.contactId ? [p.contactId] : []));
  if (ids.length > 0) {
    const rows = await tx.execute<{ id: string; country: string; line1: string | null; line2: string | null; postal: string | null; city: string | null; ibans: string[] | null }>(sql`
      select c.id, c.country_code as country, c.address_line1 as line1, c.address_line2 as line2, c.postal_code as postal, c.city, (select array_agg(i.iban) from contact_ibans i where i.administration_id = c.administration_id and i.contact_id = c.id) as ibans
        from contacts c where c.administration_id = ${ctx.administrationId} and c.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    for (const c of rows.rows) {
      const p = payees.get(c.id)!;
      p.contactCountry = c.country;
      p.contactAddress = [c.line1, c.line2, [c.postal, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      // A debt has no payment that shows an account, so the known accounts say where it goes.
      if (p.payments.length === 0) for (const iban of c.ibans ?? []) p.bankCountries.add(iban.slice(0, 2));
    }
  }
  return [...payees.values()];
}

async function load(tx: Tx, ctx: Ctx, year: number): Promise<ListedStates> {
  const { decisions, added } = await saved(tx, ctx, year);
  const all = await payeesOf(tx, ctx, year);
  const payees: ListedStates['payees'] = [];
  const others = new Map<string, number>();
  let unknown = 0;
  for (const p of all) {
    const confirmed = decisions[p.key] ?? null;
    const suggested = [...(p.contactCountry ? [p.contactCountry] : []), ...p.bankCountries];
    const totals = payeeTotals({ suggested, confirmed: confirmed?.country ?? null, payments: p.payments, debtStartCents: p.debtStartCents, debtEndCents: p.debtEndCents }, year, added);
    if (!confirmed && suggested.length === 0) unknown += p.payments.length;
    if (!confirmed && totals.countingCents === 0) {
      const country = suggested.find((c) => c !== 'BE');
      const paid = p.payments.reduce((n, x) => n + x.amountCents, 0);
      if (country && paid > 0) others.set(country, (others.get(country) ?? 0) + paid);
      continue;
    }
    const address = confirmed?.address || p.contactAddress;
    const missing: string[] = [];
    if (!confirmed) missing.push('Bevestig het land.');
    if (!confirmed || totals.countingCents > 0) {
      if (!confirmed?.nature) missing.push('Vul de aard van de betalingen in.');
      if (!address) missing.push('Vul het volledige adres in.');
    }
    payees.push({
      key: p.key,
      name: p.name,
      contactId: p.contactId,
      contactCountry: p.contactCountry,
      bankCountries: [...p.bankCountries].sort(),
      confirmed,
      address,
      paidCents: totals.paidCents,
      debtIncreaseCents: totals.debtIncreaseCents,
      countingCents: totals.countingCents,
      payments: p.payments.map((x, i) => ({ ...x, lists: totals.lists[i]! })),
      missing,
    });
  }
  payees.sort((a, b) => b.countingCents - a.countingCents || a.name.localeCompare(b.name, 'nl'));
  const sum = (rows: typeof payees) => rows.reduce((n, p) => n + p.countingCents, 0);
  const confirmedCents = sum(payees.filter((p) => p.confirmed));
  const openCents = sum(payees.filter((p) => !p.confirmed));
  const warnings = ['De app kent de lijst van het Mondiaal Forum niet. Kijk op de lijst van Staten van de FOD Financiën of er nog andere landen meetellen, en voeg ze hieronder toe.'];
  if (`${year}-12-31` > LISTED_STATES_CHECKED_ON) warnings.push(`De landenlijsten zijn nagekeken op ${LISTED_STATES_CHECKED_ON.split('-').reverse().join('-')}. Ze kunnen daarna veranderd zijn.`);
  const [open] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from bank_transactions where administration_id = ${ctx.administrationId} and journal_entry_id is null and amount_cents < 0 and booking_date between ${`${year}-01-01`}::date and ${`${year}-12-31`}::date`)).rows;
  if (open!.n > 0) warnings.push(`${open!.n} ${open!.n === 1 ? 'betaling is' : 'betalingen zijn'} nog niet geboekt bij Bank en ${open!.n === 1 ? 'telt' : 'tellen'} dus niet mee.`);
  if (unknown > 0) warnings.push(`Bij ${unknown} ${unknown === 1 ? 'betaling' : 'betalingen'} zonder relatie en zonder rekeningnummer weet de app het land niet.`);
  const [currency] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from currency_accounts where administration_id = ${ctx.administrationId}`)).rows;
  if (currency!.n > 0) warnings.push('Betalingen van een rekening in vreemde valuta staan hier niet bij. Tel ze zelf mee.');
  return {
    year,
    state: formState(confirmedCents, openCents),
    thresholdCents: LISTED_STATES_THRESHOLD_CENTS,
    confirmedCents,
    openCents,
    payees,
    otherCountries: [...others].map(([country, paidCents]) => ({ country, name: NAME(country), paidCents, askGlobalForum: GLOBAL_FORUM_HINTS.includes(country) })).sort((a, b) => Number(b.askGlobalForum) - Number(a.askGlobalForum) || b.paidCents - a.paidCents),
    added,
    lists: STATE_LISTS.filter((l) => l.from <= `${year}-12-31` && (l.until === null || l.until >= `${year}-01-01`)).map((l) => ({ ...l, countries: [...l.countries] })),
    warnings,
  };
}

const year = z.number().int().min(LISTED_STATES_FIRST_YEAR, `De landenlijsten beginnen in ${LISTED_STATES_FIRST_YEAR}.`).max(2999);
const country = z.string().regex(/^[A-Z]{2}$/, 'Een land heeft twee hoofdletters, bijvoorbeeld AE.').refine((c) => c !== 'ZZ' && NAME(c) !== c, 'Dit land bestaat niet.');
const idempotencyKey = z.string().min(1).max(200).optional();
const yearInput = z.object({ year }).strict();

export async function getListedStates(ctx: Ctx, input: z.input<typeof yearInput>): Promise<ListedStates> {
  const q = parseInput(yearInput, input);
  return read(ctx, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    return load(tx, ctx, q.year);
  });
}

/** The two saves below change one record per year; the lock keeps them apart. */
const lock = (tx: Tx, ctx: Ctx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`listed-states:${ctx.administrationId}`}, 0))`);

export const confirmPayeeInput = z
  .object({
    year,
    key: z.string().min(1).max(64),
    country: country.describe('Waar de begunstigde gevestigd is of de rekening heeft, bijvoorbeeld AE. BE als het land uit de boeken niet klopt.'),
    nature: z.string().trim().max(500).default('').describe('Aard van de betalingen, bijvoorbeeld commissies.'),
    address: z.string().trim().max(500).default('').describe('Volledig adres; leeg neemt het adres van de relatie.'),
    idempotencyKey,
  })
  .strict();

export async function confirmPayeeCountry(ctx: Ctx, input: z.input<typeof confirmPayeeInput>): Promise<ListedStates> {
  const { idempotencyKey: idem, ...data } = parseInput(confirmPayeeInput, input);
  return mutate(ctx, { action: 'listed_states.confirm', entityType: 'year_inputs', input: data, idempotencyKey: idem }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    await lock(tx, ctx);
    const now = await saved(tx, ctx, data.year);
    if (!now.decisions[data.key] && !(await payeesOf(tx, ctx, data.year)).some((p) => p.key === data.key)) throw notFound('Begunstigde');
    const { year: y, key, ...decision } = data;
    const id = await saveYearInput(tx, ctx, KIND, y, { ...now, decisions: { ...now.decisions, [key]: decision } });
    return { result: await load(tx, ctx, y), entityId: id, summary: { year: y, country: data.country } };
  });
}

export const addListedStateInput = z
  .object({
    year,
    country,
    from: z.iso.date().optional().describe('Eerste dag waarop het land meetelt; leeg is 1 januari.'),
    until: z.iso.date().optional().describe('Laatste dag; leeg is 31 december.'),
    source: z.string().trim().min(3, 'Zeg op welke lijst het land staat.').max(500).describe('Op welke officiële lijst het land staat, met datum of link.'),
    idempotencyKey,
  })
  .strict();

/** Adds a country for a year, or replaces it. */
export async function addListedState(ctx: Ctx, input: z.input<typeof addListedStateInput>): Promise<ListedStates> {
  const { idempotencyKey: idem, ...data } = parseInput(addListedStateInput, input);
  const [first, last] = [`${data.year}-01-01`, `${data.year}-12-31`];
  const entry: AddedState = { country: data.country, from: data.from ?? first, until: data.until ?? last, source: data.source };
  if (entry.from < first || entry.until > last || entry.from > entry.until) throw new ServiceError('validation', `Kies een periode binnen ${data.year}.`);
  return mutate(ctx, { action: 'listed_states.add_country', entityType: 'year_inputs', input: data, idempotencyKey: idem }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    if (listedOn(entry.country, entry.from).length > 0 && listedOn(entry.country, entry.until).length > 0 && listedInYear(entry.country, data.year)) throw new ServiceError('validation', `${NAME(entry.country)} staat al op een lijst in de app.`);
    await lock(tx, ctx);
    const now = await saved(tx, ctx, data.year);
    if (now.added.length >= 60 && !now.added.some((a) => a.country === entry.country)) throw new ServiceError('validation', 'Er staan al 60 landen bij dit jaar.');
    const added = [...now.added.filter((a) => a.country !== entry.country), entry].sort((a, b) => a.country.localeCompare(b.country));
    const id = await saveYearInput(tx, ctx, KIND, data.year, { ...now, added });
    return { result: await load(tx, ctx, data.year), entityId: id, summary: { year: data.year, country: entry.country } };
  });
}

/** Takes a country off again that was added by mistake. Only in the app: nothing is removed through MCP (SPEC.md point 12). */
export async function removeListedState(ctx: Ctx, input: { year: number; country: string; idempotencyKey?: string }): Promise<ListedStates> {
  const { idempotencyKey: idem, ...data } = parseInput(z.object({ year, country, idempotencyKey }).strict(), input);
  return mutate(ctx, { action: 'listed_states.remove_country', entityType: 'year_inputs', input: data, idempotencyKey: idem }, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    await lock(tx, ctx);
    const now = await saved(tx, ctx, data.year);
    if (!now.added.some((a) => a.country === data.country)) throw notFound('Land');
    const id = await saveYearInput(tx, ctx, KIND, data.year, { ...now, added: now.added.filter((a) => a.country !== data.country) });
    return { result: await load(tx, ctx, data.year), entityId: id, summary: data };
  });
}
