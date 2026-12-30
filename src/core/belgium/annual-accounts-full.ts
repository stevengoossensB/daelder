import { type Cents } from '../money';
import { EXTRA_CONTROLS, FULL_LINE_TABLES, FULL_NOTE_SECTIONS, FULL_TEXTS, LEGAL_CONTROLS, type LineTable, type NoteDef } from './nbb-full';
import { type AccountBalance, type CapitalModel, type Rubrics, type Section, SECTION_NAMES, addParts, rubricOf, sectionRubrics } from './nbb-rubrics';

/**
 * The notes of the full annual accounts (docs/beslissingen-belgie.md BE111 to BE114). What follows from the journal entries
 * is worked out here; the rest the user types, per code of the official form. A code that adds up from others is never
 * typed. Afterwards the controls of the National Bank run over the whole.
 */

// ===== What the user fills in =====

export interface FullLine {
  title: string;
  amountCents: Cents;
  /** Only for a table with a column for the year before. */
  priorCents: Cents;
  /** Only for a table with a number of shares. */
  shares: number;
}

/** A company in which this one holds a participation, or at least 10% of the shares (6.5.1). */
export interface Participation {
  name: string;
  /** Empty for a foreign company. */
  enterpriseNumber: string;
  street: string;
  number: string;
  postalCode: string;
  city: string;
  country: string;
  /** The kind of shares. */
  kind: string;
  shares: number;
  directBps: number;
  subsidiariesBps: number;
  /** From its last annual accounts. */
  accountsOn: string | null;
  currency: string;
  equityCents: Cents;
  resultCents: Cents;
}

export const CONSOLIDATION = {
  none: { label: 'Niet van toepassing', declares: null },
  published: { label: 'Geconsolideerde jaarrekening opgesteld en openbaar gemaakt', declares: null },
  small_group: { label: 'Vrijgesteld: kleine groep', declares: 'm33' },
  negligible: { label: 'Vrijgesteld: alleen dochters van te verwaarlozen betekenis', declares: 'm34' },
} as const;
export type Consolidation = keyof typeof CONSOLIDATION;
export const CONSOLIDATION_CODES = Object.keys(CONSOLIDATION) as Consolidation[];

/** Amounts are in cents, a number with one decimal in tenths, everything else in units. */
export type NoteValues = Record<string, number>;

export interface FullInput {
  /** Per code of the form; what is typed here goes before what the books say. */
  values: NoteValues;
  /** The year before, for notes and for headings that a smaller filing did not have. */
  priorValues: NoteValues;
  lines: Record<string, FullLine[]>;
  texts: Record<string, string>;
  participations: Participation[];
  consolidation: Consolidation;
}
export const DEFAULT_FULL: FullInput = { values: {}, priorValues: {}, lines: {}, texts: {}, participations: [], consolidation: 'none' };

// ===== The form =====

const fits = (x: { only?: CapitalModel }, capital: CapitalModel) => !x.only || x.only === capital;
export const fullNotes = (capital: CapitalModel): NoteDef[] => FULL_NOTE_SECTIONS.flatMap((s) => s.notes.filter((d) => fits(d, capital)));
export const fullLineTables = (capital: CapitalModel): LineTable[] => FULL_LINE_TABLES.filter((t) => fits(t, capital));
const ALL_NOTES = FULL_NOTE_SECTIONS.flatMap((s) => s.notes);
const NOTE_CODES = new Set(ALL_NOTES.map((d) => d.code));
export const isNoteCode = (code: string): boolean => NOTE_CODES.has(code);
const RUBRIC_CODES = new Set((['capital', 'no_capital'] as const).flatMap((c) => SECTION_NAMES.flatMap((s) => sectionRubrics(s, c, 'full').map((r) => r.code))));
export const isFullRubric = (code: string): boolean => RUBRIC_CODES.has(code);
export const isLineTable = (id: string): boolean => FULL_LINE_TABLES.some((t) => t.id === id);
export const isTextNote = (id: string): boolean => FULL_TEXTS.some((t) => t.id === id);
const isAmount = (type: NoteDef['type']) => type.startsWith('am');

// ===== Rules such as `22 = 8191 + 8251 - 8321` =====

interface Term {
  code: string;
  sign: 1 | -1;
  /** Of the year before. */
  prior: boolean;
}
interface Rule {
  text: string;
  left: Term[];
  sign: '=' | '≥' | '≤';
  right: Term[];
  only?: CapitalModel;
}

