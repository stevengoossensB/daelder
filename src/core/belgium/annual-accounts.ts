import { type Cents } from '../money';
import { DEFAULT_FULL, type FullInput, type FullNotes, checkFull, fullIncomeRubrics } from './annual-accounts-full';
import { type AccountBalance, type CapitalModel, type Detail, type RubricDef, type Rubrics, type Section, SECTION_NAMES, balanceRubrics, sectionRubrics } from './nbb-rubrics';

/**
 * The annual accounts of a company for the National Bank, from the balances of its accounts
 * (docs/beslissingen-belgie.md BE34, and BE111 for the full model). Everything here follows from journal entries; what the books do not tell (directors,
 * valuation rules, dates) comes in as `AnnualAccountsInput`. The formulas are those of the official models.
 */

export const MODEL_SIZES = ['micro', 'abridged', 'full'] as const;
export type ModelSize = (typeof MODEL_SIZES)[number];
export const MODEL_LABELS: Record<ModelSize, string> = { micro: 'Micromodel', abridged: 'Verkort model', full: 'Volledig model' };
export const detailOf = (size: ModelSize): Detail => (size === 'full' ? 'full' : 'small');

/** Legal forms with a member in the taxonomy (lgf); only an nv and a se have capital. */
export const COMPANY_FORMS = {
  bv: { label: 'Besloten vennootschap', member: 'm610', capital: 'no_capital' },
  nv: { label: 'Naamloze vennootschap', member: 'm014', capital: 'capital' },
  cv: { label: 'Coöperatieve vennootschap', member: 'm706', capital: 'no_capital' },
  vof: { label: 'Vennootschap onder firma', member: 'm011', capital: 'no_capital' },
  commv: { label: 'Commanditaire vennootschap', member: 'm612', capital: 'no_capital' },
  se: { label: 'Europese vennootschap', member: 'm027', capital: 'capital' },
} as const satisfies Record<string, { label: string; member: string; capital: CapitalModel }>;
export type CompanyForm = keyof typeof COMPANY_FORMS;
export const COMPANY_FORM_CODES = Object.keys(COMPANY_FORMS) as CompanyForm[];

export const COURTS = [
  'Antwerpen, afdeling Antwerpen', 'Antwerpen, afdeling Hasselt', 'Antwerpen, afdeling Mechelen', 'Antwerpen, afdeling Tongeren', 'Antwerpen, afdeling Turnhout',
  'Brussel, Franstalige', 'Brussel, Nederlandstalige', 'Eupen',
  'Gent, afdeling Brugge', 'Gent, afdeling Dendermonde', 'Gent, afdeling Gent', 'Gent, afdeling Ieper', 'Gent, afdeling Kortrijk', 'Gent, afdeling Oostende', 'Gent, afdeling Oudenaarde', 'Gent, afdeling Veurne',
  'Henegouwen, afdeling Bergen', 'Henegouwen, afdeling Charleroi', 'Henegouwen, afdeling Doornik', 'Leuven',
  'Luik, afdeling Aarlen', 'Luik, afdeling Dinant', 'Luik, afdeling Hoei', 'Luik, afdeling Luik', 'Luik, afdeling Marche-en-Famenne', 'Luik, afdeling Namen', 'Luik, afdeling Neufchâteau', 'Luik, afdeling Verviers',
  'Waals Brabant',
] as const;
export type Court = (typeof COURTS)[number];

export interface Address {
  street: string;
  number: string;
  postalCode: string;
  city: string;
}

export interface Director extends Address {
  firstName: string;
  lastName: string;
  function: string;
  /** ISO country code. */
  country: string;
  /** Start and end of the mandate; not in what was saved before BE121. */
  mandateFrom?: string | null;
  mandateTo?: string | null;
}

