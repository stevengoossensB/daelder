import { describe, expect, it } from 'vitest';
import { parseXml } from '../xml';
import {
  type AnnualAccounts, type AnnualAccountsInput, DEFAULT_INPUT, appropriationRubrics, assetNotes, bookFigures, carriedForward, filingWarnings, incomeRubrics, missingForFiling, sizeLimitsExceeded, splitAddress, taxonomyVersion, withoutReversed,
} from './annual-accounts';
import { annualAccountsXbrl } from './annual-accounts-xbrl';
import { parseFiledAccounts } from './filed-accounts';
import { balanceRubrics } from './nbb-rubrics';

const acc = (o: Record<string, number>) => Object.entries(o).map(([code, balanceCents]) => ({ code, balanceCents }));

describe('income statement', () => {
  it('follows the formulas of the model', () => {
    const { income, unmapped } = incomeRubrics(
      acc({ '700000': -100_000_00, '610000': 30_000_00, '743000': -500_00, '620000': 20_000_00, '630200': 5_000_00, '634000': 100_00, '640000': 400_00, '641000': 50_00, '650000': 700_00, '750000': -10_00, '660000': 1_000_00, '663100': 200_00, '760000': -300_00, '769000': -40_00, '670000': 8_000_00, '690000': 5 }),
    );
    expect(income).toMatchObject({ '70': 100_000_00, '60/61': 30_000_00, '76A': 300_00, '9900': 70_800_00, '9901': 44_250_00, '75/76B': 50_00, '65/66B': 900_00, '9903': 43_400_00, '67/77': 8_000_00, '9904': 35_400_00, '9905': 35_400_00 });
    expect(unmapped).toEqual([]);
  });
});

it('shows costs that were moved to the balance sheet below zero, as the taxonomy asks', () => {
  const { income } = incomeRubrics(acc({ '640000': 400_00, '649000': -300_00 }));
  expect(income).toMatchObject({ '640/8': 400_00, '649': -300_00, '9901': -100_00 });
});

it('puts an old legal reserve under the reserves by the articles when there is no capital', () => {
  const books = acc({ '550000': 1_860_00, '130000': -1_860_00 });
  expect(balanceRubrics(books, 'no_capital').liabilities).toMatchObject({ '1311': 1_860_00, '130/1': 1_860_00 });
  expect(balanceRubrics(books, 'no_capital').liabilities['130']).toBeUndefined();
  expect(balanceRubrics(books, 'capital').liabilities).toMatchObject({ '130': 1_860_00, '130/1': 1_860_00 });
});

describe('division of the result', () => {
  const base = { toDivideCents: 10_000_00, carriedInCents: -1_000_00, accounts: [], toDirectorsCents: 0, toEmployeesCents: 0, toOthersCents: 0 };
  const e = (code: string, amountCents: number, entryId = 'e') => ({ entryId, code, amountCents });

  it('reads back where the profit went from the entries on 14', () => {
    const r = appropriationRubrics({ ...base, toDirectorsCents: 500_00, movements: [e('140000', 5_000_00), e('130000', -450_00), e('133000', -1_550_00), e('471000', -3_000_00)] });
    expect(r).toMatchObject({ '9906': 9_000_00, '14P': -1_000_00, '6920': 450_00, '6921': 1_550_00, '691/2': 2_000_00, '694/7': 3_000_00, '694': 2_500_00, '695': 500_00 });
    expect(carriedForward(r)).toBe(4_000_00);
  });

  it('knows what comes back from equity and what partners add', () => {
    const r = appropriationRubrics({ ...base, movements: [e('133000', 700_00), e('140000', -700_00), e('550000', 300_00, 'f'), e('140000', -300_00, 'f')] });
    expect(r).toMatchObject({ '791/2': 700_00, '794': 300_00, '694/7': 0 });
    expect(carriedForward(r)).toBe(10_000_00);
  });

  it('counts an entry that names the destination on 69 and moves it to equity once', () => {
    const r = appropriationRubrics({ ...base, movements: [e('692000', 450_00), e('693000', 9_550_00), e('130000', -450_00), e('140000', -9_550_00)], accounts: acc({ '692000': 450_00, '693000': 9_550_00 }) });
    expect(r).toMatchObject({ '6920': 450_00, '694/7': 0 });
    expect(carriedForward(r)).toBe(8_550_00);
  });

  it('also reads a division booked on 69', () => {
    const r = appropriationRubrics({ ...base, movements: [], accounts: acc({ '692000': 450_00, '692100': 50_00, '694000': 1_000_00, '695000': 200_00, '693000': 7_300_00 }) });
    expect(r).toMatchObject({ '6920': 450_00, '6921': 50_00, '694/7': 1_200_00, '694': 1_000_00, '695': 200_00 });
  });
});

