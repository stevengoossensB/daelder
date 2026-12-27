import { type AccountType, type LedgerAccountDef, SHARED_CHART, type SystemRole } from './ledger-chart';
import { BELGIAN_PROFILES } from './belgium/legal-form-profiles';
import { type BookkeepingCountry } from './countries';
import { type LegalForm } from './legal-forms';

/**
 * What differs per legal form (PLAN.md fase 9): the equity part of the chart of accounts, where a private
 * booking goes, where the result goes when a year is closed, and the words on the screen. This is the only
 * place that knows which legal form does what; other code asks the profile of the administration.
 */
export interface LegalFormProfile {
  /** The equity accounts. Exactly one has the role `equity`: the result of a closed year goes there. */
  equityAccounts: readonly LedgerAccountDef[];
  /** Whether an equity account that the user adds (or an import creates) goes to 0 when a year is closed. */
  ownEquityClosesAtYearEnd: boolean;
  /** The accounts of a private booking, by role; null when the legal form has no owner to book it on. */
  privateBooking: { deposits: SystemRole; withdrawals: SystemRole } | null;
  /** The current account that takes the place of the private accounts (a bv has no private); null when there is none. */
  ownerCurrentAccount: SystemRole | null;
  /**
   * Whether the equity belongs to partners (partners.ts): each has accounts of their own, a private booking names
   * the partner, and closing a year divides the result over them. equityAccounts is then only what is not divided.
   */
  hasPartners: boolean;
  /**
   * The debt to people who paid something for the organisation (B147), by role; null when the legal form has an owner
   * who does that. Every line on it names the person (journal_lines.contact_id).
   */
  advancesAccount: SystemRole | null;
  /** Whether the statement of a year ends with where its result went (B170). */
  showsAllocation: boolean;
  /** The accounts besides the shared chart and the equity, added with the legal form. */
  otherAccounts: readonly LedgerAccountDef[];
  /** Where the equity of an audit file goes: RGS prefixes (longest wins) and names, to codes of equityAccounts. */
  xafEquity: { rgs: readonly (readonly [prefix: string, code: string])[]; names: readonly (readonly [RegExp, code: string])[] };
  /**
   * The same for otherAccounts (a name only counts for a target of the same kind, balance or profit and loss),
   * the RGS prefixes that make an account without a target a liability, and whether a new profit and loss
   * account without RGS code and with a credit balance is revenue.
   */
  xafOther: { rgs: readonly (readonly [prefix: string, code: string])[]; names: readonly (readonly [RegExp, code: string])[]; liabilities: readonly string[]; creditIsRevenue: boolean };
  words: LegalFormWords;
}

/** Plain strings, so a page can hand them to a client component. */
export interface LegalFormWords {
  /** The buyer on a purchase document, in the instructions for reading it. */
  buyer: string;
  /** The private booking as a button or label, and inside a sentence. */
  private: string;
  privateInline: string;
  privatePaid: string;
  /** Who paid, in "kan ... betaald zijn". */
  privatePaidBy: string;
  privatePayment: string;
  privateRuleHint: string;
  /** Heading of the equity side of the balance sheet. */
  equity: string;
  equityInline: string;
  /** What closing a year does, as a sentence, and the description of that journal line. */
  closingExplanation: string;
  closingLine: string;
  /** The report of income and costs. */
  result: ResultWords;
  /** For the descriptions of the MCP tools. */
  mcp: { privateBooking: string; privatePayment: string; equityAccounts: string };
}

