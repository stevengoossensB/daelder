import { describe, expect, it } from 'vitest';
import { type AnnualAccounts, type AnnualAccountsInput, DEFAULT_INPUT, type Figures, assetNotes, bookFigures, filingWarnings, missingForFiling, smallFromFull } from './annual-accounts';
import { DEFAULT_FULL, type FullBooks, type FullInput, bookNotes, completePrior, fullIncomeRubrics, fullNotes, fullNotesOf, isDerived, priorGaps } from './annual-accounts-full';
import { annualAccountsXbrl } from './annual-accounts-xbrl';
import { openingBalance, openingDifferences, parseFiledAccounts } from './filed-accounts';
import { EXTRA_CONTROLS, FULL_LINE_TABLES, FULL_TEXTS, LEGAL_CONTROLS } from './nbb-full';
import { SECTION_NAMES, balanceRubrics, dimsKey, rubricDims, sectionRubrics } from './nbb-rubrics';

// The full model (BE111 to BE114). All companies and amounts are invented.

const K = 1_000_00;
const acc = (o: Record<string, number>) => Object.entries(o).map(([code, balanceCents]) => ({ code, balanceCents }));
const add = (...sets: Record<string, number>[]) => {
  const out: Record<string, number> = {};
  for (const s of sets) for (const [code, n] of Object.entries(s)) out[code] = (out[code] ?? 0) + n;
  return out;
};
type Entry = Record<string, number>;

/** The books of a year from its opening balance and its entries. */
function yearOf(opening: Record<string, number>, entries: Entry[], purchases: readonly number[] = []): FullBooks {
  for (const e of [opening, ...entries]) expect(Object.values(e).reduce((n, x) => n + x, 0), JSON.stringify(e)).toBe(0);
  const all = add(...entries);
  const part = (o: Record<string, number>, result: boolean) => Object.fromEntries(Object.entries(o).filter(([c]) => /^[67]/.test(c) === result));
  const profit = Object.values(part(all, true)).reduce((n, x) => n + x, 0);
  return {
    opening: acc(opening),
    closing: acc(add(opening, part(all, false), profit ? { '140000': profit } : {})),
    result: acc(part(all, true)),
    lines: entries.flatMap((e, i) => Object.entries(e).map(([code, amountCents]) => ({ entryId: `e${i}`, code, amountCents, purchase: purchases.includes(i) }))),
  };
}

describe('the form', () => {
  it('has every place in the taxonomy once and every account under one heading', () => {
    for (const capital of ['capital', 'no_capital'] as const) {
      const headings = SECTION_NAMES.flatMap((s) => sectionRubrics(s, capital, 'full').flatMap((r) => (['current', 'prior'] as const).map((c) => `am${r.negative ? 3 : r.signed ? 2 : 1} ${dimsKey(rubricDims(s, r, c))}`)));
      const notes = fullNotes(capital).flatMap((d) => [...d.columns].map((c) => `${d.type} ${dimsKey([...d.dims.split(' '), c === 'c' ? 'prd:m1' : 'prd:m2'])}`));
      expect(new Set([...headings, ...notes]).size).toBe(headings.length + notes.length);
      const codes = [...SECTION_NAMES.flatMap((s) => sectionRubrics(s, capital, 'full').map((r) => r.code)), ...fullNotes(capital).map((d) => d.code)];
      expect(new Set(codes).size).toBe(codes.length);
      for (const s of SECTION_NAMES) {
        const defs = sectionRubrics(s, capital, 'full');
        const accounts = defs.flatMap((r) => r.accounts ?? []);
        expect(new Set(accounts).size).toBe(accounts.length);
        for (const p of defs.flatMap((r) => r.parts ?? [])) expect(defs.map((r) => r.code)).toContain(p.replace('-', ''));
      }
    }
    expect(new Set([...FULL_LINE_TABLES, ...FULL_TEXTS].map((t) => t.id)).size).toBe(FULL_LINE_TABLES.length + FULL_TEXTS.length);
  });

  it('has controls that only name codes that exist', () => {
    for (const c of [...LEGAL_CONTROLS, ...EXTRA_CONTROLS])
      for (const capital of c.only ? [c.only] : (['capital', 'no_capital'] as const)) {
        const codes = new Set([...SECTION_NAMES.flatMap((s) => sectionRubrics(s, capital, 'full').map((r) => r.code)), ...fullNotes(capital).map((d) => d.code)]);
        for (const t of c.rule.split(' ').filter((x) => !/^([-+=≥≤0]|prior)$/.test(x))) expect(codes.has(t) || codes.has(t.replace(/P$/, '')), `${t} in ${c.rule}`).toBe(true);
      }
  });

  it('gives the same totals as the smaller models', () => {
    const books = acc({ '200000': K, '211000': 2 * K, '280000': 3 * K, '281000': K, '310000': K, '340000': 2 * K, '500000': K, '510000': K, '550000': 9 * K, '451200': K, '100000': -5 * K, '170000': -K, '175100': -2 * K, '175000': -K, '440000': -3 * K, '140000': -10 * K });
    const [small, full] = [balanceRubrics(books, 'capital'), balanceRubrics(books, 'capital', 'full')];
    for (const side of ['assets', 'liabilities'] as const) for (const [code, cents] of Object.entries(small[side])) if (sectionRubrics(side, 'capital', 'full').some((r) => r.code === code)) expect(full[side][code] ?? 0, code).toBe(cents);
    expect(full.assets).toMatchObject({ '280': 3 * K, '281': K, '30/31': K, '34': 2 * K, '50': K, '51/53': K });
    expect(full.liabilities).toMatchObject({ '170': K, '1750': K, '1751': 2 * K });
  });
});

