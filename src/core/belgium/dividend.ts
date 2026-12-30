import { type Cents, divRoundHalfAwayFromZero, formatEuro } from '../money';
import type { CompanyForm } from './annual-accounts';
import type { AccountBalance } from './nbb-rubrics';

/**
 * The distribution of a Belgian company (docs/beslissingen-belgie.md BE95). Pure functions: the net assets, the entry
 * that divides the result, the withholding tax per part and the first text of the documents.
 */

export type DividendErrorCode = 'nothing' | 'invalid_amount' | 'not_enough_profit' | 'rate_unknown' | 'reserve_year' | 'parts_total';
export class DividendError extends Error {
  constructor(public readonly code: DividendErrorCode) {
    super(code);
  }
}

const starts = (code: string, prefixes: readonly string[]) => prefixes.some((p) => code.startsWith(p));

/** Which tests the Companies Code asks for: art. 5:142 and 5:143 (bv), 6:115 and 6:116 (cv), 7:212 (nv, se). */
export function dividendTests(form: CompanyForm): { netAssets: boolean; liquidity: boolean } {
  return { netAssets: !['vof', 'commv'].includes(form), liquidity: form === 'bv' || form === 'cv' };
}

/** Equity that may not be paid out by law: capital, unavailable contributions, revaluations, unavailable reserves and subsidies. */
const UNAVAILABLE = ['10', '111', '12', '130', '131', '15'];
const EQUITY = ['10', '11', '12', '13', '14', '15', '19'];

export interface NetAssets {
  equityCents: Cents;
  formationCents: Cents;
  researchCents: Cents;
  netCents: Cents;
  unavailableCents: Cents;
  cashCents: Cents;
  receivablesCents: Cents;
  shortDebtCents: Cents;
}

/**
 * Balances are debit positive, with the result that is not closed yet on 14. Assets less provisions and debts is the
 * equity; formation expenses (20) and research and development (210) that are not written off do not count. `moves` are the
 * reserves of this same distribution.
 */
export function netAssets(balances: readonly AccountBalance[], moves: readonly { code: string; cents: Cents }[] = []): NetAssets {
  const debit = (...prefixes: string[]) => balances.reduce((n, a) => (starts(a.code, prefixes) ? n + a.balanceCents : n), 0);
  const short = (sign: 1 | -1) => balances.reduce((n, a) => (/^4[2-8]/.test(a.code) && a.balanceCents * sign > 0 ? n + a.balanceCents : n), 0);
  const equityCents = 0 - debit(...EQUITY);
  const [formationCents, researchCents] = [debit('20'), debit('210')];
  return {
    equityCents,
    formationCents,
    researchCents,
    netCents: equityCents - formationCents - researchCents,
    unavailableCents: moves.reduce((n, m) => (starts(m.code, UNAVAILABLE) ? n + m.cents : n), 0 - debit(...UNAVAILABLE)),
    cashCents: debit('5'),
    // A debt account with a debit balance, such as a director who owes the company, is a receivable.
    receivablesCents: debit('40', '41') + short(1),
    shortDebtCents: 0 - short(-1),
  };
}

/** The most that can go out by the net asset test. Negative: nothing can. */
export const roomByTest = (netCents: Cents, unavailableCents: Cents): Cents => netCents - Math.max(0, unavailableCents);

/** For an nv: a twentieth of the profit until the legal reserve is a tenth of the capital (art. 7:211). */
export function legalReserveProposal(form: CompanyForm, profitCents: Cents, capitalCents: Cents, legalReserveCents: Cents): Cents {
  if (form !== 'nv' && form !== 'se') return 0;
  const twentieth = Math.ceil(Math.max(0, profitCents) / 20);
  return Math.max(0, Math.min(twentieth, Math.ceil(capitalCents / 10) - legalReserveCents));
}

export interface ReserveMove {
  accountId: string;
  code: string;
  /** Positive: into the reserve. */
  cents: Cents;
}
export interface DividendLine {
  account: { id: string } | { code: string };
  /** Debit is positive. */
  cents: Cents;
}

/** The accounts this page books on; one that is missing is made (minimum chart of accounts, class 47, 69 and 79). */
export const DIVIDEND_ACCOUNTS = {
  '471000': { name: 'Dividenden over het boekjaar', type: 'liability' },
  '453100': { name: 'Ingehouden roerende voorheffing', type: 'liability' },
  '692000': { name: 'Toevoeging aan de wettelijke reserve', type: 'expense' },
  '692100': { name: 'Toevoeging aan de overige reserves', type: 'expense' },
  '694000': { name: 'Vergoeding van de inbreng', type: 'expense' },
  '792000': { name: 'Onttrekking aan de reserves', type: 'revenue' },
} as const satisfies Record<string, { name: string; type: 'liability' | 'expense' | 'revenue' }>;

