import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { type BookkeepingCountry } from '@/core/countries';
import { type VatPeriod, vatPeriod, vatPeriodFromRange, vatPeriodName } from '@/core/belgium/periods';
import { today } from '@/core/today';
import { quarterRange, shiftDate } from '@/core/vat-closing';
import { insertJournalEntry } from '@/db/journal-store';
import { auditLog, fiscalYearClosings, journalEntries, journalLines, periodLocks, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { ServiceError, newRequestId } from './context';
import { countryOf } from './country';
import { loadProfile } from './legal-form';
import { type CorrectionGroup, loadDeclaredCorrections, loadOpenCorrections, quarterLabel, reopenCorrections } from './vat-corrections';
import { loadVatPeriod } from './vat-period';
import { type VatReturnRow, findRegularReturn } from './vat-return';

/**
 * Reopening a closed fiscal year, VAT quarter (in Belgium also a VAT month) or supplementary VAT return (docs/voorstel-heropenen.md, B65-B68; B255). Runs under the owner
 * role from scripts/reopen.ts only: the app role has no right to do this, and neither the UI nor MCP offers
 * it. Never imported by the app runtime.
 *
 * Nothing is deleted and no posted entry changes. In one transaction: the closing row is marked as reopened,
 * its lock as released (a supplement has none), and the closing entry is reversed on its own date. Corrections that
 * went into a reopened return or supplement are open again (B255). The database (0012, 0042) checks the
 * same rules again. Must run as one plain transaction, without savepoints.
 */

export type ReopenTarget =
  | { kind: 'year'; year: number }
  | { kind: 'quarter'; year: number; quarter: number }
  | { kind: 'month'; year: number; month: number }
  /** The last supplement over this quarter that counts. */
  | { kind: 'supplement'; year: number; quarter: number };

export interface ReopenInput {
  administrationId: string;
  /** The user on whose behalf the period is reopened: an owner of the administration. */
  email: string;
  reason: string;
  target: ReopenTarget;
  /** Quarter, month and supplement: the user states that it was not filed (an empty filing date does not prove that). */
  notFiled?: boolean;
}

export interface ReopenReport {
  country: BookkeepingCountry;
  confirmed: boolean;
  kind: ReopenTarget['kind'];
  label: string;
  closedAt: string;
  /** The reversal of the closing entry; null when the closing had no entry (nothing booked). */
  reversal: { entryNo: number; reversesEntryNo: number; date: string } | null;
  /** The accounts of the closing entry, with their balance on the last day of the period; for a supplement on the day of that entry. Debit positive. */
  accounts: { code: string; name: string; beforeCents: number; afterCents: number }[];
  /** Bookings on Btw-afdracht (Belgium: Btw-rekening) after the period, or since the closing of the supplement. A payment of this VAT means it was filed. */
  settlementEntries: { entryNo: number; date: string; description: string; amountCents: number }[];
  /** Of a quarter the corrections that are open on it; of a supplement those that went into it. Positive VAT is to pay. */
  corrections: { entryNo: number; date: string; description: string; netVatCents: number }[];
  notes: string[];
}

const nl = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const invalid = (message: string) => new ServiceError('validation', message);

async function ownerUserId(tx: Tx, input: ReopenInput): Promise<string> {
  const r = await tx.execute<{ id: string }>(sql`
    select u.id from auth.users u
      join memberships m on m.user_id = u.id
     where lower(u.email) = lower(${input.email.trim()}) and m.administration_id = ${input.administrationId}::uuid and m.role = 'owner'`);
  const id = r.rows[0]?.id;
  if (!id) throw new ServiceError('forbidden', `${input.email} is geen eigenaar van deze administratie.`);
  return id;
}

/** The last supplement over the quarter that is not reopened. */
async function lastSupplement(tx: Tx, administrationId: string, periodStart: string): Promise<VatReturnRow | undefined> {
  const [row] = await tx
    .select()
    .from(vatReturns)
    .where(and(eq(vatReturns.administrationId, administrationId), eq(vatReturns.periodStart, periodStart), eq(vatReturns.kind, 'supplement'), isNull(vatReturns.reopenedAt)))
    .orderBy(desc(vatReturns.supplementNo))
    .limit(1);
  return row;
}

/** The last day under a full lock that still counts, on or after `from`; null when there is none. */
async function lastFullLock(tx: Tx, administrationId: string, from: string): Promise<string | null> {
  const r = await tx.execute<{ d: string | null }>(sql`
    select max(end_date)::text as d from period_locks
     where administration_id = ${administrationId}::uuid and kind = 'full' and released_at is null and end_date >= ${from}::date`);
  return r.rows[0]?.d ?? null;
}

interface Closed {
  label: string;
  start: string;
  end: string;
  closedAt: Date;
  /** A supplement has no lock. */
  lockId: string | null;
  corrections: CorrectionGroup | undefined;
  ref: { fiscalYearClosingId: string } | { vatReturnId: string };
}

async function findYear(tx: Tx, administrationId: string, year: number): Promise<Closed> {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const label = `Boekjaar ${year}`;
  const imported = await tx.execute(sql`
    select 1 from ledger_imports where administration_id = ${administrationId}::uuid and period_start <= ${end}::date and period_end >= ${start}::date`);
  if (imported.rows.length > 0) throw invalid(`${label} is geïmporteerd uit een ander pakket en kan niet worden heropend. Corrigeer in een open periode.`);
  const [closing] = await tx
    .select()
    .from(fiscalYearClosings)
    .where(and(eq(fiscalYearClosings.administrationId, administrationId), eq(fiscalYearClosings.year, year), isNull(fiscalYearClosings.reopenedAt)));
  const lastLock = await lastFullLock(tx, administrationId, start);
  if (!closing) throw invalid(lastLock ? `${label} is niet afgesloten via een jaarafsluiting en kan zo niet worden heropend.` : `${label} is niet afgesloten.`);
  if (lastLock && lastLock > end) throw invalid(`Heropen eerst boekjaar ${lastLock.slice(0, 4)}: jaren gaan van achter naar voren open.`);
  const [lock] = await tx
    .select({ id: periodLocks.id })
    .from(periodLocks)
    .where(and(eq(periodLocks.administrationId, administrationId), eq(periodLocks.kind, 'full'), eq(periodLocks.startDate, start), eq(periodLocks.endDate, end), isNull(periodLocks.releasedAt)));
  if (!lock) throw invalid(`${label} is niet afgesloten via een jaarafsluiting met een slot van 01-01 t/m 31-12 en kan zo niet worden heropend.`);
  return { label, start, end, closedAt: closing.closedAt, lockId: lock.id, corrections: undefined, ref: { fiscalYearClosingId: closing.id } };
}

/** Q1 2026, or for a Belgian monthly return the name of the month. */
const periodLabel = (p: VatPeriod) => (p.kind === 'quarter' ? `Q${p.number} ${p.year}` : `${vatPeriodName(p)} ${p.year}`);

async function findVatPeriod(tx: Tx, input: ReopenInput, period: VatPeriod): Promise<Closed> {
  const { start, end } = period;
  const label = periodLabel(period);
  const isMonth = period.kind === 'month';
  const country = await countryOf(tx, input.administrationId);
  const ret = await findRegularReturn(tx, input.administrationId, start, end);
  if (!ret) throw invalid(`${label} is niet afgesloten met een btw-aangifte in Daelder.`);
  if (ret.filedOn && country === 'BE') {
    throw invalid(`De aangifte over ${label} is ingediend op ${nl(ret.filedOn)}; deze periode blijft dicht. Boek de correctie in de eerste open periode, dan komt ze in de volgende aangifte.`);
  }
  if (ret.filedOn) {
    throw invalid(
      `De aangifte over ${label} is ingediend op ${nl(ret.filedOn)}; dit kwartaal blijft dicht. Boek een correctie op ${label}. Is het btw-verschil per saldo hooguit EUR 1.000, dan kan ze mee in de volgende aangifte. ` +
        `Is het meer, maak dan onder Rapporten, Periodes een suppletie en dien die in, uiterlijk acht weken nadat je de fout hebt ontdekt.`,
    );
  }
  // So a quarter with a supplement over it stays closed too: that needs the filing date (B252, B255).
  const fullLock = await lastFullLock(tx, input.administrationId, start);
  if (fullLock) throw invalid(`Heropen eerst boekjaar ${fullLock.slice(0, 4)}.`);
  const locks = await tx
    .select({ id: periodLocks.id, startDate: periodLocks.startDate, endDate: periodLocks.endDate, vatReturnId: periodLocks.vatReturnId })
    .from(periodLocks)
    .where(and(eq(periodLocks.administrationId, input.administrationId), eq(periodLocks.kind, 'vat'), isNull(periodLocks.releasedAt)))
    .orderBy(asc(periodLocks.startDate));
  const last = locks.at(-1);
  if (last && last.startDate > end) {
    const later = vatPeriodFromRange(last.startDate, last.endDate);
    throw invalid(`Heropen eerst ${later ? periodLabel(later) : `de periode vanaf ${nl(last.startDate)}`}: ${isMonth || later?.kind === 'month' ? 'btw-perioden' : 'kwartalen'} gaan van achter naar voren open.`);
  }
  const lock = locks.find((l) => l.vatReturnId === ret.id);
  if (!lock) throw invalid(`${label} heeft geen btw-slot bij deze aangifte en kan zo niet worden heropend.`);
  if (!input.notFiled) throw invalid(`Bevestig met --not-filed dat de aangifte over ${label} niet is ingediend. Is ze wel ingediend, dan blijft ${isMonth ? 'de maand' : 'het kwartaal'} dicht.`);
  const [open] = await loadOpenCorrections(tx, input.administrationId, { periodStart: start });
  return { label, start, end, closedAt: ret.createdAt, lockId: lock.id, corrections: open?.group, ref: { vatReturnId: ret.id } };
}

/** The last supplement over the quarter that counts (B255). A later quarter may be closed; the year of its entry may not. */
async function findSupplement(tx: Tx, input: ReopenInput, year: number, quarter: number): Promise<Closed> {
  const { start } = quarterRange(year, quarter);
  const of = `Q${quarter} ${year}`;
  const row = await lastSupplement(tx, input.administrationId, start);
  if (!row) throw invalid(`Over ${of} is geen suppletie afgesloten in Daelder.`);
  const label = `Suppletie ${row.supplementNo} over ${of}`;
  if (row.filedOn) {
    throw invalid(
      `${label} is ingediend op ${nl(row.filedOn)} en blijft staan. ` +
        (row.payableCents !== 0
          ? 'Een wijziging gaat met een bezwaar tegen de naheffingsaanslag of teruggaafbeschikking, binnen zes weken.'
          : 'Ze leverde geen bedrag op: boek een nieuwe correctie en maak daarvoor een nieuwe suppletie.'),
    );
  }
  const [entry] = await tx
    .select({ date: journalEntries.date })
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, input.administrationId), eq(journalEntries.vatReturnId, row.id), isNull(journalEntries.reversesEntryId)));
  const fullLock = entry && (await lastFullLock(tx, input.administrationId, entry.date));
  if (fullLock) throw invalid(`Heropen eerst boekjaar ${fullLock.slice(0, 4)}: de boeking van deze suppletie is van ${nl(entry.date)}.`);
  if (!input.notFiled) throw invalid(`Bevestig met --not-filed dat de suppletie over ${of} niet is ingediend. Is ze wel ingediend, dan blijft ze staan.`);
  const [declared] = await loadDeclaredCorrections(tx, input.administrationId, row.id);
  const day = entry?.date ?? today(row.createdAt);
  return { label, start: day, end: day, closedAt: row.createdAt, lockId: null, corrections: declared, ref: { vatReturnId: row.id } };
}