describe('the income statement', () => {
  it('follows the formulas of the model and ends at the same result', () => {
    const { income, unmapped } = fullIncomeRubrics(
      acc({ '700000': -100 * K, '713000': 2 * K, '720000': -K, '740000': -500_00, '604000': 20 * K, '608000': -K, '609400': 3 * K, '610000': 10 * K, '620000': 20 * K, '630200': 5 * K, '649000': -K, '640000': 400_00, '650000': 700_00, '657000': 5_00, '750000': -10_00, '751000': -20_00, '756000': -1_00, '661000': K, '660000': 2 * K, '763100': -3 * K, '763000': -K, '670000': 8 * K, '771000': -K, '690000': 5, '680000': 7 }),
    );
    expect(income).toMatchObject({ '70': 100 * K, '71': -2 * K, '72': K, '600/8': 19 * K, '609': 3 * K, '60': 22 * K, '649': -K, '650': 700_00, '652/9': 5_00, '750': 10_00, '751': 20_00, '752/9': 1_00, '66B': K, '66A': 2 * K, '76A': K, '76B': 3 * K, '670/3': 8 * K, '77': K, '67/77': 7 * K, '680': 7 });
    expect(income['9905']).toBe(100_500_00 - 58_400_00 + 3_031_00 - 1_705_00 - 7 - 7 * K);
    expect(unmapped).toEqual([]);
    expect(fullIncomeRubrics(acc({ '600': 1, '789000': -2 })).income['9905']).toBe(1);
  });
});