/** What the user fills in for one financial year. Empty text and null mean: not answered yet. */
export interface AnnualAccountsInput {
  modelSize: ModelSize;
  legalForm: CompanyForm;
  address: Address;
  court: Court | '';
  /** Filing of the most recent deed in the company file. */
  lastDeedOn: string | null;
  /** The general meeting that approved the accounts. */
  approvedOn: string | null;
  firstYear: boolean;
  /** The amounts of the year before are those that were published. */
  priorIdentical: boolean;
  /** Shows turnover (70) and purchases (60/61) instead of the gross margin alone. */
  discloseTurnover: boolean;
  accountantVerified: boolean;
  /** Of the debts of more than one year: the part due after more than five years. Null: not answered. */
  debtOverFiveYearsCents: Cents | null;
  /** Average number of employees in full-time equivalents; not in the micro model. */
  employees: number | null;
  /** Of the profit paid out, what goes to others than the shareholders. */
  toDirectorsCents: Cents;
  toEmployeesCents: Cents;
  toOthersCents: Cents;
  directors: Director[];
  valuationRules: string;
  otherInformation: string;
  /** The rest of the notes of the full model. */
  full: FullInput;
}

export const DEFAULT_INPUT: AnnualAccountsInput = {
  modelSize: 'micro',
  legalForm: 'bv',
  address: { street: '', number: '', postalCode: '', city: '' },
  court: '',
  lastDeedOn: null,
  approvedOn: null,
  firstYear: false,
  priorIdentical: true,
  discloseTurnover: false,
  accountantVerified: false,
  debtOverFiveYearsCents: null,
  employees: null,
  toDirectorsCents: 0,
  toEmployeesCents: 0,
  toOthersCents: 0,
  directors: [],
  valuationRules: '',
  otherInformation: '',
  full: DEFAULT_FULL,
};

/** The address in Settings is one line; the filing wants street and number apart. */
export function splitAddress(line: string | null): { street: string; number: string } {
  const m = /^(.*?\D)\s+(\d+\s*[a-z]?(?:[\s,/-].*)?)$/i.exec((line ?? '').trim());
  return m ? { street: m[1]!.replace(/,$/, ''), number: m[2]!.trim() } : { street: (line ?? '').trim(), number: '' };
}

// ===== The income statement =====

const FINANCIAL_66 = ['661', '6621', '6631', '668', '6691'];
const FINANCIAL_76 = ['761', '7621', '7631', '769'];
const starts = (code: string, prefixes: readonly string[]) => prefixes.some((p) => code.startsWith(p));

/** Accounts of class 6 and 7 that divide the result; they are not part of it. */
const APPROPRIATION_ACCOUNTS = ['69', '79'];

/** The income statement up to 9905, from the result accounts before the closing entry (debit is positive). */
export function incomeRubrics(accounts: readonly AccountBalance[]): { income: Rubrics; unmapped: AccountBalance[] } {
  const used = new Set<AccountBalance>();
  const sum = (test: (code: string) => boolean) =>
    accounts.reduce((n, a) => {
      if (!test(a.code)) return n;
      used.add(a);
      return n + a.balanceCents;
    }, 0);
  const cost = (...p: string[]) => sum((c) => starts(c, p));
  const revenue = (...p: string[]) => 0 - cost(...p);
  const r: Rubrics = {};
  r['70'] = revenue('70');
  r['60/61'] = cost('60', '61');
  r['76A'] = 0 - sum((c) => c.startsWith('76') && !starts(c, FINANCIAL_76));
  r['9900'] = r['70'] - r['60/61'] + revenue('71', '72', '74') + r['76A'];
  r['62'] = cost('62');
  r['630'] = cost('630');
  r['631/4'] = cost('631', '632', '633', '634');
  r['635/8'] = cost('635', '636', '637', '638');
  r['649'] = cost('649');
  r['640/8'] = sum((c) => c.startsWith('64') && !c.startsWith('649'));
  r['66A'] = sum((c) => c.startsWith('66') && !starts(c, FINANCIAL_66));
  r['9901'] = r['9900'] - r['62'] - r['630'] - r['631/4'] - r['635/8'] - r['640/8'] - r['649'] - r['66A'];
  r['75'] = revenue('75');
  r['753'] = revenue('753');
  r['76B'] = 0 - sum((c) => starts(c, FINANCIAL_76));
  r['75/76B'] = r['75'] + r['76B'];
  r['65'] = cost('65');
  r['66B'] = sum((c) => starts(c, FINANCIAL_66));
  r['65/66B'] = r['65'] + r['66B'];
  r['9903'] = r['9901'] + r['75/76B'] - r['65/66B'];
  r['780'] = revenue('780');
  r['680'] = cost('680');
  r['67/77'] = cost('67', '77');
  r['9904'] = r['9903'] + r['780'] - r['680'] - r['67/77'];
  r['789'] = revenue('789');
  r['689'] = cost('689');
  r['9905'] = r['9904'] + r['789'] - r['689'];
  return { income: r, unmapped: accounts.filter((a) => a.balanceCents !== 0 && !used.has(a) && !starts(a.code, APPROPRIATION_ACCOUNTS)) };
}