function terms(s: string): Term[] {
  const out: Term[] = [];
  let sign: 1 | -1 = 1;
  let prior = false;
  for (const t of s.trim().split(' ')) {
    if (t === '+') sign = 1;
    else if (t === '-') sign = -1;
    else if (t === 'prior') prior = true;
    else {
      if (t !== '0') out.push({ code: t, sign, prior });
      [sign, prior] = [1, false];
    }
  }
  return out;
}
const rule = (c: { rule: string; only?: CapitalModel }): Rule => {
  const [left, sign, right] = c.rule.split(/ ([=≥≤]) /) as [string, Rule['sign'], string];
  return { text: c.rule, left: terms(left), sign, right: terms(right), ...(c.only ? { only: c.only } : {}) };
};

/** What is left of a heading once the user named the special part of it. */
const REMAINDERS = [
  '8812 = 170 - 8813', '8822 = 171 - 8823', '8832 = 172 - 8833', '8842 = 173 - 8843', '8852 = 174 - 8853', '8872 = 1750 - 8873', '8882 = 1751 - 8883', '8892 = 176 - 8893', '8902 = 178/9 - 8903',
  '9073 = 450/3 - 9072 - 450', '9077 = 454/9 - 9076', '8681 = 51 + 8682 - 8683', '9125 = 753 - 9126',
  '9281 = 281 - 9271', '9262 = 282 - 9263', '9282 = 283 - 9272 - 9273 - 9283',
].map((r) => rule({ rule: r }));

const LEGAL = LEGAL_CONTROLS.map(rule);
const EXTRA = EXTRA_CONTROLS.map(rule);
const DERIVED = new Map<string, Rule>();
for (const r of [...REMAINDERS, ...LEGAL]) {
  const code = r.left[0]!.code;
  if (r.sign === '=' && r.left.length === 1 && NOTE_CODES.has(code) && r.right.length > 0 && !DERIVED.has(code) && code !== '51' && code !== '53') DERIVED.set(code, r);
}
/** The code adds up from others, so nobody types it. */
export const isDerived = (code: string): boolean => DERIVED.has(code);

// ===== From the books =====

export interface FullEntryLine {
  entryId: string;
  code: string;
  /** Debit is positive. */
  amountCents: Cents;
  /** From an invoice or the bank: a credit is then a correction of the purchase, not a disposal. */
  purchase: boolean;
}

export interface FullBooks {
  /** Balance sheet accounts at the start of the year. */
  opening: readonly AccountBalance[];
  /** Balance sheet accounts at the end of the year. */
  closing: readonly AccountBalance[];
  /** This year's result accounts without the closing entry. */
  result: readonly AccountBalance[];
  /** Every line of the year, without entries that were reversed. */
  lines: readonly FullEntryLine[];
}

const starts = (code: string, ...prefixes: string[]) => prefixes.some((p) => code.startsWith(p));

/** The four codes of a movement: at the start, more, less and moved; then what is there at the end. */
interface Movement {
  open: string;
  more: string;
  less: string;
  moved: string;
}
interface AssetGroup {
  test: (code: string) => boolean;
  cost: Movement;
  revaluation: Movement | null;
  written: Movement & { back: string };
  uncalled: { open: string; change: string } | null;
}
const move = (n: number, [open, more, less, moved]: [number, number, number, number]): Movement => ({ open: `${open}${n}P`, more: `${more}${n}`, less: `${less}${n}`, moved: `${moved}${n}` });
const ASSET_GROUPS: AssetGroup[] = [
  ...['210', '211', '212', '213'].map((p, i): AssetGroup => ({
    // An account under 21 that the chart does not name is counted with the licences.
    test: (c) => c.startsWith(p) || (p === '211' && /^21[4-9]/.test(c)),
    cost: move(i + 1, [805, 802, 803, 804]), revaluation: null, written: { ...move(i + 1, [812, 807, 810, 811]), back: `808${i + 1}` }, uncalled: null,
  })),
  ...['22', '23', '24', '25', '26', '27'].map((p, i): AssetGroup => ({
    test: (c) => c.startsWith(p),
    cost: move(i + 1, [819, 816, 817, 818]), revaluation: move(i + 1, [825, 821, 823, 824]), written: { ...move(i + 1, [832, 827, 830, 831]), back: `828${i + 1}` }, uncalled: null,
  })),
  ...['280', '282', '284'].map((p, i): AssetGroup => ({
    test: (c) => c.startsWith(p),
    cost: move(i + 1, [839, 836, 837, 838]), revaluation: move(i + 1, [845, 841, 843, 844]), written: { ...move(i + 1, [852, 847, 850, 851]), back: `848${i + 1}` }, uncalled: { open: `855${i + 1}P`, change: `854${i + 1}` },
  })),
];
const LOANS = [
  { test: (c: string) => c.startsWith('281'), open: '281P', n: 1 },
  { test: (c: string) => c.startsWith('283'), open: '283P', n: 2 },
  { test: (c: string) => /^28[5-8]/.test(c), open: '285/8P', n: 3 },
];