/** What the report of income and costs is called, and its parts (B145). */
export interface ResultWords {
  /** Short, in the menu and as page title. */
  title: string;
  /** In full, as heading in the PDF and as title of the MCP tool. */
  statement: string;
  /** Inside a sentence. */
  inline: string;
  revenue: string;
  expenses: string;
  profit: string;
  loss: string;
  /** The line in the menu of reports, and the description of the MCP tool. */
  summary: string;
  mcp: string;
}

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
  equityAccounts: [
    { code: '0500', name: 'Eigen vermogen', type: 'equity', systemRole: 'equity', defaultVatCode: null, closesAtYearEnd: false },
    { code: '0510', name: 'Privéstortingen', type: 'equity', systemRole: 'private_deposits', defaultVatCode: null, closesAtYearEnd: true },
    { code: '0520', name: 'Privé-opnamen', type: 'equity', systemRole: 'private_withdrawals', defaultVatCode: null, closesAtYearEnd: true },
    { code: '0530', name: 'Privé: inkomstenbelasting en Zvw', type: 'equity', systemRole: null, defaultVatCode: null, closesAtYearEnd: true },
  ],
  // B32: every equity account except Eigen vermogen is private, also one the owner made.
  ownEquityClosesAtYearEnd: true,
  privateBooking: { deposits: 'private_deposits', withdrawals: 'private_withdrawals' },
  ownerCurrentAccount: null,
  hasPartners: false,
  advancesAccount: null,
  showsAllocation: false,
  otherAccounts: [],
  xafEquity: {
    rgs: [
      ['BEivKapOnd', '0500'],
      ['BEivKapPrs', '0510'],
      ['BEivKapPoc', '0520'],
      ['BEivKapPng', '0520'],
      ['BEivKapPro', '0520'],
      ['BEivKapPbe', '0530'],
      ['BEivKapPpr', '0530'],
      ['BEivKapProPri', '0530'],
      ['BEiv', '0500'],
    ],
    names: [[/resultaat (openstaande|vorige|voorgaande) boekja/i, '0500']],
  },
  xafOther: { rgs: [], names: [], liabilities: [], creditIsRevenue: false },
  words: {
    buyer: 'een Nederlandse eenmanszaak',
    private: 'Privé',
    privateInline: 'privé',
    privatePaid: 'Privé betaald',
    privatePaidBy: 'privé',
    privatePayment: 'Privébetaling',
    privateRuleHint: 'Een privéregel boekt op de privérekeningen; laat rekening en btw-code leeg.',
    equity: 'Eigen vermogen',
    equityInline: 'eigen vermogen',
    closingExplanation: 'Het resultaat en de privérekeningen worden naar eigen vermogen geboekt',
    closingLine: 'Resultaat en privé naar eigen vermogen',
    result: PROFIT_AND_LOSS,
    mcp: {
      privateBooking: 'Privé-opname (betaling) of privéstorting (ontvangst).',
      privatePayment: 'Legt vast dat een geboekt inkoopstuk met privégeld is betaald: het openstaande bedrag gaat van crediteuren naar privéstortingen.',
      equityAccounts: 'Eigen vermogen en privérekeningen, credit positief.',
    },
  },
};

type OtherAccount = Omit<LedgerAccountDef, 'type' | 'closesAtYearEnd' | 'defaultVatCode'> & { type: Exclude<AccountType, 'equity'> };
const other = (accounts: readonly OtherAccount[]): LedgerAccountDef[] =>
  accounts.map((a) => ({ ...a, defaultVatCode: null, closesAtYearEnd: a.type === 'revenue' || a.type === 'expense' }));
const capital = (code: string, name: string, systemRole: SystemRole | null = null): LedgerAccountDef => ({ code, name, type: 'equity', systemRole, defaultVatCode: null, closesAtYearEnd: false });

