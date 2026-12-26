import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type PartnerAccountRef, type PartnerAmount, type PartnerRole, MAX_PARTNERS, FULL_SHARE_PPM, formatSharePercentage, partnerAccountName, partnerAccounts, partnerCapital, proposeDistribution, validatePartners,
} from '@/core/partners';
import { type AccountBalance, isYearClosingAccount } from '@/core/vat-closing';
import { sumCents } from '@/core/money';
import { ownerBooking } from '@/core/legal-form-profiles';
import { fiscalYearClosings, ledgerAccounts, partners, profitDistributions } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { loadProfile, missingAccount } from './legal-form';
import { mutate, parseInput, read } from './run';

/**
 * The partners of a vof or maatschap (PLAN.md fase 14): who they are and their percentages, the accounts of a
 * private booking, and the capital per partner. An administration with another legal form has none.
 */

export const partnerSchema = z.object({
  id: z.uuid(),
  position: z.number().int().describe('Nummer van de vennoot, 1 tot en met 9.'),
  name: z.string(),
  profitSharePpm: z.number().int().describe('Aandeel in het resultaat in miljoensten: 1000000 is 100%.'),
  profitSharePercentage: z.string().describe('Hetzelfde aandeel als percentage, bijvoorbeeld 33,3333.'),
});
export type Partner = z.infer<typeof partnerSchema>;

const nameField = z.string().trim().min(1, 'Vul van elke vennoot de naam in.').max(100);
const shareField = z.number().int().min(0).max(FULL_SHARE_PPM);
/** The partners of a new vof or maatschap, in order. */
export const newPartnersInput = z.array(z.object({ name: nameField, profitSharePpm: shareField }).strict()).max(MAX_PARTNERS);

const toPartner = (r: { id: string; position: number; name: string; profitSharePpm: number }): Partner => ({ ...r, profitSharePercentage: formatSharePercentage(r.profitSharePpm) });

export async function loadPartners(tx: Tx, administrationId: string): Promise<Partner[]> {
  const rows = await tx
    .select({ id: partners.id, position: partners.position, name: partners.name, profitSharePpm: partners.profitSharePpm })
    .from(partners)
    .where(eq(partners.administrationId, administrationId))
    .orderBy(asc(partners.position));
  return rows.map(toPartner);
}

/** The partners in order; empty for another legal form. */
export function listPartners(ctx: Ctx): Promise<{ items: Partner[] }> {
  return read(ctx, async (tx) => ({ items: await loadPartners(tx, ctx.administrationId) }));
}

export async function loadPartnerAccounts(tx: Tx, administrationId: string): Promise<PartnerAccountRef[]> {
  const rows = await tx
    .select({ accountId: ledgerAccounts.id, partnerId: ledgerAccounts.partnerId, role: ledgerAccounts.partnerRole })
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.administrationId, administrationId), isNotNull(ledgerAccounts.partnerId)));
  return rows.map((r) => ({ accountId: r.accountId, partnerId: r.partnerId!, role: r.role! }));
}

function assertValidPartners(list: readonly { name: string; profitSharePpm: number }[]) {
  const errors = validatePartners(list);
  if (errors.length > 0) throw new ServiceError('validation', errors.join(' '), errors);
}

/** Adds partners from `position` on, each with their four accounts. The caller checked that they are complete. */
async function insertPartners(tx: Tx, administrationId: string, added: readonly { name: string; profitSharePpm: number }[], position: number): Promise<string[]> {
  const existing = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, administrationId));
  const taken = new Set(existing.map((a) => a.code));
  const codes: string[] = [];
  for (const [i, p] of added.entries()) {
    const [row] = await tx.insert(partners).values({ administrationId, name: p.name, position: position + i, profitSharePpm: p.profitSharePpm }).returning({ id: partners.id });
    if (!row) throw new Error('partner insert returned nothing');
    for (const a of partnerAccounts({ name: p.name, position: position + i }, taken)) {
      taken.add(a.code);
      codes.push(a.code);
      await tx.insert(ledgerAccounts).values({ administrationId, code: a.code, name: a.name, type: a.type, closesAtYearEnd: a.closesAtYearEnd, partnerId: row.id, partnerRole: a.role });
    }
  }
  return codes;
}

/** For the onboarding: the partners of a legal form that has them, and none for another. Returns the new account codes. */
export async function applyPartners(tx: Tx, administrationId: string, hasPartners: boolean, given: z.output<typeof newPartnersInput> | undefined): Promise<string[]> {
  if (!hasPartners) {
    if (given && given.length > 0) throw new ServiceError('validation', 'Alleen een vof of maatschap heeft vennoten.');
    return [];
  }
  assertValidPartners(given ?? []);
  return insertPartners(tx, administrationId, given!, 1);
}