type Layer = 'cost' | 'revaluation' | 'written' | 'uncalled';
/** What an asset account holds: the chart ends depreciation in 9, revaluation in 8 and, for shares, amounts not called up in 1. */
function layerOf(code: string, revalued: boolean): Layer {
  const fourth = /^28[0-5]/.test(code) ? code[3] : undefined;
  if (code.endsWith('9') || fourth === '9') return 'written';
  if (revalued && !code.startsWith('21') && (code.endsWith('8') || fourth === '8')) return 'revaluation';
  if (starts(code, '2801', '2821', '2841')) return 'uncalled';
  return 'cost';
}

/** Splits the amounts of one entry into what went from one group to another and the rest. */
function transfers(perGroup: readonly Cents[]): { moved: Cents; rest: Cents }[] {
  const up = perGroup.reduce((n, x) => n + Math.max(x, 0), 0);
  const down = perGroup.reduce((n, x) => n + Math.max(-x, 0), 0);
  const left = { up: Math.min(up, down), down: Math.min(up, down) };
  return perGroup.map((x) => {
    const side = x > 0 ? 'up' : 'down';
    const part = Math.min(Math.abs(x), left[side]);
    left[side] -= part;
    const moved = x < 0 ? 0 - part : part;
    return { moved, rest: x - moved };
  });
}

