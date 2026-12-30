import { continuityWarning } from './bank-statement';
import { type Cents, formatEuro } from './money';

/**
 * What is still missing in the books of a year (docs/beslissingen-belgie.md BE32; for a Dutch and a Belgian
 * administration). Pure functions: the service reads the facts from the journal and the source tables. A `todo` has
 * to change before the year can be closed or is plainly unfinished; a `check` can be right, and then the user explains it.
 */

export const YEAR_STEPS = ['bank', 'documents', 'accounts', 'year_end', 'vat', 'close'] as const;
export type YearStep = (typeof YEAR_STEPS)[number];

export const STEP_TITLES: Record<YearStep, string> = {
  bank: 'Bank',
  documents: 'Bonnen en facturen',
  accounts: 'Tussenrekeningen',
  year_end: 'Boekingen op het jaareinde',
  vat: 'Btw',
  close: 'Jaar afsluiten',
};

export interface Finding {
  /** The same finding has the same key on the next day. */
  key: string;
  step: YearStep;
  severity: 'todo' | 'check';
  message: string;
  /** What the finding is about; an explanation counts for these facts only. */
  fingerprint: string;
  /** The screen that fixes it. */
  href: string;
}

export interface BankFacts {
  id: string;
  name: string;
  /** Unprocessed transactions dated in the year. */
  unprocessed: number;
  /** Months of the year, 1 to 12, with a transaction or inside the period of an import. */
  months: number[];
  /** The first day the account has data; null without any. */
  firstDay: string | null;
  archived: boolean;
  /** Imports with an opening balance, by start date, with the sum of the transactions stored until the next one starts. */
  imports: { periodStart: string; openingBalanceCents: Cents | null; storedUntilNextCents: Cents }[];
}

export interface YearFacts {
  year: number;
  today: string;
  /** Nothing before this date belongs to these books; null when nothing is booked and no start is set. */
  bookkeepingStart: string | null;
  bank: BankFacts[];
  /** Transactions booked as costs without a purchase document. */
  withoutDocument: { count: number; amountCents: Cents };
  draftPurchases: number;
  draftManualEntries: number;
  draftSales: number;
  /** Balance at the end of the year (or today) on the accounts that should be empty then. */
  suspenseCents: Cents;
  transfersCents: Cents;
  accountIds: { suspense: string | null; transfers: string | null };
  /** VAT periods that are over and not closed. */
  openVatPeriods: { label: string; end: string }[];
  hasVatReturns: boolean;
  /** Only Belgium: turnover in the books that the VAT returns do not explain, and the other way round (BE91). */
  unexplainedTurnover?: { cents: Cents; fingerprint: string };
  /** Only a Belgian company: the director owed it money and no interest was booked for that (BE93). */
  debitWithoutInterest?: { days: number; highestCents: Cents };
  /** Only Belgium: loans whose entries for the year are missing, and the register of loans against the ledger (BE94). */
  loansOpen?: string[];
  loanDifferences?: { account: string; differenceCents: number }[];
  /** Only Belgium: the register of fixed assets and the amounts over two years. */
  missingDepreciationCents: Cents;
  assetDifferences: { account: string; differenceCents: Cents }[];
  brokenAccruals: number;
  draftAccruals: number;
  previousYearOpen: boolean;
  closed: boolean;
}