describe('notes from the books', () => {
  const opening = { '222000': 200 * K, '222009': -20 * K, '270000': 5 * K, '240100': 9 * K, '240109': -3 * K, '280000': 50 * K, '281000': 10 * K, '211000': K, '100000': -252 * K };

  it('tells acquisitions, transfers, disposals and depreciation of a kind of asset apart', () => {
    const n = bookNotes(
      yearOf(opening, [
        { '240100': 4 * K, '411000': 840_00, '440000': -4_840_00 },
        { '240100': -500_00, '440000': 500_00 },
        { '270000': -5 * K, '222000': 5 * K },
        { '240100': -2 * K, '240109': 1_500_00, '416000': K, '763000': -500_00 },
        { '630200': 7 * K, '222009': -6 * K, '240109': -K },
        { '240109': 200_00, '630200': -200_00 },
        { '222009': 300_00, '760000': -300_00 },
      ], [0, 1]),
      null,
    );
    expect(n).toMatchObject({ '8193P': 9 * K, '8163': 3_500_00, '8173': 2 * K, '8323P': 3 * K, '8273': 800_00, '8303': 1_500_00 });
    expect(n).toMatchObject({ '8191P': 200 * K, '8181': 5 * K, '8186': -5 * K, '8196P': 5 * K, '8271': 6 * K, '8281': 300_00, '760': 300_00 });
    expect(n['8183']).toBeUndefined();
  });

  it('follows shares and loans', () => {
    const n = bookNotes(
      yearOf(opening, [
        { '280000': 8 * K, '280100': -6 * K, '550000': -2 * K },
        { '661000': K, '280900': -K },
        { '280000': -10 * K, '550000': 12 * K, '763100': -2 * K },
        { '281000': 3 * K, '550000': -3 * K },
        { '550000': K, '281000': -K },
        { '661000': 2 * K, '281900': -2 * K },
        { '281000': -2 * K, '281900': 2 * K },
        { '281000': 50_00, '754000': -50_00 },
      ], [0, 2]),
      null,
    );
    expect(n).toMatchObject({ '8391P': 50 * K, '8361': 8 * K, '8371': 10 * K, '8541': 6 * K, '8471': K, '281P': 10 * K, '8581': 3 * K, '8591': K, '8601': 2 * K, '8621': 50_00, '661': 3 * K });
    expect(n['8631'] ?? 0).toBe(0);
    expect(n['8651'] ?? 0).toBe(0);
  });

  it('takes the purchase value from the notes of the year before when an opening balance has only the net value', () => {
    const books = yearOf({ '240000': 6 * K, '100000': -6 * K }, [{ '630200': K, '240009': -K }]);
    expect(bookNotes(books, { '8193': 9 * K, '8323': 3 * K })).toMatchObject({ '8193P': 9 * K, '8323P': 3 * K, '8273': K });
    expect(bookNotes(books, { '8193': 9 * K, '8323': 2 * K })).toMatchObject({ '8193P': 6 * K });
  });

  it('counts an account in 8 as revaluation only when there is a revaluation surplus', () => {
    const surplus = bookNotes(yearOf({ '220000': K, '220008': 500_00, '120000': -500_00, '100000': -K }, []), null);
    expect(surplus).toMatchObject({ '8191P': K, '8251P': 500_00 });
    expect(bookNotes(yearOf({ '220000': K, '220008': 500_00, '100000': -1_500_00 }, []), null)).toMatchObject({ '8191P': 1_500_00 });
  });

  it('splits formation expenses, debts and the result', () => {
    const n = bookNotes(
      yearOf({ '200000': 2 * K, '173000': -20 * K, '550000': 18 * K }, [
        { '630000': 500_00, '200000': -500_00 }, { '200000': K, '550000': -K }, { '173000': 5 * K, '423000': -5 * K },
        { '620000': 2 * K, '625000': 100_00, '624000': 50_00, '455000': -2_150_00 }, { '631000': 30_00, '390000': -30_00 }, { '634000': -20_00, '409000': 20_00 }, { '638100': -10_00, '638000': 40_00, '164000': -30_00 },
        { '670000': 3 * K, '670100': -K, '670200': 500_00, '671000': 20_00, '671200': 10_00, '450000': -2_530_00 }, { '762100': -5_00, '762000': -6_00, '164000': 11_00 }, { '650300': -7_00, '650000': 7_00 },
      ]),
      null,
    );
    expect(n).toMatchObject({ '20P': 2 * K, '8002': K, '8003': 500_00, '200/2': 2_500_00, '8841': 5 * K, '450': 2_530_00 });
    expect(n).toMatchObject({ '620': 2 * K, '623': 100_00, '624': 50_00, '9110': 30_00, '9113': 20_00, '9115': 40_00, '9116': 10_00, '9135': 3 * K, '9136': K, '9137': 500_00, '9139': 20_00, '9140': 10_00, '7620': 6_00, '7621': 5_00, '6502': 7_00 });
  });
});

// ===== A whole year =====

const PRIOR_YEAR = { '211000': 5 * K, '211009': -K, '222000': 200 * K, '222009': -20 * K, '240100': 9 * K, '280000': 50 * K, '288000': K, '340000': 12 * K, '400000': 30 * K, '550000': 100 * K, '130000': -10 * K, '133000': -40 * K, '140000': -5 * K, '172000': -10 * K, '173000': -100 * K, '440000': -20 * K };
const ENTRIES: Entry[] = [
  { '400000': 121 * K, '700000': -100 * K, '451000': -21 * K },
  { '610000': 40 * K, '411000': 8_400_00, '440000': -48_400_00 },
  { '620000': 10 * K, '621000': 2 * K, '455000': -12 * K },
  { '630200': 7 * K, '222009': -5 * K, '240109': -2 * K },
  { '650000': 3 * K, '550000': -3 * K },
  { '550000': 20_00, '751000': -20_00 },
  { '670000': 5 * K, '450000': -5 * K },
  { '173000': 15 * K, '423000': -15 * K },
  { '451000': 21 * K, '411000': -8_400_00, '451200': -12_600_00 },
  { '140000': 13 * K, '130000': -3 * K, '471000': -10 * K },
];
const FULL: FullInput = {
  ...DEFAULT_FULL,
  values: { '8833': 4 * K, '8843': 40 * K, '9145': 8_400_00, '9146': 21 * K, '9147': 3 * K, '9148': 0, '9086': 1, '8761': 100, '8762': 100 },
  lines: { '6.10-1': [{ title: 'Advies & opleiding', amountCents: 100 * K, priorCents: 90 * K, shares: 0 }] },
  texts: { '6.14-t1': 'Groepsverzekering.' },
  participations: [{ name: 'Dochter & Co', enterpriseNumber: '0403170701', street: 'Kaai', number: '3', postalCode: '8000', city: 'Brugge', country: 'BE', kind: 'Gewone aandelen', shares: 50, directBps: 6_050, subsidiariesBps: 0, accountsOn: '2024-12-31', currency: 'USD', equityCents: 80 * K, resultCents: -K }],
  consolidation: 'small_group',
};