// ===== The division of the result =====

export interface EntryLine {
  entryId: string;
  code: string;
  /** Debit is positive. */
  amountCents: Cents;
}

const CARRIED = '14';

export interface AppropriationFacts {
  /** 9905 of this year. */
  toDivideCents: Cents;
  /** Balance of 14 at the start of the year; a profit is positive. */
  carriedInCents: Cents;
  /** The lines of this year's entries that touch 14, without the closing entry and the opening balance. */
  movements: readonly EntryLine[];
  /** This year's balances of 69 and 79, for who books the division through the result. */
  accounts: readonly AccountBalance[];
  toDirectorsCents: Cents;
  toEmployeesCents: Cents;
  toOthersCents: Cents;
}

/**
 * How the result was divided, read back from what was booked on 14 (or on 69 and 79). The other side of the entry says
 * where it went: contributions (10, 11), the legal reserve (130), another reserve (12, 13) or, for anything else, out of
 * the company.
 */
export function appropriationRubrics(f: AppropriationFacts): Rubrics {
  const r: Rubrics = { '691': 0, '6920': 0, '6921': 0, '694/7': 0, '791': 0, '792': 0, '794': 0 };
  const add = (code: string, amount: Cents) => (r[code] = (r[code] ?? 0) + amount);
  // An entry that names the destination on 69 or 79 is counted there; 693 and 793 only carry the rest to 14.
  const named = new Set(f.movements.filter((l) => starts(l.code, APPROPRIATION_ACCOUNTS) && !starts(l.code, ['693', '793'])).map((l) => l.entryId));
  for (const l of f.movements) {
    if (named.has(l.entryId)) continue;
    if (l.code.startsWith(CARRIED) || starts(l.code, ['6', '7'])) continue;
    const out = -l.amountCents; // credit on the other side: 14 gave it away
    if (starts(l.code, ['10', '11', '12', '13'])) add(out < 0 ? (starts(l.code, ['10', '11']) ? '791' : '792') : l.code.startsWith('130') ? '6920' : starts(l.code, ['10', '11']) ? '691' : '6921', Math.abs(out));
    else add(out < 0 ? '794' : '694/7', Math.abs(out));
  }
  const split = { '695': f.toDirectorsCents, '696': f.toEmployeesCents, '697': f.toOthersCents };
  for (const a of f.accounts) {
    if (a.code.startsWith('691')) add('691', a.balanceCents);
    else if (a.code.startsWith('6920')) add('6920', a.balanceCents);
    else if (a.code.startsWith('692')) add('6921', a.balanceCents);
    else if (starts(a.code, ['694', '695', '696', '697'])) {
      add('694/7', a.balanceCents);
      const kind = a.code.slice(0, 3);
      if (kind !== '694' && split[kind as keyof typeof split] === 0) split[kind as keyof typeof split] = a.balanceCents;
    } else if (starts(a.code, ['791', '792'])) add(a.code.slice(0, 3), -a.balanceCents);
    else if (a.code.startsWith('794')) add('794', -a.balanceCents);
  }
  Object.assign(r, split);
  r['694'] = r['694/7']! - split['695'] - split['696'] - split['697'];
  r['791/2'] = r['791']! + r['792']!;
  r['691/2'] = r['691']! + r['6920']! + r['6921']!;
  r['14P'] = f.carriedInCents;
  r['9906'] = f.toDivideCents + f.carriedInCents;
  return r;
}

