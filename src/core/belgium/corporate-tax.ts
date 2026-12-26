import { type Cents, divRoundHalfAwayFromZero, formatEuro } from '../money';

/**
 * From the accounting result to the corporate tax of a Belgian company, per code of the return (docs/beslissingen-belgie.md
 * BE36). The app submits nothing. What the books cannot tell is asked, and until it is answered the figure is provisional
 * and nothing favourable is claimed.
 */

export const TAX_YEARS = [2025, 2026] as const;

interface Rates {
  standardBps: number;
  reducedBps: number;
  /** The reduced rate applies to the profit up to here. */
  reducedUpToCents: Cents;
  minDirectorPayCents: Cents;
  surchargeBps: number;
  /** What an advance payment in each quarter earns back. */
  creditBps: readonly [number, number, number, number];
  receptionBps: number;
  restaurantBps: number;
  investment: { small: Record<InvestmentCategory, number>; other: Record<InvestmentCategory, number> };
  lossFreeCents: Cents;
  lossAboveBps: number;
  sources: readonly { label: string; url: string }[];
}

export const INVESTMENT_CATEGORIES = ['basic', 'digital', 'thematic', 'none'] as const;
export type InvestmentCategory = (typeof INVESTMENT_CATEGORIES)[number];
export const INVESTMENT_LABELS: Record<InvestmentCategory, string> = { basic: 'Gewone aftrek', digital: 'Digitaal', thematic: 'Thematisch (attest nodig)', none: 'Geen aftrek' };

const BDO = { label: 'BDO, verworpen uitgaven aanslagjaar 2027', url: 'https://www.bdo.be/en-gb/insights/news-alerts/2026/key-figures-corporate-income-tax-disallowed-expenses-assessment-year-2027' };
const PWC = { label: 'PwC, aftrekken en verliezen', url: 'https://taxsummaries.pwc.com/belgium/corporate/deductions' };
const KPMG = { label: 'KPMG, investeringsaftrek', url: 'https://kpmg.com/be/nl/insights/kmo-flash/de-investeringsaftrek-anno-2025.html' };
const ADVANCE = { label: 'Practicali, voorafbetalingen', url: 'https://www.practicali.be/blog/voorafbetalingen-in-2026' };
const PAY = { label: 'Partena, minimumbezoldiging', url: 'https://www.partena-professional.be/nl/node/22729' };

const BASE = {
  standardBps: 2500, reducedBps: 2000, reducedUpToCents: 100_000_00, surchargeBps: 675, creditBps: [900, 750, 600, 450], receptionBps: 5000, restaurantBps: 3100, lossFreeCents: 1_000_000_00, lossAboveBps: 7000, sources: [BDO, PWC, KPMG, ADVANCE, PAY],
} as const;
const SMALL = { basic: 1000, digital: 2000, thematic: 4000, none: 0 };
/** Per financial year; the assessment year is one later. A year that is not here is refused instead of guessed. */
export const TAX_RATES: Record<number, Rates> = {
  2025: { ...BASE, minDirectorPayCents: 45_000_00, investment: { small: SMALL, other: { basic: 0, digital: 0, thematic: 3000, none: 0 } } },
  2026: { ...BASE, minDirectorPayCents: 51_000_00, investment: { small: SMALL, other: { basic: 0, digital: 0, thematic: 4000, none: 0 } } },
};

/** What the user can add by hand, with a reason. 1432 lowers the base; the rest raises it. */
export const ADJUSTMENT_CODES = {
  '1201': 'Niet-aftrekbare belastingen (andere dan rekening 67)',
  '1203': 'Boetes en straffen',
  '1209': 'Kledij',
  '1215': 'Sociale voordelen, zoals ecocheques',
  '1216': 'Giften',
  '1217': 'Waardeverminderingen en minderwaarden op aandelen',
  '1239': 'Andere verworpen uitgaven',
  '1432': 'Vrijgestelde giften',
} as const;
export type AdjustmentCode = keyof typeof ADJUSTMENT_CODES;
export const ADJUSTMENT_CODE_LIST = Object.keys(ADJUSTMENT_CODES) as AdjustmentCode[];

export const RESERVE_CODES = ['1005', '1006', '1007', '1008'] as const;
export type Reserves = Record<(typeof RESERVE_CODES)[number], Cents>;

/** The code of the return for an equity account; null for what is no taxable reserve (such as 132, the untaxed reserves). */
export function reserveCode(account: string): keyof Reserves | null {
  if (account.startsWith('14')) return '1008';
  if (account.startsWith('130')) return '1005';
  if (account.startsWith('131')) return '1006';
  if (account.startsWith('13') && !account.startsWith('132')) return '1007';
  return null;
}