/** A bv, also as a holding (B84-B86, B116). The codes do not overlap with those of the eenmanszaak. */
const PRIVATE_LIMITED: LegalFormProfile = {
  equityAccounts: [
    capital('0600', 'Geplaatst kapitaal'),
    capital('0610', 'Agioreserve'),
    capital('0620', 'Herwaarderingsreserve'),
    capital('0630', 'Wettelijke reserves'),
    capital('0640', 'Statutaire reserves'),
    capital('0650', 'Overige reserves', 'other_reserves'),
    capital('0660', 'Onverdeeld resultaat', 'equity'),
  ],
  ownEquityClosesAtYearEnd: false,
  privateBooking: null,
  ownerCurrentAccount: 'shareholder_current_account',
  hasPartners: false,
  advancesAccount: null,
  showsAllocation: false,
  otherAccounts: other([
    { code: '0300', name: 'Deelnemingen', type: 'asset', systemRole: null },
    { code: '0310', name: 'Verstrekte leningen', type: 'asset', systemRole: null },
    { code: '0700', name: 'Ontvangen leningen', type: 'liability', systemRole: null },
    { code: '1200', name: 'Rekening-courant aandeelhouder', type: 'liability', systemRole: 'shareholder_current_account' },
    { code: '1210', name: 'Rekening-courant groepsmaatschappijen', type: 'liability', systemRole: 'group_current_account' },
    { code: '1700', name: 'Vennootschapsbelasting (te betalen of te vorderen)', type: 'liability', systemRole: 'corporate_tax_payable' },
    { code: '1710', name: 'Te betalen loonheffingen', type: 'liability', systemRole: null },
    { code: '1720', name: 'Te betalen nettolonen', type: 'liability', systemRole: null },
    { code: '1730', name: 'Te betalen dividend', type: 'liability', systemRole: 'dividend_payable' },
    { code: '1740', name: 'Te betalen dividendbelasting', type: 'liability', systemRole: 'dividend_tax_payable' },
    { code: '4000', name: 'Lonen en salarissen', type: 'expense', systemRole: null },
    { code: '4010', name: 'Sociale lasten', type: 'expense', systemRole: null },
    { code: '4530', name: 'Rentelasten', type: 'expense', systemRole: null },
    { code: '8700', name: 'Resultaat deelnemingen', type: 'revenue', systemRole: null },
    { code: '8800', name: 'Rentebaten', type: 'revenue', systemRole: null },
    { code: '9000', name: 'Vennootschapsbelasting', type: 'expense', systemRole: 'corporate_income_tax' },
  ]),
  // No rule for equity in general: what has no own rule becomes an account of its own, not one of these.
  xafEquity: {
    rgs: [
      ['BEivGok', '0600'],
      ['BEivAgi', '0610'],
      ['BEivHer', '0620'],
      ['BEivWer', '0630'],
      ['BEivStr', '0640'],
      ['BEivOvr', '0650'],
      ['BEivOre', '0660'],
    ],
    names: [
      [/^((geplaatst|gestort|geplaatst en gestort|gestort en opgevraagd) (aandelen)?kapitaal|aandelenkapitaal)$/i, '0600'],
      [/^agio( ?reserve)?$/i, '0610'],
      [/^herwaarderingsreserves?$/i, '0620'],
      [/^wettelijke reserves?$/i, '0630'],
      [/^statutaire reserves?$/i, '0640'],
      [/^(overige|algemene) reserves?$/i, '0650'],
      [/^(onverdeelde?|niet[- ]verdeelde?) (winst|resultaat)$/i, '0660'],
      [/resultaat (openstaande|vorige|voorgaande) boekja/i, '0660'],
    ],
  },
  xafOther: {
    rgs: [
      ['BFvaDig', '0300'],
      ['BFvaDio', '0300'],
      ['BFvaAnd', '0300'],
      ['BFvaVog', '0310'],
      ['BLas', '0700'],
      ['BVorOvrRcb', '1200'],
      ['BVorOvrRca', '1200'],
      ['BSchOvsRcb', '1200'],
      ['BSchOvsSaa', '1200'],
      ['BVorVog', '1210'],
      ['BSchSag', '1210'],
      ['BSchBepVpb', '1700'],
      ['BVorVbkTvv', '1700'],
      ['BSchBepLhe', '1710'],
      ['BSchSalNet', '1720'],
      ['BSchOvsTbd', '1730'],
      ['BSchDha', '1730'],
      ['BSchBepTdb', '1740'],
      ['WPerLes', '4000'],
      ['WPerSol', '4010'],
      ['WFbeRls', '4530'],
      ['WRed', '8700'],
      ['WFbeRlm', '8800'],
      ['WBel', '9000'],
    ],
    names: [
      [/^rekening[- ]?courant (de )?(aandeelhouder|dga|directie|bestuurder)/i, '1200'],
      [/^te (betalen|vorderen) (vennootschapsbelasting|vpb)$/i, '1700'],
      [/^te betalen dividendbelasting$/i, '1740'],
      [/^te betalen dividend$/i, '1730'],
      [/^(vennootschapsbelasting|vpb)$/i, '1700'],
      [/^(vennootschapsbelasting|vpb)\b/i, '9000'],
      [/^((ontvangen )?dividend|resultaat deelneming(en)?)\b/i, '8700'],
      [/^(rentebaten|ontvangen rente)\b/i, '8800'],
      [/^(rentelasten|betaalde rente)\b/i, '4530'],
    ],
    liabilities: ['BLas', 'BVrz'],
    creditIsRevenue: true,
  },
  words: {
    buyer: 'een Nederlandse bv',
    private: 'Rekening-courant aandeelhouder',
    privateInline: 'rekening-courant aandeelhouder',
    privatePaid: 'Betaald door aandeelhouder',
    privatePaidBy: 'door de aandeelhouder',
    privatePayment: 'Betaling door aandeelhouder',
    privateRuleHint: 'Een regel voor rekening-courant aandeelhouder boekt op die rekening; laat rekening en btw-code leeg.',
    equity: 'Eigen vermogen',
    equityInline: 'eigen vermogen',
    closingExplanation: 'Het resultaat na belasting wordt naar onverdeeld resultaat geboekt; kapitaal en reserves blijven staan',
    closingLine: 'Resultaat na belasting naar onverdeeld resultaat',
    result: PROFIT_AND_LOSS,
    mcp: {
      privateBooking: 'Rekening-courant aandeelhouder: geld naar (betaling) of van (ontvangst) de aandeelhouder. Niet voor loon, dividend of een kapitaalstorting; boek die direct op hun eigen rekening.',
      privatePayment: 'Legt vast dat de aandeelhouder een geboekt inkoopstuk zelf heeft betaald: het openstaande bedrag gaat van crediteuren naar rekening-courant aandeelhouder.',
      equityAccounts: 'Kapitaal, reserves en onverdeeld resultaat, credit positief.',
    },
  },
};