/** What should be left on 14: the last line of the division. */
export const carriedForward = (r: Rubrics): Cents => r['9906']! + r['791/2']! - r['691/2']! + r['794']! - r['694/7']!;

// ===== The fixed assets in the notes =====

export interface AssetLine {
  code: string;
  /** Debit is positive. */
  amountCents: Cents;
  entryId: string;
  /** From an invoice or the bank: a credit is then a correction of the purchase, not a disposal. */
  purchase: boolean;
}

export interface NoteRubric {
  code: string;
  label: string;
  dims: string;
  cents: Cents;
}

const NOTE_GROUPS = [
  { key: 'intangible', title: 'Immateriële vaste activa', test: (c: string) => c.startsWith('21'), cost: 'bas:m2 bkd:m4 ntr:m1', disposal: 'bas:m2 ntr:m1 mdp:m8', written: 'bas:m2 bkd:m1 ntr:m1', back: 'mdp:m12', codes: ['8059P', '8029', '8039', '8059', '8129P', '8079', '8109', '8129'] },
  { key: 'tangible', title: 'Materiële vaste activa', test: (c: string) => /^2[2-7]/.test(c), cost: 'bas:m2 bkd:m4 ntr:m2', disposal: 'bas:m2 bkd:m4 ntr:m2 mdp:m8', written: 'bas:m2 bkd:m1 ntr:m2', back: 'mdp:m12', codes: ['8199P', '8169', '8179', '8199', '8329P', '8279', '8309', '8329'] },
  { key: 'financial', title: 'Financiële vaste activa', test: (c: string) => c.startsWith('28'), cost: 'bas:m70 bkd:m4 psn:m1 rls:m1', disposal: 'bas:m70 bkd:m4 psn:m1 rls:m1 mdp:m8', written: 'bas:m2 bkd:m2 psn:m1 rls:m1', back: 'mdp:m10', codes: ['8395P', '8365', '8375', '8395', '8525P', '8475', '8485', '8525'] },
] as const;
const NOTE_LABELS = [
  'Aanschaffingswaarde per einde van het vorige boekjaar',
  'Aanschaffingen',
  'Overdrachten en buitengebruikstellingen',
  'Aanschaffingswaarde per einde van het boekjaar',
  'Afschrijvingen en waardeverminderingen per einde van het vorige boekjaar',
  'Geboekt',
  'Afgeboekt na overdrachten en buitengebruikstellingen',
  'Afschrijvingen en waardeverminderingen per einde van het boekjaar',
];

// The chart also has written down shares and loans on 2809, 2819 up to 2859.
const isWrittenDown = (code: string) => code.endsWith('9') || /^28[0-5]9/.test(code);

export interface AssetNote {
  title: string;
  rubrics: NoteRubric[];
  netCents: Cents;
}

