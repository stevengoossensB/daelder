import { type Cents, assertCents } from '../money';
import { type XmlElement, XmlError, children, parseXml, textAt } from '../xml';
import { type NoteValues, fullNotes } from './annual-accounts-full';
import { normalizeEnterpriseNumber } from './identifiers';
import { type CapitalModel, type Detail, type RubricDef, type Rubrics, type Section, SECTION_NAMES, balanceRubrics, dimsKey, rubricDims, sectionRubrics } from './nbb-rubrics';

/**
 * Reads annual accounts filed with the National Bank in XBRL, and prepares the opening balance of the next year from them
 * (docs/beslissingen-belgie.md BE33). The filing has totals per heading, not per account: every heading goes to one
 * default account, and what that leaves open is told to the user.
 */

export class FiledAccountsError extends Error {}

/** Entry points of the CBSO taxonomy for companies. */
const MODELS: Record<string, { size: FiledSize; capital: CapitalModel }> = {
  m07: { size: 'micro', capital: 'capital' },
  m87: { size: 'micro', capital: 'no_capital' },
  m01: { size: 'abridged', capital: 'capital' },
  m81: { size: 'abridged', capital: 'no_capital' },
  m02: { size: 'full', capital: 'capital' },
  m82: { size: 'full', capital: 'no_capital' },
};
const MAX_FACTS = 100_000;

export type FiledFigures = Record<Section, Rubrics>;

export type FiledSize = 'micro' | 'abridged' | 'full';
const detail = (size: FiledSize | undefined): Detail => (size === 'full' ? 'full' : 'small');

export interface FiledAccounts {
  enterpriseNumber: string;
  name: string | null;
  /** Last day of the financial year. */
  periodEnd: string;
  size: FiledSize;
  capital: CapitalModel;
  current: FiledFigures;
  prior: FiledFigures;
  /** The notes of the full model by code: amounts in cents, a number with one decimal in tenths (BE113). */
  notes: { current: NoteValues; prior: NoteValues };
  /** Amounts in the file that no known heading claims: notes of the smaller models, tables with free lines, the social balance sheet. */
  otherAmounts: number;
}

const empty = (): FiledFigures => ({ assets: {}, liabilities: {}, income: {}, appropriation: {} });

