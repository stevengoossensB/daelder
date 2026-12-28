import { type Cents, formatEuro } from '../money';
import { type AccountType } from '../seed-data';
import { XmlError, children, parseXml, textAt } from '../xml';
import { isAppropriation } from './appropriation';

/**
 * Past financial years from Expert/M Plus (docs/beslissingen-belgie.md BE57 to BE59, docs/expertm.md). A backup of a
 * dossier is a SQL Server file; docker/expertm turns it into records, one JSON object per line. This reads those records
 * strictly, and works out what a run of years becomes in the books. Everything here is pure; amounts are whole cents,
 * debit positive.
 */

export class ExpertmError extends Error {}

export const EXPERTM_FORMAT = 'daelder-expertm';

const MAX_LINES = 1_000_000;
const MAX_YEARS = 60;
const MAX_ACCOUNTS = 5_000;
const MAX_RELATIONS = 50_000;
/** Per entry: the database adds up a whole entry again for each of its lines. */
const MAX_ENTRY_LINES = 5_000;
const MAX_TEXT = 300;

export interface ExpertmYear {
  id: number;
  label: string;
  from: string;
  to: string;
  /** Locked in Expert/M. */
  closed: boolean;
  /** The entry that brings in the balances of the year before. */
  opening: string | null;
}

export interface ExpertmRelation {
  id: string;
  name: string;
  street: string | null;
  postal: string | null;
  city: string | null;
  country: string | null;
  vatCountry: string | null;
  vat: string | null;
  email: string | null;
  phone: string | null;
}

export interface ExpertmJournal {
  id: string;
  name: string;
  kind: 'purchase' | 'sales' | 'bank' | 'opening' | 'closing' | 'general';
  iban: string | null;
  account: string | null;
  currency: string | null;
}

/** An open or paid document of a customer (id S...) or supplier (id P...). */
export interface ExpertmDocument {
  id: string;
  relation: string | null;
  number: string;
  /** The number on the invoice, when somebody typed it in. */
  reference: string | null;
  date: string;
  due: string | null;
  totalCents: Cents;
  vatCents: Cents;
  /** What Expert/M itself says is left. */
  openCents: Cents;
}

export interface ExpertmLine {
  account: string;
  cents: Cents;
  document: string | null;
  relation: string | null;
  text: string | null;
  foreign: { currency: string; cents: number } | null;
}

export interface ExpertmEntry {
  id: string;
  year: number;
  period: number;
  date: string;
  journal: string;
  number: string;
  reference: string | null;
  lines: ExpertmLine[];
}

export interface ExpertmVatReturn {
  period: string;
  date: string | null;
  final: boolean;
  dueCents: Cents;
  refundCents: Cents;
}

export interface ExpertmDossier {
  program: string | null;
  companyName: string | null;
  vat: string | null;
  years: ExpertmYear[];
  /** First and last day per booking period, by `year:number`. */
  periods: Map<string, { from: string; to: string }>;
  accounts: Map<string, string>;
  journals: Map<string, ExpertmJournal>;
  relations: Map<string, ExpertmRelation>;
  documents: Map<string, ExpertmDocument>;
  entries: ExpertmEntry[];
  vatReturns: ExpertmVatReturn[];
  /** What the dossier has and the import leaves out, with the number of records. */
  skipped: { what: string; count: number }[];
}

// ===== Reading =====