export const updatePartnersInput = z
  .object({
    /** All partners: the existing ones with their id, and new ones without. */
    partners: z.array(z.object({ id: z.uuid().optional(), name: nameField, profitSharePpm: shareField }).strict()).max(MAX_PARTNERS),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

/**
 * Changes names and percentages, and adds partners. A partner cannot be removed: their accounts are in the books.
 * The percentages count for the proposal at the next year closings; closed years keep their division.
 */
export async function updatePartners(ctx: Ctx, input: z.input<typeof updatePartnersInput>): Promise<{ items: Partner[] }> {
  const { idempotencyKey, ...data } = parseInput(updatePartnersInput, input);
  return mutate(ctx, { action: 'partner.update', entityType: 'partner', input: data, idempotencyKey }, async (tx) => {
    // As everywhere: the period guard before any row.
    await tx.execute(sql`select app.lock_periods_for_closing()`);
    if (!(await loadProfile(tx, ctx.administrationId)).hasPartners) throw new ServiceError('validation', 'Alleen een vof of maatschap heeft vennoten.');
    const current = await loadPartners(tx, ctx.administrationId);
    if (current.length === 0) throw new ServiceError('validation', 'Rond eerst de inrichting van de administratie af.');
    const kept = data.partners.filter((p) => p.id !== undefined);
    if (kept.some((p) => !current.some((c) => c.id === p.id))) throw notFound('Vennoot');
    if (kept.length !== current.length || new Set(kept.map((p) => p.id)).size !== current.length) {
      throw new ServiceError('validation', 'Een vennoot kan niet weg: zijn of haar rekeningen staan in de boekhouding. Is iemand uitgetreden, zet het winstpercentage dan op 0.');
    }
    assertValidPartners(data.partners);
    const accounts = await loadPartnerAccounts(tx, ctx.administrationId);
    // Names are unique at every moment, so two partners that swap names first give up their own.
    for (const p of kept) {
      if (current.find((c) => c.id === p.id)!.name !== p.name) await tx.update(partners).set({ name: `~${p.id}` }).where(and(eq(partners.administrationId, ctx.administrationId), eq(partners.id, p.id!)));
    }
    for (const p of kept) {
      const before = current.find((c) => c.id === p.id)!;
      if (before.name === p.name && before.profitSharePpm === p.profitSharePpm) continue;
      await tx.update(partners).set({ name: p.name, profitSharePpm: p.profitSharePpm }).where(and(eq(partners.administrationId, ctx.administrationId), eq(partners.id, before.id)));
      if (before.name === p.name) continue;
      for (const a of accounts.filter((x) => x.partnerId === before.id)) {
        await tx.update(ledgerAccounts).set({ name: partnerAccountName(a.role, p.name) }).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, a.accountId)));
      }
    }
    const added = await insertPartners(tx, ctx.administrationId, data.partners.filter((p) => p.id === undefined), current.length + 1);
    const items = await loadPartners(tx, ctx.administrationId);
    return { result: { items }, summary: { partners: items.map((p) => ({ position: p.position, profitSharePpm: p.profitSharePpm })), accountsAdded: added } };
  });
}

// ===== Private booking =====

export interface OwnerAccounts {
  deposits: string;
  withdrawals: string;
  /** Whose accounts these are; null for a legal form without partners. */
  partner: Partner | null;
}

/** The partner a private booking names: required in a vof or maatschap, refused elsewhere. */
export async function requirePartner(tx: Tx, administrationId: string, hasPartners: boolean, partnerId: string | null | undefined): Promise<Partner | null> {
  if (!hasPartners) {
    if (partnerId) throw new ServiceError('validation', 'Een vennoot opgeven kan alleen bij een vof of maatschap.');
    return null;
  }
  const all = await loadPartners(tx, administrationId);
  if (!partnerId) throw new ServiceError('validation', `Geef op van welke vennoot dit privé is: ${all.map((p) => p.name).join(', ')}.`);
  const partner = all.find((p) => p.id === partnerId);
  if (!partner) throw notFound('Vennoot');
  return partner;
}