/** The entry of the decision. What is not named here stays on the result carried forward. */
export function appropriation(a: { availableCents: Cents; dividendCents: Cents; moves: readonly ReserveMove[] }): DividendLine[] {
  const moves = a.moves.filter((m) => m.cents !== 0);
  if (![a.availableCents, a.dividendCents, ...moves.map((m) => m.cents)].every(Number.isSafeInteger) || a.dividendCents < 0) throw new DividendError('invalid_amount');
  if (a.dividendCents === 0 && moves.length === 0) throw new DividendError('nothing');
  const intoReserves = moves.reduce((n, m) => n + m.cents, 0);
  if ((a.dividendCents > 0 || intoReserves > 0) && a.availableCents - intoReserves - a.dividendCents < 0) throw new DividendError('not_enough_profit');
  const lines: DividendLine[] = moves.flatMap((m) =>
    m.cents > 0
      ? [{ account: { code: m.code.startsWith('130') ? '692000' : '692100' }, cents: m.cents }, { account: { id: m.accountId }, cents: 0 - m.cents }]
      : [{ account: { id: m.accountId }, cents: 0 - m.cents }, { account: { code: '792000' }, cents: m.cents }],
  );
  if (a.dividendCents > 0) lines.push({ account: { code: '694000' }, cents: a.dividendCents }, { account: { code: '471000' }, cents: 0 - a.dividendCents });
  return lines;
}

// ===== The withholding tax =====

export const DIVIDEND_KINDS = ['ordinary', 'reduced', 'reduced_second_year', 'liquidation_reserve', 'exempt'] as const;
export type DividendKind = (typeof DIVIDEND_KINDS)[number];
export const DIVIDEND_KIND_LABELS: Record<DividendKind, string> = {
  ordinary: 'Gewoon dividend',
  reduced: 'Verlaagd tarief kleine vennootschap (VVPRbis), vanaf het derde boekjaar na de inbreng',
  reduced_second_year: 'VVPRbis, tweede boekjaar na een inbreng tot en met 2025',
  liquidation_reserve: 'Uit de liquidatiereserve',
  exempt: 'Vrijgesteld, aan een moedervennootschap',
};

/** The first day the rates below are known for, and when they were looked up. */
export const RATES_FROM = '2026-01-01';
export const RATES_CHECKED_ON = '2026-12-30';

const yearsAfter = (y: number, years: number) => `${y + years}-12-31`;

/** In hundredths of a percent, by the day the dividend is granted or made payable. A financial year is a calendar year here. */
export function withholdingRateBps(p: { kind: DividendKind; reserveYear?: number | null }, grantedOn: string): number {
  if (grantedOn < RATES_FROM) throw new DividendError('rate_unknown');
  switch (p.kind) {
    case 'ordinary':
      return 3000;
    case 'reduced':
      return grantedOn < '2026-07-01' ? 1500 : 1800;
    case 'reduced_second_year':
      return 2000;
    case 'exempt':
      return 0;
    case 'liquidation_reserve': {
      if (!p.reserveYear || yearsAfter(p.reserveYear, 0) >= grantedOn) throw new DividendError('reserve_year');
      // The day after the last day of the waiting period, such as 1 January 2026 for five years after 2020.
      const after = (years: number) => grantedOn > yearsAfter(p.reserveYear!, years);
      // The new rates are for a reserve of a year that ends on 31 December 2025 or later.
      if (p.reserveYear >= 2025) return after(3) ? 980 : 3000;
      return after(5) ? 500 : after(3) ? 650 : 2000;
    }
  }
}

export interface DividendPart {
  kind: DividendKind;
  cents: Cents;
  reserveYear?: number | null;
}

export function withholding<P extends DividendPart>(parts: readonly P[], dividendCents: Cents, grantedOn: string): { parts: (P & { rateBps: number; withheldCents: Cents })[]; withheldCents: Cents; netCents: Cents } {
  if (parts.some((p) => !Number.isSafeInteger(p.cents) || p.cents <= 0)) throw new DividendError('invalid_amount');
  if (parts.reduce((n, p) => n + p.cents, 0) !== dividendCents) throw new DividendError('parts_total');
  const out = parts.map((p) => {
    const rateBps = withholdingRateBps(p, grantedOn);
    return { ...p, rateBps, withheldCents: Number(divRoundHalfAwayFromZero(BigInt(p.cents) * BigInt(rateBps), 10_000n)) };
  });
  const withheldCents = out.reduce((n, p) => n + p.withheldCents, 0);
  return { parts: out, withheldCents, netCents: dividendCents - withheldCents };
}