function amount(raw: string): Cents {
  const m = /^([+-]?)(\d{1,13})(?:\.(\d{1,2})0*)?$/.exec(raw.trim());
  if (!m) throw new FiledAccountsError('Het bestand bevat een bedrag dat geen geldig bedrag in euro is.');
  const n = Number(BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0')));
  assertCents(n);
  return m[1] === '-' && n !== 0 ? -n : n;
}

const local = (qname: string) => qname.trim().slice(qname.trim().indexOf(':') + 1);

export function parseFiledAccounts(xml: string): FiledAccounts {
  let root: XmlElement;
  try {
    root = parseXml(xml.replace(/^\uFEFF/, ''));
  } catch (e) {
    if (e instanceof XmlError) throw new FiledAccountsError(`Dit is geen leesbaar XBRL-bestand: ${e.message}`);
    throw e;
  }
  if (root.name !== 'xbrl') throw new FiledAccountsError('Dit is geen XBRL-bestand van een jaarrekening. Download bij de Balanscentrale het XBRL-bestand, niet de pdf.');
  if (root.children.length > MAX_FACTS) throw new FiledAccountsError('Het bestand is te groot voor een jaarrekening.');
  const href = children(root, 'schemaRef')[0]?.attributes.href ?? '';
  const entry = /\/cbso\/.*\/mod\/(m\d+)\//.exec(href)?.[1];
  if (!entry) {
    throw new FiledAccountsError(/pfs/i.test(href) ? 'Dit bestand heeft de oude indeling van voor april 2022. Alleen de huidige indeling van de Balanscentrale (CBSO) wordt gelezen.' : 'Dit XBRL-bestand is geen jaarrekening in de indeling van de Balanscentrale (CBSO).');
  }
  const model = MODELS[entry];
  if (!model) throw new FiledAccountsError('Dit is geen jaarrekening van een vennootschap. Modellen voor verenigingen en stichtingen worden niet gelezen.');

  const contexts = new Map<string, string>();
  const numbers = new Set<string>();
  const instants = new Set<string>();
  for (const c of children(root, 'context')) {
    const number = textAt(c, 'entity', 'identifier');
    const instant = textAt(c, 'period', 'instant');
    if (!c.attributes.id || !number || !instant) throw new FiledAccountsError('Het bestand is niet volledig: een context mist zijn onderneming of datum.');
    numbers.add(normalizeEnterpriseNumber(number) ?? number);
    instants.add(instant);
    const scenario = c.children.find((x) => x.name === 'scenario');
    const members = (scenario?.children ?? []).map((m) => (m.name === 'explicitMember' ? `${local(m.attributes.dimension ?? '')}:${local(m.text)}` : 'typed'));
    contexts.set(c.attributes.id, dimsKey(members));
  }
  if (numbers.size !== 1 || instants.size !== 1) throw new FiledAccountsError('Het bestand hoort niet bij één onderneming en één boekjaar.');
  const euro = new Set(children(root, 'unit').flatMap((u) => (/(^|:)EUR$/.test(textAt(u, 'measure') ?? '') ? [u.attributes.id!] : [])));

  const index = new Map<string, { section: Section; column: 'current' | 'prior'; code: string }>();
  for (const section of SECTION_NAMES)
    for (const rubric of sectionRubrics(section, model.capital, detail(model.size)))
      for (const column of ['current', 'prior'] as const) {
        const [dims, place] = [dimsKey(rubricDims(section, rubric, column)), { section, column, code: rubric.code }];
        // Two headings may share their place and differ in the kind of amount only: 67/77 can be negative, 670/3 cannot.
        index.set(`am${rubric.negative ? 3 : rubric.signed ? 2 : 1} ${dims}`, place);
        if (!index.has(dims)) index.set(dims, place);
      }
  const noteIndex = new Map<string, { column: 'current' | 'prior'; code: string; tenths: boolean }>();
  if (model.size === 'full')
    for (const d of fullNotes(model.capital))
      for (const [column, prd, there] of [['current', 'prd:m1', d.columns.includes('c')], ['prior', 'prd:m2', d.columns.includes('p')]] as const)
        // The value at the start of the year stands in the column of the year before, but is part of this year's notes.
        if (there) noteIndex.set(`${d.type} ${dimsKey([...d.dims.split(' '), prd])}`, { column: d.code.endsWith('P') ? 'current' : column, code: d.code, tenths: d.type === 'dec1' });

  const notes: FiledAccounts['notes'] = { current: {}, prior: {} };
  const figures = { current: empty(), prior: empty() };
  let otherAmounts = 0;
  let name: string | null = null;
  const nameKey = dimsKey(['bas:m29', 'part:m2', 'psn:m1']);
  for (const f of root.children) {
    const ref = f.attributes.contextRef;
    if (!ref) continue;
    const dims = contexts.get(ref);
    if (dims === undefined) throw new FiledAccountsError('Het bestand is niet volledig: een bedrag verwijst naar een context die er niet is.');
    if (/^str\d$/.test(f.name) && dims === nameKey) name = f.text.trim() || null;
    if (f.attributes.nil === 'true') continue;
    const isAmount = /^am\d$/.test(f.name);
    const note = noteIndex.get(`${f.name} ${dims}`);
    if (note && !isAmount && /^(int|dec)\d$/.test(f.name)) {
      const m = /^(-?\d{1,11})(?:\.(\d)0*)?$/.exec(f.text.trim());
      if (m) notes[note.column][note.code] = note.tenths ? Number(m[1]) * 10 + Number(m[2] ?? 0) : Number(m[1]);
      continue;
    }
    if (!isAmount) continue;
    const place = index.get(`${f.name} ${dims}`) ?? (note ? undefined : index.get(dims));
    // The equity of a foreign participation may be in its own currency.
    if ((place || note) && !euro.has(f.attributes.unitRef ?? '')) throw new FiledAccountsError('Alleen een jaarrekening in euro kan worden ingelezen.');
    if (note) {
      notes[note.column][note.code] = amount(f.text);
      continue;
    }
    if (!place) {
      otherAmounts++;
      continue;
    }
    const target = figures[place.column][place.section];
    const value = amount(f.text);
    if (target[place.code] !== undefined && target[place.code] !== value) throw new FiledAccountsError(`Rubriek ${place.code} staat twee keer in het bestand, met een ander bedrag.`);
    target[place.code] = value;
  }
  const { assets, liabilities } = figures.current;
  if (assets['20/58'] === undefined || assets['20/58'] !== liabilities['10/49']) throw new FiledAccountsError('De balans in het bestand is niet volledig: totaal activa (20/58) en totaal passiva (10/49) ontbreken of verschillen.');
  return { enterpriseNumber: [...numbers][0]!, name, periodEnd: [...instants][0]!, ...model, ...figures, notes, otherAmounts };
}

// ===== The opening balance =====

interface DefaultAccount {
  code: string;
  name: string;
  /** What the total may hide, for the user to check. */
  note?: string;
}

const a = (code: string, name: string, note?: string): DefaultAccount => ({ code, name, ...(note ? { note } : {}) });
const TRADE = 'Zet er de naam en het bedrag van elke open factuur bij. Daelder kent deze facturen niet; een betaling boek je op deze rekening.';
const STOCK = a('340000', 'Handelsgoederen', 'Kijk na welke soort voorraad het is (30 tot 36).');
const BANK_LOAN = a('173000', 'Leningen bij kredietinstellingen op meer dan een jaar', 'Kijk de leningscontracten na: leasing hoort op 172, andere leningen op 174.');
const SUPPLIERS = a('440900', 'Leveranciers uit de vorige boekhouding', TRADE);
const TAXES = a('450000', 'Geraamde belastingschulden', 'Splits op: vennootschapsbelasting (450), btw (451200), bedrijfsvoorheffing (453).');
const OTHER_DEBTS = a('489000', 'Andere diverse schulden', 'Splits op: rekening-courant bestuurder (489), dividend (471) en andere schulden.');
const RESERVE_NOTE = 'De jaarrekening splitst deze reserves niet verder op. Kijk de vorige boekhouding na.';

/** One account per heading (minimum chart, six digits); the last heading that the filing gives is the one booked. */
const DEFAULT_ACCOUNTS: Record<string, DefaultAccount> = {
  '20': a('200000', 'Oprichtingskosten'),
  '21': a('211000', 'Software en licenties', 'Kijk na welke immateriële vaste activa het zijn (210 tot 213).'),
  '22/27': a('260000', 'Overige materiële vaste activa', 'De jaarrekening splitst de materiële vaste activa niet verder op.'),
  '22': a('221000', 'Gebouwen', 'Splits terreinen (220) en gebouwen (221) op.'),
  '23': a('230000', 'Installaties, machines en uitrusting'),
  '24': a('240000', 'Meubilair', 'Splits op: meubilair (240000), computers (240100) en rollend materieel (241000).'),
  '25': a('250000', 'Activa in leasing'),
  '26': a('260000', 'Overige materiële vaste activa'),
  '27': a('270000', 'Activa in aanbouw en vooruitbetalingen'),
  '28': a('288000', 'Borgtochten betaald in contanten', 'Kijk na of het om deelnemingen (280 tot 285) of borgtochten (288) gaat.'),
  '280/1': a('280000', 'Deelnemingen in verbonden ondernemingen'),
  '280': a('280000', 'Deelnemingen in verbonden ondernemingen'),
  '281': a('281000', 'Vorderingen op verbonden ondernemingen'),
  '282/3': a('282000', 'Deelnemingen in ondernemingen met deelnemingsverhouding'),
  '282': a('282000', 'Deelnemingen in ondernemingen met deelnemingsverhouding'),
  '283': a('283000', 'Vorderingen op ondernemingen met deelnemingsverhouding'),
  '284/8': a('288000', 'Borgtochten betaald in contanten', 'Kijk na of het om aandelen (284), vorderingen (285) of borgtochten (288) gaat.'),
  '284': a('284000', 'Andere aandelen'),
  '285/8': a('288000', 'Borgtochten betaald in contanten', 'Kijk na of het om vorderingen (285) of borgtochten (288) gaat.'),
  '29': a('291000', 'Overige vorderingen op meer dan een jaar', 'Kijk na of het handelsvorderingen (290) zijn.'),
  '290': a('290000', 'Handelsvorderingen op meer dan een jaar'),
  '291': a('291000', 'Overige vorderingen op meer dan een jaar'),
  '3': STOCK,
  '30/36': STOCK,
  '30/31': a('300000', 'Grondstoffen', 'Splits op: grondstoffen (30) en hulpstoffen (31).'),
  '32': a('320000', 'Goederen in bewerking'),
  '33': a('330000', 'Gereed product'),
  '34': a('340000', 'Handelsgoederen'),
  '35': a('350000', 'Onroerende goederen bestemd voor verkoop'),
  '36': a('360000', 'Vooruitbetalingen op voorraden'),
  '37': a('370000', 'Bestellingen in uitvoering'),
  '40/41': a('400900', 'Handelsdebiteuren uit de vorige boekhouding', TRADE),
  '40': a('400900', 'Handelsdebiteuren uit de vorige boekhouding', TRADE),
  '41': a('416000', 'Diverse vorderingen', 'Splits op: btw terug te krijgen (451200), voorafbetaalde belasting (412) en andere vorderingen.'),
  '50/53': a('530000', 'Termijndeposito’s', 'Kijk na of het aandelen (51), obligaties (52) of termijndeposito’s (53) zijn.'),
  '50': a('500000', 'Eigen aandelen'),
  '51/53': a('530000', 'Termijndeposito’s', 'Kijk na of het aandelen (51), obligaties (52) of termijndeposito’s (53) zijn.'),
  '54/58': a('550000', 'Bank', 'Verdeel het bedrag over de bankrekeningen, volgens het saldo op de uittreksels van de eerste dag.'),
  '490/1': a('490000', 'Over te dragen kosten', 'Splits op: over te dragen kosten (490) en verkregen opbrengsten (491).'),
  '10/11': a('111000', 'Inbreng buiten kapitaal', 'Kijk in de statuten welk deel beschikbaar (110) en onbeschikbaar (111) is.'),
  '10': a('100000', 'Kapitaal'),
  '100': a('100000', 'Kapitaal'),
  '101': a('101000', 'Niet-opgevraagd kapitaal'),
  '11': a('110900', 'Beschikbare inbreng'),
  '110': a('110900', 'Beschikbare inbreng'),
  '111': a('111000', 'Inbreng buiten kapitaal'),
  '1100/10': a('110000', 'Uitgiftepremies'),
  '1109/19': a('110900', 'Beschikbare inbreng'),
  '12': a('121000', 'Herwaarderingsmeerwaarden op materiële vaste activa'),
  '13': a('133000', 'Beschikbare reserves', RESERVE_NOTE),
  '130/1': a('130000', 'Wettelijke reserve', RESERVE_NOTE),
  '130': a('130000', 'Wettelijke reserve'),
  '1311': a('131100', 'Statutair onbeschikbare reserves'),
  '1312': a('131200', 'Reserve voor de inkoop van eigen aandelen'),
  '1313': a('131300', 'Reserve voor financiële steunverlening'),
  '1319': a('131900', 'Overige onbeschikbare reserves', 'Een liquidatiereserve hoort op een eigen subrekening: nodig om het tarief bij uitkering te kennen.'),
  '132': a('132000', 'Belastingvrije reserves'),
  '133': a('133000', 'Beschikbare reserves'),
  '14': a('140000', 'Overgedragen winst of verlies'),
  '15': a('150000', 'Kapitaalsubsidies'),
  '19': a('190000', 'Voorschot aan de vennoten op de verdeling van het netto-actief'),
  '16': a('164000', 'Voorzieningen voor overige risico’s en kosten', 'De jaarrekening splitst de voorzieningen niet verder op.'),
  '160/5': a('164000', 'Voorzieningen voor overige risico’s en kosten', 'De jaarrekening splitst de voorzieningen niet verder op.'),
  '160': a('160000', 'Voorzieningen voor pensioenen'),
  '161': a('161000', 'Voorzieningen voor belastingen'),
  '162': a('162000', 'Voorzieningen voor grote herstellingen en onderhoud'),
  '163': a('163000', 'Voorzieningen voor milieuverplichtingen'),
  '164/5': a('164000', 'Voorzieningen voor overige risico’s en kosten'),
  '168': a('168000', 'Uitgestelde belastingen'),
  '17': BANK_LOAN,
  '170/4': BANK_LOAN,
  '172/3': BANK_LOAN,
  '174/0': a('174000', 'Overige leningen op meer dan een jaar'),
  '170': a('170000', 'Achtergestelde leningen'),
  '171': a('171000', 'Niet-achtergestelde obligatieleningen'),
  '172': a('172000', 'Leasingschulden op meer dan een jaar'),
  '173': a('173000', 'Leningen bij kredietinstellingen op meer dan een jaar'),
  '174': a('174000', 'Overige leningen op meer dan een jaar'),
  '1750': a('175000', 'Handelsschulden op meer dan een jaar'),
  '1751': a('175100', 'Te betalen wissels op meer dan een jaar'),
  '175': a('175000', 'Handelsschulden op meer dan een jaar'),
  '176': a('176000', 'Ontvangen vooruitbetalingen op meer dan een jaar'),
  '178/9': a('179000', 'Diverse schulden op meer dan een jaar'),
  '42/48': { ...OTHER_DEBTS, note: 'De jaarrekening splitst de schulden op ten hoogste één jaar niet verder op.' },
  '42': a('423000', 'Leningen die binnen het jaar vervallen', 'Kijk het aflossingsplan van de leningen na.'),
  '43': a('430000', 'Kredietinstellingen, leningen op korte termijn'),
  '430/8': a('430000', 'Kredietinstellingen, leningen op korte termijn'),
  '439': a('439000', 'Overige leningen op korte termijn'),
  '44': SUPPLIERS,
  '440/4': SUPPLIERS,
  '441': a('441000', 'Te betalen wissels'),
  '46': a('460000', 'Ontvangen vooruitbetalingen'),
  '45': { ...TAXES, note: 'Splits op: belastingen en btw (450 tot 453), lonen en sociale lasten (454 tot 459).' },
  '450/3': TAXES,
  '454/9': a('454000', 'Rijksdienst voor Sociale Zekerheid', 'Splits op: RSZ (454), lonen (455) en vakantiegeld (456).'),
  '47/48': OTHER_DEBTS,
  '492/3': a('492000', 'Toe te rekenen kosten', 'Splits op: toe te rekenen kosten (492) en over te dragen opbrengsten (493).'),
};

export interface OpeningLine {
  rubric: string;
  label: string;
  account: { code: string; name: string; type: 'asset' | 'liability' | 'equity' };
  /** Debit is positive. */
  amountCents: Cents;
  note: string | null;
}

export interface OpeningBalance {
  date: string;
  lines: OpeningLine[];
}

const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The most detailed headings the filing gives, with their signed amount on their own side. */
function details(defs: ReadonlyMap<string, RubricDef>, values: Rubrics, code: string): { def: RubricDef; cents: Cents }[] {
  const def = defs.get(code)!;
  const own = values[code] ?? 0;
  const parts = (def.parts ?? []).map((p) => ({ code: p.replace('-', ''), sign: p.startsWith('-') ? -1 : 1 })).filter((p) => (values[p.code] ?? 0) !== 0);
  if (parts.length === 0) return own === 0 ? [] : [{ def, cents: own }];
  const sum = parts.reduce((n, p) => n + p.sign * values[p.code]!, 0);
  if (sum !== own) throw new FiledAccountsError(`Rubriek ${code} is in het bestand niet de som van haar onderdelen. Boek de beginbalans met de hand.`);
  return parts.flatMap((p) => details(defs, values, p.code).map((d) => ({ def: d.def, cents: p.sign * d.cents })));
}

/** A balanced opening entry on the first day of the next year that gives back every heading of the filed balance sheet. */
export function openingBalance(filed: Pick<FiledAccounts, 'periodEnd' | 'capital'> & { size?: FiledSize } & { current: Pick<FiledFigures, 'assets' | 'liabilities'> }): OpeningBalance {
  const lines = new Map<string, OpeningLine>();
  for (const side of ['assets', 'liabilities'] as const) {
    const defs = new Map(sectionRubrics(side, filed.capital, detail(filed.size)).map((x) => [x.code, x]));
    for (const { def, cents } of details(defs, filed.current[side], side === 'assets' ? '20/58' : '10/49')) {
      const target = DEFAULT_ACCOUNTS[def.code];
      if (!target) throw new FiledAccountsError(`Voor rubriek ${def.code} is er geen rekening. Boek de beginbalans met de hand.`);
      const { note, ...account } = def.code === '10/11' && filed.capital === 'capital' ? DEFAULT_ACCOUNTS['10']! : target;
      const type = side === 'assets' ? 'asset' : /^1[0-59]/.test(account.code) ? 'equity' : 'liability';
      const amountCents = side === 'assets' ? cents : -cents;
      const same = lines.get(account.code);
      if (same) same.amountCents += amountCents;
      else lines.set(account.code, { rubric: def.code, label: def.label, account: { ...account, type }, amountCents, note: note ?? null });
    }
  }
  const out = [...lines.values()].filter((l) => l.amountCents !== 0);
  if (out.reduce((n, l) => n + l.amountCents, 0) !== 0) throw new FiledAccountsError('De beginbalans uit dit bestand is niet in evenwicht.');
  return { date: nextDay(filed.periodEnd), lines: out };
}

export interface RubricDifference {
  code: string;
  label: string;
  filedCents: Cents;
  bookedCents: Cents;
}

/** Where an opening entry, after the user moved amounts, no longer gives the headings of the filing. */
export function openingDifferences(filed: Pick<FiledAccounts, 'capital'> & { size?: FiledSize } & { current: Pick<FiledFigures, 'assets' | 'liabilities'> }, accounts: readonly { code: string; balanceCents: Cents }[]): RubricDifference[] {
  const booked = balanceRubrics(accounts, filed.capital, detail(filed.size));
  return (['assets', 'liabilities'] as const).flatMap((side) =>
    sectionRubrics(side, filed.capital, detail(filed.size)).flatMap((x) => {
      // A micro or abridged filing may leave details out; only what it states is compared.
      const filedCents = filed.current[side][x.code];
      const bookedCents = booked[side][x.code] ?? 0;
      return filedCents === undefined || filedCents === bookedCents ? [] : [{ code: x.code, label: x.label, filedCents, bookedCents }];
    }),
  );
}