/** The notes that follow from journal entries, for the year itself. `before` holds the notes of the year before, if known. */
export function bookNotes(books: FullBooks, before: NoteValues | null): NoteValues {
  const out: NoteValues = {};
  const add = (code: string, cents: Cents) => {
    if (cents !== 0) out[code] = (out[code] ?? 0) + cents;
  };
  const sumOf = (accounts: readonly AccountBalance[], test: (code: string) => boolean): Cents => accounts.reduce((n, a) => (test(a.code) ? n + a.balanceCents : n), 0);
  const closing = (...prefixes: string[]) => sumOf(books.closing, (c) => starts(c, ...prefixes));
  const opening = (...prefixes: string[]) => sumOf(books.opening, (c) => starts(c, ...prefixes));
  const result = (...prefixes: string[]) => sumOf(books.result, (c) => starts(c, ...prefixes));

  const entries = new Map<string, FullEntryLine[]>();
  for (const l of books.lines) entries.set(l.entryId, [...(entries.get(l.entryId) ?? []), l]);

  // 6.1 Formation expenses
  add('20P', opening('20'));
  for (const lines of entries.values()) {
    const cents = lines.reduce((n, l) => (l.code.startsWith('20') ? n + l.amountCents : n), 0);
    const charged = lines.some((l) => starts(l.code, '630', '660', '6501'));
    if (cents > 0 && !charged) add('8002', cents);
    else add(charged ? '8003' : '8004', charged ? -cents : cents);
  }
  add('204', closing('204'));
  add('200/2', closing('20') - closing('204'));

  // 6.2 to 6.4 Fixed assets
  const revalued = [...books.opening, ...books.closing].some((a) => a.code.startsWith('12') && a.balanceCents !== 0);
  const layer = (code: string) => layerOf(code, revalued);
  for (const g of ASSET_GROUPS) {
    const at = (l: Layer) => sumOf(books.opening, (c) => g.test(c) && layer(c) === l);
    const start = { cost: at('cost'), revaluation: at('revaluation'), written: 0 - at('written'), uncalled: 0 - at('uncalled') };
    // A filed balance sheet gives only the net value. The notes of the year before know what it was made of.
    const known = (code: string | undefined) => (code ? (before?.[code.slice(0, -1)] ?? 0) : 0);
    const filed = { cost: known(g.cost.open), revaluation: known(g.revaluation?.open), written: known(g.written.open), uncalled: known(g.uncalled?.open) };
    const net = (x: typeof start) => x.cost + x.revaluation - x.written - x.uncalled;
    const from = filed.cost !== 0 && net(filed) === net(start) ? filed : start;
    add(g.cost.open, from.cost);
    if (g.revaluation) add(g.revaluation.open, from.revaluation);
    add(g.written.open, from.written);
    if (g.uncalled) add(g.uncalled.open, from.uncalled);
  }
  for (const lines of entries.values()) {
    if (!lines.some((l) => /^2[1-8]/.test(l.code))) continue;
    const touches = (...prefixes: string[]) => lines.some((l) => starts(l.code, ...prefixes));
    const per = (which: Layer) => ASSET_GROUPS.map((g) => lines.reduce((n, l) => (g.test(l.code) && layer(l.code) === which ? n + l.amountCents : n), 0));
    const purchase = lines[0]!.purchase;
    const cost = per('cost');
    transfers(cost).forEach(({ moved, rest }, i) => {
      const codes = ASSET_GROUPS[i]!.cost;
      add(codes.moved, moved);
      // Shares that are paid back or sold through the bank do go out.
      if (rest > 0 || (purchase && codes.more < '83')) add(codes.more, rest);
      else add(codes.less, -rest);
    });
    transfers(per('revaluation')).forEach(({ moved, rest }, i) => {
      const codes = ASSET_GROUPS[i]!.revaluation;
      if (!codes) return;
      add(codes.moved, moved);
      add(rest > 0 ? codes.more : codes.less, Math.abs(rest));
    });
    transfers(per('written').map((x) => 0 - x)).forEach(({ moved, rest }, i) => {
      const codes = ASSET_GROUPS[i]!.written;
      add(codes.moved, moved);
      const disposal = cost[i]! < 0 || touches('763', '663');
      if (rest > 0) add(codes.more, rest);
      else if (!disposal && touches('760', '761')) add(codes.back, -rest);
      // A correction of depreciation that was booked too high.
      else if (!disposal && touches('630', '660', '661')) add(codes.more, rest);
      else add(codes.less, -rest);
    });
    per('uncalled').forEach((x, i) => {
      const codes = ASSET_GROUPS[i]!.uncalled;
      if (codes) add(codes.change, 0 - x);
    });

    // Amounts lent: 281, 283 and 285 to 288
    const lent = (written: boolean) => LOANS.map((g) => lines.reduce((n, l) => (g.test(l.code) && (layer(l.code) === 'written') === written ? n + l.amountCents : n), 0));
    const downs = lent(true);
    transfers(lent(false)).forEach(({ moved, rest }, i) => {
      const { n } = LOANS[i]!;
      const down = 0 - downs[i]!;
      if (down > 0) add(`860${n}`, down);
      else if (down < 0 && touches('761')) add(`861${n}`, -down);
      // Written off for good: the loss was taken before, so the amount and what was written down go together.
      else add(`863${n}`, -down);
      const writtenOff = down < 0 && !touches('761') ? Math.min(-down, Math.max(-rest, 0)) : 0;
      add(`863${n}`, moved - writtenOff);
      const left = rest + writtenOff;
      if (touches('654', '655', '754', '755')) add(`862${n}`, left);
      else add(left > 0 ? `858${n}` : `859${n}`, Math.abs(left));
    });
  }
  LOANS.forEach((g) => {
    const start = sumOf(books.opening, g.test);
    add(g.open, start);
    const written = (accounts: readonly AccountBalance[]) => 0 - sumOf(accounts, (c) => g.test(c) && layer(c) === 'written');
    const filed = before && before[`865${g.n}`] !== undefined ? before[`865${g.n}`]! - written(books.opening) : 0;
    add(`865${g.n}`, written(books.closing) + filed);
  });
  add('250', closing('250'));
  add('251', closing('251'));
  add('252', closing('25') - closing('250', '251'));

  // 6.6 Investments
  add('51', closing('51'));
  add('8682', -closing('511'));
  add('52', closing('52'));
  add('53', closing('53'));

  // 6.7 Capital and contributions
  add('100P', -opening('100'));
  add('110P', -opening('110'));
  add('111P', -opening('111'));
  add('8712', closing('410'));

  // 6.9 Debts
  add('8811', -closing('420'));
  add('8821', -closing('421'));
  add('8831', -closing('422'));
  add('8841', -closing('423'));
  add('8851', -closing('424'));
  add('8871', closing('4251') - closing('425'));
  add('8881', -closing('4251'));
  add('8891', -closing('426'));
  add('8901', -closing('427', '428', '429'));
  add('450', books.closing.reduce((n, a) => (a.code.startsWith('450') && a.balanceCents < 0 ? n - a.balanceCents : n), 0));

  // 6.10 to 6.13 The result. A pair of codes for more and less goes by the balance of each account.
  const pair = (more: string, less: string, ...prefixes: string[]) => {
    for (const a of books.result) if (starts(a.code, ...prefixes)) add(a.balanceCents > 0 ? more : less, Math.abs(a.balanceCents));
  };
  add('740', -result('740'));
  for (const c of ['620', '621', '622', '624']) add(c, result(c));
  add('623', result('62') - result('620', '621', '622', '624'));
  add('635', result('635'));
  pair('9110', '9111', '631', '632');
  pair('9112', '9113', '633', '634');
  pair('9115', '9116', '635', '636', '637', '638');
  add('640', result('640'));
  add('641/8', result('64') - result('640', '649'));
  add('617', result('617'));
  add('753', -result('753'));
  add('754', -result('754'));
  add('6501', result('6501'));
  // Interest that was capitalised is a credit; the older chart has it on 6503.
  add('6502', books.result.reduce((n, a) => (starts(a.code, '6502', '6503') && a.balanceCents < 0 ? n - a.balanceCents : n), 0));
  pair('6510', '6511', '651');
  add('653', result('653'));
  add('654', result('654'));
  add('655', result('655'));
  pair('6560', '6561', '656');
  add('760', -result('760'));
  add('7620', result('7621') - result('762'));
  add('7621', -result('7621'));
  add('7630', result('7631') - result('763'));
  add('7631', -result('7631'));
  add('764/8', -result('764', '765', '766', '767', '768'));
  add('761', -result('761'));
  add('769', -result('769'));
  add('660', result('660'));
  add('6620', result('662') - result('6621'));
  add('6621', result('6621'));
  add('6630', result('663') - result('6631'));
  add('6631', result('6631'));
  add('664/7', result('664', '665', '666', '667'));
  add('668', result('668'));
  add('661', result('661'));
  add('6690', result('669') - result('6691'));
  add('6691', result('6691'));
  add('9136', -result('6701', '6721'));
  add('9137', result('6702', '6722'));
  add('9135', result('670', '672') - result('6701', '6721', '6702', '6722'));
  add('9140', result('6711', '6712', '6731', '6732'));
  add('9139', result('671', '673') - result('6711', '6712', '6731', '6732'));
  return out;
}