const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function findingsOf(f: YearFacts): Finding[] {
  const out: Finding[] = [];
  const first = `${f.year}-01-01`;
  const last = `${f.year}-12-31`;
  const add = (step: YearStep, severity: Finding['severity'], key: string, message: string, fingerprint: string | number, href: string) => out.push({ step, severity, key, message, fingerprint: String(fingerprint), href });
  const over = f.today > last;

  for (const b of f.bank) {
    if (b.unprocessed > 0) add('bank', 'todo', `bank_unprocessed:${b.id}`, `${b.name}: ${count(b.unprocessed, 'transactie is', 'transacties zijn')} nog niet verwerkt.`, b.unprocessed, '/bank/verwerken');
    if (b.firstDay !== null && !b.archived) {
      const start = f.bookkeepingStart && f.bookkeepingStart > b.firstDay ? f.bookkeepingStart : b.firstDay;
      const missing = MONTHS.map((_, i) => i + 1).filter((m) => {
        const month = `${f.year}-${String(m).padStart(2, '0')}`;
        // Only months that are completely over, from the first one with data.
        return month >= start.slice(0, 7) && month < f.today.slice(0, 7) && !b.months.includes(m);
      });
      if (missing.length > 0) add('bank', 'check', `bank_months:${b.id}`, `${b.name}: geen transacties of afschriften in ${missing.map((m) => MONTHS[m - 1]).join(', ')}.`, missing.join(','), '/bank');
    }
    b.imports.forEach((later, i) => {
      const earlier = b.imports[i - 1];
      if (!earlier || later.periodStart < first || later.periodStart > last) return;
      const w = continuityWarning({ earlier, storedSumBetweenCents: earlier.storedUntilNextCents, later });
      if (w && w.code === 'continuity_mismatch') {
        add('bank', 'check', `bank_gap:${b.id}:${later.periodStart}`, `${b.name}: het beginsaldo op ${dateNl(later.periodStart)} verschilt ${formatEuro(Math.abs(w.differenceCents))} met de transacties ervoor. Er ontbreekt waarschijnlijk een afschrift.`, w.differenceCents, '/bank');
      }
    });
  }

  if (f.draftPurchases > 0) add('documents', 'todo', 'draft_purchases', `${count(f.draftPurchases, 'conceptbon is', 'conceptbonnen zijn')} nog niet geboekt.`, f.draftPurchases, '/inkoop');
  if (f.draftSales > 0) add('documents', 'check', 'draft_sales', `${count(f.draftSales, 'verkoopfactuur staat', 'verkoopfacturen staan')} nog als concept.`, f.draftSales, '/verkoop');
  if (f.withoutDocument.count > 0) {
    add('documents', 'check', 'without_document', `${count(f.withoutDocument.count, 'betaling is', 'betalingen zijn')} als kost geboekt zonder bon, samen ${formatEuro(f.withoutDocument.amountCents)}.`, `${f.withoutDocument.count}:${f.withoutDocument.amountCents}`, `/rapporten/zonder-bon?jaar=${f.year}`);
  }

  const ledger = (id: string | null) => (id ? `/rapporten/grootboekkaart?rekening=${id}&van=${first}&tot=${last}` : '/rapporten/kolommenbalans');
  if (f.suspenseCents !== 0) add('accounts', 'check', 'suspense', `Op de tussenrekening staat ${formatEuro(f.suspenseCents)}. Zoek uit waar dat bedrag hoort.`, f.suspenseCents, ledger(f.accountIds.suspense));
  if (f.transfersCents !== 0) add('accounts', 'check', 'transfers', `Overboekingen tussen eigen rekeningen vallen niet tegen elkaar weg: ${formatEuro(f.transfersCents)} blijft staan.`, f.transfersCents, ledger(f.accountIds.transfers));

  if (f.draftManualEntries > 0) add('year_end', 'todo', 'draft_manual_entries', `${count(f.draftManualEntries, 'memoriaalboeking staat', 'memoriaalboekingen staan')} nog als concept.`, f.draftManualEntries, '/memoriaal');
  if (f.draftAccruals > 0) add('year_end', 'todo', 'draft_accruals', `${count(f.draftAccruals, 'verdeling over twee jaren staat', 'verdelingen over twee jaren staan')} nog als concept.`, f.draftAccruals, `/rapporten/jaareinde/overlopend?jaar=${f.year}`);
  if (f.brokenAccruals > 0) add('year_end', 'todo', 'broken_accruals', `Van ${count(f.brokenAccruals, 'verdeling', 'verdelingen')} over twee jaren is de oorspronkelijke boeking tegengeboekt of gecrediteerd.`, f.brokenAccruals, `/rapporten/jaareinde/overlopend?jaar=${f.year}`);
  if (over && f.missingDepreciationCents > 0) add('year_end', 'todo', 'depreciation', `Er is ${formatEuro(f.missingDepreciationCents)} afschrijving nog niet geboekt.`, f.missingDepreciationCents, `/rapporten/jaareinde/activa?jaar=${f.year}`);
  if (f.assetDifferences.length > 0) {
    add('year_end', 'check', 'asset_register', `Het activaregister en het grootboek verschillen op ${f.assetDifferences.map((d) => d.account.split(' ')[0]).join(', ')}.`, f.assetDifferences.map((d) => `${d.account.split(' ')[0]}:${d.differenceCents}`).join(','), `/rapporten/jaareinde/activa?jaar=${f.year}`);
  }
  const loans = `/rapporten/jaareinde/leningen?jaar=${f.year}`;
  if (over && f.loansOpen && f.loansOpen.length > 0) add('year_end', 'check', 'loans', `Voor ${f.loansOpen.length === 1 ? 'deze lening is' : 'deze leningen is'} het einde van het jaar nog niet geboekt: ${f.loansOpen.join(', ')}.`, f.loansOpen.join(','), loans);
  if (f.loanDifferences && f.loanDifferences.length > 0) {
    add('year_end', 'check', 'loan_register', `Het leningenregister en het grootboek verschillen op ${f.loanDifferences.map((d) => d.account.split(' ')[0]).join(', ')}.`, f.loanDifferences.map((d) => `${d.account.split(' ')[0]}:${d.differenceCents}`).join(','), loans);
  }
  if (over && f.debitWithoutInterest) {
    const { days, highestCents } = f.debitWithoutInterest;
    add('year_end', 'check', 'current_account_interest', `De bestuurder was de vennootschap ${count(days, 'dag', 'dagen')} geld schuldig, tot ${formatEuro(highestCents)}, en daar is geen rente voor geboekt.`, `${days}:${highestCents}`, `/rapporten/jaareinde/rekening-courant?jaar=${f.year}`);
  }

  const periods = `/rapporten/periodes?jaar=${f.year}`;
  for (const p of f.openVatPeriods) add('vat', 'todo', `vat:${p.end}`, `De btw van ${p.label} is nog niet afgesloten.`, p.end, periods);
  if (f.unexplainedTurnover && f.unexplainedTurnover.fingerprint !== '') {
    add('vat', 'check', 'vat_turnover', `De omzet in de boeken en die in de btw-aangiften verschillen, en ${formatEuro(Math.abs(f.unexplainedTurnover.cents))} daarvan is niet verklaard.`, f.unexplainedTurnover.fingerprint, `/rapporten/jaareinde/omzet-btw?jaar=${f.year}`);
  }

  if (!f.closed) {
    if (f.previousYearOpen) add('close', 'todo', 'previous_year', `Boekjaar ${f.year - 1} is nog niet afgesloten.`, f.year - 1, `/rapporten/periodes?jaar=${f.year - 1}`);
    if (over) add('close', 'todo', 'close_year', `Boekjaar ${f.year} is nog open.`, f.year, periods);
  }
  return out;
}