type Row = Record<string, unknown>;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(s: string): boolean {
  if (!ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const damaged = (line: number, what: string) => new ExpertmError(`Het bestand is beschadigd: regel ${line}, ${what}.`);

/** Reads the records of the converter. A file that is cut off, does not balance or refers to something unknown is refused as a whole. */
export function parseExpertm(input: string | Uint8Array): ExpertmDossier {
  let text: string;
  try {
    text = typeof input === 'string' ? input : new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    throw new ExpertmError('Dit is geen omgezette back-up van Expert/M.');
  }
  const rows = text.replace(/^\uFEFF/, '').split('\n');
  if (rows.length > MAX_LINES) throw new ExpertmError('Het bestand is te groot.');
  const dossier: ExpertmDossier = {
    program: null, companyName: null, vat: null, years: [], periods: new Map(), accounts: new Map(), journals: new Map(), relations: new Map(), documents: new Map(), entries: [], vatReturns: [], skipped: [],
  };
  const entries = new Map<string, ExpertmEntry>();
  let started = false;
  let ended = false;
  let lineCount = 0;

  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i]!.trim();
    if (raw === '') continue;
    const n = i + 1;
    let r: Row;
    try {
      r = JSON.parse(raw) as Row;
    } catch {
      if (!started) throw new ExpertmError('Dit is geen omgezette back-up van Expert/M.');
      throw damaged(n, 'geen geldig record');
    }
    if (r === null || typeof r !== 'object' || Array.isArray(r)) {
      if (!started) throw new ExpertmError('Dit is geen omgezette back-up van Expert/M.');
      throw damaged(n, 'geen geldig record');
    }
    if (!started) {
      if (r.t !== 'header' || r.format !== EXPERTM_FORMAT) throw new ExpertmError('Dit is geen omgezette back-up van Expert/M.');
      if (r.version !== 1) throw new ExpertmError('Dit bestand is gemaakt door een nieuwere versie van Daelder. Werk Daelder eerst bij.');
    }
    if (ended) throw damaged(n, 'tekst na het einde');
    const opt = (k: string): string | null => {
      const v = r[k];
      if (v === undefined || v === null) return null;
      if (typeof v !== 'string') throw damaged(n, `${k} is geen tekst`);
      return v.trim().slice(0, MAX_TEXT) || null;
    };
    const str = (k: string): string => opt(k) ?? (() => { throw damaged(n, `${k} ontbreekt`); })();
    const int = (k: string): number => {
      const v = r[k];
      if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw damaged(n, `${k} is geen geheel getal`);
      return v === 0 ? 0 : v;
    };
    const day = (k: string): string => {
      const v = str(k);
      if (!isDate(v)) throw damaged(n, `${k} is geen datum`);
      return v;
    };
    const optDay = (k: string) => (opt(k) === null ? null : day(k));
    const once = (map: Map<string, unknown>, id: string) => {
      if (map.has(id)) throw damaged(n, `${id} staat er twee keer in`);
    };
    switch (r.t) {
      case 'header':
        if (started) throw damaged(n, 'tweede begin');
        started = true;
        if (str('currency') !== 'EUR') throw new ExpertmError('Alleen een dossier in euro kan worden geïmporteerd.');
        dossier.program = opt('program');
        dossier.companyName = opt('company');
        dossier.vat = opt('vat');
        break;
      case 'year': {
        const y = { id: int('id'), label: str('label'), from: day('from'), to: day('to'), closed: r.closed === true, opening: opt('opening') };
        const prev = dossier.years.at(-1);
        if (y.from > y.to || (prev && y.from <= prev.to) || dossier.years.some((x) => x.id === y.id)) throw damaged(n, 'boekjaren overlappen');
        if (dossier.years.push(y) > MAX_YEARS) throw damaged(n, 'te veel boekjaren');
        break;
      }
      case 'period':
        dossier.periods.set(`${int('y')}:${int('nr')}`, { from: day('from'), to: day('to') });
        break;
      case 'account': {
        const code = str('code');
        once(dossier.accounts, code);
        if (!/^\d{1,10}$/.test(code)) throw damaged(n, `rekening ${code} is geen nummer`);
        dossier.accounts.set(code, str('name'));
        if (dossier.accounts.size > MAX_ACCOUNTS) throw damaged(n, 'te veel rekeningen');
        break;
      }
      case 'journal': {
        const kind = str('kind') as ExpertmJournal['kind'];
        if (!['purchase', 'sales', 'bank', 'opening', 'closing', 'general'].includes(kind)) throw damaged(n, 'onbekend soort dagboek');
        const id = str('id');
        once(dossier.journals, id);
        dossier.journals.set(id, { id, name: opt('name') ?? id, kind, iban: opt('iban')?.replace(/\s/g, '').toUpperCase() ?? null, account: opt('account'), currency: opt('currency') });
        break;
      }
      case 'relation': {
        const id = str('id');
        once(dossier.relations, id);
        dossier.relations.set(id, { id, name: opt('name') ?? `Relatie ${id}`, street: opt('street'), postal: opt('postal'), city: opt('city'), country: opt('country'), vatCountry: opt('vatCountry'), vat: opt('vat'), email: opt('email'), phone: opt('phone') });
        if (dossier.relations.size > MAX_RELATIONS) throw damaged(n, 'te veel relaties');
        break;
      }
      case 'doc': {
        const id = str('id');
        once(dossier.documents, id);
        if (!/^[SP]/.test(id)) throw damaged(n, 'onbekend soort stuk');
        dossier.documents.set(id, { id, relation: opt('rel'), number: opt('nr') ?? id, reference: opt('ref'), date: day('date'), due: optDay('due'), totalCents: int('total'), vatCents: int('vat'), openCents: int('open') });
        break;
      }
      case 'entry': {
        const id = str('id');
        once(entries, id);
        const e: ExpertmEntry = { id, year: int('y'), period: int('p'), date: day('date'), journal: str('j'), number: opt('nr') ?? '', reference: opt('ref'), lines: [] };
        if (!dossier.years.some((y) => y.id === e.year)) throw damaged(n, 'onbekend boekjaar');
        if (!dossier.journals.has(e.journal)) throw damaged(n, 'onbekend dagboek');
        entries.set(id, e);
        break;
      }
      case 'line': {
        const e = entries.get(str('e'));
        if (!e) throw damaged(n, 'regel zonder boeking');
        const [account, document, relation, cu] = [str('a'), opt('d'), opt('r'), opt('cu')];
        if (!dossier.accounts.has(account)) throw damaged(n, `onbekende rekening ${account}`);
        if (document && !dossier.documents.has(document)) throw damaged(n, 'onbekend stuk');
        const l: ExpertmLine = { account, cents: int('c'), document, relation: relation ?? (document ? dossier.documents.get(document)!.relation : null), text: opt('x'), foreign: cu ? { currency: cu, cents: int('cc') } : null };
        if (l.cents === 0) throw damaged(n, 'regel zonder bedrag');
        if (l.relation && !dossier.relations.has(l.relation)) throw damaged(n, 'onbekende relatie');
        if (e.lines.push(l) > MAX_ENTRY_LINES) throw damaged(n, `boeking met meer dan ${MAX_ENTRY_LINES} regels`);
        lineCount++;
        break;
      }
      case 'vat':
        dossier.vatReturns.push({ period: String(int('period')), date: optDay('date'), final: r.final === true, dueCents: int('due'), refundCents: int('refund') });
        break;
      case 'skipped':
        if (int('n') > 0) dossier.skipped.push({ what: str('what'), count: int('n') });
        break;
      case 'end':
        ended = true;
        if (int('entries') !== entries.size || int('lines') !== lineCount) throw new ExpertmError('Het bestand is onvolledig: er ontbreken boekingen. Zet de back-up opnieuw om.');
        break;
      default:
        throw damaged(n, 'onbekend record');
    }
  }
  if (!started) throw new ExpertmError('Dit is geen omgezette back-up van Expert/M.');
  if (!ended) throw new ExpertmError('Het bestand is onvolledig: het einde ontbreekt. Zet de back-up opnieuw om.');
  if (dossier.years.length === 0) throw new ExpertmError('Dit dossier heeft geen boekjaren.');
  for (const d of dossier.documents.values()) if (d.relation && !dossier.relations.has(d.relation)) throw new ExpertmError(`Stuk ${d.number} hoort bij een onbekende relatie.`);
  for (const e of entries.values()) {
    if (e.lines.length === 0) continue;
    if (total(e.lines.map((l) => l.cents)) !== 0) throw new ExpertmError(`Boeking ${nameOf(dossier, e)} is niet in evenwicht.`);
    dossier.entries.push(e);
  }
  return dossier;
}