/** Where money to or from the owner goes, from the profile of the legal form and the partner. */
export async function ownerAccounts(tx: Tx, ctx: Ctx, partnerId: string | undefined): Promise<OwnerAccounts> {
  const profile = await loadProfile(tx, ctx.administrationId);
  const partner = await requirePartner(tx, ctx.administrationId, profile.hasPartners, partnerId);
  if (partner) {
    const own = (await loadPartnerAccounts(tx, ctx.administrationId)).filter((a) => a.partnerId === partner.id);
    const account = (role: PartnerRole) => own.find((a) => a.role === role)!.accountId;
    return { deposits: account('deposits'), withdrawals: account('withdrawals'), partner };
  }
  const roles = ownerBooking(profile);
  if (!roles) throw new ServiceError('validation', 'Deze rechtsvorm heeft geen privérekeningen.');
  const rows = await tx.select({ id: ledgerAccounts.id, role: ledgerAccounts.systemRole }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), isNotNull(ledgerAccounts.systemRole)));
  const byRole = (role: string, use: string) => {
    const id = rows.find((r) => r.role === role)?.id;
    if (!id) throw missingAccount(`voor ${profile.words.privateInline} (${use})`, rows.some((r) => r.role === 'equity'));
    return id;
  };
  return { deposits: byRole(roles.deposits, 'storting'), withdrawals: byRole(roles.withdrawals, 'opname'), partner: null };
}

// ===== Capital per partner =====

export const partnerCapitalInput = z.object({ year: z.number().int().min(1900).max(9999) }).strict();

const amounts = {
  openingCents: z.number().int().describe('Kapitaal op 1 januari.'),
  depositsCents: z.number().int().describe('Privéstortingen, ook zelf betaalde bonnen.'),
  withdrawalsCents: z.number().int().describe('Privé-opnamen, negatief.'),
  incomeTaxCents: z.number().int().describe('Inkomstenbelasting en Zvw die de onderneming betaalde, negatief.'),
  otherCents: z.number().int().describe('Rechtstreeks op de kapitaalrekening geboekt, zoals een ingebracht bedrijfsmiddel.'),
  profitShareCents: z.number().int().describe('Aandeel in het resultaat uit de jaarafsluiting; 0 zolang het jaar niet is afgesloten.'),
  closingCents: z.number().int().describe('Kapitaal op 31 december: de som van de andere bedragen.'),
};

export const partnerCapitalSchema = z.object({
  year: z.number().int(),
  yearClosed: z.boolean(),
  partners: z
    .array(
      z.object({
        partnerId: z.uuid(),
        position: z.number().int(),
        name: z.string(),
        profitSharePpm: z.number().int().describe('Winstpercentage in miljoensten; van een jaar dat al eens is afgesloten zoals het toen was.'),
        profitSharePercentage: z.string(),
        ...amounts,
        proposedShareCents: z.number().int().nullable().describe('Voorstel op percentage voor het nog niet verdeelde resultaat; null als het jaar is afgesloten.'),
      }),
    )
    .describe('Leeg bij een andere rechtsvorm. Wat het kapitaal verhoogt is positief.'),
  totals: z.object(amounts),
  undividedResultCents: z.number().int().describe('Resultaat t/m 31 december dat nog niet over de vennoten is verdeeld.'),
  otherEquityCents: z.number().int().describe('Eigen vermogen dat op geen rekening van een vennoot staat.'),
});
export type PartnerCapitalView = z.infer<typeof partnerCapitalSchema>;