describe('notes on fixed assets', () => {
  it('shows the movement of the year, without moves inside a group', () => {
    const l = (entryId: string, code: string, amountCents: number, purchase = false) => ({ entryId, code, amountCents, purchase });
    const [, tangible, financial] = assetNotes(acc({ '240100': 3_000_00, '240109': -1_000_00, '270000': 500_00, '288000': 100_00 }), [
      l('a', '240100', 2_000_00, true), l('credit', '240100', -200_00, true), l('move', '270000', -500_00), l('move', '230000', 500_00),
      l('sold', '240100', -3_000_00), l('sold', '240109', 1_500_00), l('dep', '240109', -900_00),
    ]);
    expect(Object.fromEntries(tangible!.rubrics.map((r) => [r.code, r.cents]))).toEqual({ '8199P': 3_500_00, '8169': 1_800_00, '8179': 3_000_00, '8199': 2_300_00, '8329P': 1_000_00, '8279': 900_00, '8309': 1_500_00, '8329': 400_00 });
    expect(tangible!.netCents).toBe(1_900_00);
    expect(financial!.netCents).toBe(100_00);
  });

  it('leaves out an entry and its reversal', () => {
    const lines = [{ entryId: 'a' }, { entryId: 'b' }, { entryId: 'c' }];
    expect(withoutReversed(lines, [{ entryId: 'b', reversesEntryId: 'a' }, { entryId: 'c', reversesEntryId: 'last-year' }])).toEqual([{ entryId: 'c' }]);
  });
});

const input: AnnualAccountsInput = {
  ...DEFAULT_INPUT,
  address: { street: 'Voorbeeldstraat', number: '1', postalCode: '9000', city: 'Gent' },
  court: 'Gent, afdeling Gent',
  lastDeedOn: '2020-03-02',
  approvedOn: '2026-05-20',
  debtOverFiveYearsCents: 1_000_00,
  directors: [{ firstName: 'An', lastName: 'Voorbeeld & Co', function: 'Bestuurder', street: 'Dorp', number: '2', postalCode: '9000', city: 'Gent', country: 'BE' }],
  valuationRules: 'Afschrijving <lineair>.\n\nVorderingen aan nominale waarde.',
};
const books = {
  balance: acc({ '240100': 3_000_00, '240109': -1_000_00, '400000': 5_000_00, '550000': 13_000_00, '451200': 100_00, '110900': -2_000_00, '140000': -9_100_00, '173000': -4_000_00, '440000': -5_000_00 }),
  result: acc({ '700000': -20_000_00, '610000': 10_900_00, '630200': 1_000_00 }),
  carriedInCents: 1_000_00,
  movements: [],
};

function accounts(over: Partial<AnnualAccounts> = {}): AnnualAccounts {
  const { figures } = bookFigures(books, 'no_capital', input);
  return {
    year: 2025, enterpriseNumber: '0999999922', name: 'Voorbeeld Advies', input, capital: 'no_capital', current: figures, prior: { ...figures, income: { '9900': 5_00 }, appropriation: {} },
    notes: assetNotes(acc({}), [{ entryId: 'a', code: '240100', amountCents: 3_000_00, purchase: true }, { entryId: 'b', code: '240109', amountCents: -1_000_00, purchase: false }]),
    full: null,
    ...over,
  };
}

