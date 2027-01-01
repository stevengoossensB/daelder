/**
 * Every Dutch text a visitor of the app can see, for the test that looks for missing translations and for `pnpm i18n`.
 * Screens (.tsx) are complete; from the other files come the messages and labels that the screens show.
 */
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { transform } = require('./transform.cjs');

const ROOT = path.resolve(__dirname, '../..');
const FOLDERS = ['src/app', 'src/components', 'src/hooks', 'src/core', 'src/services', 'src/lib', 'src/db'];

/**
 * Files whose texts are not for the visitor: what goes to a customer or supplier has its own language, a file for the
 * tax office or accountant stays Dutch, and so do names in the books and what the person at the server reads. A pattern
 * says which texts are for the visitor after all.
 */
const NOT_SHOWN = {
  // Why a table has no history: for programmers.
  'src/db/record-history.ts': null,
  'src/core/invoice-language.ts': /^(Nederlands|Duits|Frans|Engels)$/,
  'src/core/belgium/invoice-language.ts': null,
  'src/core/invoice-mail.ts': /^Onbekend invulveld/,
  'src/core/belgium/invoice-mail.ts': null,
  'src/core/payment-reminder.ts': null,
  'src/core/document-request.ts': null,
  'src/core/auditfile.ts': /\.$/,
  'src/core/seed-data.ts': null,
  'src/core/belgium/seed-data.ts': null,
  'src/core/belgium/dividend-documents.ts': null,
  'src/core/belgium/xlsx-writer.ts': null,
  'src/core/belgium/year-workbook.ts': null,
  // The headings of the files of banks and other programs, and names of accounts that go into the books.
  'src/core/belgium/argenta-xlsx.ts': /^[a-z]|\{0\}|\.$/,
  'src/core/belgium/belfius-csv.ts': /^[a-z]|\{0\}|\.$/,
  'src/core/belgium/kbc-csv.ts': /\{0\}|\.$/,
  'src/core/belgium/pleo.ts': /\{0\}|\.$/,
  'src/core/belgium/stripe.ts': /\{0\}|\.$/,
  'src/core/belgium/filed-accounts.ts': /\.$|: \{0\}$/,
  'src/core/belgium/ubl.ts': / |^(geen|\(geen\))$/,
  'src/core/belgium/ubl-invoice.ts': / |^Uitvoer$/,
  'src/core/belgium/nbb-full.ts': /^(?!prior )/,
  'src/core/belgium/peppol.ts': /^(?!Invoice$|Party$)/,
  'src/core/bunq-csv.ts': /\{0\}|\.$/,
  'src/lib/images.ts': /^Deze foto/,
  'src/core/camt053.ts': / /,
  'src/core/ubl.ts': / |^regels?$/,
  'src/core/payment-file.ts': / /,
  'src/core/xaf.ts': / |[a-z]ing$/,
  'src/core/ing-csv.ts': /^(Ongeldig|Tekst|Onbekend|Regel|Het|Negatief)/,
  'src/core/password.ts': null,
  'src/core/belgium/intervat.ts': /^[A-ZÀ-Ý].*\.$/,
  'src/lib/account-mails.ts': null,
  'src/lib/mail.ts': null,
  'src/lib/auth-http.ts': null,
  'src/lib/extraction.ts': /^(Het|De|OpenAI|ChatGPT|reden|Dit)\b/,
  'src/lib/security-headers.ts': null,
  'src/lib/management-server.ts': null,
  'src/services/reopen.ts': null,
  'src/services/country.ts': /administratie\.$/,
  'src/db/admin.ts': null,
  'src/db/backup.ts': null,
  'src/db/backup-encryption.ts': null,
  'src/db/tenant.ts': /^Geen toegang/,
};
const NOT_SHOWN_FOLDERS = ['src/lib/pdf/', 'src/db/schema/', 'src/app/api/', 'src/app/mcp/'];

/** What only an AI assistant gets to read. */
const FOR_ASSISTANTS = /^Legt vast dat|\blist_|_id\b|credit positief\.$|per grootboekrekening over een periode/;
/** Pieces of XML, HTML and SQL, and messages in English for programmers. */
const CODE = /^\s*<|<\/|\/>|="|path=\/|charset=|max-age=|^\(max-width|^[A-Z]+:|\b[a-z]{3}:m\d|\bFROM\b.*\bWHERE\b|\b(the|belongs|refers|names a|would be|has no|carry|not an? |needs|differs|must|out of range|Invalid|cannot|Unknown|expected|Not found|foreign|request|key update|key share|Server Error|line total|many)\b|^(invalid|give|A correction|Only debtors|Entry date|Not an?|Bearer|openid|The)\b|^(?!(KPMG|Practicali|Partena|Brussel), )[\w.-]+(, ?[\w.-]+)+$/;

function files(folder) {
  return readdirSync(path.join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.tsx?$/.test(f.name) && !/\.(test|d)\.tsx?$/.test(f.name))
    .map((f) => path.relative(ROOT, path.join(f.parentPath, f.name)).replaceAll('\\', '/'))
    .sort();
}

/** @returns {Map<string, string>} each text with the first place it stands, screens first. */
function collect() {
  const found = new Map();
  const all = FOLDERS.flatMap(files);
  for (const file of [...all.filter((f) => f.endsWith('.tsx')), ...all.filter((f) => f.endsWith('.ts'))]) {
    if (NOT_SHOWN_FOLDERS.some((f) => file.startsWith(f)) || NOT_SHOWN[file] === null) continue;
    for (const { key, line } of transform(readFileSync(path.join(ROOT, file), 'utf8'), file).texts) {
      if (found.has(key) || (!file.endsWith('x') && (CODE.test(key) || FOR_ASSISTANTS.test(key))) || (NOT_SHOWN[file] && !NOT_SHOWN[file].test(key))) continue;
      found.set(key, `${file}:${line}`);
    }
  }
  return found;
}

module.exports = { collect };
