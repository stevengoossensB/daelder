import { type Cents } from '../money';
import { type AnnualAccounts, COMPANY_FORMS, shownRubrics, taxonomyVersion } from './annual-accounts';
import { SECTION_NAMES, rubricDims } from './nbb-rubrics';

/**
 * Writes the annual accounts as an XBRL instance for the filing application of the National Bank
 * (docs/beslissingen-belgie.md BE34). Every fact stands in a context whose dimension members say what it is. The
 * coordinates follow Komptine (AGPL-3.0-or-later, https://github.com/Komptine/komptine).
 */

const ROOT = 'http://www.nbb.be/be/fr/cbso';
const MODELS = { micro: { capital: 'm07', no_capital: 'm87' }, abridged: { capital: 'm01', no_capital: 'm81' } } as const;
const ENUMS = ['atc', 'cty', 'lgf'];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** A token: no line breaks or double spaces. */
const token = (s: string) => s.replace(/\s+/g, ' ').trim();
const decimal = (c: Cents) => `${c < 0 ? '-' : ''}${Math.trunc(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;

export function annualAccountsXbrl(a: AnnualAccounts): string {
  const { input } = a;
  const version = taxonomyVersion(a.year);
  const contexts = new Map<string, string>();
  const facts: string[] = [];
  const domains = new Set<string>();

  const context = (dims: string, typed: Record<string, string> = {}): string => {
    const members = dims.split(' ').sort();
    const key = JSON.stringify([members, typed]);
    const known = contexts.get(key);
    if (known) return /id="([^"]+)"/.exec(known)![1]!;
    const id = `c${contexts.size + 1}`;
    for (const m of members) domains.add(m.split(':')[0]!);
    const scenario =
      members.map((m) => `<xbrldi:explicitMember dimension="dim:${m.split(':')[0]}">${m}</xbrldi:explicitMember>`).join('') +
      Object.entries(typed).map(([dim, v]) => `<xbrldi:typedMember dimension="dim:${dim}"><open:str>${esc(token(v))}</open:str></xbrldi:typedMember>`).join('');
    contexts.set(key, `<context id="${id}"><entity><identifier scheme="http://www.fgov.be">${esc(a.enterpriseNumber)}</identifier></entity><period><instant>${a.year}-12-31</instant></period><scenario>${scenario}</scenario></context>`);
    return id;
  };
  const fact = (name: string, dims: string, value: string, typed?: Record<string, string>, attributes = '') => {
    if (value !== '') facts.push(`<${name} contextRef="${context(dims, typed)}" id="f${facts.length + 1}"${attributes}>${esc(value)}</${name}>`);
  };
  const amount = (dims: string, cents: Cents, kind: { signed?: boolean; negative?: boolean } = {}) => cents !== 0 && fact(`met:am${kind.negative ? 3 : kind.signed ? 2 : 1}`, dims, decimal(cents), undefined, ' decimals="INF" unitRef="EUR"');

  // Who files, for which year
  const me = 'part:m2 psn:m1';
  const address = 'bas:m31 part:m2 psn:m1';
  fact('met:str2', `bas:m26 qlt:m1 ${me}`, a.enterpriseNumber);
  fact('met:str2', `bas:m29 ${me}`, token(a.name));
  fact('lgf-enum:list2', `bas:m30 ${me}`, `lgf:${COMPANY_FORMS[input.legalForm].member}`);
  fact('met:str2', `${address} ctc:m1`, token(input.address.street));
  fact('met:str2', `${address} ctc:m2`, token(input.address.number));
  fact('met:str2', `${address} ctc:m4`, token(input.address.postalCode));
  fact('met:str2', `${address} ctc:m5`, token(input.address.city));
  fact('met:str2', `${address} ctc:m6`, 'België');
  fact('met:str2', 'bas:m32 part:m2', input.court);
  fact('met:dte1', 'bas:m27 evt:m1 part:m2', input.approvedOn ?? '');
  fact('met:dte1', 'bas:m27 evt:m2 part:m2', input.lastDeedOn ?? '');
  for (const [year, prd] of [[a.year, 'm1'], ...(a.prior ? [[a.year - 1, 'm2'] as const] : [])] as const) {
    fact('met:dte1', `bas:m27 mmt:m1 part:m2 prd:${prd}`, `${year}-01-01`);
    fact('met:dte1', `bas:m27 mmt:m2 part:m2 prd:${prd}`, `${year}-12-31`);
  }
  const declare = (dcl: string, yes: boolean, rest = '') => fact('met:bln1', `bas:m28 dcl:${dcl} part:m2${rest}`, String(yes));
  declare('m1', input.priorIdentical);
  declare('m2', false); // not a corrective filing
  if (!input.firstYear) declare('m39', false); // not in liquidation
  declare('m28', input.accountantVerified, ' psn:m16');

  for (const d of input.directors) {
    const typed = { afnp: d.firstName, annp: d.lastName };
    const at = 'bas:m31 part:m2 psn:m12';
    fact('met:str2', 'bas:m28 dcl:m27 part:m2 psn:m12', token(d.function), typed);
    fact('atc-enum:list1', `${at} dcl:m7`, 'atc:m001', typed);
    fact('met:str2', `${at} ctc:m1`, token(d.street), typed);
    fact('met:str2', `${at} ctc:m2`, token(d.number), typed);
    // As text, with the municipality: a code from the list of postcodes would forbid the municipality beside it.
    fact('met:str2', `${at} ctc:m4`, token(d.postalCode), typed);
    fact('met:str2', `${at} ctc:m5`, token(d.city), typed);
    fact('cty-enum:list1', `${at} ctc:m6`, `cty:m${d.country}`, typed);
  }

  // Balance sheet, income statement and the division of the result
  for (const section of SECTION_NAMES)
    for (const r of shownRubrics(a, section)) {
      amount(rubricDims(section, r, 'current').join(' '), r.currentCents, r);
      amount(rubricDims(section, r, 'prior').join(' '), r.priorCents, r);
    }

  // Notes
  for (const n of a.notes) for (const r of n.rubrics) amount(r.dims, r.cents);
  // The micro model has no place for when the debts fall due.
  if (input.modelSize === 'abridged') {
    const late = input.debtOverFiveYearsCents ?? 0;
    amount('bas:m50 rst:m7 part:m6 prd:m1', (a.current.liabilities['17'] ?? 0) - late);
    amount('bas:m50 rst:m8 part:m6 prd:m1', late);
    if (input.employees) fact('met:int3', 'bas:m73 wkr:m1 mmt:m2 part:m6 prd:m1', String(input.employees), undefined, ' decimals="INF" unitRef="PURE"');
    for (const [figures, prd] of [[a.current, 'm1'], [a.prior, 'm2']] as const) {
      if (!figures) continue;
      const i = figures.income;
      amount(`bas:m72 part:m6 prd:${prd}`, (i['76A'] ?? 0) + (i['76B'] ?? 0));
      amount(`bas:m1 typ:m7 part:m6 prd:${prd}`, (i['66A'] ?? 0) + (i['66B'] ?? 0), { signed: true });
    }
  }
  fact('met:str1', 'bas:m107 part:m6', input.valuationRules.trim());
  fact('met:str1', 'bas:m108 part:m6 typ:m2', input.otherInformation.trim());

  const model = MODELS[input.modelSize][a.capital];
  const ns = [
    ...[...domains].sort().map((d) => `xmlns:${d}="${ROOT}/dict/dom/${d}"`),
    ...ENUMS.flatMap((e) => [`xmlns:${e}="${ROOT}/dict/dom/${e}"`, `xmlns:${e}-enum="${ROOT}/${version}/enum/${e}-enum"`]),
  ].join(' ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<xbrl xmlns="http://www.xbrl.org/2003/instance" xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:met="${ROOT}/dict/met" xmlns:dim="${ROOT}/dict/dim" xmlns:open="${ROOT}/dict/dom/open" ${ns} xml:lang="nl">
<link:schemaRef xlink:type="simple" xlink:href="${ROOT}/fws/${version}/mod/${model}/${model}-a.xsd"/>
${[...contexts.values()].join('\n')}
<unit id="EUR"><measure>iso4217:EUR</measure></unit>${facts.some((f) => f.includes('unitRef="PURE"')) ? '\n<unit id="PURE"><measure>xbrli:pure</measure></unit>' : ''}
${facts.join('\n')}
</xbrl>
`;
}
