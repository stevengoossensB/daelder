/**
 * An invented filing in the layout of the National Bank (CBSO taxonomy). The dimension members are written out here, apart
 * from the tables in src/core/belgium/nbb-rubrics.ts, so a mistake in those tables shows.
 */
const DIMS: Record<string, string> = {
  '21/28': 'part:m1 bas:m2',
  '22/27': 'part:m1 bas:m2 ntr:m2',
  '24': 'part:m1 bas:m5 ntr:m2',
  '29/58': 'part:m1 bas:m12',
  '40/41': 'part:m1 bas:m9 rst:m2',
  '40': 'part:m1 bas:m9 rst:m2 typ:m3',
  '41': 'part:m1 bas:m9 rst:m2 typ:m1',
  '54/58': 'part:m1 bas:m23',
  '490/1': 'part:m1 bas:m24',
  '20/58': 'part:m1 bas:m25',
  '10/15': 'part:m3 bas:m37 ntr:m4',
  '10/11': 'part:m3 bas:m38 ntr:m4',
  '110': 'part:m3 bas:m38 ntr:m4 sts:m7',
  '10': 'part:m3 bas:m39 ntr:m4',
  '100': 'part:m3 bas:m39 ntr:m4 sts:m3',
  '13': 'part:m3 bas:m43 ntr:m4',
  '14': 'part:m3 bas:m44 ntr:m4 sts:m8',
  '17/49': 'part:m3 bas:m50',
  '17': 'part:m3 bas:m50 rst:m1',
  '170/4': 'part:m3 bas:m50 ntr:m3 rst:m1',
  '172/3': 'part:m3 bas:m50 ntr:m3 rst:m1 spec:m94',
  '42/48': 'part:m3 bas:m50 rst:m2',
  '42': 'part:m3 bas:m50 rst:m3',
  '44': 'part:m3 bas:m50 rst:m2 typ:m3',
  '440/4': 'part:m3 bas:m50 rst:m2 spec:m3 typ:m3',
  '45': 'part:m3 bas:m50 rst:m2 spec:m6',
  '450/3': 'part:m3 bas:m50 rst:m2 spec:m7',
  '47/48': 'part:m3 bas:m50 rst:m2 typ:m1',
  '10/49': 'part:m3 bas:m25',
  '9900': 'part:m4 bas:m118 ntr:m17',
  '9905': 'part:m4 bas:m59 sts:m11',
};
const SIGNED = new Set(['10/15', '14', '9900', '9905']);

/** A small bv: total 50.000,00, with a loss carried forward. */
export const FILED_BV: Record<string, string> = {
  '21/28': '12000.00', '22/27': '12000.00', '24': '12000.00',
  '29/58': '38000.00', '40/41': '18000.50', '40': '15000.50', '41': '3000.00', '54/58': '19000.00', '490/1': '999.50', '20/58': '50000.00',
  '10/15': '17500.00', '10/11': '20000.00', '110': '20000.00', '14': '-2500.00',
  '17/49': '32500.00', '17': '10000.00', '170/4': '10000.00', '172/3': '10000.00',
  '42/48': '22500.00', '42': '2500.00', '44': '9000.00', '440/4': '9000.00', '45': '6000.00', '450/3': '6000.00', '47/48': '5000.00', '10/49': '50000.00',
  '9900': '30000.00', '9905': '-2500.00',
};

export interface FiledOptions {
  enterpriseNumber?: string;
  periodEnd?: string;
  entry?: string;
  current?: Record<string, string>;
  prior?: Record<string, string>;
  unit?: string;
  extra?: string;
}

export function filedXbrl(o: FiledOptions = {}): string {
  const number = o.enterpriseNumber ?? '0999999922';
  const end = o.periodEnd ?? '2024-12-31';
  const contexts: string[] = [];
  const facts: string[] = [];
  const add = (dims: string, fact: (id: string) => string) => {
    const id = `c${contexts.length + 1}`;
    const members = dims.split(' ').map((d) => `<xbrldi:explicitMember dimension="dim:${d.split(':')[0]}">${d}</xbrldi:explicitMember>`);
    contexts.push(`<context id="${id}"><entity><identifier scheme="http://www.fgov.be">${number}</identifier></entity><period><instant>${end}</instant></period><scenario>${members.join('')}</scenario></context>`);
    facts.push(fact(id));
  };
  for (const [column, prd] of [[o.current ?? FILED_BV, 'prd:m1'], [o.prior ?? { '20/58': '45000.00', '10/49': '45000.00' }, 'prd:m2']] as const)
    for (const [code, value] of Object.entries(column)) add(`${DIMS[code]} ${prd}`, (id) => `<met:am${SIGNED.has(code) ? 2 : 1} contextRef="${id}" decimals="2" unitRef="EUR">${value}</met:am${SIGNED.has(code) ? 2 : 1}>`);
  add('bas:m29 part:m2 psn:m1', (id) => `<met:str2 contextRef="${id}">Voorbeeld Advies</met:str2>`);
  add('bas:m1 part:m6 prd:m1 typ:m99', (id) => `<met:am1 contextRef="${id}" decimals="2" unitRef="EUR">1.00</met:am1>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<xbrl xmlns="http://www.xbrl.org/2003/instance" xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:met="http://www.nbb.be/be/fr/cbso/dict/met" xmlns:dim="http://www.nbb.be/be/fr/cbso/dict/dim" xml:lang="nl">
<link:schemaRef xlink:type="simple" xlink:href="${o.entry ?? 'http://www.nbb.be/be/fr/cbso/fws/25.0/mod/m87/m87-f.xsd'}"/>
${contexts.join('\n')}
<unit id="EUR"><measure>${o.unit ?? 'iso4217:EUR'}</measure></unit>
${facts.join('\n')}${o.extra ?? ''}
</xbrl>`;
}

export const filedBytes = (o: FiledOptions = {}) => new TextEncoder().encode(filedXbrl(o));
