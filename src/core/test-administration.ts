import { BELGIAN_CHART, BELGIAN_TEST_DOCUMENTS, BELGIAN_VAT_CODES } from './belgium/seed-data';
import { type BookkeepingCountry } from './countries';
import { type JournalLineDraft } from './journal';
import { buildPurchaseEntry, buildSalesEntry } from './postings';
import { STANDARD_CHART, STANDARD_VAT_CODES, type TestDocument, TEST_ADMINISTRATION_DOCUMENTS } from './seed-data';
import { vatCodeMap } from './vat';

/**
 * Builds the journal entries of the fixed test administration. Accounts are referenced by
 * `resolve(code)`, so the same function serves the seed (database ids) and pure tests (codes).
 */
export function buildTestAdministrationEntries(
  resolve: (accountCode: string) => string,
  country: BookkeepingCountry = 'NL',
): { document: TestDocument; lines: JournalLineDraft[] }[] {
  const belgian = country === 'BE';
  const chart = belgian ? BELGIAN_CHART : STANDARD_CHART;
  const codes = vatCodeMap(belgian ? BELGIAN_VAT_CODES : STANDARD_VAT_CODES);
  const byRole = (role: string) => {
    const acc = chart.find((a) => a.systemRole === role);
    if (!acc) throw new Error(`No account with system role ${role}`);
    return resolve(acc.code);
  };
  return (belgian ? BELGIAN_TEST_DOCUMENTS : TEST_ADMINISTRATION_DOCUMENTS).map((document) => {
    const lines = document.lines.map((l) => ({ accountId: resolve(l.accountCode), amountCents: l.amountCents, vatCode: l.vatCode }));
    const entry =
      document.kind === 'sales'
        ? buildSalesEntry({ kind: document.documentKind, lines, codes, accounts: { debtors: byRole('debtors'), vatPayable: byRole('vat_payable') } })
        : buildPurchaseEntry({
            kind: document.documentKind,
            lines,
            codes,
            accounts: { creditors: byRole('creditors'), vatPayable: byRole('vat_payable'), vatReceivable: byRole('vat_receivable') },
          });
    return { document, lines: entry };
  });
}