describe('the file', () => {
  it('has nothing missing and reads back the same', () => {
    const a = accounts();
    expect(missingForFiling(a, [])).toEqual([]);
    const xml = annualAccountsXbrl(a);
    const back = parseFiledAccounts(xml);
    expect(back).toMatchObject({ enterpriseNumber: '0999999922', name: 'Voorbeeld Advies', periodEnd: '2025-12-31', size: 'micro', capital: 'no_capital' });
    expect(back.current.assets).toMatchObject({ '20/58': 20_100_00, '41': 100_00, '24': 2_000_00 });
    expect(back.current.liabilities).toMatchObject({ '10/49': 20_100_00, '14': 9_100_00, '110': 2_000_00 });
    expect(back.current.income).toMatchObject({ '9900': 9_100_00, '9905': 8_100_00 });
    expect(back.current.income['70']).toBeUndefined();
    expect(back.current.appropriation).toEqual({ '9906': 9_100_00, '14P': 1_000_00 });
    expect(back.prior.income).toEqual({ '9900': 5_00 });
    expect(back.otherAmounts).toBe(4);
    expect(xml).not.toContain('PURE');
    expect(xml).toContain('fws/26.0/mod/m87/m87-a.xsd');
    expect(xml).toContain('<open:str>Voorbeeld &amp; Co</open:str>');
    expect(xml).toContain('Afschrijving &lt;lineair&gt;.\n\nVorderingen');
    expect(xml).not.toContain('pcd');
    expect(xml.match(/<met:str2 [^>]*>9000</g)).toHaveLength(2);
  });

  it('gives the function of a director its code, or its text, with the dates of the mandate', () => {
    const [d] = input.directors;
    const xml = annualAccountsXbrl(accounts({ input: { ...input, directors: [{ ...d!, mandateFrom: '2021-04-01', mandateTo: '2025-06-30' }, { ...d!, firstName: 'Bo', function: 'Beheerder' }] } }));
    expect(xml).toMatch(/<fct-enum:list1 [^>]*>fct:m13</);
    expect(xml).toMatch(/<met:str2 [^>]*>Beheerder</);
    expect(xml).toMatch(/<met:dte1 [^>]*>2021-04-01</);
    expect(xml).toMatch(/<met:dte1 [^>]*>2025-06-30</);
    expect(xml).not.toContain('dcl:m27');
    expect(missingForFiling(accounts({ input: { ...input, directors: [{ ...d!, mandateFrom: '2025-04-01', mandateTo: '2024-06-30' }] } }), []).join()).toContain('eindigt voor het begint');
  });

  it('declares every prefix it uses and refers only to contexts that exist', () => {
    const xml = annualAccountsXbrl(accounts({ input: { ...input, modelSize: 'abridged', employees: 3, discloseTurnover: true } }));
    const root = parseXml(xml);
    const declared = new Set([...xml.matchAll(/xmlns:([a-z0-9-]+)=/g)].map((m) => m[1]));
    for (const m of xml.matchAll(/(?:<|dimension="|>)([a-z][a-z0-9-]*):[A-Za-z0-9]+/g)) expect(declared, m[0]).toContain(m[1]);
    const ids = new Set(root.children.filter((c) => c.name === 'context').map((c) => c.attributes.id));
    expect(ids.size).toBe(root.children.filter((c) => c.name === 'context').length);
    for (const f of root.children.filter((c) => c.attributes.contextRef)) expect(ids).toContain(f.attributes.contextRef);
    expect(xml).toContain('/mod/m81/');
    expect(xml).toMatch(/<met:int3 [^>]*unitRef="PURE">3</);
    expect(parseFiledAccounts(xml).current.income['70']).toBe(20_000_00);
  });
});

describe('what is missing', () => {
  it('names every gap', () => {
    const a = accounts({ prior: null, enterpriseNumber: '', input: { ...DEFAULT_INPUT, modelSize: 'abridged' } });
    const text = missingForFiling(a, [{ code: '499000', balanceCents: 12_34 }, { code: '100000', balanceCents: -5 }]).join('\n');
    for (const part of ['ondernemingsnummer', 'straat, huisnummer, postcode, gemeente', 'ondernemingsrechtbank', 'recentste stuk', 'algemene vergadering', 'bestuurder', 'waarderingsregels', 'cijfers van 2024', 'vijf jaar', '499000 heeft een saldo van 12,34', 'geen kapitaal']) expect(text).toContain(part);
  });

  it('refuses figures the model cannot hold', () => {
    const a = accounts();
    a.current = { ...a.current, assets: { ...a.current.assets, '54/58': -1 }, liabilities: { ...a.current.liabilities, '14': 0 } };
    const text = missingForFiling(a, []).join('\n');
    expect(text).toContain('Liquide middelen (54/58) is negatief');
    expect(text).toContain('overgedragen winst (14)');
  });

  it('warns for what the file leaves out', () => {
    const a = accounts();
    a.current.income['62'] = 1;
    expect(filingWarnings(a, { priorFromFiling: false, newerTaxonomy: true }).join('\n')).toMatch(/sociale balans[\s\S]*waarborg[\s\S]*26\.0/);
  });
});

it('picks the version, the size and the address', () => {
  expect([2023, 2024, 2025, 2026].map(taxonomyVersion)).toEqual(['23.0', '25.0', '26.0', '26.0']);
  expect(sizeLimitsExceeded('micro', 2025, { turnoverCents: 900_000_01, totalCents: 450_000_00, employees: 11 })).toBe(2);
  expect(sizeLimitsExceeded('abridged', 2023, { turnoverCents: 9_000_000_01, totalCents: 0, employees: 0 })).toBe(1);
  expect(splitAddress('Lange Voorbeeldstraat 12 bus 3')).toEqual({ street: 'Lange Voorbeeldstraat', number: '12 bus 3' });
  expect(splitAddress('Dorp')).toEqual({ street: 'Dorp', number: '' });
});