/**
 * A vof or maatschap (B138-B142): the books are the same, and the law calls the people in both "vennoot". The
 * accounts of the partners come from partners.ts; this one account is for a result that an older package left undivided.
 */
const PARTNERSHIP: LegalFormProfile = {
  equityAccounts: [capital('0900', 'Onverdeeld resultaat', 'equity')],
  ownEquityClosesAtYearEnd: false,
  privateBooking: null,
  ownerCurrentAccount: null,
  hasPartners: true,
  advancesAccount: null,
  showsAllocation: false,
  otherAccounts: [],
  // The accounts per partner are matched in xaf.ts; other equity becomes an account of its own.
  xafEquity: {
    rgs: [['BEivOre', '0900']],
    names: [
      [/^(onverdeelde?|niet[- ]verdeelde?) (winst|resultaat)$/i, '0900'],
      [/resultaat (openstaande|vorige|voorgaande) boekja/i, '0900'],
    ],
  },
  xafOther: { rgs: [], names: [], liabilities: [], creditIsRevenue: false },
  words: {
    buyer: 'een Nederlandse vof of maatschap',
    private: 'Privé',
    privateInline: 'privé',
    privatePaid: 'Privé betaald',
    privatePaidBy: 'privé door een vennoot',
    privatePayment: 'Privébetaling',
    privateRuleHint: 'Een privéregel boekt op de rekeningen van de gekozen vennoot; laat rekening en btw-code leeg.',
    equity: 'Eigen vermogen',
    equityInline: 'eigen vermogen',
    closingExplanation: 'Het resultaat wordt over de vennoten verdeeld en privé gaat naar het kapitaal van elke vennoot',
    closingLine: 'Resultaat naar kapitaal van de vennoten',
    result: PROFIT_AND_LOSS,
    mcp: {
      privateBooking: 'Privé-opname (betaling) of privéstorting (ontvangst) van een vennoot; partner_id is verplicht (zie list_partners).',
      privatePayment: 'Legt vast dat een vennoot een geboekt inkoopstuk met privégeld heeft betaald: het openstaande bedrag gaat van crediteuren naar de privéstortingen van die vennoot. partner_id is verplicht (zie list_partners).',
      equityAccounts: 'Per vennoot kapitaal en privérekeningen, credit positief.',
    },
  },
};