function accounts(form: 'bv' | 'nv', over: Partial<AnnualAccountsInput> = {}, priorFigures?: Figures): { a: AnnualAccounts; books: FullBooks } {
  const capital = form === 'nv' ? 'capital' : 'no_capital';
  const start: Record<string, number> = { ...PRIOR_YEAR, [form === 'nv' ? '100000' : '111000']: 0 };
  start[form === 'nv' ? '100000' : '111000'] = -Object.values(start).reduce((n, x) => n + x, 0);
  const books = yearOf(start, ENTRIES);
  const input: AnnualAccountsInput = {
    ...DEFAULT_INPUT, modelSize: 'full', legalForm: form, employees: 1, debtOverFiveYearsCents: 44 * K, address: { street: 'Voorbeeldstraat', number: '1', postalCode: '9000', city: 'Gent' }, court: 'Gent, afdeling Gent', lastDeedOn: '2020-03-02', approvedOn: '2026-05-20',
    directors: [{ firstName: 'An', lastName: 'Voorbeeld', function: 'Bestuurder', street: 'Dorp', number: '2', postalCode: '9000', city: 'Gent', country: 'BE' }], valuationRules: 'Afschrijving lineair.', full: FULL, ...over,
  };
  const movements = books.lines.filter((l) => l.entryId === 'e9');
  const { figures } = bookFigures({ balance: books.closing, result: books.result, carriedInCents: 5 * K, movements }, capital, input, 'full');
  const prior = priorFigures ?? bookFigures({ balance: acc(start), result: [], carriedInCents: 5 * K, movements: [] }, capital, input, 'full').figures;
  const full = fullNotesOf({ capital, current: figures, prior, input: input.full, books: bookNotes(books, null), before: null, debtOverFiveYearsCents: input.debtOverFiveYearsCents, employees: input.employees });
  return { books, a: { year: 2025, enterpriseNumber: '0999999922', name: 'Voorbeeld Groep', input, capital, current: figures, prior, notes: assetNotes([], []), full } };
}