/** The movement of the year per group. Moves within a group (such as from under construction to in use) cancel out. */
export function assetNotes(opening: readonly AccountBalance[], lines: readonly AssetLine[]): AssetNote[] {
  return NOTE_GROUPS.map((g) => {
    const sum = (written: boolean) => opening.filter((a) => g.test(a.code) && isWrittenDown(a.code) === written).reduce((n, a) => n + a.balanceCents, 0);
    const perEntry = (written: boolean) => {
      const net = new Map<string, { cents: Cents; purchase: boolean }>();
      for (const l of lines) {
        if (!g.test(l.code) || isWrittenDown(l.code) !== written) continue;
        const e = net.get(l.entryId) ?? { cents: 0, purchase: l.purchase };
        e.cents += l.amountCents;
        net.set(l.entryId, e);
      }
      return [...net.values()];
    };
    const costs = perEntry(false);
    const added = costs.filter((e) => e.cents > 0 || e.purchase).reduce((n, e) => n + e.cents, 0);
    const gone = -costs.filter((e) => e.cents < 0 && !e.purchase).reduce((n, e) => n + e.cents, 0);
    const written = perEntry(true);
    const charged = -written.filter((e) => e.cents < 0).reduce((n, e) => n + e.cents, 0);
    const undone = written.filter((e) => e.cents > 0).reduce((n, e) => n + e.cents, 0);
    const cost0 = sum(false);
    const written0 = 0 - sum(true);
    const values = [cost0, added, gone, cost0 + added - gone, written0, charged, undone, written0 + charged - undone];
    const P = 'aln:m1 rut:m1 prd:m2';
    const dims = [`${g.cost} ${P}`, `${g.cost} mdp:m6 prd:m1`, `${g.disposal} prd:m1`, `${g.cost} prd:m1`, `${g.written} ${P}`, `${g.written} mdp:m6 prd:m1`, `${g.written} ${g.back} prd:m1`, `${g.written} prd:m1`];
    return {
      title: g.title,
      rubrics: values.map((cents, i) => ({ code: g.codes[i]!, label: NOTE_LABELS[i]!, dims: `${dims[i]} part:m6`, cents })),
      netCents: values[3]! - values[7]!,
    };
  });
}

/** Entries that were reversed within the same lines leave no movement at all. */
export function withoutReversed<T extends { entryId: string }>(lines: readonly T[], reversals: readonly { entryId: string; reversesEntryId: string }[]): T[] {
  const present = new Set(lines.map((l) => l.entryId));
  const gone = new Set(reversals.filter((r) => present.has(r.entryId) && present.has(r.reversesEntryId)).flatMap((r) => [r.entryId, r.reversesEntryId]));
  return lines.filter((l) => !gone.has(l.entryId));
}

// ===== The whole =====

export type Figures = Record<Section, Rubrics>;

export interface BookFigures {
  figures: Figures;
  unmapped: AccountBalance[];
}

export interface YearBooks {
  /** Balances of the balance sheet accounts at the end of the year, after the closing entry. */
  balance: readonly AccountBalance[];
  /** This year's result accounts without the closing entry. */
  result: readonly AccountBalance[];
  /** Balance of 14 at the start, credit positive. */
  carriedInCents: Cents;
  movements: readonly EntryLine[];
}

/** The figures of one year from the books. */
export function bookFigures(books: YearBooks, capital: CapitalModel, split: Pick<AnnualAccountsInput, 'toDirectorsCents' | 'toEmployeesCents' | 'toOthersCents'>, detail: Detail = 'small'): BookFigures {
  const { assets, liabilities, unmapped } = balanceRubrics(books.balance, capital, detail);
  const income = detail === 'full' ? fullIncomeRubrics(books.result) : incomeRubrics(books.result);
  const appropriation = appropriationRubrics({ toDivideCents: income.income['9905']!, carriedInCents: books.carriedInCents, movements: books.movements, accounts: books.result.filter((a) => starts(a.code, APPROPRIATION_ACCOUNTS)), ...split });
  return { figures: { assets, liabilities, income: income.income, appropriation }, unmapped: [...unmapped, ...income.unmapped] };
}

/** A year that was filed in the full model, in the headings of the smaller ones. */
export function smallFromFull(f: Figures): Figures {
  const sum = (section: Section, ...codes: string[]) => codes.reduce((n, c) => (c.startsWith('-') ? n - (f[section][c.slice(1)] ?? 0) : n + (f[section][c] ?? 0)), 0);
  return {
    ...f,
    liabilities: { ...f.liabilities, '172/3': sum('liabilities', '172', '173'), '174/0': sum('liabilities', '170', '171', '174') },
    income: { ...f.income, '60/61': sum('income', '60', '61'), '9900': sum('income', '70/76A', '-60', '-61') },
  };
}