/**
 * A stichting or vereniging (B145-B150): no owner, so nothing private. The result goes to the free equity; reserves and
 * funds only change with a memoriaal. The books of both are the same, so it is one choice.
 */
const FOUNDATION_OR_ASSOCIATION: LegalFormProfile = {
  equityAccounts: [capital('0800', 'Vrij vermogen', 'equity'), capital('0810', 'Bestemmingsreserves'), capital('0820', 'Bestemmingsfondsen')],
  ownEquityClosesAtYearEnd: false,
  privateBooking: null,
  ownerCurrentAccount: null,
  hasPartners: false,
  advancesAccount: 'advances_payable',
  showsAllocation: true,
  otherAccounts: other([
    { code: '1650', name: 'Terug te betalen voorgeschoten bedragen', type: 'liability', systemRole: 'advances_payable' },
    { code: '4750', name: 'Kosten van activiteiten', type: 'expense', systemRole: null },
    { code: '8200', name: 'Contributies', type: 'revenue', systemRole: null },
    { code: '8210', name: 'Giften en donaties', type: 'revenue', systemRole: null },
    { code: '8220', name: 'Subsidies', type: 'revenue', systemRole: null },
    { code: '8230', name: 'Opbrengst van activiteiten', type: 'revenue', systemRole: null },
  ]),
  // Founding capital and a continuity reserve have no account here and become one of their own.
  xafEquity: {
    rgs: [
      ['BEivOvrAlr', '0800'],
      ['BEivOvrOrs', '0800'],
      ['BEivOre', '0800'],
      ['BEivBer', '0810'],
      ['BEivBef', '0820'],
    ],
    names: [
      [/^vrij (besteedbaar )?vermogen$/i, '0800'],
      [/^(algemene|overige) reserves?$/i, '0800'],
      [/resultaat (openstaande|vorige?|voorgaande) boekja/i, '0800'],
      [/^bestemmingsreserves?$/i, '0810'],
      [/^bestemmingsfonds(en)?$/i, '0820'],
    ],
  },
  // Only names that cannot be a cost: "Contributies" and "Giften" are also what an organisation pays.
  xafOther: {
    rgs: [
      ['WOvbBueCtb', '8200'],
      ['WOvbBuaCtb', '8200'],
      ['WOvbBugCtb', '8200'],
      ['WOvbBueDeg', '8210'],
      ['WOvbBuaDeg', '8210'],
      ['WOvbBugDeg', '8210'],
      ['WOvbEsu', '8220'],
      ['WOvbOrs', '8220'],
      ['WOvbSgbBso', '8220'],
    ],
    names: [
      [/^ontvangen contributies?$/i, '8200'],
      [/^ontvangen (giften|donaties|giften en donaties)$/i, '8210'],
      [/^ontvangen subsidies?$/i, '8220'],
      [/^opbrengst(en)? (van |uit )?activiteiten$/i, '8230'],
      [/^kosten (van )?activiteiten$/i, '4750'],
    ],
    liabilities: [],
    creditIsRevenue: true,
  },
  words: {
    buyer: 'een Nederlandse stichting of vereniging',
    private: 'Voorgeschoten',
    privateInline: 'voorgeschoten',
    privatePaid: 'Voorgeschoten',
    privatePaidBy: 'door een bestuurslid of vrijwilliger',
    privatePayment: 'Voorgeschoten bedrag',
    privateRuleHint: 'Een stichting of vereniging heeft geen privé. Kies een grootboekrekening.',
    equity: 'Eigen vermogen',
    equityInline: 'eigen vermogen',
    closingExplanation: 'Het saldo van baten en lasten wordt naar het vrije vermogen geboekt; bestemmingsreserves en bestemmingsfondsen blijven staan',
    closingLine: 'Saldo van baten en lasten naar vrij vermogen',
    result: {
      title: 'Staat van baten en lasten',
      statement: 'Staat van baten en lasten',
      inline: 'staat van baten en lasten',
      revenue: 'Baten',
      expenses: 'Lasten',
      profit: 'Saldo van baten en lasten',
      loss: 'Saldo van baten en lasten',
      summary: 'Baten en lasten per rekening over een periode.',
      mcp: 'Staat van baten en lasten: baten en lasten per grootboekrekening over een periode (op boekdatum), met totalen en saldo. Baten en lasten zijn positief. Over een heel jaar ook de bestemming van het saldo (allocation).',
    },
    mcp: {
      privateBooking: '',
      privatePayment: 'Legt vast dat een bestuurslid of vrijwilliger een geboekt inkoopstuk heeft voorgeschoten: het openstaande bedrag gaat van crediteuren naar de schuld aan die persoon. contact_id is verplicht (zie list_contacts). Terugbetalen gaat met book_bank_transaction, type repay_advance; list_open_items toont per persoon wat nog open staat.',
      equityAccounts: 'Vrij vermogen, bestemmingsreserves en bestemmingsfondsen, credit positief.',
    },
  },
};