/** Return 273A and its payment: within 15 days after the dividend is granted or made payable. */
export function returnDeadline(grantedOn: string): string {
  const d = new Date(`${grantedOn}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 15);
  return d.toISOString().slice(0, 10);
}

// ===== The documents =====

export interface DocumentFacts {
  name: string;
  form: CompanyForm;
  formLabel: string;
  enterpriseNumber: string;
  seat: string;
  /** The day of the figures: 31 December for the result of a year. */
  date: string;
  dividendCents: Cents;
  moves: { label: string; cents: Cents }[];
  carriedCents: Cents;
  netCents: Cents;
  unavailableCents: Cents;
  cashCents: Cents;
  receivablesCents: Cents;
  shortDebtCents: Cents;
}

const NOTICE = 'ONTWERP, gemaakt met Daelder. Vul aan wat tussen vierkante haken staat en laat de tekst nakijken door je accountant of advocaat voor je hem gebruikt.';
const day = (iso: string) => iso.split('-').reverse().join('-');
const ARTICLES: Partial<Record<CompanyForm, { netAssets: string; liquidity?: string }>> = { bv: { netAssets: '5:142', liquidity: '5:143' }, cv: { netAssets: '6:115', liquidity: '6:116' }, nv: { netAssets: '7:212' }, se: { netAssets: '7:212' } };

/** A first text for the user to change. The report is only for a company that has the liquidity test. */
export function dividendDocuments(f: DocumentFacts): { report: string | null; minutes: string } {
  const year = f.date.slice(0, 4);
  const ofYear = f.date.endsWith('-12-31');
  const head = [f.name, f.formLabel, f.seat || '[adres van de zetel]', `Ondernemingsnummer ${f.enterpriseNumber || '[nummer]'}`];
  const articles = ARTICLES[f.form];
  const what = ofYear ? `een dividend over boekjaar ${year}` : 'een tussentijdse uitkering uit de overgedragen winst en de reserves';
  const netAssetsText = [
    `Volgens de staat van activa en passiva op ${day(f.date)} bedraagt het nettoactief ${formatEuro(f.netCents)}. Na de uitkering van ${formatEuro(f.dividendCents)} blijft ${formatEuro(f.netCents - f.dividendCents)} over.`,
    `Het eigen vermogen dat volgens de wet of de statuten niet uitgekeerd mag worden, bedraagt ${formatEuro(Math.max(0, f.unavailableCents))}.`,
  ];
  const report = articles?.liquidity
    ? [
        NOTICE, '', ...head, '',
        `VERSLAG VAN HET BESTUURSORGAAN OVER DE LIQUIDITEITSTEST (artikel ${articles.liquidity} WVV)`, '',
        `Het bestuursorgaan stelt dit verslag op voor ${what} van ${formatEuro(f.dividendCents)}.`, '',
        `1. Nettoactief (artikel ${articles.netAssets} WVV)`, ...netAssetsText, '',
        '2. Liquiditeit', `Op ${day(f.date)} zijn er volgens de boekhouding:`,
        `- geldmiddelen en beleggingen: ${formatEuro(f.cashCents)}`,
        `- vorderingen op ten hoogste een jaar: ${formatEuro(f.receivablesCents)}`,
        `- schulden op ten hoogste een jaar: ${formatEuro(f.shortDebtCents)}`,
        'Verwachte ontvangsten en uitgaven in de twaalf maanden na de uitkering: [beschrijf ze hier, met aflossingen, belastingen, investeringen en verbintenissen buiten de balans].', '',
        '3. Besluit', '[Volgens de redelijkerwijs te verwachten ontwikkelingen kan de vennootschap na de uitkering haar schulden blijven betalen naarmate ze opeisbaar worden, over minstens twaalf maanden vanaf de uitkering.]', '',
        'Opgemaakt te [plaats] op [datum]', '', '[naam en handtekening van elke bestuurder]', '',
      ].join('\n')
    : null;
  const moves = f.moves.map((m) => `- ${m.cents > 0 ? 'naar' : 'uit'} ${m.label}: ${formatEuro(Math.abs(m.cents))}`);
  const minutes = [
    NOTICE, '', ...head, '',
    `NOTULEN VAN DE ${ofYear ? 'GEWONE' : 'BIJZONDERE'} ALGEMENE VERGADERING VAN [datum]`, '',
    'De vergadering begint om [uur] te [plaats], onder voorzitterschap van [naam].',
    'Aanwezig of vertegenwoordigd: [namen, met het aantal aandelen]. De vergadering stelt vast dat zij geldig is samengesteld.', '',
    'Agenda',
    ...(ofYear ? [`1. Goedkeuring van de jaarrekening over boekjaar ${year}`, '2. Bestemming van het resultaat', '3. [kwijting aan de bestuurders, andere punten]'] : [`1. Vaststelling van ${what}`, '2. [andere punten]']), '',
    'Besluiten',
    ...(ofYear ? [`De vergadering keurt de jaarrekening over boekjaar ${year} goed.`] : []),
    'De vergadering beslist over de volgende bestemming:',
    `- dividend, bruto: ${formatEuro(f.dividendCents)}`, ...moves, `- over te dragen resultaat: ${formatEuro(f.carriedCents)}`,
    ...(articles ? [`Nettoactieftest (artikel ${articles.netAssets} WVV):`, ...netAssetsText] : []),
    ...(articles?.liquidity ? [`De uitkering gebeurt pas nadat het bestuursorgaan heeft vastgesteld dat de vennootschap haar schulden kan blijven betalen (artikel ${articles.liquidity} WVV).`] : []),
    'Het dividend is betaalbaar vanaf [datum], na inhouding van de roerende voorheffing.',
    'Stemmen: [voor], [tegen], [onthouding].', '',
    'De vergadering eindigt om [uur].', '', '[naam en handtekening van de voorzitter en van de aandeelhouders die dat vragen]', '',
  ].join('\n');
  return { report, minutes };
}