export interface AnnualAccounts {
  year: number;
  enterpriseNumber: string;
  name: string;
  input: AnnualAccountsInput;
  capital: CapitalModel;
  current: Figures;
  prior: Figures | null;
  /** The movement of the fixed assets, for the micro and abridged models. */
  notes: AssetNote[];
  /** Every note of the full model. */
  full: FullNotes | null;
}

/** The headings of a section that are shown: with an amount, and turnover only when it is disclosed. */
export function shownRubrics(a: Pick<AnnualAccounts, 'capital' | 'current' | 'prior'> & { input: Pick<AnnualAccountsInput, 'discloseTurnover' | 'modelSize'> }, section: Section): (RubricDef & { currentCents: Cents; priorCents: Cents })[] {
  const detail = detailOf(a.input.modelSize);
  return sectionRubrics(section, a.capital, detail)
    .filter((r) => section !== 'income' || detail === 'full' || a.input.discloseTurnover || (r.code !== '70' && r.code !== '60/61'))
    .map((r) => ({ ...r, currentCents: a.current[section][r.code] ?? 0, priorCents: a.prior?.[section][r.code] ?? 0 }))
    .filter((r) => r.currentCents !== 0 || r.priorCents !== 0);
}

const isDate = (s: string | null): s is string => s !== null && /^\d{4}-\d{2}-\d{2}$/.test(s);
const euro = (c: Cents) => `${c < 0 ? '-' : ''}${Math.trunc(Math.abs(c) / 100)},${String(Math.abs(c) % 100).padStart(2, '0')}`;

function participationGaps(f: FullInput, own: string): string[] {
  const names = f.participations.map((p) => p.name.trim().toLowerCase());
  return [
    ...f.participations.filter((p) => ![p.name, p.street, p.number, p.postalCode, p.city].every((x) => x.trim()) || (p.country === 'BE' && !p.enterpriseNumber)).map((p) => `Deelneming ${p.name || 'zonder naam'}: vul naam, volledig adres en, voor een Belgische onderneming, het ondernemingsnummer in.`),
    ...f.participations.filter((p) => p.enterpriseNumber !== '' && p.enterpriseNumber === own).map((p) => `Deelneming ${p.name}: dit is het ondernemingsnummer van de vennootschap zelf.`),
    ...(new Set(names).size === names.length ? [] : ['Een deelneming staat twee keer in de lijst.']),
  ];
}

const fullChecks = (a: AnnualAccounts, notes: FullNotes) => checkFull({ capital: a.capital, current: a.current, prior: a.prior, notes, input: a.input.full, debtOverFiveYearsCents: a.input.debtOverFiveYearsCents });