export interface TaxInput {
  smallCompany: boolean | null;
  smallReason: string;
  reducedRate: boolean | null;
  reducedReason: string;
  /** One of the first three financial years of a small company. */
  surchargeExempt: boolean | null;
  /** One of the first four taxable periods of a small company: no limit on old losses. */
  lossLimitExempt: boolean;
  advanceCents: readonly [Cents, Cents, Cents, Cents] | null;
  withholdingCents: Cents;
  /** Restaurant bills within the account for restaurants and receptions. */
  restaurantCents: Cents | null;
  /** Null takes over what the year before left. */
  openingLossCents: Cents | null;
  openingInvestmentCents: Cents | null;
  /** The part of it that can be used this year for the last time (investments from before 2025). */
  openingInvestmentLapsingCents: Cents;
  investments: Record<string, { category: InvestmentCategory; reason: string }>;
  adjustments: readonly { code: AdjustmentCode; cents: Cents; reason: string }[];
}

export const DEFAULT_TAX_INPUT: TaxInput = {
  smallCompany: null, smallReason: '', reducedRate: null, reducedReason: '', surchargeExempt: null, lossLimitExempt: false, advanceCents: null, withholdingCents: 0, restaurantCents: null, openingLossCents: null, openingInvestmentCents: null, openingInvestmentLapsingCents: 0, investments: {}, adjustments: [],
};

export interface TaxFacts {
  year: number;
  /** Balances of the taxable reserves, a credit is positive. A result that is not divided yet counts in 1008. */
  reservesStart: Reserves;
  reservesEnd: Reserves;
  /** The result after tax, before it is divided; a profit is positive. */
  resultCents: Cents;
  /** What went to shareholders, directors or staff out of the result. */
  distributedCents: Cents;
  /** Balance of 67 and 77, a cost is positive. */
  bookedTaxCents: Cents;
  giftCostCents: Cents;
  /** Restaurants and receptions together. */
  receptionCents: Cents;
  carRejectedCents: Cents;
  benefitRejectedCents: Cents;
  investments: readonly { id: string; name: string; costCents: Cents }[];
  /** From the calculation of the year before; null when there is none. */
  openingLossCents: Cents | null;
  openingInvestmentCents: Cents | null;
}

export const TAX_SECTIONS = ['reserves', 'disallowed', 'dividends', 'result', 'investment', 'losses'] as const;
export type TaxSection = (typeof TAX_SECTIONS)[number];
export const TAX_SECTION_LABELS: Record<TaxSection, string> = { reserves: 'Reserves', disallowed: 'Verworpen uitgaven', dividends: 'Uitgekeerde winst', result: 'Uiteenzetting van de winst', investment: 'Investeringsaftrek (275U)', losses: 'Verliezen' };

export interface TaxLine {
  section: TaxSection;
  code: string;
  label: string;
  cents: Cents;
  /** Only for the reserves: the amount at the start of the year. */
  startCents?: Cents;
}

export interface CorporateTax {
  year: number;
  assessmentYear: number;
  lines: TaxLine[];
  answers: { code: string; label: string; yes: boolean | null }[];
  taxableCents: Cents;
  taxCents: Cents;
  surchargeCents: Cents;
  advanceCents: Cents;
  withholdingCents: Cents;
  /** Negative when the company gets money back. */
  dueCents: Cents;
  closing: { lossCents: Cents; investmentCents: Cents };
  /** Why figures can still change. */
  provisional: string[];
  warnings: string[];
}

const share = (cents: Cents, bps: number): Cents => Number(divRoundHalfAwayFromZero(BigInt(cents) * BigInt(bps), 10_000n));
const RESERVE_LABELS: Record<keyof Reserves, string> = { '1005': 'Wettelijke reserve', '1006': 'Onbeschikbare reserves', '1007': 'Beschikbare reserves', '1008': 'Overgedragen winst (verlies)' };
const sumReserves = (r: Reserves) => RESERVE_CODES.reduce((n, c) => n + r[c], 0);