describe('a whole year', () => {
  it.each([['bv', 'm82'], ['nv', 'm02']] as const)('of a %s passes the controls and reads back the same', (form, model) => {
    const { a } = accounts(form);
    expect(missingForFiling(a, [])).toEqual([]);
    const warnings = filingWarnings(a, { priorFromFiling: false, newerTaxonomy: false });
    expect(warnings.filter((w) => w.includes('klopt niet'))).toEqual([]);
    expect(warnings.join('\n')).toMatch(/sociale balans[\s\S]*jaarverslag/);
    const xml = annualAccountsXbrl(a);
    expect(xml).toContain(`fws/26.0/mod/${model}/${model}-a.xsd`);
    const back = parseFiledAccounts(xml);
    expect(back).toMatchObject({ size: 'full', capital: a.capital });
    for (const s of SECTION_NAMES)
      for (const r of sectionRubrics(s, a.capital, 'full')) {
        expect(back.current[s][r.code] ?? 0, r.code).toBe(a.current[s][r.code] ?? 0);
        expect(back.prior[s][r.code] ?? 0, r.code).toBe(a.prior![s][r.code] ?? 0);
      }
    for (const d of fullNotes(a.capital)) expect(back.notes.current[d.code] ?? 0, d.code).toBe(a.full!.current[d.code] ?? 0);
    expect(back.notes.current).toMatchObject({ '8842': 45 * K, '8843': 40 * K, '9087': 10, '9148': 0 });
  });

  it('writes lines, shares and participations with their own units', () => {
    const xml = annualAccountsXbrl(accounts('nv').a);
    expect(xml).toContain('<open:id>1</open:id>');
    expect(xml).toContain('<open:str>Dochter &amp; Co</open:str>');
    expect(xml).toMatch(/<met:pct1 [^>]*unitRef="PURE">0\.6050</);
    expect(xml).toMatch(/<met:am2 [^>]*unitRef="USD">-1000\.00</);
    expect(xml).toMatch(/<met:int2 [^>]*unitRef="SHARES">100</);
    expect(xml).toMatch(/<met:dec1 [^>]*unitRef="PURE">1\.0</);
    for (const unit of ['EUR', 'USD', 'SHARES', 'PURE']) expect(xml.split(`<unit id="${unit}">`)).toHaveLength(2);
  });

  it('says which control fails', () => {
    const { a } = accounts('bv', { full: { ...FULL, values: { ...FULL.values, '8843': 30 * K, '760': 5 * K, '9126': K } } });
    const text = missingForFiling(a, []).join('\n');
    expect(text).toContain('Verdeel de schulden die na meer dan vijf jaar vervallen (44.000,00)');
    expect(text).toContain('Toelichting 6.12: 76A = 760 + 7620 + 7630 + 764/8 klopt niet (0,00 tegenover 5.000,00)');
    expect(text).toContain('Kapitaalsubsidies (9125, toelichting 6.11) is negatief');
  });

  it('asks for what only the user knows', () => {
    const warnings = filingWarnings(accounts('bv', { full: DEFAULT_FULL }).a, { priorFromFiling: false, newerTaxonomy: false }).join('\n');
    for (const code of ['9145', '9146', '9147', '9148']) expect(warnings).toContain(code);
    expect(warnings).toContain('deelnemingen (toelichting 6.5.1)');
    const own = accounts('bv', { full: { ...FULL, participations: [{ ...FULL.participations[0]!, enterpriseNumber: '0999999922' }] } }).a;
    expect(missingForFiling(own, []).join()).toContain('van de vennootschap zelf');
  });

  it('opens the next year from a filing in the full model', () => {
    const filed = parseFiledAccounts(annualAccountsXbrl(accounts('nv').a));
    const opening = openingBalance(filed);
    const booked = opening.lines.map((l) => ({ code: l.account.code, balanceCents: l.amountCents }));
    expect(openingDifferences(filed, booked)).toEqual([]);
    expect(booked).toContainEqual({ code: '280000', balanceCents: 50 * K });
    expect(booked).toContainEqual({ code: '172000', balanceCents: -10 * K });
  });
});

describe('the year before from another model', () => {
  const start = add(PRIOR_YEAR, { '111000': -231 * K });
  const small = bookFigures({ balance: acc(start), result: acc({ '700000': -9 * K, '610000': 4 * K }), carriedInCents: 0, movements: [] }, 'no_capital', DEFAULT_INPUT).figures;

  it('gets its details from the opening balance and from the user', () => {
    // As it reads from a file: no zeros.
    const filed = Object.fromEntries(Object.entries(small).map(([s, r]) => [s, Object.fromEntries(Object.entries(r).filter(([, n]) => n !== 0))])) as Figures;
    expect(priorGaps(completePrior(filed, {}, 'no_capital'), 'no_capital').map((g) => g.code)).toEqual(['28', '30/36', '170/4', '9901']);
    const opening = balanceRubrics(acc(start), 'no_capital', 'full');
    const known = completePrior(filed, {}, 'no_capital', opening);
    expect(known.assets).toMatchObject({ '28': 51 * K, '280': 50 * K, '285/8': K, '34': 12 * K });
    expect(known.liabilities).toMatchObject({ '172': 10 * K, '173': 100 * K });
    expect(priorGaps(known, 'no_capital')).toMatchObject([{ code: '9901', parts: expect.arrayContaining([{ code: '61', label: 'Diensten en diverse goederen' }]) }]);
    const done = completePrior(filed, { '61': 4 * K }, 'no_capital', opening);
    expect(done.income).toMatchObject({ '70/76A': 9 * K, '60/66A': 4 * K, '9901': 5 * K });
    expect(priorGaps(done, 'no_capital')).toEqual([]);
  });

  it('can go back to a smaller model', () => {
    const full = bookFigures({ balance: acc(start), result: acc({ '700000': -9 * K, '610000': 4 * K, '609400': K }), carriedInCents: 0, movements: [] }, 'no_capital', DEFAULT_INPUT, 'full').figures;
    const back = smallFromFull(full);
    expect(back.income).toMatchObject({ '9900': 4 * K, '60/61': 5 * K, '9901': 4 * K });
    expect(back.liabilities).toMatchObject({ '172/3': 110 * K, '174/0': 0 });
  });
});

it('does not let anyone type a code that follows from others', () => {
  for (const code of ['8193', '8323', '8842', '9291', '76', '9134']) expect(isDerived(code), code).toBe(true);
  for (const code of ['8843', '8686', '51', '9145', '8163']) expect(isDerived(code), code).toBe(false);
});