/** Beginning capital, deposits, withdrawals, share of the result and closing capital per partner, from the journal. */
export async function loadPartnerCapital(tx: Tx, administrationId: string, year: number): Promise<PartnerCapitalView> {
  const list = await loadPartners(tx, administrationId);
  const accounts = await loadPartnerAccounts(tx, administrationId);
  const last = `${String(year).padStart(4, '0')}-12-31`;
  const lines = list.length === 0 ? [] : (
    await tx.execute<{ date: string; source_type: string; is_closing: boolean; account_id: string; amount: string; type: string; system_role: string | null; closes: boolean }>(sql`
      select e.date::text as date, e.source_type, e.fiscal_year_closing_id is not null or i.id is not null as is_closing, l.ledger_account_id as account_id, sum(l.amount_cents)::text as amount, a.type, a.system_role, a.closes_at_year_end as closes
        from journal_entries e
        join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
        join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
        -- A year closing that came in with an auditfile: on 31-12, on result accounts and accounts of partners only,
        -- to capital from something else (B143).
        left join lateral (
          select c.id from journal_entries c
           where c.administration_id = e.administration_id and c.id = e.id and c.source_type = 'ledger_import' and c.date = ${last}::date
             and (select bool_or(x.partner_role = 'capital') and bool_or(x.partner_role is distinct from 'capital') and bool_and(x.type in ('revenue', 'expense') or x.partner_id is not null)
                    from journal_lines k join ledger_accounts x on x.administration_id = k.administration_id and x.id = k.ledger_account_id
                   where k.administration_id = c.administration_id and k.entry_id = c.id)) i on true
       where e.administration_id = ${administrationId} and e.date <= ${last}::date and a.type in ('equity', 'revenue', 'expense')
       group by e.date, e.source_type, e.fiscal_year_closing_id is not null or i.id is not null, l.ledger_account_id, a.type, a.system_role, a.closes_at_year_end`)
  ).rows.map((r) => ({ date: r.date, sourceType: r.source_type, isClosing: r.is_closing, accountId: r.account_id, amountCents: Number(r.amount), type: r.type, systemRole: r.system_role, closesAtYearEnd: r.closes }));
  const [closing] = await tx
    .select({ id: fiscalYearClosings.id })
    .from(fiscalYearClosings)
    .where(and(eq(fiscalYearClosings.administrationId, administrationId), eq(fiscalYearClosings.year, year), isNull(fiscalYearClosings.reopenedAt)));
  const shares = await loadYearShares(tx, administrationId, year, list);
  const minus = (n: number) => (n === 0 ? 0 : -n);
  const result = minus(sumCents(lines.filter((l) => l.type !== 'equity' && isYearClosingAccount(l as Pick<AccountBalance, 'type' | 'systemRole' | 'closesAtYearEnd'>)).map((l) => l.amountCents)));
  const proposal: PartnerAmount[] = closing || list.length === 0 ? [] : proposeDistribution(result, list.map((p) => ({ partnerId: p.id, profitSharePpm: shares.get(p.id)! })));
  const capital = partnerCapital(list.map((p) => p.id), accounts, lines, year);
  const ofPartners = new Set(accounts.map((a) => a.accountId));
  const total = (key: keyof typeof amounts) => sumCents(capital.map((c) => c[key]));
  return {
    year,
    yearClosed: closing !== undefined,
    partners: list.map((p, i) => {
      const { partnerId, ...c } = capital[i]!;
      const profitSharePpm = shares.get(p.id)!;
      return { partnerId, position: p.position, name: p.name, profitSharePpm, profitSharePercentage: formatSharePercentage(profitSharePpm), ...c, proposedShareCents: proposal[i]?.amountCents ?? null };
    }),
    totals: {
      openingCents: total('openingCents'), depositsCents: total('depositsCents'), withdrawalsCents: total('withdrawalsCents'), incomeTaxCents: total('incomeTaxCents'),
      otherCents: total('otherCents'), profitShareCents: total('profitShareCents'), closingCents: total('closingCents'),
    },
    undividedResultCents: result,
    otherEquityCents: minus(sumCents(lines.filter((l) => l.type === 'equity' && !ofPartners.has(l.accountId)).map((l) => l.amountCents))),
  };
}

export function getPartnerCapital(ctx: Ctx, input: z.input<typeof partnerCapitalInput>): Promise<PartnerCapitalView> {
  const { year } = parseInput(partnerCapitalInput, input);
  return read(ctx, (tx) => loadPartnerCapital(tx, ctx.administrationId, year));
}

/**
 * The percentages that count for a year: those of its last closing, also after reopening, else those of now. Who
 * became a partner after that closing has no share in that year (B144).
 */
export async function loadYearShares(tx: Tx, administrationId: string, year: number, list: readonly Partner[]): Promise<Map<string, number>> {
  const [last] = await tx
    .select({ id: fiscalYearClosings.id })
    .from(fiscalYearClosings)
    .where(and(eq(fiscalYearClosings.administrationId, administrationId), eq(fiscalYearClosings.year, year)))
    .orderBy(desc(fiscalYearClosings.closedAt))
    .limit(1);
  const divided = last ? await loadDistribution(tx, administrationId, last.id) : [];
  return new Map(list.map((p) => [p.id, divided.length > 0 ? (divided.find((d) => d.partnerId === p.id)?.profitSharePpm ?? 0) : p.profitSharePpm]));
}

/** The division of the result that a year closing recorded, by position. */
export async function loadDistribution(tx: Tx, administrationId: string, fiscalYearClosingId: string): Promise<{ partnerId: string; name: string; amountCents: number; profitSharePpm: number }[]> {
  return tx
    .select({ partnerId: profitDistributions.partnerId, name: partners.name, amountCents: profitDistributions.amountCents, profitSharePpm: profitDistributions.profitSharePpm })
    .from(profitDistributions)
    .innerJoin(partners, and(eq(partners.administrationId, profitDistributions.administrationId), eq(partners.id, profitDistributions.partnerId)))
    .where(and(eq(profitDistributions.administrationId, administrationId), eq(profitDistributions.fiscalYearClosingId, fiscalYearClosingId)))
    .orderBy(asc(partners.position));
}
