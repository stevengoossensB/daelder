import { type Cents } from '../money';
import { FULL_APPROPRIATION_RUBRICS, FULL_ASSET_RUBRICS, FULL_INCOME_RUBRICS, FULL_LIABILITY_RUBRICS } from './nbb-full';

/**
 * The headings of the micro and abridged annual accounts of the National Bank (docs/beslissingen-belgie.md BE33): their
 * label, what they add up from, the accounts of the minimum chart (MAR) in them and their place in the XBRL taxonomy of
 * the Central Balance Sheet Office (CBSO). In that taxonomy a heading has no name of its own: it is the combination of
 * dimension members in `dims`, which is the same in versions 23.0, 25.0 and 26.0. The dimensions and the default accounts
 * follow Komptine (AGPL-3.0-or-later, https://github.com/Komptine/komptine).
 */

/** With capital (nv) or without it (bv, cv): the equity differs, the rest is the same. */
export type CapitalModel = 'capital' | 'no_capital';
/** The micro and abridged models share one form; the full model goes further into detail (BE111). */
export type Detail = 'small' | 'full';
export type Section = 'assets' | 'liabilities' | 'income' | 'appropriation';
export type Rubrics = Record<string, Cents>;

export interface RubricDef {
  code: string;
  label: string;
  dims: string;
  /** The direct parts; a part with `-` in front is subtracted. */
  parts?: readonly string[];
  /** Prefixes of the accounts that belong here directly. */
  accounts?: readonly string[];
  /** Only in one of the two models. */
  only?: CapitalModel;
  /** The heading can be negative (met:am2); the others cannot (met:am1). */
  signed?: boolean;
  /** The heading is never above zero (met:am3): costs that were moved to the balance sheet. */
  negative?: boolean;
}

const r = (code: string, label: string, dims: string, rest: Omit<RubricDef, 'code' | 'label' | 'dims'> = {}): RubricDef => ({ code, label, dims, ...rest });

export const ASSET_RUBRICS: readonly RubricDef[] = [
  r('20', 'Oprichtingskosten', 'bas:m1 spu:m1', { accounts: ['20'] }),
  r('21/28', 'Vaste activa', 'bas:m2', { parts: ['21', '22/27', '28'] }),
  r('21', 'Immateriële vaste activa', 'bas:m2 ntr:m1', { accounts: ['21'] }),
  r('22/27', 'Materiële vaste activa', 'bas:m2 ntr:m2', { parts: ['22', '23', '24', '25', '26', '27'] }),
  r('22', 'Terreinen en gebouwen', 'bas:m3 ntr:m2', { accounts: ['22'] }),
  r('23', 'Installaties, machines en uitrusting', 'bas:m4 ntr:m2', { accounts: ['23'] }),
  r('24', 'Meubilair en rollend materieel', 'bas:m5 ntr:m2', { accounts: ['24'] }),
  r('25', 'Leasing en soortgelijke rechten', 'bas:m6 ntr:m2', { accounts: ['25'] }),
  r('26', 'Overige materiële vaste activa', 'bas:m2 ntr:m2 typ:m1', { accounts: ['26'] }),
  r('27', 'Activa in aanbouw en vooruitbetalingen', 'bas:m7 ntr:m2', { accounts: ['27'] }),
  r('28', 'Financiële vaste activa', 'bas:m2 ntr:m3', { accounts: ['28'] }),
  r('29/58', 'Vlottende activa', 'bas:m12', { parts: ['29', '3', '40/41', '50/53', '54/58', '490/1'] }),
  r('29', 'Vorderingen op meer dan één jaar', 'bas:m9 rst:m1', { parts: ['290', '291'] }),
  r('290', 'Handelsvorderingen op meer dan één jaar', 'bas:m9 rst:m1 typ:m3', { accounts: ['290', '292', '296'] }),
  r('291', 'Overige vorderingen op meer dan één jaar', 'bas:m9 rst:m1 typ:m1', { accounts: ['291', '293', '294', '295', '297', '298', '299'] }),
  r('3', 'Voorraden en bestellingen in uitvoering', 'bas:m13 sts:m2', { parts: ['30/36', '37'] }),
  r('30/36', 'Voorraden', 'bas:m14 sts:m2', { accounts: ['30', '31', '32', '33', '34', '35', '36'] }),
  r('37', 'Bestellingen in uitvoering', 'bas:m21 sts:m2', { accounts: ['37'] }),
  r('40/41', 'Vorderingen op ten hoogste één jaar', 'bas:m9 rst:m2', { parts: ['40', '41'] }),
  r('40', 'Handelsvorderingen', 'bas:m9 rst:m2 typ:m3', { accounts: ['40'] }),
  r('41', 'Overige vorderingen', 'bas:m9 rst:m2 typ:m1', { accounts: ['41'] }),
  r('50/53', 'Geldbeleggingen', 'bas:m22', { accounts: ['50', '51', '52', '53'] }),
  r('54/58', 'Liquide middelen', 'bas:m23', { accounts: ['54', '55', '56', '57', '58'] }),
  r('490/1', 'Overlopende rekeningen', 'bas:m24', { accounts: ['490', '491'] }),
  r('20/58', 'Totaal der activa', 'bas:m25', { parts: ['20', '21/28', '29/58'] }),
];