// ===== The income statement =====

/** The income statement of the full model up to 9905, from the result accounts before the closing entry (debit is positive). */
export function fullIncomeRubrics(accounts: readonly AccountBalance[]): { income: Rubrics; unmapped: AccountBalance[] } {
  const defs = sectionRubrics('income', 'capital', 'full');
  const income: Rubrics = {};
  const unmapped: AccountBalance[] = [];
  for (const a of accounts) {
    if (a.balanceCents === 0 || starts(a.code, '69', '79')) continue;
    const code = rubricOf(defs, a.code)?.code;
    if (!code) unmapped.push(a);
    else income[code] = (income[code] ?? 0) + (a.code.startsWith('7') ? -a.balanceCents : a.balanceCents);
  }
  return { income: addParts(defs, income), unmapped };
}

// ===== The year before from a smaller filing =====

type Sections = Record<Section, Rubrics>;

/**
 * A micro or abridged filing knows fewer headings. What the user adds fills the gaps; the balance sheet also takes them from
 * the opening balance, as long as that gives the same total. Totals that were not filed follow from their parts.
 */
export function completePrior(prior: Sections, typed: NoteValues, capital: CapitalModel, opening: Pick<Sections, 'assets' | 'liabilities'> | null = null): Sections {
  return Object.fromEntries(
    SECTION_NAMES.map((section) => {
      const own = { ...prior[section] };
      const defs = new Map(sectionRubrics(section, capital, 'full').map((d) => [d.code, d]));
      for (const d of defs.values()) if (own[d.code] === undefined && typed[d.code] !== undefined) own[d.code] = typed[d.code]!;
      const open = section === 'assets' || section === 'liabilities' ? opening?.[section] : undefined;
      const fill = (code: string) => {
        const parts = (defs.get(code)?.parts ?? []).map((p) => p.replace('-', ''));
        const same = open && (own[code] ?? 0) !== 0 && own[code] === open[code];
        if (same && parts.every((p) => own[p] === undefined || own[p] === (open[p] ?? 0))) for (const p of parts) own[p] ??= open[p] ?? 0;
        parts.forEach(fill);
      };
      fill('20/58');
      fill('10/49');
      const added = addParts([...defs.values()], { ...own });
      for (const code of defs.keys()) if (own[code] === undefined && (added[code] ?? 0) !== 0) own[code] = added[code]!;
      return [section, own];
    }),
  ) as Sections;
}

