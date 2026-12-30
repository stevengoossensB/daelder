/**
 * How to download a bank file at each bank (PLAN.md fase 23), for the screen "Bank bijwerken". The sources are the
 * pages of the banks themselves, read on 29-12-2026 (bunq on 30-12-2026); for Knab the explanation of two bookkeeping programs. Banks move
 * their menus, so `url` leads to the explanation of the bank.
 */

export type BankId = 'abnamro' | 'asn' | 'bunq' | 'ing' | 'knab' | 'rabobank' | 'regiobank' | 'sns' | 'triodos';

interface Guide {
  name: string;
  /** The bank code in a Dutch IBAN. */
  code: string;
  /** `{vanaf}` becomes the first day to download, or a hint when nothing has been downloaded yet. */
  steps: readonly string[];
  note?: string;
  url?: string;
}

const VOLKSBANK_STEPS = [
  'Klik op "transacties downloaden" of "Bij- en afschrijvingen downloaden".',
  'Kies de periode {vanaf}.',
  'Kies CAMT.053 als bestandsformaat en klik op Downloaden.',
];
const ZIP = 'Je krijgt een zip-bestand. Uitpakken hoeft niet.';

export const BANK_GUIDES: Readonly<Record<BankId, Guide>> = {
  abnamro: {
    name: 'ABN AMRO',
    code: 'ABNA',
    steps: [
      'Log in op Internet Bankieren en ga naar Zelf regelen, "Bij- en afschrijvingen downloaden".',
      'Kies je rekening, en daarna "Vanaf datum laatste download" of de periode {vanaf}.',
      'Kies CAMT.053 als formaat en download het bestand.',
    ],
    note: ZIP,
    url: 'https://www.abnamro.nl/nl/zakelijk/internet-bankieren/bestanden-downloaden.html',
  },
  asn: { name: 'ASN Bank', code: 'ASNB', steps: ['Log in op ASN Online Bankieren en open je rekening.', ...VOLKSBANK_STEPS], note: ZIP, url: 'https://www.asnbank.nl/zakelijk/boekhoudpakket-koppelen/camt053.html' },
  bunq: {
    name: 'bunq',
    code: 'BUNQ',
    steps: ['Open de bunq-app, tik linksboven op je profiel en kies Boekhouding, "Exporteer bankafschrift".', 'Kies je rekening en de periode {vanaf}.', 'Kies CSV als formaat en tik op "Exporteer bankafschrift".'],
    note: 'Het kan ook op web.bunq.com: open je rekening en ga naar Instellingen. In dit bestand staat geen saldo, dus Daelder kan niet nagaan of er iets ontbreekt.',
    url: 'https://help.bunq.com/nl-nl/articles/how-do-i-export-a-bank-statement',
  },
  ing: {
    name: 'ING',
    code: 'INGB',
    steps: ['Log in op Mijn ING Zakelijk en klik op Downloaden.', 'Kies je rekening en de periode {vanaf}.', 'Kies CAMT.053 of CSV als type en klik op Downloaden.'],
    note: 'Het kan ook in de ING-app: open je rekening, kies Afschriften, vul de periode in en kies CSV.',
    url: 'https://www.ing.nl/zakelijk/digitaal-bankieren/mijn-ing/papierloos-bankieren',
  },
  knab: { name: 'Knab', code: 'KNAB', steps: ['Log in bij Knab op je computer en open je zakelijke rekening.', 'Klik op de drie puntjes en kies Boekhoudexport.', 'Kies CAMT.053 en de periode {vanaf}, en download het bestand.'] },
  rabobank: {
    name: 'Rabobank',
    code: 'RABO',
    steps: [
      'Log in op de website van de Rabobank en ga naar "Transacties downloaden".',
      'Kies je rekening en het downloadformaat CAMT.053.',
      'Kies "vanaf de laatste download" of de periode {vanaf}, en download het bestand.',
    ],
    note: 'Voor alle rekeningen samen gaat het per keer om hooguit drie maanden, voor een rekening om een jaar.',
    url: 'https://www.rabobank.nl/bedrijven/service/financiele-overzichten/zakelijk-rekeningafschrift-ontvangen',
  },
  regiobank: { name: 'RegioBank', code: 'RBRB', steps: ['Log in op Mijn RegioBank Zakelijk en open je rekening.', ...VOLKSBANK_STEPS], note: ZIP, url: 'https://www.regiobank.nl/zakelijk/service/koppeling-boekhoudpakket/camt.053.html' },
  sns: { name: 'SNS', code: 'SNSB', steps: ['Log in op Mijn SNS en open je rekening.', ...VOLKSBANK_STEPS], url: 'https://www.snsbank.nl/zakelijk/zzp/camt053-voor-boekhoudpakketten.html' },
  triodos: {
    name: 'Triodos Bank',
    code: 'TRIO',
    steps: ['Log in op Internet Bankieren en ga naar Zelf regelen, Downloads, "Transacties exporteren".', 'Kies je rekening en de periode {vanaf}.', 'Kies CAMT.053 en download het bestand.'],
    url: 'https://www.triodos.nl/veelgestelde-vragen/in-welke-bestandstypen-kan-ik-overzichten-downloaden?id=ecea2482a3bc',
  },
};

const OTHER: Omit<Guide, 'code'> = {
  name: 'Andere bank',
  steps: [
    'Log in bij je bank en zoek naar transacties downloaden of exporteren. Soms heet het boekhoudexport.',
    'Kies je rekening en de periode {vanaf}.',
    'Kies CAMT.053 als formaat en download het bestand.',
  ],
  note: 'De meeste Nederlandse banken geven CAMT.053. Een CSV-bestand leest Daelder alleen van ING en bunq.',
};

export function bankOfIban(iban: string): BankId | null {
  const code = /^NL\d\d([A-Z]{4})/.exec(iban.replace(/\s+/g, '').toUpperCase())?.[1];
  const found = Object.entries(BANK_GUIDES).find(([, g]) => g.code === code);
  return found ? (found[0] as BankId) : null;
}

export interface BankGuide {
  name: string;
  steps: string[];
  note: string | null;
  url: string | null;
}

const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

/** 3 december 2026 */
export const longDate = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

/** The steps with the first day to download filled in; `from` is null when there is nothing yet. */
export function guideFor(bank: BankId | null, from: string | null): BankGuide {
  const g = bank ? BANK_GUIDES[bank] : OTHER;
  const period = from ? `vanaf ${longDate(from)}` : 'vanaf het begin van je boekhouding';
  return { name: g.name, steps: g.steps.map((s) => s.replace('{vanaf}', period)), note: g.note ?? null, url: g.url ?? null };
}