const PROFILES: Record<BookkeepingCountry, Partial<Record<LegalForm, LegalFormProfile>>> = {
  NL: { sole_proprietorship: SOLE_PROPRIETORSHIP, partnership: PARTNERSHIP, private_limited: PRIVATE_LIMITED, foundation_or_association: FOUNDATION_OR_ASSOCIATION },
  BE: BELGIAN_PROFILES,
};

/** The profile of an administration that did not choose a legal form (yet), and of everything from before the choice existed. */
export const DEFAULT_LEGAL_FORM: LegalForm = 'sole_proprietorship';

export function legalFormProfile(legalForm: LegalForm, country: BookkeepingCountry = 'NL'): LegalFormProfile {
  const profile = PROFILES[country][legalForm];
  if (!profile) throw new Error(`No profile for legal form ${legalForm} in ${country}`);
  return profile;
}

/** The accounts (by role) of money to or from the owner: the private accounts, or one current account for both. */
export function ownerBooking(profile: LegalFormProfile): { deposits: SystemRole; withdrawals: SystemRole } | null {
  if (profile.privateBooking) return profile.privateBooking;
  return profile.ownerCurrentAccount ? { deposits: profile.ownerCurrentAccount, withdrawals: profile.ownerCurrentAccount } : null;
}

/** Whether a bank transaction or a booking rule can be private (or on the current account of the owner). */
export function hasPrivateBooking(profile: LegalFormProfile): boolean {
  return profile.hasPartners || ownerBooking(profile) !== null;
}

/** Whether the result is appropriated in a step of its own after the year closing (B85, B117). */
export function appropriatesResult(profile: LegalFormProfile): boolean {
  return profile.equityAccounts.some((a) => a.systemRole === 'other_reserves');
}

const byCode = (a: LedgerAccountDef, b: LedgerAccountDef) => (a.code < b.code ? -1 : 1);

/** The whole standard chart of a legal form, by code. */
export function chartOf(profile: LegalFormProfile): readonly LedgerAccountDef[] {
  return [...SHARED_CHART, ...profile.otherAccounts, ...profile.equityAccounts].sort(byCode);
}

/** Whether a new account without a system role goes to 0 when a year is closed. */
export function closesAtYearEnd(profile: LegalFormProfile, type: AccountType): boolean {
  if (type === 'equity') return profile.ownEquityClosesAtYearEnd;
  return type === 'revenue' || type === 'expense';
}