export interface PriorGap {
  code: string;
  label: string;
  /** The most detailed headings that are still unknown. */
  parts: { code: string; label: string }[];
}

/** Headings of the year before whose parts do not give the total, with what the user can add. */
export function priorGaps(prior: Sections, capital: CapitalModel): PriorGap[] {
  return SECTION_NAMES.flatMap((section) => {
    const defs = new Map(sectionRubrics(section, capital, 'full').map((d) => [d.code, d]));
    const values = prior[section];
    const unknown = (code: string): { code: string; label: string }[] => {
      const d = defs.get(code)!;
      if (d.parts) return d.parts.flatMap((p) => unknown(p.replace('-', '')));
      return values[code] === undefined ? [{ code, label: d.label }] : [];
    };
    return [...defs.values()].flatMap((d) => {
      if (!d.parts) return [];
      const sum = d.parts.reduce((n, p) => (p.startsWith('-') ? n - (values[p.slice(1)] ?? 0) : n + (values[p] ?? 0)), 0);
      return sum === (values[d.code] ?? 0) ? [] : [{ code: d.code, label: d.label, parts: unknown(d.code) }];
    });
  });
}

// ===== Putting it together =====

export interface FullNotes {
  /** Per code, for the year itself; a code that ends in P is the value at its start. */
  current: NoteValues;
  prior: NoteValues;
  /** What the books say on their own, for the user to compare with. */
  books: NoteValues;
}

export interface FullFacts {
  capital: CapitalModel;
  current: Sections;
  prior: Sections | null;
  input: Pick<FullInput, 'values' | 'priorValues'>;
  books: NoteValues;
  /** The notes of the year before, from its filing or from the books. */
  before: NoteValues | null;
  debtOverFiveYearsCents: Cents | null;
  employees: number | null;
}

const LONG_DEBTS = [['170', '8813'], ['171', '8823'], ['172', '8833'], ['173', '8843'], ['174', '8853'], ['1750', '8873'], ['1751', '8883'], ['176', '8893'], ['178/9', '8903']] as const;

function resolve(typed: NoteValues, books: NoteValues, figures: Sections | null, before: Sections | null, only: (code: string) => boolean): NoteValues {
  const out: NoteValues = {};
  const heading = (f: Sections | null, code: string) => SECTION_NAMES.reduce<number | undefined>((v, s) => v ?? f?.[s][code], undefined);
  const get = (code: string): number => {
    if (out[code] !== undefined) return out[code]!;
    if (!NOTE_CODES.has(code)) return books[code] ?? heading(figures, code) ?? (code.endsWith('P') ? heading(before, code.slice(0, -1)) : undefined) ?? 0;
    const r = DERIVED.get(code);
    return (out[code] = r ? r.right.reduce((n, t) => n + t.sign * get(t.code), 0) : (typed[code] ?? books[code] ?? 0));
  };
  for (const d of ALL_NOTES) if (only(d.code)) get(d.code);
  return out;
}

export function fullNotesOf(f: FullFacts): FullNotes {
  const books = { ...f.books };
  const long = LONG_DEBTS.filter(([heading]) => (f.current.liabilities[heading] ?? 0) !== 0);
  if (long.length === 1 && f.debtOverFiveYearsCents) books[long[0]![1]] = f.debtOverFiveYearsCents;
  if (f.employees) books['9087'] = f.employees * 10;
  const current = resolve(f.input.values, books, f.current, f.prior, () => true);
  const both = new Set(ALL_NOTES.filter((d) => d.columns === 'cp').map((d) => d.code));
  const prior = f.prior ? resolve(f.input.priorValues, { ...(f.before ?? {}) }, f.prior, null, (code) => both.has(code)) : {};
  return { current, prior: Object.fromEntries(Object.entries(prior).filter(([code]) => both.has(code))), books };
}