export const LIABILITY_RUBRICS: readonly RubricDef[] = [
  r('10/15', 'Eigen vermogen', 'bas:m37 ntr:m4', { parts: ['10/11', '12', '13', '14', '15', '-19'], signed: true }),
  r('10/11', 'Inbreng', 'bas:m38 ntr:m4', { parts: ['10', '11'], only: 'capital' }),
  r('10/11', 'Inbreng', 'bas:m38 ntr:m4', { parts: ['110', '111'], only: 'no_capital' }),
  r('110', 'Beschikbare inbreng', 'bas:m38 ntr:m4 sts:m7', { accounts: ['110'], only: 'no_capital' }),
  r('111', 'Onbeschikbare inbreng', 'bas:m38 ntr:m4 sts:m5', { accounts: ['111'], only: 'no_capital' }),
  r('10', 'Kapitaal', 'bas:m39 ntr:m4', { parts: ['100', '-101'], only: 'capital' }),
  r('100', 'Geplaatst kapitaal', 'bas:m39 ntr:m4 sts:m3', { accounts: ['100'], only: 'capital' }),
  r('101', 'Niet-opgevraagd kapitaal', 'bas:m39 ntr:m4 sts:m4', { accounts: ['101'], only: 'capital' }),
  r('11', 'Inbreng buiten kapitaal', 'bas:m40 ntr:m4', { parts: ['1100/10', '1109/19'], only: 'capital' }),
  r('1100/10', 'Uitgiftepremies', 'bas:m41 ntr:m4', { accounts: ['1100', '1110'], only: 'capital' }),
  r('1109/19', 'Andere inbreng buiten kapitaal', 'bas:m40 ntr:m4 typ:m2', { accounts: ['1109', '1119'], only: 'capital' }),
  r('12', 'Herwaarderingsmeerwaarden', 'bas:m42 ntr:m4', { accounts: ['12'] }),
  r('13', 'Reserves', 'bas:m43 ntr:m4', { parts: ['130/1', '132', '133'] }),
  r('130/1', 'Onbeschikbare reserves', 'bas:m43 ntr:m4 sts:m5', { parts: ['130', '1311', '1312', '1313', '1319'], only: 'capital' }),
  r('130/1', 'Onbeschikbare reserves', 'bas:m43 ntr:m4 sts:m5', { parts: ['1311', '1312', '1313', '1319'], only: 'no_capital' }),
  r('130', 'Wettelijke reserve', 'bas:m43 ntr:m4 rsn:m1 sts:m5', { accounts: ['130'], only: 'capital' }),
  r('1311', 'Statutair onbeschikbare reserves', 'bas:m43 ntr:m4 rsn:m2 sts:m5', { accounts: ['1311'], only: 'capital' }),
  // Without capital there is no legal reserve any more: what was one became unavailable by the articles (BE112).
  r('1311', 'Statutair onbeschikbare reserves', 'bas:m43 ntr:m4 rsn:m2 sts:m5', { accounts: ['1311', '130'], only: 'no_capital' }),
  r('1312', 'Reserve voor de inkoop van eigen aandelen', 'bas:m43 ntr:m4 rsn:m3 sts:m5', { accounts: ['1312'] }),
  r('1313', 'Reserve voor financiële steunverlening', 'bas:m43 ntr:m4 rsn:m4 sts:m5', { accounts: ['1313'] }),
  r('1319', 'Overige onbeschikbare reserves', 'bas:m43 ntr:m4 spec:m1 sts:m5', { accounts: ['1310', '1314', '1315', '1316', '1317', '1318', '1319'] }),
  r('132', 'Belastingvrije reserves', 'bas:m43 ntr:m4 sts:m6', { accounts: ['132'] }),
  r('133', 'Beschikbare reserves', 'bas:m43 ntr:m4 sts:m7', { accounts: ['133'] }),
  r('14', 'Overgedragen winst (verlies)', 'bas:m44 ntr:m4 sts:m8', { accounts: ['14'], signed: true }),
  r('15', 'Kapitaalsubsidies', 'bas:m45 ntr:m4', { accounts: ['15'] }),
  r('19', 'Voorschot aan de vennoten op de verdeling van het netto-actief', 'bas:m46 ntr:m4', { accounts: ['19'] }),
  r('16', 'Voorzieningen en uitgestelde belastingen', 'bas:m47', { parts: ['160/5', '168'] }),
  r('160/5', 'Voorzieningen voor risico’s en kosten', 'bas:m48 typ:m4', { parts: ['160', '161', '162', '163', '164/5'] }),
  r('160', 'Pensioenen en soortgelijke verplichtingen', 'bas:m48 spu:m3 typ:m4', { accounts: ['160'] }),
  r('161', 'Belastingen', 'bas:m48 spu:m4 typ:m4', { accounts: ['161'] }),
  r('162', 'Grote herstellings- en onderhoudswerken', 'bas:m48 spu:m5 typ:m4', { accounts: ['162'] }),
  r('163', 'Milieuverplichtingen', 'bas:m48 spu:m6 typ:m4', { accounts: ['163'] }),
  r('164/5', 'Overige risico’s en kosten', 'bas:m48 spu:m7 typ:m4', { accounts: ['164', '165'] }),
  r('168', 'Uitgestelde belastingen', 'bas:m49 sts:m9', { accounts: ['168'] }),
  r('17/49', 'Schulden', 'bas:m50', { parts: ['17', '42/48', '492/3'] }),
  r('17', 'Schulden op meer dan één jaar', 'bas:m50 rst:m1', { parts: ['170/4', '175', '176', '178/9'] }),
  r('170/4', 'Financiële schulden', 'bas:m50 ntr:m3 rst:m1', { parts: ['172/3', '174/0'] }),
  r('172/3', 'Kredietinstellingen, leasingschulden en soortgelijke schulden', 'bas:m50 ntr:m3 rst:m1 spec:m94', { accounts: ['172', '173'] }),
  r('174/0', 'Overige leningen', 'bas:m51 ntr:m3 rst:m1 typ:m1', { accounts: ['170', '171', '174'] }),
  r('175', 'Handelsschulden', 'bas:m50 rst:m1 typ:m3', { accounts: ['175'] }),
  r('176', 'Vooruitbetalingen op bestellingen', 'bas:m20 rst:m1 spec:m5', { accounts: ['176'] }),
  r('178/9', 'Overige schulden', 'bas:m50 rst:m1 typ:m1', { accounts: ['178', '179'] }),
  r('42/48', 'Schulden op ten hoogste één jaar', 'bas:m50 rst:m2', { parts: ['42', '43', '44', '46', '45', '47/48'] }),
  r('42', 'Schulden op meer dan één jaar die binnen het jaar vervallen', 'bas:m50 rst:m3', { accounts: ['42'] }),
  r('43', 'Financiële schulden', 'bas:m50 ntr:m3 rst:m2', { parts: ['430/8', '439'] }),
  r('430/8', 'Kredietinstellingen', 'bas:m50 ntr:m3 rst:m2 spec:m2', { accounts: ['430', '431', '432', '433', '434', '435', '436', '437', '438'] }),
  r('439', 'Overige leningen', 'bas:m51 ntr:m3 rst:m2 typ:m1', { accounts: ['439'] }),
  r('44', 'Handelsschulden', 'bas:m50 rst:m2 typ:m3', { parts: ['440/4', '441'] }),
  r('440/4', 'Leveranciers', 'bas:m50 rst:m2 spec:m3 typ:m3', { accounts: ['440', '442', '443', '444'] }),
  r('441', 'Te betalen wissels', 'bas:m50 rst:m2 spec:m4 typ:m3', { accounts: ['441'] }),
  r('46', 'Vooruitbetalingen op bestellingen', 'bas:m20 rst:m2 spec:m5', { accounts: ['46'] }),
  r('45', 'Schulden met betrekking tot belastingen, bezoldigingen en sociale lasten', 'bas:m50 rst:m2 spec:m6', { parts: ['450/3', '454/9'] }),
  r('450/3', 'Belastingen', 'bas:m50 rst:m2 spec:m7', { accounts: ['450', '451', '452', '453'] }),
  r('454/9', 'Bezoldigingen en sociale lasten', 'bas:m50 rst:m2 spec:m8', { accounts: ['454', '455', '456', '457', '458', '459'] }),
  r('47/48', 'Overige schulden', 'bas:m50 rst:m2 typ:m1', { accounts: ['47', '48'] }),
  r('492/3', 'Overlopende rekeningen', 'bas:m24', { accounts: ['492', '493'] }),
  r('10/49', 'Totaal van de passiva', 'bas:m25', { parts: ['10/15', '16', '17/49'] }),
];