function total(values: Iterable<Cents>): Cents {
  let sum = 0n;
  for (const v of values) sum += BigInt(v);
  const out = Number(sum);
  if (!Number.isSafeInteger(out)) throw new ExpertmError('Een bedrag in het bestand is te groot.');
  return out === 0 ? 0 : out;
}

const nameOf = (d: ExpertmDossier, e: ExpertmEntry) => [d.journals.get(e.journal)!.name, e.number].filter(Boolean).join(' ');
const isOpening = (d: ExpertmDossier, e: ExpertmEntry) => d.journals.get(e.journal)!.kind === 'opening' || d.years.some((y) => y.opening === e.id);

/** The VAT returns up to a day, newest first. Expert/M numbers them 202403: the third quarter, or the third month for who files every month. */
export function vatHistory(d: ExpertmDossier, until: string): (ExpertmVatReturn & { label: string })[] {
  // A second return that was made in March cannot be the second quarter.
  const isMonth = (year: string, n: number, date: string | null) => n > 4 || (date !== null && date < `${year}-${String(n * 3).padStart(2, '0')}-01`);
  const monthly = new Set(d.vatReturns.filter((v) => isMonth(v.period.slice(0, 4), Number(v.period.slice(4)), v.date)).map((v) => v.period.slice(0, 4)));
  return d.vatReturns
    .map((v) => {
      const [year, n] = [v.period.slice(0, 4), Number(v.period.slice(4))];
      const month = String(monthly.has(year) ? n : (n - 1) * 3 + 1).padStart(2, '0');
      return { ...v, label: monthly.has(year) ? `${month}-${year}` : `Kwartaal ${n} ${year}`, start: `${year}-${month}-01` };
    })
    .filter((v) => v.start <= until)
    .sort((a, b) => (a.period < b.period ? 1 : -1))
    .map(({ start: _start, ...v }) => v);
}

// ===== Accounts =====

