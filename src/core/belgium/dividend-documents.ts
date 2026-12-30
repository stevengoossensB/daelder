import { type Cents, formatEuro } from '../money';
import type { CompanyForm } from './annual-accounts';

/**
 * The first text of the report on the liquidity test and of the minutes (docs/beslissingen-belgie.md BE95). These go
 * out of the app, so like other files they stay in Dutch, whatever the language of the screens (BE86).
 */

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
