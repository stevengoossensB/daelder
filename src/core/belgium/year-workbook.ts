import type { Cents } from '../money';
import type { VatComponent } from '../vat';
import { gridContributions } from './grids';
import type { Cell, Sheet } from './xlsx-writer';

/** The books of one year as the sheets of an Excel workbook (docs/beslissingen-belgie.md BE82). */

export interface WorkbookLine {
  entryNo: number;
  date: string;
  source: string;
  entryDescription: string;
  accountId: string;
  description: string | null;
  /** Debit positive. */
  amountCents: Cents;
  vatCode: string | null;
  vatRubric: string | null;
  vatComponent: string | null;
  contactId: string | null;
  documentNumber: string | null;
}

export interface WorkbookBooks {
  year: number;
  accounts: readonly { id: string; code: string; name: string; systemRole: string | null }[];
  contacts: readonly { id: string; name: string; address: string; country: string; vatId: string | null; enterpriseNumber: string | null }[];
  /** Every line up to and including 31 December, in the order of the journal. */
  lines: readonly WorkbookLine[];
}

const money = (cents: Cents): Cell => ({ cents });
/** The grids of the VAT return a line counts in, such as "81, 87". */
const gridsOf = (l: WorkbookLine, accountCode: string): string =>
  Object.keys(gridContributions({ amountCents: l.amountCents, vatRubric: l.vatRubric, vatComponent: l.vatComponent as VatComponent | null, accountCode } as Parameters<typeof gridContributions>[0])).join(', ');
/** Debit and credit in a column each; the other one stays empty. */
const sides = (cents: Cents): [Cell, Cell] => (cents < 0 ? [null, money(-cents)] : [money(cents), null]);

export function yearSheets(books: WorkbookBooks): Sheet[] {
  const [first, last] = [`${books.year}-01-01`, `${books.year}-12-31`];
  const lines = books.lines.filter((l) => l.date <= last);
  const accounts = new Map(books.accounts.map((a) => [a.id, a]));
  const contacts = new Map(books.contacts.map((c) => [c.id, c]));
  const contactName = (id: string | null) => (id ? (contacts.get(id)?.name ?? '') : '');
  const perAccount = new Map<string, WorkbookLine[]>();
  for (const l of lines) {
    const own = perAccount.get(l.accountId);
    if (own) own.push(l);
    else perAccount.set(l.accountId, [l]);
  }
  const used = [...perAccount]
    .map(([id, own]) => {
      const account = accounts.get(id);
      if (!account) throw new Error(`Unknown ledger account ${id}`);
      const inYear = own.filter((l) => l.date >= first);
      const total = (ls: readonly WorkbookLine[]) => ls.reduce((n, l) => n + l.amountCents, 0);
      const opening = total(own) - total(inYear);
      const debit = total(inYear.filter((l) => l.amountCents > 0));
      const credit = -total(inYear.filter((l) => l.amountCents < 0));
      return { account, inYear, opening, debit, credit, closing: opening + debit - credit };
    })
    .filter((a) => a.opening !== 0 || a.debit !== 0 || a.credit !== 0)
    .sort((a, b) => (a.account.code < b.account.code ? -1 : 1));

  const sum = (f: (a: (typeof used)[number]) => Cents) => used.reduce((n, a) => n + f(a), 0);
  const trialBalance: Cell[][] = used.map((a) => [a.account.code, a.account.name, money(a.opening), money(a.debit), money(a.credit), money(a.closing)]);
  trialBalance.push(['', 'Totaal', money(sum((a) => a.opening)), money(sum((a) => a.debit)), money(sum((a) => a.credit)), money(sum((a) => a.closing))]);

  const ledger: Cell[][] = [];
  for (const a of used) {
    let balance = a.opening;
    ledger.push([a.account.code, a.account.name, { date: first }, null, 'Beginsaldo', '', '', null, null, money(balance)]);
    for (const l of a.inYear) {
      balance += l.amountCents;
      ledger.push([a.account.code, a.account.name, { date: l.date }, { integer: l.entryNo }, l.description ?? l.entryDescription, l.documentNumber, contactName(l.contactId), ...sides(l.amountCents), money(balance)]);
    }
  }

  const journal: Cell[][] = lines
    .filter((l) => l.date >= first)
    .map((l) => {
      const account = accounts.get(l.accountId)!;
      return [{ integer: l.entryNo }, { date: l.date }, l.source, l.entryDescription, account.code, account.name, l.description, l.documentNumber, contactName(l.contactId), l.vatCode, gridsOf(l, account.code), ...sides(l.amountCents)];
    });

  /** Customers or suppliers with their balance; the last rows make the sheet add up to the ledger account. */
  const relations = (name: string, role: string): Sheet => {
    const own = new Map<string | null, { opening: Cents; closing: Cents }>();
    for (const l of lines) {
      if (accounts.get(l.accountId)!.systemRole !== role) continue;
      const key = l.contactId && contacts.has(l.contactId) ? l.contactId : null;
      const t = own.get(key) ?? { opening: 0, closing: 0 };
      own.set(key, { opening: t.opening + (l.date < first ? l.amountCents : 0), closing: t.closing + l.amountCents });
    }
    const rows: Cell[][] = [...own]
      .filter(([id]) => id !== null)
      .map(([id, t]) => ({ c: contacts.get(id!)!, t }))
      .sort((a, b) => a.c.name.localeCompare(b.c.name, 'nl'))
      .map(({ c, t }) => [c.name, c.address, c.country, c.vatId, c.enterpriseNumber, money(t.opening), money(t.closing)]);
    const rest = own.get(null);
    if (rest) rows.push(['Zonder relatie', '', '', '', '', money(rest.opening), money(rest.closing)]);
    const all = [...own.values()];
    rows.push(['Totaal', '', '', '', '', money(all.reduce((n, t) => n + t.opening, 0)), money(all.reduce((n, t) => n + t.closing, 0))]);
    return { name, widths: [36, 44, 8, 18, 18, 16, 16], rows: [['Naam', 'Adres', 'Land', 'Btw-nummer', 'Ondernemingsnummer', 'Beginsaldo', 'Eindsaldo'], ...rows] };
  };

  return [
    { name: 'Kolommenbalans', widths: [12, 44, 16, 16, 16, 16], rows: [['Rekening', 'Naam', 'Beginsaldo', 'Debet', 'Credit', 'Eindsaldo'], ...trialBalance] },
    { name: 'Grootboek', widths: [12, 36, 12, 10, 44, 18, 30, 16, 16, 16], rows: [['Rekening', 'Naam', 'Datum', 'Boeking', 'Omschrijving', 'Stuk', 'Relatie', 'Debet', 'Credit', 'Saldo'], ...ledger] },
    { name: 'Journaal', widths: [10, 12, 18, 44, 12, 36, 44, 18, 30, 10, 10, 16, 16], rows: [['Boeking', 'Datum', 'Soort', 'Omschrijving', 'Rekening', 'Naam', 'Regel', 'Stuk', 'Relatie', 'Btw-code', 'Rooster', 'Debet', 'Credit'], ...journal] },
    relations('Klanten', 'debtors'),
    relations('Leveranciers', 'creditors'),
  ];
}