/** Everything that keeps the file from being made, in Dutch, as the user reads it. */
export function missingForFiling(a: AnnualAccounts, unmapped: readonly AccountBalance[]): string[] {
  const out: string[] = [];
  const { input } = a;
  if (!a.enterpriseNumber) out.push('Vul het ondernemingsnummer in bij Instellingen.');
  if (!a.name.trim()) out.push('Vul de naam van de vennootschap in bij Instellingen.');
  const place = (x: Address, who: string) => {
    const gaps = [!x.street.trim() && 'straat', !x.number.trim() && 'huisnummer', !x.postalCode.trim() && 'postcode', !x.city.trim() && 'gemeente'].filter(Boolean);
    if (gaps.length) out.push(`Adres van ${who}: ${gaps.join(', ')} ontbreekt.`);
  };
  place(input.address, 'de vennootschap');
  if (!(COURTS as readonly string[]).includes(input.court)) out.push('Kies de ondernemingsrechtbank.');
  if (!isDate(input.lastDeedOn)) out.push('Vul de datum in van de neerlegging van het recentste stuk (oprichting of statutenwijziging).');
  if (!isDate(input.approvedOn)) out.push('Vul de datum in van de algemene vergadering die de jaarrekening goedkeurt.');
  else if (input.approvedOn <= `${a.year}-12-31`) out.push('De algemene vergadering kan de jaarrekening pas na het einde van het boekjaar goedkeuren.');
  if (input.directors.length === 0) out.push('Voeg minstens één bestuurder toe.');
  input.directors.forEach((d, i) => {
    const who = `bestuurder ${`${d.firstName} ${d.lastName}`.trim() || i + 1}`;
    if (!d.firstName.trim() || !d.lastName.trim() || !d.function.trim()) out.push(`Vul voornaam, naam en functie in van ${who}.`);
    place(d, who);
    if (d.mandateFrom && d.mandateTo && d.mandateTo < d.mandateFrom) out.push(`Het mandaat van ${who} eindigt voor het begint.`);
    if (d.country === 'BE' && d.postalCode.trim() && !/^\d{4}$/.test(d.postalCode.trim())) out.push(`De postcode van ${who} is geen Belgische postcode.`);
  });
  const names = input.directors.map((d) => `${d.firstName}|${d.lastName}`.toLowerCase());
  if (new Set(names).size !== names.length) out.push('Een bestuurder staat twee keer in de lijst.');
  if (!input.valuationRules.trim()) out.push('Vul de waarderingsregels in; die zijn verplicht in de toelichting.');
  if (!input.firstYear && !a.prior) out.push(`De cijfers van ${a.year - 1} ontbreken. Lees de neergelegde jaarrekening van ${a.year - 1} in, of duid aan dat dit het eerste boekjaar is.`);
  const long = a.current.liabilities['17'] ?? 0;
  if (input.modelSize !== 'micro' && long > 0 && input.debtOverFiveYearsCents === null) out.push('Vul in welk deel van de schulden op meer dan één jaar pas na vijf jaar vervalt (0 als dat er niet is).');
  if (input.modelSize !== 'micro' && (input.debtOverFiveYearsCents ?? 0) > long) out.push('De schulden die na vijf jaar vervallen, zijn hoger dan de schulden op meer dan één jaar in de boekhouding.');
  for (const u of unmapped) {
    out.push(
      a.capital === 'no_capital' && u.code.startsWith('10')
        ? `Rekening ${u.code} (kapitaal) heeft een saldo, maar deze rechtsvorm heeft geen kapitaal. Boek het bedrag over naar de inbreng (110 of 111).`
        : `Rekening ${u.code} heeft een saldo van ${euro(u.balanceCents)} euro en hoort bij geen rubriek. Boek het saldo naar de juiste rekening.`,
    );
  }
  const { current } = a;
  for (const section of SECTION_NAMES)
    for (const r of shownRubrics(a, section)) {
      if (r.negative && (r.currentCents > 0 || r.priorCents > 0)) out.push(`${r.label} (${r.code}) kan alleen een creditsaldo hebben. Kijk de boekingen na.`);
      if (!r.signed && !r.negative && (r.currentCents < 0 || r.priorCents < 0)) out.push(`${r.label} (${r.code}) is negatief. Dat kan niet in het model: boek het bedrag naar de rubriek aan de andere kant.`);
    }
  if ((current.appropriation['694'] ?? 0) < 0) out.push('De uitkering aan bestuurders, werknemers en anderen is samen hoger dan de uitgekeerde winst.');
  if ((current.assets['20/58'] ?? 0) !== (current.liabilities['10/49'] ?? 0)) out.push('Het totaal van de activa is niet gelijk aan het totaal van de passiva.');
  if (carriedForward(current.appropriation) !== (current.liabilities['14'] ?? 0)) out.push('De overgedragen winst (14) volgt niet uit het resultaat en de resultaatverwerking. Kijk de boekingen op rekening 14 na.');
  const noteTotal = (i: number) => a.notes[i]!.netCents;
  if (a.full) out.push(...fullChecks(a, a.full).missing);
  else if (noteTotal(0) !== (current.assets['21'] ?? 0) || noteTotal(1) !== (current.assets['22/27'] ?? 0) || noteTotal(2) !== (current.assets['28'] ?? 0)) out.push('De toelichting van de vaste activa sluit niet aan op de balans.');
  if (a.input.modelSize === 'full') out.push(...participationGaps(input.full, a.enterpriseNumber));
  if (a.input.modelSize === 'abridged' && input.employees === null) out.push('Vul het gemiddelde aantal werknemers in (0 als er geen zijn).');
  return out;
}