/** The kind of account by its number in the Belgian chart (MAR). Class 0 is off the balance sheet and only counterbalances itself. */
export function accountTypeOf(code: string): AccountType {
  if (/^6/.test(code)) return 'expense';
  if (/^7/.test(code)) return 'revenue';
  if (/^1[67]/.test(code)) return 'liability';
  if (/^1/.test(code)) return 'equity';
  if (/^(4[2-8]|49[23])/.test(code)) return 'liability';
  return 'asset';
}

const isResult = (code: string) => /^[67]/.test(code);

// ===== The years to choose from =====

export interface ExpertmYearSummary {
  id: number;
  label: string;
  from: string;
  to: string;
  closed: boolean;
  documents: number;
  lines: number;
  /** Revenue minus expenses, before the result was appropriated (classes 69 and 79). */
  resultCents: Cents;
}

export function expertmYears(d: ExpertmDossier): ExpertmYearSummary[] {
  return d.years.map((y) => {
    const entries = d.entries.filter((e) => e.year === y.id && !isOpening(d, e));
    const lines = entries.flatMap((e) => e.lines);
    const result = -total(lines.filter((l) => isResult(l.account) && !isAppropriation(l.account)).map((l) => l.cents));
    return { id: y.id, label: y.label, from: y.from, to: y.to, closed: y.closed, documents: entries.length, lines: lines.length, resultCents: result === 0 ? 0 : result };
  });
}

/** All closed years from the first one on; without a closed year every year that is over. Null when no year is over. */
export function suggestedYears(d: ExpertmDossier, today: string): { first: number; last: number } | null {
  const over = d.years.filter((y) => y.to < today);
  const closed = over.slice(0, over.findIndex((y) => !y.closed) === -1 ? over.length : over.findIndex((y) => !y.closed));
  const chosen = closed.length > 0 ? closed : over;
  return chosen.length > 0 ? { first: chosen[0]!.id, last: chosen.at(-1)!.id } : null;
}

// ===== What a run of years becomes =====

export interface PlannedLine {
  account: string;
  cents: Cents;
  /** Set for a document that is still open at the end: the line belongs to it. */
  document: string | null;
  relation: string | null;
  text: string | null;
}

export interface PlannedEntry {
  kind: 'opening' | 'entry' | 'result';
  date: string;
  description: string;
  lines: PlannedLine[];
}

export interface PlannedOpenItem {
  document: string;
  side: 'debtors' | 'creditors';
  relation: string | null;
  number: string;
  date: string;
  due: string | null;
  /** The whole document, positive. */
  subtotalCents: Cents;
  vatCents: Cents;
  totalCents: Cents;
  /** What is left of it at the end, positive. */
  openCents: Cents;
}

/** An invoice or credit note booked in the chosen years that is no open item: paid, or not something to be paid. */
/** After an old sales number that the app itself could still give (BE62). */
export const EXPERTM_SUFFIX = ' (Expert/M)';

export interface PlannedListedItem {
  document: string;
  side: 'debtors' | 'creditors';
  relation: string | null;
  number: string;
  date: string;
  due: string | null;
  /** The whole document; a credit note is negative. */
  subtotalCents: Cents;
  vatCents: Cents;
  totalCents: Cents;
  /** What was not settled at the end, such as a credit note that was not used; same sign as the total. */
  restCents: Cents;
  /** The entry it was booked with, as in the description of that entry. */
  entry: string;
}

export interface PlannedAccount {
  code: string;
  name: string;
  type: AccountType;
  openingCents: Cents;
  debitCents: Cents;
  creditCents: Cents;
  closingCents: Cents;
  /** Which documents are kept on it. */
  documents: 'debtors' | 'creditors' | null;
  /** The bank account it is the ledger account of. */
  iban: string | null;
  bankName: string | null;
}

export interface ExpertmPlan {
  firstLabel: string;
  lastLabel: string;
  periodStart: string;
  periodEnd: string;
  yearCount: number;
  opening: PlannedEntry | null;
  entries: PlannedEntry[];
  openItems: PlannedOpenItem[];
  /** The other invoices and credit notes of these years, only to be listed (BE62). */
  listedItems: PlannedListedItem[];
  accounts: PlannedAccount[];
  /** Relations that appear in the chosen years. */
  relations: ExpertmRelation[];
  /** Balance per account at the end of each chosen year, debit positive. */
  balances: { year: number; label: string; accounts: Map<string, Cents> }[];
  /** Reasons that these years cannot be imported. */
  problems: string[];
  notes: string[];
}

/** Profit and loss carried over to the next year (MAR 693 and 793). */
const CARRIED = { profit: { code: '693000', name: 'Over te dragen winst' }, loss: { code: '793000', name: 'Over te dragen verlies' } } as const;