export const INCOME_RUBRICS: readonly RubricDef[] = [
  r('9900', 'Brutomarge', 'bas:m118 ntr:m17', { signed: true }),
  r('76A', 'Waarvan: niet-recurrente bedrijfsopbrengsten', 'bas:m52 ntr:m6 typ:m7'),
  r('70', 'Omzet', 'bas:m53 ntr:m17'),
  r('60/61', 'Handelsgoederen, grond- en hulpstoffen, diensten en diverse goederen', 'bas:m119 ntr:m17'),
  r('62', 'Bezoldigingen, sociale lasten en pensioenen', 'bas:m1 ntr:m7', { signed: true }),
  r('630', 'Afschrijvingen en waardeverminderingen op oprichtingskosten, op immateriële en materiële vaste activa', 'bas:m1 bkd:m1 ntr:m6 spec:m9'),
  r('631/4', 'Waardeverminderingen op voorraden, bestellingen in uitvoering en handelsvorderingen: toevoegingen (terugnemingen)', 'bas:m1 bkd:m2 mdp:m2 ntr:m6 spec:m10', { signed: true }),
  r('635/8', 'Voorzieningen voor risico’s en kosten: toevoegingen (bestedingen en terugnemingen)', 'bas:m48 typ:m4', { signed: true }),
  r('640/8', 'Andere bedrijfskosten', 'bas:m1 ntr:m6 typ:m2'),
  r('649', 'Als herstructureringskosten geactiveerde bedrijfskosten', 'bas:m1 mdp:m3 ntr:m6 spec:m11', { negative: true }),
  r('66A', 'Niet-recurrente bedrijfskosten', 'bas:m1 ntr:m6 typ:m7', { signed: true }),
  r('9901', 'Bedrijfswinst (bedrijfsverlies)', 'bas:m44 ntr:m6', { signed: true }),
  r('75/76B', 'Financiële opbrengsten', 'bas:m52 ntr:m3'),
  r('75', 'Recurrente financiële opbrengsten', 'bas:m52 ntr:m3 typ:m8'),
  r('753', 'Waarvan: kapitaal- en interestsubsidies', 'bas:m120 ntr:m3 typ:m8'),
  r('76B', 'Niet-recurrente financiële opbrengsten', 'bas:m52 ntr:m3 typ:m7'),
  r('65/66B', 'Financiële kosten', 'bas:m1 ntr:m3', { signed: true }),
  r('65', 'Recurrente financiële kosten', 'bas:m1 ntr:m3 typ:m8', { signed: true }),
  r('66B', 'Niet-recurrente financiële kosten', 'bas:m1 ntr:m3 typ:m7', { signed: true }),
  r('9903', 'Winst (verlies) van het boekjaar vóór belasting', 'bas:m59 spec:m16', { signed: true }),
  r('780', 'Onttrekking aan de uitgestelde belastingen', 'bas:m49 mdp:m4 sts:m9'),
  r('680', 'Overboeking naar de uitgestelde belastingen', 'bas:m49 mdp:m5 sts:m9'),
  r('67/77', 'Belastingen op het resultaat', 'bas:m49 spec:m17', { signed: true }),
  r('9904', 'Winst (verlies) van het boekjaar', 'bas:m59', { signed: true }),
  r('789', 'Onttrekking aan de belastingvrije reserves', 'bas:m43 mdp:m4 sts:m6'),
  r('689', 'Overboeking naar de belastingvrije reserves', 'bas:m43 mdp:m5 sts:m6'),
  r('9905', 'Te bestemmen winst (verlies) van het boekjaar', 'bas:m59 sts:m11', { signed: true }),
];