export function corporateTax(f: TaxFacts, i: TaxInput): CorporateTax {
  const rates = TAX_RATES[f.year];
  if (!rates) throw new Error(`De tarieven van de vennootschapsbelasting zijn alleen bekend voor de boekjaren ${TAX_YEARS.join(' en ')}.`);
  const lines: TaxLine[] = [];
  const line = (section: TaxSection, code: string, label: string, cents: Cents, startCents?: Cents) => lines.push({ section, code, label, cents, ...(startCents === undefined ? {} : { startCents }) });
  const provisional: string[] = [];
  const warnings: string[] = [];
  const byHand = (code: AdjustmentCode) => i.adjustments.filter((a) => a.code === code).reduce((n, a) => n + a.cents, 0);

  // Reserves. A tax that was repaid was taxed when it was paid, so it raises the starting point.
  const repaid = Math.max(0, -f.bookedTaxCents);
  for (const c of RESERVE_CODES) if (f.reservesStart[c] !== 0 || f.reservesEnd[c] !== 0) line('reserves', c, RESERVE_LABELS[c], f.reservesEnd[c], f.reservesStart[c]);
  const [start, end] = [sumReserves(f.reservesStart), sumReserves(f.reservesEnd)];
  line('reserves', '1040', 'Belastbare reserves', end, start);
  line('reserves', '1070', 'Belastbare reserves bij het begin, na aanpassing', start + repaid);
  const reserved = end - start - repaid;
  line('reserves', '1080', 'Belastbare gereserveerde winst', reserved);
  const loose = f.resultCents - f.distributedCents - (end - start);
  if (loose !== 0) warnings.push(`De reserves zijn ${formatEuro(Math.abs(loose))} ${loose > 0 ? 'minder' : 'meer'} veranderd dan het resultaat min de uitkering. Er is dus rechtstreeks op 13 of 14 geboekt, bijvoorbeeld een kapitaalverhoging uit reserves. De app weet niet of dat belastbaar is; vraag het je boekhouder.`);

  // Disallowed expenses
  const restaurant = Math.min(i.restaurantCents ?? 0, Math.max(0, f.receptionCents));
  if (f.receptionCents !== 0 && i.restaurantCents === null) provisional.push(`Van de kosten voor restaurant en onthaal (${formatEuro(f.receptionCents)}) is niet gezegd welk deel restaurant is. Alles telt nu als onthaal: 50% verworpen in plaats van 31%.`);
  const disallowed: [string, string, Cents][] = [
    ['1201', 'Niet-aftrekbare belastingen', Math.max(0, f.bookedTaxCents) + byHand('1201')],
    ['1203', ADJUSTMENT_CODES['1203'], byHand('1203')],
    ['1205', 'Niet-aftrekbare autokosten', f.carRejectedCents],
    ['1206', 'Autokosten: deel van het voordeel van alle aard', f.benefitRejectedCents],
    ['1207', 'Onthaal en relatiegeschenken (50%)', share(f.giftCostCents + f.receptionCents - restaurant, rates.receptionBps)],
    ['1208', 'Restaurant (31%)', share(restaurant, rates.restaurantBps)],
    ...(['1209', '1215', '1216', '1217', '1239'] as const).map((c): [string, string, Cents] => [c, ADJUSTMENT_CODES[c], byHand(c)]),
  ];
  for (const [code, label, cents] of disallowed) if (cents !== 0 || code === '1201') line('disallowed', code, label, cents);
  const rejected = disallowed.reduce((n, [, , c]) => n + c, 0);
  line('disallowed', '1240', 'Totaal verworpen uitgaven', rejected);
  line('dividends', '1301', 'Uitgekeerde winst', f.distributedCents);
  if (f.distributedCents !== 0) warnings.push('De uitgekeerde winst staat in één bedrag bij gewone dividenden. Tantièmes en een liquidatiereserve hebben eigen regels; verdeel ze zelf.');

  // The result and the deductions
  const result = reserved + rejected + f.distributedCents;
  line('result', '1410', 'Resultaat van het belastbare tijdperk', result);
  const limited = f.benefitRejectedCents;
  if (limited !== 0) line('result', '1420', 'Deel waarop geen aftrek mag', limited);
  const left = result - limited;
  line('result', '1427', 'Resultaat na het aftrekverbod', left);
  let base = Math.max(0, left);
  const take = (wanted: Cents, limit = base) => {
    const used = Math.min(wanted, limit);
    base -= used;
    return used;
  };
  const gifts = byHand('1432');
  if (gifts !== 0) line('result', '1432', ADJUSTMENT_CODES['1432'], take(gifts));
  if (gifts > byHand('1216')) warnings.push('Er zijn meer vrijgestelde giften (1432) dan giften bij de verworpen uitgaven (1216). Een gift staat in beide.');

  const openingInvestment = i.openingInvestmentCents ?? f.openingInvestmentCents ?? 0;
  if (i.openingInvestmentCents === null && f.openingInvestmentCents === null) provisional.push('De investeringsaftrek die van vorig jaar overblijft is niet ingevuld en telt als nul.');
  const table = i.smallCompany === false ? rates.investment.other : rates.investment.small;
  const perCategory = new Map<InvestmentCategory, Cents>();
  for (const a of f.investments) {
    const decision = i.investments[a.id];
    if (!decision) provisional.push(`Voor ${a.name} (${formatEuro(a.costCents)}) is de investeringsaftrek nog niet gekozen. Er is niets voor afgetrokken.`);
    else perCategory.set(decision.category, (perCategory.get(decision.category) ?? 0) + a.costCents);
  }
  // The form rounds each column once, not each investment.
  const earned = [...perCategory].reduce((n, [category, cents]) => n + share(cents, table[category]), 0);
  if (i.smallCompany === null) provisional.push('Er is niet gezegd of dit een kleine vennootschap is. Dat beslist over de investeringsaftrek.');
  const lapsing = Math.min(i.openingInvestmentLapsingCents, openingInvestment);
  const investmentUsed = take(openingInvestment + earned);
  const investmentLeft = openingInvestment + earned - Math.max(investmentUsed, lapsing);
  line('result', '1437', 'Investeringsaftrek', investmentUsed);

  const openingLoss = i.openingLossCents ?? f.openingLossCents ?? 0;
  if (i.openingLossCents === null && f.openingLossCents === null) provisional.push('De fiscale verliezen van vorige jaren zijn niet ingevuld en tellen als nul. Neem ze over van de laatste aangifte (code 1730).');
  const limit = i.lossLimitExempt || base <= rates.lossFreeCents ? base : rates.lossFreeCents + share(base - rates.lossFreeCents, rates.lossAboveBps);
  const lossUsed = take(openingLoss, limit);
  line('result', '1436', 'Vorige verliezen', lossUsed);
  line('result', '1450', 'Resterende winst', base);
  const taxable = base + limited;
  line('result', '1460', 'Belastbaar tegen het gewone tarief', taxable);

  line('investment', '8315', 'Aftrek van dit jaar', earned);
  if (openingInvestment !== 0) line('investment', '8330', 'Overgedragen aftrek van vorige jaren', openingInvestment);
  line('investment', '8340', 'Aftrek die mogelijk is', openingInvestment + earned);
  line('investment', '1437', 'Aftrek die gebruikt is', investmentUsed);
  line('investment', '8382', 'Over te dragen aftrek', investmentLeft);
  if (openingInvestment !== 0) warnings.push('Het formulier 275U splitst de overgedragen aftrek (8330 of 8350) volgens soort en volgens investeringen voor en vanaf 1 januari 2025. De app geeft maar één bedrag. Boven ongeveer 1,2 miljoen euro geldt ook een grens per jaar.');

  const loss = Math.max(0, -left);
  const lossLeft = openingLoss - lossUsed + loss;
  line('losses', '1721', 'Verliezen bij het begin', 0 - openingLoss);
  line('losses', '1723', 'Gebruikte verliezen', lossUsed);
  line('losses', '1722', 'Verlies van dit jaar', 0 - loss);
  line('losses', '1730', 'Over te dragen verlies', 0 - lossLeft);

  // The tax
  const reduced = i.reducedRate === true;
  if (i.reducedRate === null) provisional.push('Er is niet gezegd of het verlaagde tarief geldt. Alles is tegen 25% berekend.');
  const atReduced = reduced ? Math.min(taxable, rates.reducedUpToCents) : 0;
  const tax = share(atReduced, rates.reducedBps) + share(taxable - atReduced, rates.standardBps);
  const advance = i.advanceCents ?? [0, 0, 0, 0];
  if (i.advanceCents === null) provisional.push('De voorafbetalingen zijn niet ingevuld en tellen als nul.');
  if (i.surchargeExempt === null) provisional.push('Er is niet gezegd of dit een van de eerste drie boekjaren van een kleine vennootschap is. De vermeerdering is mee berekend.');
  const credit = advance.reduce((n, cents, q) => n + share(cents, rates.creditBps[q]!), 0);
  const surcharge = i.surchargeExempt ? 0 : Math.max(0, share(Math.max(0, tax - i.withholdingCents), rates.surchargeBps) - credit);
  const paid = advance.reduce((n, c) => n + c, 0);

  return {
    year: f.year,
    assessmentYear: f.year + 1,
    lines,
    answers: [
      { code: '1496', label: 'Een van de eerste vier belastbare tijdperken van een kleine vennootschap', yes: i.lossLimitExempt },
      { code: '1754', label: 'Recht op het verlaagde tarief', yes: i.reducedRate },
      { code: '1801', label: 'Een van de eerste drie boekjaren van een kleine vennootschap', yes: i.surchargeExempt },
    ],
    taxableCents: taxable,
    taxCents: tax,
    surchargeCents: surcharge,
    advanceCents: paid,
    withholdingCents: i.withholdingCents,
    dueCents: tax + surcharge - paid - i.withholdingCents,
    closing: { lossCents: lossLeft, investmentCents: investmentLeft },
    provisional,
    warnings,
  };
}