const add = (m: Map<string, Cents>, key: string, cents: Cents) => {
  const v = total([m.get(key) ?? 0, cents]);
  if (v === 0) m.delete(key);
  else m.set(key, v);
};
const nl = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const few = (items: string[], max = 5) => (items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} en nog ${items.length - max}`);

/**
 * The years from `first` to `last` as one import: the opening balance of the first year and every entry after it. The
 * opening entries of later years only repeat what is already there, so they are compared and not booked. When Expert/M
 * brought the result of a year to equity in the next opening entry, without an entry of its own, that entry is added on
 * the last day of the year.
 */
export function planExpertm(d: ExpertmDossier, first: number, last: number): ExpertmPlan {
  const from = d.years.findIndex((y) => y.id === first);
  const until = d.years.findIndex((y) => y.id === last);
  if (from === -1 || until === -1 || from > until) throw new ExpertmError('Kies een eerste en een laatste boekjaar uit het dossier.');
  const years = d.years.slice(from, until + 1);
  const problems: string[] = [];
  const notes: string[] = [];
  for (const [i, y] of years.entries()) {
    const next = years[i + 1];
    if (next && Date.parse(next.from) - Date.parse(y.to) !== 86_400_000) problems.push(`Tussen boekjaar ${y.label} en ${next.label} ontbreken dagen.`);
  }
  const orderOf = new Map(d.years.map((y, i) => [y.id, i]));
  const openings = new Map<number, Map<string, Cents>>();
  const booked = new Map<number, ExpertmEntry[]>(d.years.map((y) => [y.id, []]));
  // The very first opening is where documents of an earlier program come in; later ones repeat what is there.
  const firstOpening: ExpertmEntry[] = [];
  for (const e of d.entries) {
    if (!isOpening(d, e)) {
      booked.get(e.year)!.push(e);
      continue;
    }
    const m = openings.get(e.year) ?? new Map<string, Cents>();
    for (const l of e.lines) add(m, l.account, l.cents);
    openings.set(e.year, m);
    if (orderOf.get(e.year) === 0) firstOpening.push(e);
  }

  // What is left of each document, at the start and at the end of the chosen years.
  const openStart = new Map<string, Map<string, Cents>>();
  const openEnd = new Map<string, Cents>();
  const everything = new Map<string, Cents>();
  const documentAccounts = new Map<string, 'debtors' | 'creditors'>();
  const mixed = new Set<string>();
  for (const e of [...firstOpening, ...[...booked.values()].flat()]) {
    const at = firstOpening.includes(e) ? -1 : orderOf.get(e.year)!;
    for (const l of e.lines) {
      if (!l.document) continue;
      add(everything, l.document, l.cents);
      if (at > until) continue;
      const side = l.document.startsWith('S') ? 'debtors' : 'creditors';
      if ((documentAccounts.get(l.account) ?? side) !== side) mixed.add(l.account);
      documentAccounts.set(l.account, side);
      add(openEnd, l.document, l.cents);
      if (at < from) {
        const m = openStart.get(l.document) ?? new Map<string, Cents>();
        add(m, l.account, l.cents);
        openStart.set(l.document, m);
      }
    }
  }
  if (mixed.size > 0) problems.push(`Rekening ${few([...mixed])} heeft stukken van klanten en van leveranciers door elkaar. Daelder houdt die apart.`);
  const differs = [...d.documents.values()].filter((doc) => (everything.get(doc.id) ?? 0) !== doc.openCents);
  if (differs.length > 0) notes.push(`Bij ${differs.length} ${differs.length === 1 ? 'stuk' : 'stukken'} zegt de lijst van klanten en leveranciers in Expert/M iets anders dan de boekingen: ${few(differs.map((x) => x.reference ?? x.number))}. De boekingen tellen.`);

  const openItems: PlannedOpenItem[] = [];
  const loose = { debtors: [] as string[], creditors: [] as string[] };
  for (const [id, cents] of openEnd) {
    const doc = d.documents.get(id)!;
    const side = id.startsWith('S') ? ('debtors' as const) : ('creditors' as const);
    const sign = side === 'debtors' ? 1 : -1;
    const [open, whole] = [cents * sign, doc.totalCents * sign];
    // A credit note or a payment without an invoice is no invoice that is still to be paid: it stays on the account.
    if (open <= 0 || whole <= 0) {
      loose[side].push(`${doc.reference ?? doc.number} (${formatEuro(Math.abs(cents))})`);
      continue;
    }
    const vat = Math.min(Math.abs(doc.vatCents), whole);
    openItems.push({ document: id, side, relation: doc.relation, number: doc.reference ?? doc.number, date: doc.date, due: doc.due, subtotalCents: whole - vat, vatCents: vat, totalCents: whole, openCents: open });
  }
  openItems.sort((a, b) => (a.side === b.side ? (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) : a.side === 'debtors' ? -1 : 1));
  const items = new Set(openItems.map((i) => i.document));

  // Every other invoice of these years: a document that a sales or purchase journal books here first. Expert/M also has
  // documents for payments on account and for general entries; those are no invoices.
  const listed = new Map<string, PlannedListedItem>();
  const invoiced = new Set<string>();
  for (const [at, e] of d.years.slice(0, until + 1).flatMap((y, at) => (booked.get(y.id) ?? []).map((e) => [at, e] as const))) {
    const { kind } = d.journals.get(e.journal)!;
    for (const { document } of e.lines) {
      if (!document) continue;
      const side = document.startsWith('S') ? ('debtors' as const) : ('creditors' as const);
      if (kind !== (side === 'debtors' ? 'sales' : 'purchase') || invoiced.has(document)) continue;
      invoiced.add(document);
      const doc = d.documents.get(document)!;
      if (at < from || items.has(document) || doc.totalCents === 0) continue;
      const sign = side === 'debtors' ? 1 : -1;
      const whole = doc.totalCents * sign;
      const vat = Math.min(Math.abs(doc.vatCents), Math.abs(whole)) * Math.sign(whole);
      listed.set(document, { document, side, relation: doc.relation, number: doc.reference ?? doc.number, date: doc.date, due: doc.due, subtotalCents: whole - vat, vatCents: vat === 0 ? 0 : vat, totalCents: whole, restCents: total([(openEnd.get(document) ?? 0) * sign]), entry: nameOf(d, e) });
    }
  }
  for (const [side, list] of Object.entries(loose)) {
    if (list.length > 0) notes.push(`${list.length} ${list.length === 1 ? 'creditnota of betaling zonder factuur blijft' : 'creditnota\'s of betalingen zonder factuur blijven'} zonder stuk op de rekening van ${side === 'debtors' ? 'de klanten' : 'de leveranciers'} staan: ${few(list)}.`);
  }

  // The balance sheet at the end of each year, and whether the next opening entry says the same.
  const balance = new Map<string, Cents>(openings.get(first) ?? []);
  const results: PlannedEntry[] = [];
  const balances: ExpertmPlan['balances'] = [];
  if (from > 0 && balance.size === 0 && [...booked].some(([y, es]) => orderOf.get(y)! < from && es.length > 0)) problems.push(`Boekjaar ${years[0]!.label} heeft geen beginbalans. Begin met een vroeger jaar.`);
  for (const [i, y] of years.entries()) {
    for (const e of booked.get(y.id)!) for (const l of e.lines) add(balance, l.account, l.cents);
    balances.push({ year: y.id, label: y.label, accounts: new Map(balance) });
    const next = years[i + 1];
    if (!next) break;
    const result = total([...balance].filter(([a]) => isResult(a)).map(([, c]) => c));
    for (const a of [...balance.keys()]) if (isResult(a)) balance.delete(a);
    const opening = openings.get(next.id);
    if (!opening) {
      if (result !== 0) problems.push(`Boekjaar ${next.label} heeft geen beginbalans, en het resultaat van ${y.label} is nog niet verwerkt.`);
      continue;
    }
    const difference = new Map(opening);
    for (const [a, c] of balance) add(difference, a, -c);
    if (difference.size === 0) {
      // Every result account together is zero then, because the year itself balances.
      continue;
    }
    const wrong = [...difference.keys()].filter((a) => accountTypeOf(a) !== 'equity');
    if (wrong.length > 0) {
      problems.push(`Boekjaar ${next.label} begint met andere saldi dan ${y.label} eindigt, op rekening ${few(wrong.sort())}. Laat de beginbalans in Expert/M opnieuw maken, of importeer tot en met ${y.label}.`);
      continue;
    }
    const lines: PlannedLine[] = [...difference].sort(([a], [b]) => (a < b ? -1 : 1)).map(([account, cents]) => ({ account, cents, document: null, relation: null, text: null }));
    const rest = -total(lines.map((l) => l.cents));
    if (rest !== 0) lines.unshift({ account: (rest > 0 ? CARRIED.profit : CARRIED.loss).code, cents: rest, document: null, relation: null, text: null });
    results.push({ kind: 'result', date: y.to, description: `Resultaat ${y.label} naar het eigen vermogen, volgens de beginbalans van ${next.label}`, lines });
    notes.push(`Het resultaat van ${y.label} gaat in Expert/M pas met de beginbalans van ${next.label} naar het eigen vermogen. Daelder boekt dat op ${nl(y.to)}.`);
    for (const [a, c] of difference) add(balance, a, c);
  }

  // The entries themselves.
  const plannedLine = (l: ExpertmLine): PlannedLine => {
    const foreign = l.foreign ? `${l.foreign.currency} ${formatEuro(l.foreign.cents).replace(/^EUR\s?|€\s?/, '')}` : null;
    return { account: l.account, cents: l.cents, document: l.document && items.has(l.document) ? l.document : null, relation: l.relation, text: [l.text, foreign && `(${foreign})`].filter(Boolean).join(' ') || null };
  };
  let moved = 0;
  const entries: PlannedEntry[] = [];
  for (const y of years) {
    for (const e of booked.get(y.id)!) {
      // The booking period decides the year and month of the books, not the date on the document.
      const p = d.periods.get(`${y.id}:${e.period}`);
      const [lo, hi] = p && p.from >= y.from && p.to <= y.to ? [p.from, p.to] : [y.from, y.to];
      const date = e.date < lo ? lo : e.date > hi ? hi : e.date;
      if (date !== e.date) moved++;
      const what = [nameOf(d, e), e.reference].filter(Boolean).join(', ');
      entries.push({ kind: 'entry', date, description: `${what}${date === e.date ? '' : ` (stuk van ${nl(e.date)})`}`.slice(0, 500), lines: e.lines.map(plannedLine) });
    }
  }
  entries.push(...results);
  entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (moved > 0) notes.push(`${moved} ${moved === 1 ? 'stuk heeft' : 'stukken hebben'} een datum buiten ${moved === 1 ? 'zijn' : 'hun'} boekingsperiode in Expert/M. ${moved === 1 ? 'Het komt' : 'Ze komen'} in die periode, met de eigen datum in de omschrijving.`);

  const openingLines = splitOpening(openings.get(first) ?? new Map(), openStart, items, d);
  const opening: PlannedEntry | null = openingLines.length > 0 ? { kind: 'opening', date: years[0]!.from, description: `Beginbalans ${years[0]!.label} uit Expert/M`, lines: openingLines } : null;

  const used = new Map<string, PlannedAccount>();
  const banks = new Map([...d.journals.values()].filter((j) => j.kind === 'bank' && j.account).map((j) => [j.account!, j]));
  const accountOf = (code: string): PlannedAccount => {
    let a = used.get(code);
    if (!a) {
      const name = d.accounts.get(code) ?? Object.values(CARRIED).find((c) => c.code === code)!.name;
      a = { code, name, type: accountTypeOf(code), openingCents: 0, debitCents: 0, creditCents: 0, closingCents: 0, documents: documentAccounts.get(code) ?? null, iban: (banks.get(code)?.currency ?? 'EUR') === 'EUR' ? (banks.get(code)?.iban ?? null) : null, bankName: banks.get(code)?.name ?? null };
      used.set(code, a);
    }
    return a;
  };
  const relations = new Set<string>();
  for (const e of [...(opening ? [opening] : []), ...entries]) {
    for (const l of e.lines) {
      const a = accountOf(l.account);
      if (e.kind === 'opening') a.openingCents = total([a.openingCents, l.cents]);
      else if (l.cents > 0) a.debitCents = total([a.debitCents, l.cents]);
      else a.creditCents = total([a.creditCents, -l.cents]);
      a.closingCents = total([a.closingCents, l.cents]);
      if (l.relation) relations.add(l.relation);
    }
  }
  return {
    firstLabel: years[0]!.label,
    lastLabel: years.at(-1)!.label,
    periodStart: years[0]!.from,
    periodEnd: years.at(-1)!.to,
    yearCount: years.length,
    opening,
    entries,
    openItems,
    listedItems: [...listed.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    accounts: [...used.values()].sort((a, b) => (a.code < b.code ? -1 : 1)),
    relations: [...relations].map((id) => d.relations.get(id)!),
    balances,
    problems,
    notes,
  };
}

/** The opening balance per account, with the documents that are still open at the end, and the rest per customer or supplier, on lines of their own. */
function splitOpening(opening: Map<string, Cents>, openStart: Map<string, Map<string, Cents>>, items: Set<string>, d: ExpertmDossier): PlannedLine[] {
  const rest = new Map(opening);
  const own: PlannedLine[] = [];
  const perRelation = new Map<string, Map<string, Cents>>();
  for (const [document, accounts] of openStart) {
    const doc = d.documents.get(document)!;
    for (const [account, cents] of accounts) {
      add(rest, account, -cents);
      if (items.has(document)) own.push({ account, cents, document, relation: doc.relation, text: doc.reference ?? doc.number });
      else {
        const m = perRelation.get(account) ?? new Map<string, Cents>();
        add(m, doc.relation ?? '', cents);
        perRelation.set(account, m);
      }
    }
  }
  const lines: PlannedLine[] = [];
  // Also an account that is at zero: an open invoice and a payment on account can cancel out.
  for (const account of [...new Set([...opening.keys(), ...[...openStart.values()].flatMap((m) => [...m.keys()])])].sort()) {
    lines.push(...own.filter((l) => l.account === account));
    for (const [relation, cents] of perRelation.get(account) ?? []) lines.push({ account, cents, document: null, relation: relation || null, text: null });
    const left = rest.get(account);
    if (left) lines.push({ account, cents: left, document: null, relation: null, text: null });
  }
  return lines;
}

// ===== Where the accounts go =====

export interface ExpertmChartAccount {
  code: string;
  type: AccountType;
  systemRole: string | null;
  /** IBAN when it already is the ledger account of a bank account. */
  iban: string | null;
  archived?: boolean;
}

export type ExpertmAccountSuggestion = { kind: 'existing'; code: string } | { kind: 'new'; code: string; name: string; type: AccountType };

/** Accounts of Daelder itself whose number means something else, or nothing fixed, in the chart of an accountant. */
const OWN_MEANING = new Set(['private_deposits', 'private_withdrawals', 'shareholder_current_account', 'vat_settlement']);

/** Both use the Belgian chart, so the same number is the same account. What does not exist yet is made. */
export function suggestExpertmAccounts(accounts: readonly PlannedAccount[], chart: readonly ExpertmChartAccount[]): Map<string, ExpertmAccountSuggestion> {
  const byCode = new Map(chart.map((c) => [c.code, c]));
  const taken = new Set([...byCode.keys(), ...accounts.map((a) => a.code)]);
  const out = new Map<string, ExpertmAccountSuggestion>();
  for (const a of accounts) {
    const same = byCode.get(a.code);
    const documents = a.documents && chart.find((c) => c.systemRole === a.documents && !c.archived);
    if (documents) out.set(a.code, { kind: 'existing', code: documents.code });
    else if (!same) out.set(a.code, { kind: 'new', code: a.code, name: a.name.slice(0, 200), type: a.type });
    else if (same.type === a.type && !same.archived && !OWN_MEANING.has(same.systemRole ?? '') && !same.systemRole?.match(/^(debtors|creditors)$/) && (same.iban === null || same.iban === a.iban)) out.set(a.code, { kind: 'existing', code: same.code });
    else {
      let n = Number(a.code) + 1;
      const free = () => String(n).padStart(a.code.length, '0');
      while (taken.has(free())) n++;
      taken.add(free());
      out.set(a.code, { kind: 'new', code: free(), name: a.name.slice(0, 200), type: a.type });
    }
  }
  return out;
}

// ===== The trial balance as a check =====

/** Balance per account, debit positive, from BAL<year>.xml in the dossier folder. */
export function parseTrialBalance(xml: string): Map<string, Cents> {
  try {
    const root = parseXml(xml.replace(/^\uFEFF/, ''));
    const list = children(root, 'Rekeningen').flatMap((r) => children(r, 'Rekening'));
    if (root.name !== 'TussentijdseStaat' || list.length === 0) throw new ExpertmError('Dit is geen proefbalans van Expert/M (BAL<jaar>.xml).');
    const out = new Map<string, Cents>();
    for (const r of list) {
      const code = textAt(r, 'RekeningNummer');
      if (!code || !/^\d{1,10}$/.test(code)) throw new ExpertmError('De proefbalans heeft een regel zonder rekeningnummer.');
      add(out, code, balanceAmount(textAt(r, 'BedragDebet')) - balanceAmount(textAt(r, 'BedragCredit')));
    }
    return out;
  } catch (e) {
    if (e instanceof XmlError) throw new ExpertmError('Dit is geen proefbalans van Expert/M (BAL<jaar>.xml).');
    throw e;
  }
}

/** "1.234,56" or "1234,56", without rounding. */
function balanceAmount(text: string | null): Cents {
  const m = /^(-?)(\d{1,12}|\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(text?.trim() || '0');
  if (!m) throw new ExpertmError('De proefbalans heeft een ongeldig bedrag.');
  const cents = Number(m[2]!.replaceAll('.', '')) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  return m[1] && cents !== 0 ? -cents : cents;
}

export interface TrialBalanceDifference {
  code: string;
  name: string;
  importCents: Cents;
  trialBalanceCents: Cents;
}

/** The accounts whose balance at the end of the year is not what the trial balance says. */
export function compareTrialBalance(d: ExpertmDossier, plan: ExpertmPlan, year: number, trial: Map<string, Cents>): TrialBalanceDifference[] {
  const own = plan.balances.find((b) => b.year === year)?.accounts;
  if (!own) throw new ExpertmError('Dat boekjaar is niet gekozen.');
  return [...new Set([...own.keys(), ...trial.keys()])]
    .sort()
    .map((code) => ({ code, name: d.accounts.get(code) ?? '', importCents: own.get(code) ?? 0, trialBalanceCents: trial.get(code) ?? 0 }))
    .filter((r) => r.importCents !== r.trialBalanceCents);
}