// ===== The controls =====

const euro = (c: Cents) => `${c < 0 ? '-' : ''}${String(Math.trunc(Math.abs(c) / 100)).replace(/\B(?=(\d{3})+$)/g, '.')},${String(Math.abs(c) % 100).padStart(2, '0')}`;

export interface CheckFacts {
  capital: CapitalModel;
  current: Sections;
  prior: Sections | null;
  notes: FullNotes;
  input: FullInput;
  debtOverFiveYearsCents: Cents | null;
}

const sectionOf = new Map(FULL_NOTE_SECTIONS.flatMap((s) => s.notes.map((d) => [d.code, s.id] as const)));
const labelOf = new Map([...ALL_NOTES.map((d) => [d.code, d.label] as const), ...SECTION_NAMES.flatMap((s) => (['capital', 'no_capital'] as const).flatMap((c) => sectionRubrics(s, c, 'full').map((r) => [r.code, r.label] as const)))]);
const typeOf = new Map(ALL_NOTES.map((d) => [d.code, d.type]));

/** What keeps the file from passing the legal controls (`missing`), and what the National Bank also looks at (`warnings`). */
export function checkFull(f: CheckFacts): { missing: string[]; warnings: string[] } {
  const missing: string[] = [];
  const warnings: string[] = [];
  const now = f.notes.current;
  const heading = (x: Sections | null, code: string) => SECTION_NAMES.reduce<number | undefined>((v, s) => v ?? x?.[s][code], undefined);
  const value = (t: Pick<Term, 'code' | 'prior'>): number => {
    if (t.prior) return f.notes.prior[t.code] ?? heading(f.prior, t.code) ?? 0;
    if (NOTE_CODES.has(t.code)) return now[t.code] ?? 0;
    return heading(f.current, t.code) ?? (t.code.endsWith('P') ? (heading(f.prior, t.code.slice(0, -1)) ?? 0) : 0);
  };
  const v = (code: string) => value({ code, prior: false });
  const total = (ts: readonly Term[]) => ts.reduce((n, t) => n + t.sign * value(t), 0);
  const describe = (r: Rule): string | null => {
    const [a, b] = [total(r.left), total(r.right)];
    if (r.sign === '=' ? a === b : r.sign === '≥' ? a >= b : a <= b) return null;
    const section = [...r.left, ...r.right].map((t) => sectionOf.get(t.code)).find(Boolean);
    const first = r.left[0]!.code;
    const show = (n: number) => (typeOf.get(first)?.startsWith('int') ? String(n) : euro(n));
    const label = labelOf.get(first) ?? labelOf.get(first.replace(/P$/, ''));
    return `${section ? `Toelichting ${section}` : 'Controle'}: ${r.text.replaceAll('prior ', 'vorig jaar ')} klopt niet (${show(a)} tegenover ${show(b)})${label ? `. ${first} is ${label.charAt(0).toLowerCase()}${label.slice(1)}` : ''}.`;
  };

  for (const d of fullNotes(f.capital)) {
    const name = `${d.label} (${d.code}, toelichting ${sectionOf.get(d.code)})`;
    for (const x of [now[d.code] ?? 0, f.notes.prior[d.code] ?? 0]) {
      if (d.type === 'am3' ? x > 0 : d.type !== 'am2' && d.type !== 'int1' && x < 0) {
        missing.push(`${name} ${d.type === 'am3' ? 'kan niet boven nul liggen' : 'is negatief. Dat kan niet in het model'}.`);
        break;
      }
    }
  }
  const late = LONG_DEBTS.reduce((n, [, code]) => n + v(code), 0);
  if (f.debtOverFiveYearsCents !== null && late !== f.debtOverFiveYearsCents)
    missing.push(`Verdeel de schulden die na meer dan vijf jaar vervallen (${euro(f.debtOverFiveYearsCents)}) over de soorten schulden in toelichting 6.9 (codes 8813 tot 8903). Nu staat er ${euro(late)}.`);

  // These two are told in their own words with every model.
  const told = new Set(['20/58 = 10/49', '14 = 9906 + 791/2 - 691/2 + 794 - 694/7']);
  const mine = (r: Rule) => fits(r, f.capital) && !told.has(r.text) && DERIVED.get(r.left[0]!.code) !== r;
  for (const r of LEGAL) if (mine(r)) missing.push(...[describe(r)].filter((x) => x !== null));
  const formation = rule({ rule: '20 = 20P + 8002 - 8003 + 8004' });
  if (v('8002') || v('8003') || v('8004')) missing.push(...[describe(formation)].filter((x) => x !== null));
  if (v('20') < v('200/2') + v('204')) missing.push('Toelichting 6.1: 200/2 en 204 zijn samen hoger dan de oprichtingskosten (20).');
  const typed = (code: string) => f.input.values[code] !== undefined || v(code) !== 0;
  if (v('62') - v('624') >= 50_000_00 && !typed('9087')) missing.push('Vul het gemiddelde aantal werknemers in voltijdse equivalenten in (9087, toelichting 6.10).');
  // The other controls. The National Bank does not check the details of the year before, so gaps there do not stop the file.
  if (f.prior) {
    for (const g of priorGaps(f.prior, f.capital))
      warnings.push(`Vorig jaar: de onderdelen van ${g.label} (${g.code}) geven samen niet het totaal.${g.parts.length ? ` Vul de bedragen van vorig jaar in voor ${g.parts.map((x) => x.code).join(', ')}.` : ''}`);
  }
  const usesPrior = (r: Rule) => [...r.left, ...r.right].some((t) => t.prior || (t.code.endsWith('P') && !NOTE_CODES.has(t.code)));
  // This control of the National Bank forgets the legal reserve (6920); `13 = 13P + ...` checks the same reserves with it.
  const forgets = '130/1 + 133 = 130/1P + 133P + 6921 - 792';
  for (const r of EXTRA) if (mine(r) && !(r.text === forgets && v('6920') !== 0) && (f.prior || !usesPrior(r))) warnings.push(...[describe(r)].filter((x) => x !== null));
  const need = (when: boolean, code: string, what: string) => when && !typed(code) && warnings.push(`Vul ${what} in (${code}, toelichting ${sectionOf.get(code)}); vul 0 in als er geen is.`);
  need(v('600/8') !== 0 || v('61') !== 0, '9145', 'de btw die aan de vennootschap werd aangerekend');
  need(v('70/76A') !== 0, '9146', 'de btw die de vennootschap aanrekende');
  need(v('62') !== 0, '9147', 'de ingehouden bedrijfsvoorheffing');
  need(v('694') !== 0, '9148', 'de ingehouden roerende voorheffing');
  const together = (codes: readonly string[]) => codes.some(typed) && !codes.every(typed) && warnings.push(`Toelichting 6.7.1: vul ${codes.join(' en ')} samen in.`);
  together(['8761', '8762']);
  if (f.capital === 'capital') {
    together(['8721', '8722']);
    together(['8731', '8732']);
    if ((v('50') !== 0) !== typed('8721')) warnings.push('Eigen aandelen (50) en het kapitaalbedrag ervan (8721, toelichting 6.7.1) horen samen.');
  }
  for (const [a, b, c] of [['8740', '8741', '8742'], ['8745', '8746', '8747']] as const) if ((typed(a) || typed(b)) && !typed(c)) warnings.push(`Toelichting 6.7.1: vul ook ${c} in.`);
  for (const c of ['9061', '9062']) if (v(c) !== 0 && v(c) >= v('17') + v('42/48')) warnings.push(`Toelichting 6.9: de gewaarborgde schulden (${c}) zijn niet lager dan alle schulden samen.`);
  if (v('9062') !== 0 && !['91611', '91621', '91631', '91711', '91721', '91811', '91821', '91911', '91921', '92011', '92021'].some(typed)) warnings.push('Er zijn schulden met een zakelijke zekerheid. Vul die zekerheid in bij toelichting 6.14.');
  for (const n of [1, 2]) if ((typed(`9162${n}`) || typed(`9163${n}`)) !== typed(`9161${n}`)) warnings.push(`Toelichting 6.14: bij een hypotheek horen de boekwaarde van het goed (9161${n}) en het bedrag van de inschrijving of het mandaat (9162${n}, 9163${n}).`);
  return { missing, warnings };
}
