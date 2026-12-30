import { type BankGuide, longDate } from '../bank-guides';

/**
 * How to download a bank file in Belgium (docs/beslissingen-belgie.md BE85). The same for every bank: the menus of the
 * Belgian banks have not been looked up, so nothing is said about them.
 */
export function belgianBankGuide(from: string | null): BankGuide {
  return {
    name: 'je bank',
    steps: [
      'Log in bij je bank op je computer en zoek naar afschriften of verrichtingen downloaden of exporteren.',
      `Kies je rekening en de periode ${from ? `vanaf ${longDate(from)}` : 'vanaf het begin van je boekhouding'}.`,
      'Kies CODA of CAMT.053 als je bank dat geeft, en download het bestand.',
    ],
    note: 'Geeft je bank geen CODA of CAMT.053? Daelder leest ook de csv van KBC/CBC, Belfius en ING, de Excel van Argenta, de export van Pleo en de pdf-uitgavenstaat van een Belfius-kredietkaart.',
    url: null,
    readable: true,
  };
}
