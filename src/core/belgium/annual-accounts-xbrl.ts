import { type Cents } from '../money';
import { type AnnualAccounts, COMPANY_FORMS, shownRubrics, taxonomyVersion } from './annual-accounts';
import { CONSOLIDATION, fullLineTables, fullNotes } from './annual-accounts-full';
import { FULL_TEXTS, type NoteDef } from './nbb-full';
import { SECTION_NAMES, rubricDims } from './nbb-rubrics';

/**
 * Writes the annual accounts as an XBRL instance for the filing application of the National Bank
 * (docs/beslissingen-belgie.md BE34). Every fact stands in a context whose dimension members say what it is. The
 * coordinates follow Komptine (AGPL-3.0-or-later, https://github.com/Komptine/komptine).
 */

const ROOT = 'http://www.nbb.be/be/fr/cbso';
const MODELS = { micro: { capital: 'm07', no_capital: 'm87' }, abridged: { capital: 'm01', no_capital: 'm81' }, full: { capital: 'm02', no_capital: 'm82' } } as const;
const ENUMS = ['atc', 'ccy', 'cty', 'lgf', 'nmt'];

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

  /** A typed dimension names the person or company a fact is about; `open` is the number of a line. */
  const context = (dims: string, typed: Record<string, string> = {}): string => {
    const members = dims.split(' ').sort();
    const key = JSON.stringify([members, typed]);
    const known = contexts.get(key);
    if (known) return /id="([^"]+)"/.exec(known)![1]!;
    const id = `c${contexts.size + 1}`;
    for (const m of members) domains.add(m.split(':')[0]!);
    const scenario =
      members.map((m) => `<xbrldi:explicitMember dimension="dim:${m.split(':')[0]}">${m}</xbrldi:explicitMember>`).join('') +
      Object.entries(typed).map(([dim, v]) => `<xbrldi:typedMember dimension="dim:${dim}">${dim === 'open' ? `<open:id>${v}</open:id>` : `<open:str>${esc(token(v))}</open:str>`}</xbrldi:typedMember>`).join('');
    contexts.set(key, `<context id="${id}"><entity><identifier scheme="http://www.fgov.be">${esc(a.enterpriseNumber)}</identifier></entity><period><instant>${a.year}-12-31</instant></period><scenario>${scenario}</scenario></context>`);
    return id;
  };
  const fact = (name: string, dims: string, value: string, typed?: Record<string, string>, attributes = '') => {
    if (value !== '') facts.push(`<${name} contextRef="${context(dims, typed)}" id="f${facts.length + 1}"${attributes}>${esc(value)}</${name}>`);
  };
  const units = new Map([['EUR', 'iso4217:EUR']]);
  const numeric = (name: string, dims: string, value: string, unit: string, measure: string, typed?: Record<string, string>) => {
    units.set(unit, measure);
    fact(name, dims, value, typed, ` decimals="INF" unitRef="${unit}"`);
  };
  const money = (name: string, dims: string, cents: Cents, typed?: Record<string, string>, currency = 'EUR') => numeric(name, dims, decimal(cents), currency, `iso4217:${currency}`, typed);
  const amount = (dims: string, cents: Cents, kind: { signed?: boolean; negative?: boolean } = {}) => cents !== 0 && money(`met:am${kind.negative ? 3 : kind.signed ? 2 : 1}`, dims, cents);
  const count = (type: NoteDef['type'], dims: string, n: number, typed?: Record<string, string>) => {
    if (type.startsWith('am')) money(`met:${type}`, dims, n, typed);
    else if (type === 'int1' || type === 'int2') numeric(`met:${type}`, dims, String(n), 'SHARES', 'xbrli:shares', typed);
    else numeric(`met:${type}`, dims, type === 'dec1' ? `${Math.trunc(n / 10)}.${n % 10}` : String(n), 'PURE', 'xbrli:pure', typed);
  };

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
  if (input.modelSize !== 'full') for (const n of a.notes) for (const r of n.rubrics) amount(r.dims, r.cents);
  // The micro model has no place for when the debts fall due.
  if (input.modelSize === 'abridged') {
    const late = input.debtOverFiveYearsCents ?? 0;
    amount('bas:m50 rst:m7 part:m6 prd:m1', (a.current.liabilities['17'] ?? 0) - late);
    amount('bas:m50 rst:m8 part:m6 prd:m1', late);
    if (input.employees) count('int3', 'bas:m73 wkr:m1 mmt:m2 part:m6 prd:m1', input.employees);
    for (const [figures, prd] of [[a.current, 'm1'], [a.prior, 'm2']] as const) {
      if (!figures) continue;
      const i = figures.income;
      amount(`bas:m72 part:m6 prd:${prd}`, (i['76A'] ?? 0) + (i['76B'] ?? 0));
      amount(`bas:m1 typ:m7 part:m6 prd:${prd}`, (i['66A'] ?? 0) + (i['66B'] ?? 0), { signed: true });
    }
  }
  if (a.full) {
    const { full } = input;
    for (const d of fullNotes(a.capital)) {
      // A zero the user typed is an answer, such as no withholding tax; any other zero is left out.
      for (const [column, prd, values, typed] of [['c', 'm1', a.full.current, full.values], ['p', 'm2', d.code.endsWith('P') ? a.full.current : a.full.prior, full.priorValues]] as const) {
        const n = values[d.code] ?? 0;
        if (d.columns.includes(column) && (n !== 0 || typed[d.code] !== undefined)) count(d.type, `${d.dims} prd:${prd}`, n);
      }
    }
    for (const t of fullLineTables(a.capital))
      (full.lines[t.id] ?? []).forEach((l, i) => {
        const typed = { open: String(i + 1) };
        fact('met:str1', t.title, l.title.trim(), typed);
        if (l.amountCents !== 0) money(`met:${t.type}`, t.amount, l.amountCents, typed);
        if (t.prior && l.priorCents !== 0) money(`met:${t.type}`, t.prior, l.priorCents, typed);
        if (t.shares && l.shares !== 0) count(t.shares.type, t.shares.dims, l.shares, typed);
      });
    for (const t of FULL_TEXTS) fact('met:str1', t.dims, (full.texts[t.id] ?? '').trim());
    for (const p of full.participations) {
      const typed = { ptpn: p.name };
      const who = 'part:m6 psn:m1 rls:m7';
      const at = `bas:m31 ${who}`;
      if (p.enterpriseNumber) {
        fact('nmt-enum:list1', `bas:m26 dcl:m7 ${who}`, 'nmt:m1', typed);
        fact('met:str2', `bas:m26 qlt:m1 ${who}`, p.enterpriseNumber, typed);
      }
      fact('met:str2', `${at} ctc:m1`, token(p.street), typed);
      fact('met:str2', `${at} ctc:m2`, token(p.number), typed);
      fact('met:str2', `${at} ctc:m4`, token(p.postalCode), typed);
      fact('met:str2', `${at} ctc:m5`, token(p.city), typed);
      fact('cty-enum:list1', `${at} ctc:m6`, `cty:m${p.country}`, typed);
      if (p.accountsOn) {
        fact('met:dte1', `bas:m116 mmt:m2 spec:m86 ${who}`, p.accountsOn, typed);
        fact('ccy-enum:list1', who, `ccy:m${p.currency}`, typed);
        money('met:am2', `bas:m37 ntr:m4 ${who}`, p.equityCents, typed, p.currency);
        money('met:am2', `bas:m44 ntr:m9 ${who}`, p.resultCents, typed, p.currency);
      }
      const held = { ...typed, open: '1' };
      const share = (bps: number) => `${Math.trunc(bps / 10_000)}.${String(bps % 10_000).padStart(4, '0')}`;
      fact('met:str2', `bas:m117 dcl:m7 ${who}`, token(p.kind), held);
      if (p.shares) count('int2', `bas:m117 spec:m87 ${who}`, p.shares, held);
      if (p.directBps) numeric('met:pct1', `bas:m117 spec:m87 ${who}`, share(p.directBps), 'PURE', 'xbrli:pure', held);
      if (p.subsidiariesBps) numeric('met:pct1', `bas:m117 spec:m32 ${who}`, share(p.subsidiariesBps), 'PURE', 'xbrli:pure', held);
    }
    if (full.consolidation !== 'none') {
      fact('met:bln1', 'bas:m28 dcl:m32 part:m6 psn:m21', String(full.consolidation === 'published'));
      const { declares } = CONSOLIDATION[full.consolidation];
      if (declares) fact('met:bln1', `bas:m28 dcl:${declares} part:m6 psn:m21`, 'true');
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
${[...units].map(([id, measure]) => `<unit id="${id}"><measure>${measure}</measure></unit>`).join('\n')}
${facts.join('\n')}
</xbrl>
`;
}