const dateNl = (d: string) => d.split('-').reverse().join('-');

export interface Explanation {
  key: string;
  fingerprint: string;
  reason: string;
  by: string | null;
  at: string;
}

export type StepStatus = 'done' | 'todo' | 'check' | 'not_yet';

export interface YearCheck {
  steps: { step: YearStep; title: string; status: StepStatus; findings: (Finding & { explanation: Explanation | null; outdatedExplanation: Explanation | null })[] }[];
  next: YearStep | null;
}

/** The findings per step with their explanations, and the first step that still needs something. */
export function yearCheck(f: YearFacts, explanations: readonly Explanation[]): YearCheck {
  const findings = findingsOf(f);
  const over = f.today > `${f.year}-12-31`;
  const steps = YEAR_STEPS.filter((s) => s !== 'vat' || f.hasVatReturns).map((step) => {
    const own = findings
      .filter((x) => x.step === step)
      .map((x) => {
        // Only a check can be explained; a todo has to be done.
        const e = x.severity === 'check' ? (explanations.find((y) => y.key === x.key) ?? null) : null;
        const holds = e !== null && e.fingerprint === x.fingerprint;
        return { ...x, explanation: holds ? e : null, outdatedExplanation: holds ? null : e };
      });
    const open = own.filter((x) => x.explanation === null);
    let status: StepStatus = open.some((x) => x.severity === 'todo') ? 'todo' : open.length > 0 ? 'check' : 'done';
    if (status === 'done' && !over && !f.closed && (step === 'close' || step === 'year_end')) status = 'not_yet';
    return { step, title: STEP_TITLES[step], status, findings: own };
  });
  const next = steps.find((s) => s.status === 'todo' || s.status === 'check')?.step ?? null;
  return { steps, next };
}