/** What the file does not have, which the user adds in the filing application, and what is worth a second look. */
export function filingWarnings(a: AnnualAccounts, facts: { priorFromFiling: boolean; newerTaxonomy: boolean }): string[] {
  const out: string[] = [];
  if ((a.current.income['62'] ?? 0) !== 0 || (a.input.employees ?? 0) > 0) out.push('Er zijn personeelskosten. Voeg de sociale balans toe in de toepassing van de Nationale Bank; ze zit niet in dit bestand.');
  if (a.full) {
    out.push(...fullChecks(a, a.full).warnings);
    if (((a.current.assets['280'] ?? 0) !== 0 || (a.current.assets['282'] ?? 0) !== 0) && a.input.full.participations.length === 0) out.push('Er zijn deelnemingen. Vul ze in bij de deelnemingen (toelichting 6.5.1).');
    out.push('Het bestand heeft geen jaarverslag, geen verslag van de commissaris en geen gegevens over afgeleide financiële instrumenten, een moedervennootschap of ondernemingen waarvoor je onbeperkt aansprakelijk bent. Voeg toe wat van toepassing is in de toepassing van de Nationale Bank.');
    if ((a.current.income['750'] ?? 0) !== 0 && (a.current.assets['28'] ?? 0) === 0) out.push('Er staan opbrengsten uit financiële vaste activa (750), maar er zijn geen financiële vaste activa. Rente op een bankrekening hoort op 751.');
  }
  if (!a.full && (a.current.assets['28'] ?? 0) !== 0) out.push('Er zijn financiële vaste activa. Vul in de toepassing de deelnemingen in, als het om aandelen gaat.');
  if (!a.full && (a.current.liabilities['12'] ?? 0) !== 0) out.push('Er zijn herwaarderingsmeerwaarden. Vul die aan in de toelichting van de vaste activa.');
  if (!a.full && (a.current.liabilities['17/49'] ?? 0) !== 0) out.push('Zijn er schulden met een waarborg, of borgstellingen die niet op de balans staan? Vul ze aan in de toepassing; het bestand vermeldt ze niet.');
  if (facts.priorFromFiling && a.notes.some((n) => n.rubrics[0]!.cents !== 0 || n.rubrics[4]!.cents !== 0))
    out.push('Vergelijk de beginwaarden in de toelichting van de vaste activa met de vorige neerlegging. De beginbalans uit een neergelegde jaarrekening heeft alleen de boekwaarde.');
  if (facts.newerTaxonomy) out.push(`Het bestand gebruikt versie ${TAXONOMY_LATEST} van de taxonomie. Kijk na of de Nationale Bank voor dit boekjaar al een nieuwere vraagt.`);
  return out;
}

export const TAXONOMY_LATEST = '26.0';
/** The version goes by the closing date: 23.0 before 2024, 25.0 for 2024, 26.0 from 2025. */
export const taxonomyVersion = (year: number): string => (year < 2024 ? '23.0' : year === 2024 ? '25.0' : TAXONOMY_LATEST);
/** 26.0 is known to be right for financial years that end in 2025. */
export const LAST_KNOWN_YEAR = 2025;

// ===== Size =====

export interface SizeFacts {
  turnoverCents: Cents;
  totalCents: Cents;
  employees: number;
}

/** Criteria that are exceeded: at most one may be, two years in a row, to keep a model (from 2024). */
export function sizeLimitsExceeded(size: ModelSize, year: number, f: SizeFacts): number {
  if (size === 'full') return 0; // nothing above it
  const euros = size === 'micro' ? (year >= 2024 ? [900_000, 450_000, 10] : [700_000, 350_000, 10]) : year >= 2024 ? [11_250_000, 6_000_000, 50] : [9_000_000, 4_500_000, 50];
  return [f.turnoverCents > euros[0]! * 100, f.totalCents > euros[1]! * 100, f.employees > euros[2]!].filter(Boolean).length;
}
