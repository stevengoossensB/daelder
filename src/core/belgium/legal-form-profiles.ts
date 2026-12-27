import { type LegalFormProfile, type ResultWords } from '../legal-form-profiles';
import { type LegalForm } from '../legal-forms';
import { chartForLegalForm } from './seed-data';

/**
 * The profiles of the Belgian legal forms (docs/beslissingen-belgie.md BE7, BE8, BE23). The accounts come from the
 * Belgian chart; an audit file (XAF) is Dutch and cannot be imported, so there are no rules for it here.
 */
const shared = (form: LegalForm): Pick<LegalFormProfile, 'equityAccounts' | 'otherAccounts' | 'xafEquity' | 'xafOther'> => ({
  equityAccounts: chartForLegalForm(form).filter((a) => a.type === 'equity' && !a.archived).map(({ archived: _, ...a }) => a),
  otherAccounts: [],
  xafEquity: { rgs: [], names: [] },
  xafOther: { rgs: [], names: [], liabilities: [], creditIsRevenue: false },
});

/** The words of the report of income and costs, the same as for a Dutch eenmanszaak (importing them would be circular). */
const PROFIT_AND_LOSS: ResultWords = {
  title: 'Winst en verlies',
  statement: 'Winst-en-verliesrekening',
  inline: 'winst-en-verlies',
  revenue: 'Omzet',
  expenses: 'Kosten',
  profit: 'Winst',
  loss: 'Verlies',
  summary: 'Omzet en kosten per rekening over een periode.',
  mcp: 'Omzet en kosten per grootboekrekening over een periode (op boekdatum), met totalen en resultaat. Omzet en kosten zijn positief.',
};

const SOLE_PROPRIETORSHIP: LegalFormProfile = {
  ...shared('sole_proprietorship'),
  ownEquityClosesAtYearEnd: true,
  privateBooking: { deposits: 'private_deposits', withdrawals: 'private_withdrawals' },
  ownerCurrentAccount: null,
  hasPartners: false,
  advancesAccount: null,
  showsAllocation: false,
  words: {
    buyer: 'een Belgische eenmanszaak',
    private: 'Privé',
    privateInline: 'privé',
    privatePaid: 'Privé betaald',
    privatePaidBy: 'privé',
    privatePayment: 'Privébetaling',
    privateRuleHint: 'Een privéregel boekt op de privérekeningen; laat rekening en btw-code leeg.',
    equity: 'Eigen vermogen',
    equityInline: 'eigen vermogen',
    closingExplanation: 'Het resultaat en de privérekeningen worden naar het kapitaal geboekt',
    closingLine: 'Resultaat en privé naar kapitaal',
    result: PROFIT_AND_LOSS,
    mcp: {
      privateBooking: 'Privéopname (betaling) of privéstorting (ontvangst).',
      privatePayment: 'Legt vast dat een geboekt inkoopstuk met privégeld is betaald: het openstaande bedrag gaat van leveranciers naar privéstortingen.',
      equityAccounts: 'Kapitaal en privérekeningen, credit positief.',
    },
  },
};

/**
 * A BV, NV or other company. It has no private accounts but one current account with its director, and keeps its
 * capital and reserves when a year is closed. The result goes to the result carried forward; its appropriation
 * is a manual entry, so there is no account with the role `other_reserves`.
 */
const COMPANY: LegalFormProfile = {
  ...shared('company'),
  ownEquityClosesAtYearEnd: false,
  privateBooking: null,
  ownerCurrentAccount: 'shareholder_current_account',
  hasPartners: false,
  advancesAccount: null,
  showsAllocation: false,
  words: {
    buyer: 'een Belgische vennootschap',
    private: 'Rekening-courant bestuurder',
    privateInline: 'rekening-courant bestuurder',
    privatePaid: 'Betaald door bestuurder',
    privatePaidBy: 'door de bestuurder',
    privatePayment: 'Betaling door bestuurder',
    privateRuleHint: 'Een regel voor rekening-courant bestuurder boekt op die rekening; laat rekening en btw-code leeg.',
    equity: 'Eigen vermogen',
    equityInline: 'eigen vermogen',
    closingExplanation: 'Het resultaat wordt naar overgedragen winst of verlies geboekt; kapitaal en reserves blijven staan',
    closingLine: 'Resultaat naar overgedragen winst',
    result: PROFIT_AND_LOSS,
    mcp: {
      privateBooking: 'Rekening-courant bestuurder: geld naar (betaling) of van (ontvangst) de bestuurder. Niet voor bezoldiging, dividend of een inbreng; boek die direct op hun eigen rekening.',
      privatePayment: 'Legt vast dat de bestuurder een geboekt inkoopstuk zelf heeft betaald: het openstaande bedrag gaat van leveranciers naar rekening-courant bestuurder.',
      equityAccounts: 'Kapitaal, reserves en overgedragen resultaat, credit positief.',
    },
  },
};

export const BELGIAN_PROFILES: Partial<Record<LegalForm, LegalFormProfile>> = { sole_proprietorship: SOLE_PROPRIETORSHIP, company: COMPANY };
