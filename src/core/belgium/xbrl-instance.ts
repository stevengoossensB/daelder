import { type Cents } from '../money';

/**
 * Writes an XBRL instance in the taxonomy of the National Bank (docs/beslissingen-belgie.md BE34). Every fact stands in
 * a context whose dimension members say what it is.
 */

const ROOT = 'http://www.nbb.be/be/fr/cbso';
const ENUMS = ['atc', 'ccy', 'cty', 'dcc', 'fct', 'lgf', 'nmt'];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** A token: no line breaks or double spaces. */
export const token = (s: string) => s.replace(/\s+/g, ' ').trim();
const decimal = (c: Cents) => `${c < 0 ? '-' : ''}${Math.trunc(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;

export function xbrlInstance(of: { enterpriseNumber: string; year: number; version: string }) {
  const contexts = new Map<string, string>();
  const facts: string[] = [];
  const domains = new Set<string>();
  const units = new Map<string, string>();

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
    contexts.set(key, `<context id="${id}"><entity><identifier scheme="http://www.fgov.be">${esc(of.enterpriseNumber)}</identifier></entity><period><instant>${of.year}-12-31</instant></period><scenario>${scenario}</scenario></context>`);
    return id;
  };
  const fact = (name: string, dims: string, value: string, typed?: Record<string, string>, attributes = '') => {
    if (value !== '') facts.push(`<${name} contextRef="${context(dims, typed)}" id="f${facts.length + 1}"${attributes}>${esc(value)}</${name}>`);
  };
  const numeric = (name: string, dims: string, value: string, unit: string, measure: string, typed?: Record<string, string>) => {
    units.set(unit, measure);
    fact(name, dims, value, typed, ` decimals="INF" unitRef="${unit}"`);
  };
  const money = (name: string, dims: string, cents: Cents, typed?: Record<string, string>, currency = 'EUR') => numeric(name, dims, decimal(cents), currency, `iso4217:${currency}`, typed);

  /** The whole file, for an entry point such as `m87/m87-a`. */
  const write = (model: string): string => {
    const ns = [
      ...[...domains].sort().map((d) => `xmlns:${d}="${ROOT}/dict/dom/${d}"`),
      ...ENUMS.flatMap((e) => [`xmlns:${e}="${ROOT}/dict/dom/${e}"`, `xmlns:${e}-enum="${ROOT}/${of.version}/enum/${e}-enum"`]),
    ].join(' ');
    return `<?xml version="1.0" encoding="UTF-8"?>
<xbrl xmlns="http://www.xbrl.org/2003/instance" xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:met="${ROOT}/dict/met" xmlns:dim="${ROOT}/dict/dim" xmlns:open="${ROOT}/dict/dom/open" ${ns} xml:lang="nl">
<link:schemaRef xlink:type="simple" xlink:href="${ROOT}/fws/${of.version}/mod/${model}.xsd"/>
${[...contexts.values(), ...[...units].map(([id, measure]) => `<unit id="${id}"><measure>${measure}</measure></unit>`), ...facts].join('\n')}
</xbrl>
`;
  };
  return { fact, numeric, money, write };
}
