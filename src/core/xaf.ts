import { type JournalLineDraft, validateJournalLines } from './journal';
import { type Cents, formatEuro } from './money';
import { type AccountType, type SystemRole } from './seed-data';
import { type Rubric, type VatCodeDef, type VatTag as AnyVatTag, vatOnBase } from './vat';
import { type XmlElement, XmlError, child, children, parseXml, textAt } from './xml';

/**
 * The XML Auditfile Financieel (XAF) 3.2 and 4.0, as exported by Moneybird and other packages
 * (PLAN.md fase 6). Parsing is strict: an unbalanced transaction, an unknown account, VAT code or
 * relation, or a count or total that does not match the header is an error, so a broken file
 * imports nothing. Amounts become signed cents (debit positive). Everything here is pure; the
 * service maps the result onto the administration.
 */

export class XafError extends Error {}

export type XafVersion = '3.2' | '4.0';

export interface XafHeader {
  fiscalYear: number;
  startDate: string;
  endDate: string;
  currency: string;
  dateCreated: string | null;
  softwareDesc: string | null;
  softwareVersion: string | null;
}

export interface XafAddress {
  street: string | null;
  postalCode: string | null;
  city: string | null;
  country: string | null;
}

export interface XafCompany {
  name: string | null;
  kvkNumber: string | null;
  vatId: string | null;
  address: XafAddress | null;
}

export interface XafLedgerAccount {
  id: string;
  description: string;
  /** accTp: B is balance sheet, P is profit and loss. */
  kind: 'balance' | 'profit_loss';
  /** RGS code (4.0 RGScode; 3.2 leadCode or, in Moneybird, leadReference, when it looks like RGS), or null. */
  rgsCode: string | null;
}

export interface XafVatCode {
  id: string;
  description: string;
  payAccountId: string | null;
  claimAccountId: string | null;
  /** Rubrics named in the description, e.g. "[NL/4b, NL/5b]" gives ['4b', '5b']. */
  rubrics: Rubric[];
}

export interface XafCustomerSupplier {
  id: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  kvkNumber: string | null;
  vatId: string | null;
  taxCountry: string | null;
  /** custSupTp: C customer, S supplier, B both, O other; null when absent. */
  type: 'C' | 'S' | 'B' | 'O' | null;
  address: XafAddress | null;
}

export interface XafOpeningLine {
  nr: string | null;
  accountId: string;
  amountCents: Cents;
}

export interface XafLineVat {
  vatId: string;
  /** vatPerc in basis points (21.000 is 2100), or null. */
  rateBps: number | null;
  /** Signed: vatAmntTp D is positive, C negative. Null when the file has no vatAmnt (it is optional in XAF). */
  amountCents: Cents | null;
}

export interface XafLine {
  nr: string | null;
  accountId: string;
  docRef: string | null;
  effDate: string | null;
  description: string | null;
  /** Debit positive, credit negative. */
  amountCents: Cents;
  custSupId: string | null;
  vat: XafLineVat[];
}

export interface XafTransaction {
  /** Position in the file (0-based), stable across journals. */
  index: number;
  journalId: string;
  nr: string;
  description: string | null;
  period: number | null;
  date: string;
  lines: XafLine[];
}

export interface XafJournal {
  id: string;
  description: string | null;
  type: string | null;
}

export interface XafFile {
  version: XafVersion;
  header: XafHeader;
  company: XafCompany;
  accounts: XafLedgerAccount[];
  vatCodes: XafVatCode[];
  customersSuppliers: XafCustomerSupplier[];
  opening: { date: string; description: string | null; lines: XafOpeningLine[] } | null;
  journals: XafJournal[];
  transactions: XafTransaction[];
}

// ===== Reading =====