export const APPROPRIATION_RUBRICS: readonly RubricDef[] = [
  r('9906', 'Te bestemmen winst (verlies)', 'bas:m44 sts:m11', { signed: true }),
  r('14P', 'Overgedragen winst (verlies) van het vorige boekjaar', 'bas:m61 sts:m8', { signed: true }),
  r('791/2', 'Onttrekking aan het eigen vermogen', 'bas:m37 mdp:m4 ntr:m4'),
  r('691/2', 'Toevoeging aan het eigen vermogen', 'bas:m37 mdp:m5 ntr:m4'),
  r('691', 'aan de inbreng', 'bas:m38 mdp:m5 ntr:m4'),
  r('6920', 'aan de wettelijke reserve', 'bas:m43 mdp:m5 ntr:m4 rsn:m1'),
  r('6921', 'aan de overige reserves', 'bas:m43 mdp:m5 ntr:m4 typ:m1'),
  r('794', 'Tussenkomst van de vennoten in het verlies', 'bas:m62'),
  r('694/7', 'Uit te keren winst', 'bas:m63 sts:m12'),
  r('694', 'Vergoeding van de inbreng', 'bas:m63 bnf:m1 sts:m12'),
  r('695', 'Bestuurders of zaakvoerders', 'bas:m63 bnf:m2 sts:m12'),
  r('696', 'Werknemers', 'bas:m63 bnf:m3 sts:m12'),
  r('697', 'Andere rechthebbenden', 'bas:m63 bnf:m4 sts:m12'),
];