/**
 * The codes that the equity accounts of the profile have in this chart, by their standard code. Often the same;
 * not when the user had an account with that code before the legal form was chosen (B108).
 */
export function equityCodes(profile: LegalFormProfile, chart: readonly ChartRow[]): Map<string, string> {
  return codesIn(profile.equityAccounts, chart);
}

/** The same for the other accounts of the profile. */
export function otherCodes(profile: LegalFormProfile, chart: readonly ChartRow[]): Map<string, string> {
  return codesIn(profile.otherAccounts, chart);
}

interface ChartRow {
  code: string;
  name: string;
  type: string;
  systemRole: string | null;
}

function codesIn(defs: readonly LedgerAccountDef[], chart: readonly ChartRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const def of defs) {
    const sameType = chart.filter((a) => a.type === def.type);
    const found = def.systemRole ? sameType.find((a) => a.systemRole === def.systemRole) : (sameType.find((a) => a.name === def.name) ?? sameType.find((a) => a.code === def.code));
    if (found) out.set(def.code, found.code);
  }
  return out;
}

// ===== The part of the legal form, added when it is chosen =====

export interface ExistingAccount {
  id: string;
  code: string;
  type: string;
  systemRole: string | null;
  closesAtYearEnd: boolean;
}

const matches = (a: ExistingAccount, def: LedgerAccountDef) =>
  a.code === def.code && a.type === def.type && a.systemRole === def.systemRole && a.closesAtYearEnd === def.closesAtYearEnd;

/** The code itself, or the next free one when the user made an account with that code. */
function freeCode(code: string, taken: ReadonlySet<string>): string {
  for (let n = Number(code); n < 10_000; n++) {
    const c = String(n).padStart(code.length, '0');
    if (!taken.has(c)) return c;
  }
  throw new Error(`No free account code from ${code}`);
}

/**
 * What changes in the chart when the owner chooses a legal form: `add` is what it still misses, `archive` the
 * equity accounts of the profile the administration had until then, that this legal form does not know. Accounts
 * the user made stay as they are. With bookings nothing changes: the accounts were complete before the first
 * one (B107), the legal form can no longer change, and an account the owner deleted stays away.
 */
export function planEquityAccounts(input: {
  chosen: LegalFormProfile;
  previous: LegalFormProfile;
  existing: readonly ExistingAccount[];
  booked: boolean;
}): { add: LedgerAccountDef[]; archive: ExistingAccount[] } {
  const { chosen, previous, existing, booked } = input;
  if (booked) return { add: [], archive: [] };
  const wanted = (a: ExistingAccount) => chosen.equityAccounts.some((def) => matches(a, def));
  const archive = existing.filter((a) => !wanted(a) && previous.equityAccounts.some((def) => matches(a, def)));
  const kept = existing.filter((a) => !archive.includes(a));
  const taken = new Set(existing.map((a) => a.code));
  const add: LedgerAccountDef[] = [];
  for (const def of [...chosen.otherAccounts, ...chosen.equityAccounts]) {
    if (kept.some((a) => matches(a, def) || (def.systemRole !== null && a.systemRole === def.systemRole))) continue;
    const code = freeCode(def.code, taken);
    taken.add(code);
    add.push({ ...def, code });
  }
  return { add, archive };
}

/**
 * The equity accounts the user made that close differently in the chosen legal form: they get its value (B106,
 * issue 26). Otherwise capital on an account from before the choice of a bv would go to the result account at
 * the first year closing. Nothing once something is booked, as in planEquityAccounts.
 */
export function ownEquityToChange(input: Parameters<typeof planEquityAccounts>[0]): ExistingAccount[] {
  const { chosen, previous, existing, booked } = input;
  if (booked) return [];
  const standard = [...chosen.equityAccounts, ...previous.equityAccounts];
  return existing.filter((a) => a.type === 'equity' && a.systemRole === null && a.closesAtYearEnd !== chosen.ownEquityClosesAtYearEnd && !standard.some((def) => matches(a, def)));
}