async function accountBalances(tx: Tx, administrationId: string, entryId: string, end: string) {
  const r = await tx.execute<{ code: string; name: string; cents: string }>(sql`
    select a.code, a.name, coalesce((
             select sum(l.amount_cents) from journal_lines l
               join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
              where l.administration_id = a.administration_id and l.ledger_account_id = a.id and e.date <= ${end}::date), 0)::text as cents
      from ledger_accounts a
     where a.administration_id = ${administrationId}::uuid
       and a.id in (select ledger_account_id from journal_lines where administration_id = ${administrationId}::uuid and entry_id = ${entryId}::uuid)
     order by a.code`);
  return r.rows.map((x) => ({ code: x.code, name: x.name, cents: Number(x.cents) }));
}

/** Reopens the period inside the caller's (top-level) transaction of the owner role. */
export async function reopenInTransaction(tx: Tx, input: ReopenInput): Promise<Omit<ReopenReport, 'confirmed'>> {
  const { administrationId, target } = input;
  const reason = input.reason.trim();
  if (reason.length === 0 || reason.length > 500) throw invalid('Geef een reden op (hooguit 500 tekens).');
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(administrationId)) throw invalid('Ongeldig administratie-id.');
  const userId = await ownerUserId(tx, input);
  await tx.execute(sql`select set_config('app.user_id', ${userId}, true), set_config('app.administration_id', ${administrationId}, true)`);
  // First, before any row lock: no booking of this administration runs until commit.
  await tx.execute(sql`select app.lock_periods_for_closing()`);

  const find = () => {
    if (target.kind === 'year') return findYear(tx, administrationId, target.year);
    if (target.kind === 'month') return findVatPeriod(tx, input, vatPeriod('month', target.year, target.month));
    return target.kind === 'quarter' ? findVatPeriod(tx, input, vatPeriod('quarter', target.year, target.quarter)) : findSupplement(tx, input, target.year, target.quarter);
  };
  const closed = await find();
  const isYear = 'fiscalYearClosingId' in closed.ref;
  const closingId = 'fiscalYearClosingId' in closed.ref ? closed.ref.fiscalYearClosingId : closed.ref.vatReturnId;
  const [original] = await tx
    .select()
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.administrationId, administrationId),
        eq(isYear ? journalEntries.fiscalYearClosingId : journalEntries.vatReturnId, closingId),
        isNull(journalEntries.reversesEntryId),
      ),
    );
  const before = original ? await accountBalances(tx, administrationId, original.id, closed.end) : [];

  // The database fills in the transaction time itself; the value here only marks the change.
  const mark = { reopenedAt: sql`now()`, reopenedByUserId: userId, reopenReason: reason };
  let openAgain = 0;
  if (isYear) {
    await tx.update(fiscalYearClosings).set(mark).where(and(eq(fiscalYearClosings.administrationId, administrationId), eq(fiscalYearClosings.id, closingId)));
  } else {
    await tx.update(vatReturns).set(mark).where(and(eq(vatReturns.administrationId, administrationId), eq(vatReturns.id, closingId)));
    openAgain = await reopenCorrections(tx, administrationId, closingId);
  }
  if (closed.lockId) {
    await tx
      .update(periodLocks)
      .set({ releasedAt: sql`now()`, releasedByUserId: userId })
      .where(and(eq(periodLocks.administrationId, administrationId), eq(periodLocks.id, closed.lockId)));
  }

  let reversal: ReopenReport['reversal'] = null;
  if (original) {
    const lines = await tx
      .select()
      .from(journalLines)
      .where(and(eq(journalLines.administrationId, administrationId), eq(journalLines.entryId, original.id)))
      .orderBy(asc(journalLines.lineNo));
    const entry = await insertJournalEntry(tx, administrationId, {
      date: original.date,
      vatDate: original.vatDate,
      description: `Heropening ${closed.label}: tegenboeking van boeking ${original.entryNo}`,
      sourceType: isYear ? 'year_close' : 'vat_return',
      reversesEntryId: original.id,
      ...closed.ref,
      createdByUserId: userId,
      createdVia: 'system',
      // A closing entry only has an account, an amount and a description per line (checked by the database).
      lines: lines.map((l) => ({ ledgerAccountId: l.ledgerAccountId, amountCents: -l.amountCents, description: l.description })),
    });
    reversal = { entryNo: entry.entryNo, reversesEntryNo: original.entryNo, date: original.date };
  }
  await tx.insert(auditLog).values({
    administrationId,
    actorUserId: userId,
    source: 'system',
    action: ({ year: 'fiscal_year.reopen', quarter: 'vat_quarter.reopen', month: 'vat_month.reopen', supplement: 'vat_supplement.reopen' } as const)[target.kind],
    entityType: isYear ? 'fiscal_year_closing' : 'vat_return',
    entityId: closingId,
    summary: { year: target.year, ...(target.kind === 'quarter' || target.kind === 'supplement' ? { quarter: target.quarter } : {}), ...(target.kind === 'month' ? { month: target.month } : {}), reason, closedAt: closed.closedAt.toISOString(), reversalEntryNo: reversal?.entryNo ?? null },
    requestId: newRequestId(),
  });
  // Run the checks at commit now, so a dry run meets them too.
  await tx.execute(sql`set constraints all immediate`);

  const after = original ? await accountBalances(tx, administrationId, original.id, closed.end) : [];
  // A supplement can be paid on the day it was closed, a return only after its quarter.
  const paidFrom = target.kind === 'supplement' ? closed.end : shiftDate(closed.end, 1);
  const settlement = isYear
    ? []
    : (
        await tx.execute<{ entry_no: string; date: string; description: string; cents: string }>(sql`
          select e.entry_no::text, e.date::text, e.description, sum(l.amount_cents)::text as cents
            from journal_entries e
            join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
            join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
           where e.administration_id = ${administrationId}::uuid and a.system_role = 'vat_settlement' and e.date >= ${paidFrom}::date and e.source_type <> 'vat_return'
           group by e.id, e.entry_no, e.date, e.description
           order by e.date, e.entry_no`)
      ).rows;
  const country = await countryOf(tx, administrationId);
  const withoutVat = (await loadVatPeriod(tx, administrationId)) === 'none';
  const profile = await loadProfile(tx, administrationId);
  const corrections = closed.corrections?.entries ?? [];
  const notes: Record<ReopenTarget['kind'], () => string[]> = {
    year: () => [
      ...(withoutVat ? [] : ['De btw-kwartalen blijven afgesloten: boekingen met btw in dit jaar worden nog steeds geweigerd.']),
      country === 'BE'
        ? 'Verandert de winst en is de belastingaangifte over dit jaar al ingediend of is de jaarrekening al neergelegd, pas die dan ook aan.'
        : profile.advancesAccount
        ? `Zijn de balans en de staat van baten en lasten over ${target.year} al vastgesteld, of is er aangifte vennootschapsbelasting gedaan, ga dan na of die moeten worden gewijzigd.`
        : `Verandert de winst en is de aangifte inkomstenbelasting over ${target.year} al gedaan, wijzig dan ook die aangifte (kan tot vijf jaar na het belastingjaar).`,
      ...(profile.hasPartners ? ['De verdeling van het resultaat vervalt en blijft bewaard. Bij het opnieuw afsluiten verdeel je het resultaat opnieuw over de vennoten; doet een vennoot al aangifte op basis van de oude verdeling, dan klopt die niet meer.'] : []),
      'Sluit het jaar na de correctie opnieuw af in de app.',
    ],
    quarter: () => [
      'De opgeslagen aangifte vervalt en blijft bewaard. Sluit het kwartaal na de correctie opnieuw af in de app; dan volgt een nieuwe aangifte.',
      ...(openAgain > 0 ? [`In deze aangifte ${openAgain === 1 ? 'was 1 correctie op een eerder kwartaal' : `waren ${openAgain} correcties op eerdere kwartalen`} meegenomen. Die ${openAgain === 1 ? 'staat' : 'staan'} weer open: bij het opnieuw afsluiten kies je of ze meegaan.`] : []),
      ...(corrections.length > 0
        ? [`Op ${closed.label} ${corrections.length === 1 ? 'staat 1 correctie' : `staan ${corrections.length} correcties`} open. Zolang het kwartaal open is, ${corrections.length === 1 ? 'telt die' : 'tellen die'} in geen enkele aangifte mee. Na het opnieuw afsluiten ${corrections.length === 1 ? 'staat ze' : 'staan ze'} open op de nieuwe aangifte. Heropenen zet ze dus niet in de aangifte over ${closed.label} zelf.`]
        : []),
      // Corrections that cancel each other out leave nothing to move.
      ...(closed.corrections && closed.corrections.rubrics.length > 0
        ? [
            `Horen ze wel in de aangifte over ${closed.label} zelf, houd dan deze volgorde aan: boek ze in de app tegen terwijl het kwartaal nog is afgesloten, heropen het kwartaal, boek ze opnieuw als gewone boeking met een datum in ${closed.label}, en sluit het kwartaal weer af. ` +
              'Zolang het kwartaal heropend is, kun je ze niet tegenboeken. Wat niet tegen te boeken is, zoals een verkoopfactuur, blijft een correctie.',
          ]
        : []),
    ],
    month: () => ['De opgeslagen aangifte vervalt en blijft bewaard. Sluit de maand na de correctie opnieuw af in de app; dan volgt een nieuwe aangifte.'],
    supplement: () => [
      `De suppletie vervalt en blijft bewaard. Haar correcties staan weer open op ${quarterLabel(closed.corrections!)}. Maak een nieuwe suppletie, of kies bij het afsluiten van een volgend kwartaal of ze meegaan: dat kan tot en met EUR 1.000 btw per saldo.`,
    ],
  };
  return {
    country,
    kind: target.kind,
    label: closed.label,
    closedAt: closed.closedAt.toISOString(),
    reversal,
    accounts: before.map((b, i) => ({ code: b.code, name: b.name, beforeCents: b.cents, afterCents: after[i]!.cents })),
    settlementEntries: settlement.map((s) => ({ entryNo: Number(s.entry_no), date: s.date, description: s.description, amountCents: Number(s.cents) })),
    corrections: corrections.map((c) => ({ entryNo: c.entryNo, date: c.date, description: c.description, netVatCents: c.netVatCents })),
    notes: notes[target.kind](),
  };
}

class DryRun extends Error {}

/**
 * Reopens a period, or with `confirm: false` only shows what would happen: the same work and checks, rolled
 * back at the end. The administration cannot book while it runs.
 */
export async function reopenPeriod(db: Tx, input: ReopenInput, opts: { confirm: boolean }): Promise<ReopenReport> {
  if (opts.confirm) return { confirmed: true, ...(await db.transaction((tx) => reopenInTransaction(tx, input))) };
  let report: Omit<ReopenReport, 'confirmed'> | undefined;
  try {
    await db.transaction(async (tx) => {
      report = await reopenInTransaction(tx, { ...input, notFiled: true });
      throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  const notes = report!.notes;
  if (input.target.kind !== 'year' && !input.notFiled) {
    notes.unshift(`Heropenen kan alleen als deze ${input.target.kind === 'supplement' ? 'suppletie' : 'aangifte'} niet is ingediend. Bevestig dat met --not-filed.`);
  }
  return { confirmed: false, ...report!, notes };
}