const SECTIONS: Record<Section, Record<Detail, readonly RubricDef[]> & { part: string }> = {
  assets: { small: ASSET_RUBRICS, full: FULL_ASSET_RUBRICS, part: 'm1' },
  liabilities: { small: LIABILITY_RUBRICS, full: FULL_LIABILITY_RUBRICS, part: 'm3' },
  income: { small: INCOME_RUBRICS, full: FULL_INCOME_RUBRICS, part: 'm4' },
  appropriation: { small: APPROPRIATION_RUBRICS, full: FULL_APPROPRIATION_RUBRICS, part: 'm5' },
};
export const SECTION_NAMES = Object.keys(SECTIONS) as Section[];

/** The headings of one section of a model, in the order of the form. */
export const sectionRubrics = (section: Section, model: CapitalModel, detail: Detail = 'small'): RubricDef[] => SECTIONS[section][detail].filter((x) => !x.only || x.only === model);

/** Dimension members in one fixed order, so two spellings of the same combination compare equal. */
export const dimsKey = (members: readonly string[]): string => [...members].sort().join(' ');

/** The full coordinates of a heading for the year itself (`m1`) or the year before it (`m2`). */
export const rubricDims = (section: Section, rubric: RubricDef, column: 'current' | 'prior'): string[] => [...rubric.dims.split(' '), `part:${SECTIONS[section].part}`, `prd:${column === 'current' ? 'm1' : 'm2'}`];