const RGS_SHAPE = /^[BW][A-Z][a-z]{2}[A-Za-z]*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(s: string): boolean {
  if (!ISO_DATE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** "1249.95", "0.1", "12", "-3.50", "7.5000" to cents; more than two non-zero decimals is an error. */
export function parseXafAmount(text: string | null, what: string): Cents {
  if (text === null) throw new XafError(`${what}: bedrag ontbreekt`);
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new XafError(`${what}: ongeldig bedrag`);
  const frac = m[3] ?? '';
  if (/[1-9]/.test(frac.slice(2))) throw new XafError(`${what}: meer dan twee decimalen`);
  const cents = BigInt(m[2]!) * 100n + BigInt(frac.slice(0, 2).padEnd(2, '0'));
  const v = Number(m[1] ? -cents : cents);
  if (!Number.isSafeInteger(v)) throw new XafError(`${what}: bedrag te groot`);
  return v === 0 ? 0 : v;
}

/** "21.000" to 2100 basis points. */
function parsePercentBps(text: string | null): number | null {
  if (text === null) return null;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new XafError('vatPerc: ongeldig percentage');
  const frac = m[2] ?? '';
  if (/[1-9]/.test(frac.slice(2))) throw new XafError('vatPerc: meer dan twee decimalen');
  return Number(m[1]) * 100 + Number(frac.slice(0, 2).padEnd(2, '0'));
}

function signed(amount: Cents, type: string | null, what: string): Cents {
  if (type === 'D') return amount;
  if (type === 'C') return amount === 0 ? 0 : -amount;
  throw new XafError(`${what}: amntTp moet D of C zijn`);
}

function required(el: XmlElement | undefined, name: string, what: string): string {
  const v = textAt(el, name);
  if (v === null) throw new XafError(`${what}: ${name} ontbreekt`);
  return v;
}

function date(el: XmlElement | undefined, name: string, what: string): string {
  const v = required(el, name, what);
  if (!isDate(v)) throw new XafError(`${what}: ${name} is geen geldige datum`);
  return v;
}

function optionalDate(el: XmlElement | undefined, name: string, what: string): string | null {
  const v = textAt(el, name);
  if (v === null) return null;
  if (!isDate(v.slice(0, 10))) throw new XafError(`${what}: ${name} is geen geldige datum`);
  return v.slice(0, 10);
}

function address(el: XmlElement | undefined): XafAddress | null {
  if (!el) return null;
  const street = [textAt(el, 'streetname'), textAt(el, 'number'), textAt(el, 'numberExtension')].filter(Boolean).join(' ') || null;
  return { street, postalCode: textAt(el, 'postalCode'), city: textAt(el, 'city'), country: textAt(el, 'country') };
}

/** Decodes the bytes by the encoding in the XML declaration (UTF-8 or ISO-8859-1/Windows-1252). */
export function decodeXaf(input: string | Uint8Array): string {
  if (typeof input === 'string') return input.replace(/^\uFEFF/, '');
  const head = new TextDecoder('latin1').decode(input.subarray(0, 200));
  const declared = /encoding=["']([\w-]+)["']/i.exec(head)?.[1]?.toLowerCase();
  const latin = declared === 'iso-8859-1' || declared === 'windows-1252' || declared === 'latin1';
  try {
    return new TextDecoder(latin ? 'windows-1252' : 'utf-8', { fatal: true }).decode(input).replace(/^\uFEFF/, '');
  } catch {
    throw new XafError('Het bestand is geen geldige tekst in de opgegeven tekenset');
  }
}

function detectVersion(root: XmlElement): XafVersion {
  if (root.name !== 'auditfile') throw new XafError('Dit is geen auditfile (XAF): het hoofdelement is niet <auditfile>');
  const ns = root.attributes.xmlns ?? '';
  if (/XAF_4\.0|XAF\/4\.0/i.test(ns)) return '4.0';
  if (/XAF\/3\.2|XAF_3\.2/i.test(ns)) return '3.2';
  throw new XafError('Alleen XAF 3.2 en 4.0 worden ondersteund');
}

const rubricsOf = (desc: string): Rubric[] => [...desc.matchAll(/NL\/(1[a-e]|2a|3[a-c]|4[ab]|5b)\b/gi)].map((m) => m[1]!.toLowerCase() as Rubric);

/**
 * Parses an auditfile and checks it for consistency. Throws XafError on anything that would make
 * the import incomplete or wrong.
 */
export function parseXaf(input: string | Uint8Array): XafFile {
  let root: XmlElement;
  try {
    root = parseXml(decodeXaf(input));
  } catch (e) {
    if (e instanceof XmlError) throw new XafError(`Ongeldige XML: ${e.message}`);
    throw e;
  }
  const version = detectVersion(root);
  const h = child(root, 'header');
  if (!h) throw new XafError('De header ontbreekt');
  const fiscalYearText = required(h, 'fiscalYear', 'header');
  if (!/^\d{4}$/.test(fiscalYearText)) throw new XafError('header: fiscalYear is geen jaartal');
  const header: XafHeader = {
    fiscalYear: Number(fiscalYearText),
    startDate: date(h, 'startDate', 'header'),
    endDate: date(h, 'endDate', 'header'),
    currency: required(h, 'curCode', 'header'),
    dateCreated: optionalDate(h, 'dateCreated', 'header'),
    softwareDesc: textAt(h, 'softwareDesc'),
    softwareVersion: textAt(h, 'softwareVersion'),
  };
  if (header.startDate > header.endDate) throw new XafError('header: startDate ligt na endDate');
  if (header.currency !== 'EUR') throw new XafError(`Alleen auditfiles in euro worden ondersteund (curCode ${header.currency})`);

  const c = child(root, 'company');
  if (!c) throw new XafError('Het onderdeel company ontbreekt');
  const company: XafCompany = {
    name: textAt(c, 'companyName'),
    kvkNumber: textAt(c, 'Commercenr') ?? textAt(c, 'companyIdent'),
    vatId: textAt(c, 'taxRegIdent'),
    address: address(child(c, 'streetAddress')),
  };

  // ----- Ledger accounts -----
  const accounts: XafLedgerAccount[] = [];
  const accountIds = new Set<string>();
  for (const a of children(child(c, 'generalLedger'), 'ledgerAccount')) {
    const id = required(a, 'accID', 'grootboekrekening');
    if (accountIds.has(id)) throw new XafError(`Grootboekrekening ${id} komt twee keer voor`);
    accountIds.add(id);
    const tp = required(a, 'accTp', `grootboekrekening ${id}`);
    if (tp !== 'B' && tp !== 'P') throw new XafError(`Grootboekrekening ${id}: accTp moet B of P zijn`);
    // RGS: 4.0 has RGScode; 3.2 packages put it in leadCode or (Moneybird) leadReference.
    const rgsCode = ['RGScode', 'leadCode', 'leadReference'].map((n) => textAt(a, n)).find((v): v is string => v !== null && RGS_SHAPE.test(v)) ?? null;
    accounts.push({ id, description: textAt(a, 'accDesc') ?? id, kind: tp === 'B' ? 'balance' : 'profit_loss', rgsCode });
  }
  if (accounts.length === 0) throw new XafError('De auditfile bevat geen grootboekrekeningen');
  const knownAccount = (id: string, what: string) => {
    if (!accountIds.has(id)) throw new XafError(`${what}: onbekende grootboekrekening ${id}`);
  };

  // ----- VAT codes -----
  const vatCodes: XafVatCode[] = [];
  for (const v of children(child(c, 'vatCodes'), 'vatCode')) {
    const id = required(v, 'vatID', 'btw-code');
    if (vatCodes.some((x) => x.id === id)) throw new XafError(`Btw-code ${id} komt twee keer voor`);
    const payAccountId = textAt(v, 'vatToPayAccID');
    const claimAccountId = textAt(v, 'vatToClaimAccID');
    if (payAccountId) knownAccount(payAccountId, `btw-code ${id}`);
    if (claimAccountId) knownAccount(claimAccountId, `btw-code ${id}`);
    const description = textAt(v, 'vatDesc') ?? id;
    vatCodes.push({ id, description, payAccountId, claimAccountId, rubrics: rubricsOf(description) });
  }
  const vatIds = new Set(vatCodes.map((v) => v.id));

  // ----- Customers and suppliers -----
  const customersSuppliers: XafCustomerSupplier[] = [];
  for (const cs of children(child(c, 'customersSuppliers'), 'customerSupplier')) {
    const id = required(cs, 'custSupID', 'relatie');
    if (customersSuppliers.some((x) => x.id === id)) throw new XafError(`Relatie ${id} komt twee keer voor`);
    const tp = textAt(cs, 'custSupTp');
    customersSuppliers.push({
      id,
      name: textAt(cs, 'custSupName') ?? `Relatie ${id}`,
      contactPerson: textAt(cs, 'contact'),
      phone: textAt(cs, 'telephone'),
      email: textAt(cs, 'eMail'),
      kvkNumber: textAt(cs, 'commerceNr'),
      vatId: textAt(cs, 'taxRegIdent'),
      taxCountry: textAt(cs, 'taxRegistrationCountry'),
      type: tp === 'C' || tp === 'S' || tp === 'B' || tp === 'O' ? tp : null,
      address: address(child(cs, 'streetAddress') ?? child(cs, 'postalAddress')),
    });
  }
  const custSupIds = new Set(customersSuppliers.map((x) => x.id));

  // ----- Opening balance -----
  let opening: XafFile['opening'] = null;
  const ob = child(c, 'openingBalance');
  if (ob) {
    const lines: XafOpeningLine[] = children(ob, 'obLine').map((l, i) => {
      const what = `beginbalansregel ${i + 1}`;
      const accountId = required(l, 'accID', what);
      knownAccount(accountId, what);
      return { nr: textAt(l, 'nr'), accountId, amountCents: signed(parseXafAmount(textAt(l, 'amnt'), what), textAt(l, 'amntTp'), what) };
    });
    checkTotals(ob, lines.map((l) => l.amountCents), 'beginbalans');
    const sum = lines.reduce((a, l) => a + BigInt(l.amountCents), 0n);
    if (sum !== 0n) throw new XafError(`De beginbalans is niet in evenwicht (verschil ${sum} cent)`);
    // The opening balance is booked on the first day of the year, unless the file names a day inside it.
    const opBalDate = optionalDate(ob, 'opBalDate', 'beginbalans');
    const inside = opBalDate !== null && opBalDate >= header.startDate && opBalDate <= header.endDate;
    opening = { date: inside ? opBalDate : header.startDate, description: textAt(ob, 'opBalDesc'), lines };
  }

  // ----- Transactions -----
  const tr = child(c, 'transactions');
  const journals: XafJournal[] = [];
  const transactions: XafTransaction[] = [];
  const allAmounts: Cents[] = [];
  for (const j of children(tr, 'journal')) {
    const journalId = required(j, 'jrnID', 'dagboek');
    if (journals.some((x) => x.id === journalId)) throw new XafError(`Dagboek ${journalId} komt twee keer voor`);
    journals.push({ id: journalId, description: textAt(j, 'desc'), type: textAt(j, 'jrnTp') });
    for (const t of children(j, 'transaction')) {
      const nr = required(t, 'nr', `transactie in dagboek ${journalId}`);
      const what = `transactie ${nr} in dagboek ${journalId}`;
      const trDate = date(t, 'trDt', what);
      if (trDate < header.startDate || trDate > header.endDate) throw new XafError(`${what}: datum valt buiten het boekjaar`);
      const periodText = textAt(t, 'periodNumber');
      const lines: XafLine[] = children(t, 'trLine').map((l, i) => {
        const lw = `${what}, regel ${textAt(l, 'nr') ?? i + 1}`;
        const accountId = required(l, 'accID', lw);
        knownAccount(accountId, lw);
        const custSupId = textAt(l, 'custSupID');
        if (custSupId !== null && !custSupIds.has(custSupId)) throw new XafError(`${lw}: onbekende relatie ${custSupId}`);
        const vat = children(l, 'vat').map((v) => {
          const vatId = required(v, 'vatID', lw);
          if (!vatIds.has(vatId)) throw new XafError(`${lw}: onbekende btw-code ${vatId}`);
          const amountText = textAt(v, 'vatAmnt');
          return { vatId, rateBps: parsePercentBps(textAt(v, 'vatPerc')), amountCents: amountText === null ? null : signed(parseXafAmount(amountText, lw), textAt(v, 'vatAmntTp'), lw) };
        });
        const amountCents = signed(parseXafAmount(textAt(l, 'amnt'), lw), textAt(l, 'amntTp'), lw);
        allAmounts.push(amountCents);
        return { nr: textAt(l, 'nr'), accountId, docRef: textAt(l, 'docRef'), effDate: optionalDate(l, 'effDate', lw), description: textAt(l, 'desc'), amountCents, custSupId, vat };
      });
      if (lines.length === 0) throw new XafError(`${what} heeft geen regels`);
      const sum = lines.reduce((a, l) => a + BigInt(l.amountCents), 0n);
      if (sum !== 0n) throw new XafError(`${what} is niet in evenwicht (verschil ${sum} cent)`);
      transactions.push({ index: transactions.length, journalId, nr, description: textAt(t, 'desc'), period: periodText && /^\d+$/.test(periodText) ? Number(periodText) : null, date: trDate, lines });
    }
  }
  if (tr) checkTotals(tr, allAmounts, 'transacties');

  return { version, header, company, accounts, vatCodes, customersSuppliers, opening, journals, transactions };
}

/** linesCount, totalDebit and totalCredit (when present) must match the lines. */
function checkTotals(el: XmlElement, amounts: readonly Cents[], what: string) {
  const count = textAt(el, 'linesCount');
  if (count !== null && Number(count) !== amounts.length) throw new XafError(`${what}: aantal regels (${amounts.length}) wijkt af van linesCount (${count})`);
  const debit = amounts.reduce((a, v) => (v > 0 ? a + BigInt(v) : a), 0n);
  const credit = amounts.reduce((a, v) => (v < 0 ? a - BigInt(v) : a), 0n);
  const td = textAt(el, 'totalDebit');
  if (td !== null && BigInt(parseXafAmount(td, `${what} totalDebit`)) !== debit) throw new XafError(`${what}: totaal debet wijkt af van totalDebit`);
  const tc = textAt(el, 'totalCredit');
  if (tc !== null && BigInt(parseXafAmount(tc, `${what} totalCredit`)) !== credit) throw new XafError(`${what}: totaal credit wijkt af van totalCredit`);
  if (debit !== credit) throw new XafError(`${what}: totaal debet en credit zijn niet gelijk`);
}

// ===== Balances (kolommenbalans per XAF account) =====

export interface XafAccountBalance {
  accountId: string;
  openingCents: Cents;
  debitCents: Cents;
  creditCents: Cents;
  closingCents: Cents;
}

/**
 * Whether the file already holds the year-end closing of the previous package: revenue and expense accounts have
 * movements, all end at zero, and an entry on the last day touches them. That entry is imported as an ordinary
 * one, so the profit and loss of the year shows zero (B79).
 */
export function hasYearEndClosing(file: XafFile): boolean {
  const balances = accountBalances(file);
  const result = file.accounts.filter((a) => a.kind === 'profit_loss').map((a) => balances.get(a.id)!);
  if (!result.some((b) => b.debitCents !== 0 || b.creditCents !== 0) || result.some((b) => b.closingCents !== 0)) return false;
  const ids = new Set(result.map((b) => b.accountId));
  return file.transactions.some((t) => t.date === file.header.endDate && t.lines.some((l) => ids.has(l.accountId) && l.amountCents !== 0));
}

/** Opening balance, debit and credit movements and closing balance per account (all accounts). */
export function accountBalances(file: XafFile): Map<string, XafAccountBalance> {
  const out = new Map<string, XafAccountBalance>(file.accounts.map((a) => [a.id, { accountId: a.id, openingCents: 0, debitCents: 0, creditCents: 0, closingCents: 0 }]));
  for (const l of file.opening?.lines ?? []) out.get(l.accountId)!.openingCents += l.amountCents;
  for (const t of file.transactions) {
    for (const l of t.lines) {
      const b = out.get(l.accountId)!;
      if (l.amountCents > 0) b.debitCents += l.amountCents;
      else b.creditCents -= l.amountCents;
    }
  }
  for (const b of out.values()) b.closingCents = b.openingCents + b.debitCents - b.creditCents;
  return out;
}

/** Accounts with a non-zero opening balance or at least one transaction line. */
export function usedAccountIds(file: XafFile): Set<string> {
  const used = new Set<string>();
  for (const l of file.opening?.lines ?? []) if (l.amountCents !== 0) used.add(l.accountId);
  for (const t of file.transactions) for (const l of t.lines) if (l.amountCents !== 0 || l.vat.length) used.add(l.accountId);
  return used;
}

/** VAT codes that appear on at least one line, with the number of lines and the rates used. */
export function usedVatCodes(file: XafFile): Map<string, { lineCount: number; rates: number[] }> {
  const out = new Map<string, { lineCount: number; rates: number[] }>();
  for (const t of file.transactions) {
    for (const l of t.lines) {
      for (const v of l.vat) {
        const u = out.get(v.vatId) ?? { lineCount: 0, rates: [] };
        u.lineCount++;
        if (v.rateBps !== null && !u.rates.includes(v.rateBps)) u.rates.push(v.rateBps);
        out.set(v.vatId, u);
      }
    }
  }
  return out;
}

// ===== Mapping suggestions =====

export interface ChartAccount {
  code: string;
  name: string;
  type: AccountType;
  systemRole: SystemRole | null;
  /** Already the ledger account of a bank account here: not suggested for a bank account of the file (B64). */
  bankAccount?: boolean;
}

export type AccountSuggestion = { kind: 'existing'; code: string } | { kind: 'new'; code: string; name: string; type: AccountType };

/**
 * RGS prefixes (Referentie GrootboekSchema) to the standard chart (PLAN.md 6). Longest prefix wins.
 * Bank accounts (BLimBan) are handled separately: each gets its own ledger account.
 */
const RGS_RULES: [string, string][] = [
  ['BMvaObeCae', '0110'],
  ['BMvaObe', '0100'],
  ['BMvaBeiCae', '0130'],
  ['BMvaBei', '0120'],
  ['BMva', '0100'],
  ['BEivKapOnd', '0500'],
  ['BEivKapPrsOps', '0510'],
  ['BEivKapProOvp', '0520'],
  ['BEivKapProPri', '0530'],
  ['BEivKapPro', '0520'],
  ['BEiv', '0500'],
  ['BLimKru', '1090'],
  ['BLimKruSto', '1990'],
  ['BVorDeb', '1100'],
  ['BVor', '1190'],
  ['BSchBepBtwOlo', '1500'],
  ['BSchBepBtwVoo', '1400'],
  ['BSchBepBtw', '1550'],
  ['BSchCre', '1600'],
  ['BSch', '1690'],
  ['WOmzNoo', '8000'],
  ['WOmz', '8000'],
  ['WOvb', '8900'],
  ['WFbeWis', '4920'],
  ['WAfs', '4800'],
  ['WBedHui', '4100'],
  ['WBedKanKoa', '4210'],
  ['WBedKanTef', '4230'],
  ['WBedKanBoe', '4500'],
  ['WBedKan', '4200'],
  ['WBedVkk', '4300'],
  ['WBedTra', '4400'],
  ['WBedAdlBan', '4520'],
  ['WBedAdlBov', '4930'],
  ['WBed', '4900'],
];

/** Name patterns for accounts without (usable) RGS code. */
const NAME_RULES: [RegExp, string][] = [
  [/resultaat (openstaande|vorige|voorgaande) boekja/i, '0500'],
  [/^debiteuren$/i, '1100'],
  [/^crediteuren$/i, '1600'],
  [/te vorderen btw|voorbelasting/i, '1400'],
  [/te betalen btw/i, '1500'],
  [/kruispost/i, '1090'],
  [/vraagpost|te rubriceren|tussenrekening/i, '1990'],
];

const CODE_RE = /^[0-9A-Za-z.-]{1,10}$/;

/** The most specific RGS rule whose target exists in the chart. */
function ruleFor(rgs: string | null, exists: (code: string) => boolean): string | null {
  if (!rgs) return null;
  const fits = RGS_RULES.filter(([prefix, code]) => rgs.startsWith(prefix) && exists(code)).sort((a, b) => b[0].length - a[0].length);
  return fits[0]?.[1] ?? null;
}

/**
 * Suggests a target for every used account: an account of the chart by RGS code or name, and for
 * each bank account its own ledger account (the first one 1000, the next new ones 1010, 1020, ...).
 * Anything else becomes a new account with the XAF code and description.
 */
export function suggestAccountMapping(file: XafFile, chart: readonly ChartAccount[]): Map<string, AccountSuggestion> {
  const used = usedAccountIds(file);
  const balances = accountBalances(file);
  const byCode = new Map(chart.map((a) => [a.code, a]));
  const takenCodes = new Set(chart.map((a) => a.code));
  const out = new Map<string, AccountSuggestion>();
  const newCode = (wanted: string) => {
    let code = CODE_RE.test(wanted) ? wanted : '';
    for (let n = 1; !code || takenCodes.has(code); n++) code = `X${String(n).padStart(3, '0')}`;
    takenCodes.add(code);
    return code;
  };
  let bankUsed = false;
  for (const a of file.accounts) {
    if (!used.has(a.id)) continue;
    if (a.rgsCode?.startsWith('BLimBan')) {
      const bank = byCode.get('1000');
      if (!bankUsed && bank && bank.type === 'asset' && !bank.systemRole && !bank.bankAccount) {
        bankUsed = true;
        out.set(a.id, { kind: 'existing', code: '1000' });
        continue;
      }
      let n = 1010;
      while (takenCodes.has(String(n)) && n < 1090) n += 10;
      const code = n < 1090 ? String(n) : newCode(a.id);
      takenCodes.add(code);
      out.set(a.id, { kind: 'new', code, name: a.description.slice(0, 200), type: 'asset' });
      continue;
    }
    // A specific name ("Kruisposten", "Te rubriceren ...") says more than a broad RGS group.
    const target = NAME_RULES.find(([re, code]) => re.test(a.description) && byCode.has(code))?.[1] ?? ruleFor(a.rgsCode, (code) => byCode.has(code));
    if (target) {
      out.set(a.id, { kind: 'existing', code: target });
      continue;
    }
    const closing = balances.get(a.id)!.closingCents;
    const type: AccountType =
      a.kind === 'profit_loss'
        ? a.rgsCode?.startsWith('WOmz') || a.rgsCode?.startsWith('WOvb') || /omzet|opbrengst/i.test(a.description)
          ? 'revenue'
          : 'expense'
        : a.rgsCode?.startsWith('BEiv')
          ? 'equity'
          : a.rgsCode?.startsWith('BSch') || (!a.rgsCode && closing < 0)
            ? 'liability'
            : 'asset';
    out.set(a.id, { kind: 'new', code: newCode(a.id), name: a.description.slice(0, 200), type });
  }
  return out;
}

/** A valid IBAN (ISO 13616 mod-97), without spaces, upper case. */
export function isValidIban(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const numeric = `${iban.slice(4)}${iban.slice(0, 4)}`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  return BigInt(numeric) % 97n === 1n;
}

export interface XafBankAccount {
  accountId: string;
  iban: string;
  /** The description without the IBAN ("ING", "Revolut"), or null. */
  name: string | null;
}

/**
 * The bank accounts of the file: ledger accounts whose description holds a valid IBAN (Moneybird
 * writes "ING NL.."). The import links each to its mapped ledger account as a bank account, so a
 * later bank file of that IBAN lands on the account that holds its imported balance (B54).
 */
export function bankAccountsOf(file: XafFile): XafBankAccount[] {
  const out: XafBankAccount[] = [];
  for (const a of file.accounts) {
    const m = /\b([A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?)\b/.exec(a.description.toUpperCase());
    if (!m) continue;
    const iban = m[1]!.replace(/\s/g, '');
    if (!isValidIban(iban) || out.some((b) => b.iban === iban)) continue;
    const start = m.index;
    const name = `${a.description.slice(0, start)}${a.description.slice(start + m[0].length)}`.replace(/\s+/g, ' ').trim();
    out.push({ accountId: a.id, iban, name: name || null });
  }
  return out;
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

function rubricsOfCode(def: VatCodeDef): string[] {
  return [...new Set([def.baseRubric, def.vatRubric, def.deductionRubric].filter((r): r is AnyVatTag => r !== null))];
}

/**
 * Suggests our VAT code for every used XAF VAT code: same rubrics (from the "[NL/..]" tags in the
 * description) and same rate. When two codes fit (EU goods or services, both 4b), "goederen" in
 * the description picks goods, otherwise the first in the given order. Null when nothing fits.
 */
export function suggestVatCodeMapping(file: XafFile, codes: readonly VatCodeDef[]): Map<string, string | null> {
  const used = usedVatCodes(file);
  const out = new Map<string, string | null>();
  for (const v of file.vatCodes) {
    if (!used.has(v.id)) continue;
    const descRate = /(\d+(?:[.,]\d+)?)\s*%/.exec(v.description)?.[1];
    const rates = used.get(v.id)!.rates;
    const rate = rates.length === 1 ? rates[0]! : descRate ? Math.round(Number(descRate.replace(',', '.')) * 100) : null;
    const rubrics = [...new Set(v.rubrics)];
    if (rubrics.length === 0) {
      out.set(v.id, null);
      continue;
    }
    const fits = codes.filter((d) => sameSet(rubricsOfCode(d), rubrics) && (rate === null || d.rateBps === rate || (d.mechanism === 'none' && rate === 0)));
    const goods = /goederen|goods/i.test(v.description);
    const services = /dienst|service/i.test(v.description);
    const pick = fits.find((d) => (goods && /goederen/i.test(d.name)) || (services && /dienst/i.test(d.name))) ?? fits[0];
    out.set(v.id, pick?.code ?? null);
  }
  return out;
}

// ===== Mapping onto the administration =====

export interface ImportMapping {
  /** XAF account id to a target account key (the service uses ledger account ids). */
  accounts: ReadonlyMap<string, string>;
  /** System role of each target account key (debtors, creditors, vat_payable, ...). */
  targetRoles: ReadonlyMap<string, SystemRole | null>;
  /** Type of each target account key (asset, ..., expense); used to check balance versus profit and loss. */
  targetTypes: ReadonlyMap<string, AccountType>;
  /** XAF VAT code id to our VAT code. */
  vatCodes: ReadonlyMap<string, VatCodeDef>;
}

export interface MappingProblem {
  code: 'account_unmapped' | 'vat_code_unmapped' | 'vat_account_role' | 'vat_line_not_found' | 'vat_line_deviates' | 'vat_without_lines' | 'vat_multiple_codes' | 'account_kind' | 'control_account_role';
  message: string;
}

const roleOf = (m: ImportMapping, xafAccountId: string) => m.targetRoles.get(m.accounts.get(xafAccountId) ?? '') ?? null;

/** Checks that every used account and VAT code is mapped. Empty means the mapping is complete. */
export function validateMapping(file: XafFile, mapping: ImportMapping): MappingProblem[] {
  const problems: MappingProblem[] = [];
  for (const id of usedAccountIds(file)) {
    if (!mapping.accounts.has(id)) problems.push({ code: 'account_unmapped', message: `Grootboekrekening ${id} is niet gekoppeld.` });
  }
  for (const id of usedVatCodes(file).keys()) {
    if (!mapping.vatCodes.has(id)) problems.push({ code: 'vat_code_unmapped', message: `Btw-code ${id} is niet gekoppeld.` });
  }
  if (problems.length) return problems;
  problems.push(...kindProblems(file, mapping));
  if (problems.length) return problems;
  try {
    for (const t of file.transactions) vatTags(file, t, mapping);
  } catch (e) {
    if (e instanceof XafMappingError) return [e.problem];
    throw e;
  }
  return [];
}

const PROFIT_LOSS_TYPES = new Set<AccountType>(['revenue', 'expense']);
/** RGS prefixes of the control accounts (debtors, creditors) in an auditfile. */
const CONTROL_RGS: [string, 'debtors' | 'creditors'][] = [
  ['BVorDeb', 'debtors'],
  ['BSchCre', 'creditors'],
];

/**
 * The kind of every used account must stay the same (B51): a profit-and-loss account of the file on a
 * balance sheet account of ours (or the reverse) would change the result without anyone noticing,
 * and a debtors or creditors account of the file must land on Debiteuren or Crediteuren, or no open
 * items would be imported.
 */
function kindProblems(file: XafFile, mapping: ImportMapping): MappingProblem[] {
  const problems: MappingProblem[] = [];
  const used = usedAccountIds(file);
  for (const a of file.accounts) {
    if (!used.has(a.id)) continue;
    const target = mapping.accounts.get(a.id);
    const type = target ? mapping.targetTypes.get(target) : undefined;
    if (type && PROFIT_LOSS_TYPES.has(type) !== (a.kind === 'profit_loss')) {
      problems.push({
        code: 'account_kind',
        message: `Grootboekrekening ${a.id} is een ${a.kind === 'profit_loss' ? 'resultaatrekening' : 'balansrekening'} in de auditfile en moet op een ${a.kind === 'profit_loss' ? 'omzet- of kostenrekening' : 'balansrekening'} komen.`,
      });
    }
    const control = CONTROL_RGS.find(([prefix]) => a.rgsCode?.startsWith(prefix))?.[1];
    if (control && roleOf(mapping, a.id) !== control) {
      problems.push({ code: 'control_account_role', message: `Grootboekrekening ${a.id} is ${control === 'debtors' ? 'Debiteuren' : 'Crediteuren'} in de auditfile en moet op ${control === 'debtors' ? 'Debiteuren' : 'Crediteuren'} komen, anders worden de openstaande posten niet overgenomen.` });
    }
  }
  return problems;
}

export class XafMappingError extends Error {
  constructor(public readonly problem: MappingProblem) {
    super(problem.message);
  }
}

interface VatTag {
  vatCode: string;
  vatRubric: AnyVatTag | null;
  vatComponent: 'base' | 'vat' | null;
  /** A VAT line of a charged code: VAT that is on the document. */
  charged: boolean;
}

/**
 * VAT tags for the lines of one transaction (by line index). A line with <vat> is the base line:
 * it gets the code and its base rubric. The VAT amounts are found on the VAT accounts of the XAF code
 * (vatToPayAccID, vatToClaimAccID): per account the expected amount, the sum of the <vat> amounts
 * (or, when the file has no vatAmnt, the rate of our code over the base, B8 rounding).
 * charged sales: payable (VAT rubric); charged purchase: receivable (5b); reverse charge: both.
 *
 * <vatAmnt> is the VAT computed over the line, while the VAT line holds the VAT of the document
 * (Moneybird: a supplier may round differently). The journal keeps the amount of the VAT line, never
 * <vatAmnt> (B34). Matching, per expected amount (B52):
 * 1. the line on that account with the same sign closest to it, at most one cent per base line away;
 *    when several expected amounts compete, the closest pairs are taken first (so two reverse-charge
 *    codes on one account cannot swap);
 * 2. else all remaining lines with that sign on the account, when together they are that close
 *    (the document has its VAT in more than one line);
 * 3. else the only remaining line with that sign on the account, whatever its amount (VAT changed by
 *    hand on the document), with a note for the preview;
 * 4. else the import is refused: the VAT is not in the transaction.
 * A line with more than one VAT code cannot be one journal line with one code, and is refused.
 */
function vatTags(file: XafFile, t: XafTransaction, mapping: ImportMapping, notes?: string[]): Map<number, VatTag> {
  const tags = new Map<number, VatTag>();
  type Expected = { accountId: string; role: 'vat_payable' | 'vat_receivable'; def: VatCodeDef; rubric: AnyVatTag | null; amount: bigint; baseLines: number };
  const expected = new Map<string, Expected>();
  const what = `transactie ${t.nr} in dagboek ${t.journalId}`;
  t.lines.forEach((l, i) => {
    if (l.vat.length === 0) return;
    if (new Set(l.vat.map((v) => v.vatId)).size > 1) {
      throw new XafMappingError({ code: 'vat_multiple_codes', message: `Een regel van ${what} heeft meer dan één btw-code; dat kan Daelder niet als één journaalregel overnemen.` });
    }
    const def = mapping.vatCodes.get(l.vat[0]!.vatId)!;
    tags.set(i, { vatCode: def.code, vatRubric: def.baseRubric, vatComponent: def.baseRubric ? 'base' : null, charged: false });
    for (const v of l.vat) {
      const x = file.vatCodes.find((c) => c.id === v.vatId)!;
      // Without vatAmnt: our rate over the base line, rounded half away from zero (B8), same sign as the base.
      const vatAmount = v.amountCents ?? vatOnBase(l.amountCents, def.rateBps);
      const add = (side: 'pay' | 'claim', amount: number, rubric: AnyVatTag | null) => {
        if (amount === 0) return;
        const accountId = side === 'pay' ? x.payAccountId : x.claimAccountId;
        const role = side === 'pay' ? 'vat_payable' : 'vat_receivable';
        if (!accountId) throw new XafMappingError({ code: 'vat_line_not_found', message: `Btw-code ${x.id} heeft geen ${side === 'pay' ? 'af te dragen' : 'te vorderen'} btw-rekening (${what}).` });
        const key = `${accountId}|${def.code}|${rubric}`;
        const e = expected.get(key) ?? { accountId, role, def, rubric, amount: 0n, baseLines: 0 };
        e.amount += BigInt(amount);
        e.baseLines++;
        expected.set(key, e);
      };
      if (def.mechanism === 'charged') {
        if (def.direction === 'sales') add('pay', vatAmount, def.vatRubric);
        else add('claim', vatAmount, def.deductionRubric);
      } else if (def.mechanism === 'reverse_charge') {
        add('claim', vatAmount, def.deductionRubric);
        add('pay', -vatAmount, def.vatRubric);
      } else if (v.amountCents !== null && v.amountCents !== 0) {
        throw new XafMappingError({ code: 'vat_without_lines', message: `Btw-code ${x.id} is gekoppeld aan ${def.code} zonder btw, maar ${what} heeft btw.` });
      }
    }
  });
  const open = [...expected.values()].filter((e) => e.amount !== 0n);
  for (const e of open) {
    if (e.rubric && roleOf(mapping, e.accountId) !== e.role) {
      throw new XafMappingError({
        code: 'vat_account_role',
        message: `Grootboekrekening ${e.accountId} moet gekoppeld zijn aan ${e.role === 'vat_payable' ? 'Te betalen btw' : 'Te vorderen btw'}, want daar staat de btw van ${e.def.code}.`,
      });
    }
  }
  const tag = (i: number, e: Expected) => tags.set(i, { vatCode: e.def.code, vatRubric: e.rubric, vatComponent: e.rubric ? 'vat' : null, charged: e.def.mechanism === 'charged' });
  const candidates = (e: Expected) =>
    t.lines.flatMap((l, i) => (!tags.has(i) && l.accountId === e.accountId && l.vat.length === 0 && l.amountCents !== 0 && BigInt(l.amountCents) > 0n === e.amount > 0n ? [i] : []));
  const abs = (n: bigint) => (n < 0n ? -n : n);
  // 1. Closest single lines, globally closest pairs first.
  const pairs = open.flatMap((e, k) => candidates(e).map((i) => ({ k, i, diff: abs(BigInt(t.lines[i]!.amountCents) - e.amount) })).filter((p) => p.diff <= BigInt(e.baseLines)));
  pairs.sort((x, y) => (x.diff === y.diff ? x.k - y.k || x.i - y.i : x.diff < y.diff ? -1 : 1));
  const done = new Set<number>();
  for (const p of pairs) {
    if (done.has(p.k) || tags.has(p.i)) continue;
    tag(p.i, open[p.k]!);
    done.add(p.k);
  }
  open.forEach((e, k) => {
    if (done.has(k)) return;
    const rest = candidates(e);
    const sum = rest.reduce((a, i) => a + BigInt(t.lines[i]!.amountCents), 0n);
    if (rest.length > 1 && abs(sum - e.amount) <= BigInt(e.baseLines)) {
      // 2. The VAT of the document in several lines.
      for (const i of rest) tag(i, e);
    } else if (rest.length === 1) {
      // 3. The only VAT line on the account, with a different amount: the document's VAT is leading, as
      // long as it is plausibly the same VAT (B63): at most EUR 0,50 or 5% of the expected VAT off.
      const found = BigInt(t.lines[rest[0]!]!.amountCents);
      const limit = abs(e.amount) / 20n > 50n ? abs(e.amount) / 20n : 50n;
      if (abs(found - e.amount) > limit) {
        throw new XafMappingError({
          code: 'vat_line_deviates',
          message: `De btw-regel van ${what} op rekening ${e.accountId} (${formatEuro(Number(abs(found)))}) wijkt te veel af van de btw van ${e.def.code} (${formatEuro(Number(abs(e.amount)))}). Controleer de boeking in het vorige pakket.`,
        });
      }
      tag(rest[0]!, e);
      notes?.push(`De btw van ${what} (${e.def.code}) wijkt ${abs(BigInt(t.lines[rest[0]!]!.amountCents) - e.amount)} cent af van de berekende btw; de btw-regel van de boeking is overgenomen.`);
    } else {
      throw new XafMappingError({ code: 'vat_line_not_found', message: `De btw van ${what} staat niet als regel op rekening ${e.accountId}.` });
    }
  });
  return tags;
}

/** Notes about VAT lines that were matched on the only line of their account (step 3 above). */
export function vatNotes(file: XafFile, mapping: ImportMapping): string[] {
  const notes: string[] = [];
  for (const t of file.transactions) vatTags(file, t, mapping, notes);
  return notes;
}

// ===== Open items =====

export type OpenItemSide = 'debtors' | 'creditors';

export interface XafOpenItem {
  /** Stable key: "opening:<side>" or "tx:<transaction index>:<line index>". */
  ref: string;
  side: OpenItemSide;
  contactRef: string | null;
  date: string;
  /** The document number: the description of the line on debtors or creditors, else docRef. */
  number: string;
  journalId: string | null;
  transactionNr: string | null;
  /** In journal sign: debtors positive, creditors negative for an invoice. */
  originalCents: Cents;
  openCents: Cents;
  /** Charged VAT of the document (positive for an invoice), and the amount excluding it. */
  vatCents: Cents;
  subtotalCents: Cents;
  vatByCode: { vatCode: string; baseCents: Cents; vatCents: Cents }[];
}

export interface OpenItemsResult {
  items: XafOpenItem[];
  /** Per line key ("tx:i:j" or "opening:<side>:<k>"): the parts allocated to open items. */
  allocations: Map<string, { ref: string; amountCents: Cents }[]>;
  /** Payments that exceed everything of their relation (prepayments): not an open item. */
  unallocated: { side: OpenItemSide; contactRef: string | null; amountCents: Cents }[];
}

interface Doc {
  ref: string;
  contact: string;
  date: string;
  order: number;
  remaining: bigint;
  /** Lines that make up the document, in journal sign. */
  lineKeys: { key: string; amount: bigint }[];
  /** Parts of payment lines allocated to this document, in journal sign. */
  payments: { lineKey: string; amount: bigint }[];
}

interface Payment {
  key: string;
  contact: string;
  date: string;
  order: number;
  left: bigint;
}

const byDate = (a: { date: string; order: number }, b: { date: string; order: number }) => (a.date === b.date ? a.order - b.order : a.date < b.date ? -1 : 1);

/**
 * Open debtors and creditors at the end of the year. An auditfile does not link a payment to its
 * invoice, so payments are allocated per relation by this rule (B35, refined in B50):
 * 1. a payment of exactly the open amount of a document of the same relation pays that document: the
 *    oldest such document dated on or before the payment, else the nearest one after it (paid by card
 *    or in advance, the invoice dated later);
 * 2. other payments, in date order, pay the documents of the relation dated on or before the
 *    payment, oldest first, and then the opening balance (which has no relation in an auditfile);
 * 3. what is left is a prepayment and pays later documents of the relation, oldest first.
 * Lines that increase the balance are documents, lines that decrease it are payments (a credit
 * note counts as a payment). What a relation paid beyond everything stays unallocated. An opening
 * balance on the wrong side (a debit on creditors: a prepayment or credit note open at the start)
 * is not a document: it stays unallocated, without relation (B53).
 */
export function deriveOpenItems(file: XafFile, mapping: ImportMapping): OpenItemsResult {
  const items: XafOpenItem[] = [];
  const allocations = new Map<string, { ref: string; amountCents: Cents }[]>();
  const unallocated: OpenItemsResult['unallocated'] = [];
  const tagsByTx = new Map(file.transactions.map((t) => [t.index, vatTags(file, t, mapping)]));
  for (const side of ['debtors', 'creditors'] as const) {
    const sign = side === 'debtors' ? 1n : -1n;
    const onSide = (accountId: string) => roleOf(mapping, accountId) === side;
    const openingLines = (file.opening?.lines ?? []).map((l, k) => ({ key: `opening:${side}:${k}`, l })).filter(({ l }) => l.amountCents !== 0 && onSide(l.accountId));
    const openingTotal = openingLines.reduce((a, { l }) => a + BigInt(l.amountCents) * sign, 0n);
    const opening: Doc = { ref: `opening:${side}`, contact: '', date: file.opening?.date ?? file.header.startDate, order: -1, remaining: openingTotal > 0n ? openingTotal : 0n, lineKeys: openingLines.map(({ key, l }) => ({ key, amount: BigInt(l.amountCents) })), payments: [] };
    if (openingTotal < 0n) unallocated.push({ side, contactRef: null, amountCents: Number(openingTotal * sign) });
    const docs: Doc[] = [];
    const payments: Payment[] = [];
    const where = new Map<string, { t: XafTransaction; j: number }>();
    for (const t of file.transactions) {
      t.lines.forEach((l, j) => {
        if (l.amountCents === 0 || !onSide(l.accountId)) return;
        const key = `tx:${t.index}:${j}`;
        const amount = BigInt(l.amountCents) * sign;
        const order = t.index * 10000 + j;
        where.set(key, { t, j });
        if (amount > 0n) docs.push({ ref: key, contact: l.custSupId ?? '', date: t.date, order, remaining: amount, lineKeys: [{ key, amount: BigInt(l.amountCents) }], payments: [] });
        else payments.push({ key, contact: l.custSupId ?? '', date: t.date, order, left: -amount });
      });
    }
    docs.sort(byDate);
    payments.sort(byDate);
    const pay = (p: Payment, doc: Doc, amount: bigint) => {
      if (amount <= 0n) return;
      doc.remaining -= amount;
      p.left -= amount;
      doc.payments.push({ lineKey: p.key, amount: -amount * sign });
    };
    const days = (from: string, to: string) => Math.abs(Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000));
    // 1. Exact amounts: the oldest unpaid document on or before the payment; else the nearest later one.
    for (const p of payments) {
      const exact = docs.filter((d) => d.contact === p.contact && d.remaining === p.left && d.payments.length === 0);
      const earlier = exact.find((d) => d.date <= p.date);
      const later = exact.filter((d) => d.date > p.date).sort((a, b) => days(p.date, a.date) - days(p.date, b.date) || byDate(a, b))[0];
      const doc = earlier ?? later;
      if (doc) pay(p, doc, p.left);
    }
    // 2. Earlier documents of the relation, then the opening balance.
    for (const p of payments) {
      for (const d of docs) {
        if (p.left === 0n) break;
        if (d.contact === p.contact && d.date <= p.date && d.remaining > 0n) pay(p, d, p.left < d.remaining ? p.left : d.remaining);
      }
      if (p.left > 0n && opening.remaining > 0n) pay(p, opening, p.left < opening.remaining ? p.left : opening.remaining);
    }
    // 3. Prepayments pay later documents.
    for (const p of payments) {
      for (const d of docs) {
        if (p.left === 0n) break;
        if (d.contact === p.contact && d.remaining > 0n) pay(p, d, p.left < d.remaining ? p.left : d.remaining);
      }
      if (p.left > 0n) unallocated.push({ side, contactRef: p.contact || null, amountCents: Number(-p.left * sign) });
    }

    for (const doc of [opening, ...docs]) {
      if (doc.remaining === 0n) continue;
      for (const lk of doc.lineKeys) allocations.set(lk.key, [...(allocations.get(lk.key) ?? []), { ref: doc.ref, amountCents: Number(lk.amount) }]);
      for (const p of doc.payments) allocations.set(p.lineKey, [...(allocations.get(p.lineKey) ?? []), { ref: doc.ref, amountCents: Number(p.amount) }]);
      if (doc === opening) {
        items.push({ ref: doc.ref, side, contactRef: null, date: doc.date, number: `Beginbalans ${file.header.fiscalYear}`, journalId: null, transactionNr: null, originalCents: Number(openingTotal * sign), openCents: Number(doc.remaining * sign), vatCents: 0, subtotalCents: Number(openingTotal), vatByCode: [] });
        continue;
      }
      const { t, j } = where.get(doc.ref)!;
      const line = t.lines[j]!;
      const total = BigInt(line.amountCents) * sign;
      const controlLines = t.lines.filter((l) => l.amountCents !== 0 && onSide(l.accountId)).length;
      const vatByCode = controlLines === 1 ? documentVat(t, tagsByTx.get(t.index)!, side) : [];
      const vat = vatByCode.reduce((a, v) => a + BigInt(v.vatCents), 0n);
      items.push({
        ref: doc.ref,
        side,
        contactRef: line.custSupId,
        date: t.date,
        number: (line.description ?? line.docRef ?? `${t.journalId}-${t.nr}`).slice(0, 100),
        journalId: t.journalId,
        transactionNr: t.nr,
        originalCents: line.amountCents,
        openCents: Number(doc.remaining * sign),
        vatCents: Number(vat),
        subtotalCents: Number(total - vat),
        vatByCode,
      });
    }
  }
  items.sort((a, b) => (a.date === b.date ? (a.ref < b.ref ? -1 : 1) : a.date < b.date ? -1 : 1));
  return { items, allocations, unallocated };
}

/**
 * Per VAT code on a document: the base (lines with that code) and the VAT that is charged on the
 * document (the tagged VAT lines of charged codes), positive for an invoice.
 */
function documentVat(t: XafTransaction, tags: Map<number, VatTag>, side: OpenItemSide) {
  const sign = side === 'debtors' ? -1n : 1n;
  const per = new Map<string, { base: bigint; vat: bigint }>();
  t.lines.forEach((l, i) => {
    const tag = tags.get(i);
    if (!tag) return;
    const p = per.get(tag.vatCode) ?? { base: 0n, vat: 0n };
    if (l.vat.length > 0) p.base += BigInt(l.amountCents) * sign;
    else if (tag.charged) p.vat += BigInt(l.amountCents) * sign;
    per.set(tag.vatCode, p);
  });
  return [...per].map(([vatCode, p]) => ({ vatCode, baseCents: Number(p.base), vatCents: Number(p.vat) }));
}

// ===== Journal entries =====

export interface ImportLine extends JournalLineDraft {
  /** XAF custSupID of the line, or null. */
  contactRef: string | null;
  /** The open item (ref of XafOpenItem) this line belongs to, or null. */
  openItemRef: string | null;
}

export interface ImportEntry {
  kind: 'opening_balance' | 'transaction';
  date: string;
  description: string;
  journalId: string | null;
  transactionNr: string | null;
  lines: ImportLine[];
}

function splitLine(base: Omit<ImportLine, 'amountCents' | 'openItemRef'>, amountCents: Cents, parts: { ref: string; amountCents: Cents }[] | undefined): ImportLine[] {
  const out: ImportLine[] = [];
  let rest = BigInt(amountCents);
  for (const p of parts ?? []) {
    out.push({ ...base, amountCents: p.amountCents, openItemRef: p.ref });
    rest -= BigInt(p.amountCents);
  }
  if (rest !== 0n) out.push({ ...base, amountCents: Number(rest), openItemRef: null });
  return out;
}

const entryDescription = (s: string | null | undefined, fallback: string) => {
  const d = (s ?? '').trim().slice(0, 500);
  return d || fallback;
};

/**
 * The opening balance as one entry (zero lines dropped), or null when it is empty. Lines on debtors
 * or creditors carry the open item they belong to.
 */
export function buildOpeningEntry(file: XafFile, mapping: ImportMapping, open: OpenItemsResult): ImportEntry | null {
  if (!file.opening) return null;
  const lines: ImportLine[] = [];
  file.opening.lines.forEach((l, k) => {
    if (l.amountCents === 0) return;
    const accountId = mapping.accounts.get(l.accountId);
    if (!accountId) throw new XafMappingError({ code: 'account_unmapped', message: `Grootboekrekening ${l.accountId} is niet gekoppeld.` });
    const role = roleOf(mapping, l.accountId);
    const parts = role === 'debtors' || role === 'creditors' ? open.allocations.get(`opening:${role}:${k}`) : undefined;
    lines.push(...splitLine({ accountId, description: null, contactRef: null }, l.amountCents, parts));
  });
  if (lines.length === 0) return null;
  const errors = validateJournalLines(lines);
  if (errors.length) throw new XafError(`De beginbalans is na koppeling geen geldige journaalpost: ${errors.map((e) => e.code).join(', ')}`);
  return { kind: 'opening_balance', date: file.opening.date, description: entryDescription(file.opening.description, `Beginbalans ${file.header.fiscalYear}`), journalId: null, transactionNr: null, lines };
}

/**
 * One entry per transaction with at least one non-zero line, with VAT codes and rubrics on the
 * lines and the open item references on debtors and creditors.
 */
export function buildTransactionEntries(file: XafFile, mapping: ImportMapping, open: OpenItemsResult): ImportEntry[] {
  const entries: ImportEntry[] = [];
  for (const t of file.transactions) {
    const tags = vatTags(file, t, mapping);
    const lines: ImportLine[] = [];
    t.lines.forEach((l, j) => {
      if (l.amountCents === 0) return;
      const accountId = mapping.accounts.get(l.accountId);
      if (!accountId) throw new XafMappingError({ code: 'account_unmapped', message: `Grootboekrekening ${l.accountId} is niet gekoppeld.` });
      const tag = tags.get(j);
      const base = {
        accountId,
        description: l.description?.slice(0, 500) ?? null,
        contactRef: l.custSupId,
        vatCode: tag?.vatCode ?? null,
        vatRubric: tag?.vatRubric ?? null,
        vatComponent: tag?.vatComponent ?? null,
      };
      lines.push(...splitLine(base, l.amountCents, open.allocations.get(`tx:${t.index}:${j}`)));
    });
    if (lines.length === 0) continue;
    const errors = validateJournalLines(lines);
    if (errors.length) throw new XafError(`Transactie ${t.nr} in dagboek ${t.journalId} is na koppeling geen geldige journaalpost: ${errors.map((e) => e.code).join(', ')}`);
    const journal = file.journals.find((j) => j.id === t.journalId);
    entries.push({
      kind: 'transaction',
      date: t.date,
      description: entryDescription(t.description, `${journal?.description ?? t.journalId} ${t.nr}`),
      journalId: t.journalId,
      transactionNr: t.nr,
      lines,
    });
  }
  return entries;
}