export interface AccountBalance {
  code: string;
  /** Debit is positive. */
  balanceCents: Cents;
}

export interface BalanceRubrics {
  assets: Rubrics;
  liabilities: Rubrics;
  /** Accounts with a balance that belong to no heading, such as a suspense account. */
  unmapped: AccountBalance[];
}

/** A tax or social debt with a debit balance, such as VAT to get back, is a receivable. */
const asReceivable = (a: AccountBalance) => a.code.startsWith('45') && a.balanceCents > 0;

/** The heading an account belongs to; of two prefixes the longest wins. */
export function rubricOf(defs: readonly RubricDef[], code: string): RubricDef | undefined {
  let best: { def: RubricDef; length: number } | undefined;
  for (const def of defs) for (const p of def.accounts ?? []) if (code.startsWith(p) && p.length > (best?.length ?? 0)) best = { def, length: p.length };
  return best?.def;
}

/** Fills in every heading that adds up from others; what has accounts of its own must be there already. */
export function addParts(defs: readonly RubricDef[], values: Rubrics): Rubrics {
  const map = new Map(defs.map((x) => [x.code, x]));
  const total = (code: string): Cents => {
    const parts = map.get(code)?.parts;
    if (!parts) return values[code] ?? 0;
    return (values[code] = parts.reduce((n, p) => (p.startsWith('-') ? n - total(p.slice(1)) : n + total(p)), 0));
  };
  for (const def of defs) if (def.parts) total(def.code);
  return values;
}

/** Adds balance sheet accounts up to the headings. Amounts are positive on their own side of the balance sheet. */
export function balanceRubrics(accounts: readonly AccountBalance[], model: CapitalModel, detail: Detail = 'small'): BalanceRubrics {
  const out: BalanceRubrics = { assets: {}, liabilities: {}, unmapped: [] };
  const defs = { assets: sectionRubrics('assets', model, detail), liabilities: sectionRubrics('liabilities', model, detail) };
  for (const a of accounts) {
    if (a.balanceCents === 0) continue;
    const asset = asReceivable(a) ? defs.assets.find((x) => x.code === '41') : rubricOf(defs.assets, a.code);
    const rubric = asset ?? rubricOf(defs.liabilities, a.code);
    if (!rubric) {
      out.unmapped.push(a);
      continue;
    }
    const side = asset ? 'assets' : 'liabilities';
    // 101 and 19 are in debit and shown as positive amounts that are subtracted.
    const amount = side === 'assets' || rubric.code === '101' || rubric.code === '19' ? a.balanceCents : -a.balanceCents;
    out[side][rubric.code] = (out[side][rubric.code] ?? 0) + amount;
  }
  for (const side of ['assets', 'liabilities'] as const) addParts(defs[side], out[side]);
  return out;
}
