import { describe, expect, it } from 'vitest';
import transformer from './transform.cjs';

const { transform } = transformer;
const keys = (source: string, file = 'a.tsx') => transform(source, file).texts.map((t) => t.key);

describe('transform', () => {
  it('finds the texts of a screen, and not its class names or links', () => {
    expect(keys('const A = () => <a className="flex gap-2 text-sm" href="/bank/nieuw" title="Terug"><b>Bank</b> bijwerken</a>;')).toEqual(['Terug', 'Bank', 'bijwerken']);
  });

  it('keeps a sentence with values together', () => {
    const { texts, code } = transform('const A = ({ n }) => <p>Er zijn {n} facturen open.</p>;', 'a.tsx');
    expect(texts[0]!.key).toBe('Er zijn {0} facturen open.');
    expect(code).toContain('__r("Er zijn {0} facturen open.", [');
  });

  it('translates messages and labels that come from elsewhere, and never a name', () => {
    const { code } = transform('const A = ({ state, contact }) => <p title={contact.name}>{state.error}{contact.name}</p>;', 'a.tsx');
    expect(code).toContain('__x(state.error)');
    expect(code).not.toContain('__x(contact.name)');
  });

  it('takes the messages of a list, and leaves a list without texts alone', () => {
    expect(keys("if (!x) warnings.push('Vul de naam in.');", 'a.ts')).toEqual(['Vul de naam in.']);
    expect(transform('const A = ({ v }) => <ul>{v.warnings.map((w) => <li key={w}>{w}</li>)}{v.names.map((n) => <li key={n}>{n}</li>)}</ul>;', 'a.tsx').code).toMatch(/\{__x\(w\)\}.*>\{n\}</);
  });

  it('takes the texts of other files without changing them', () => {
    const source = "throw new AppError(`Factuur ${n} bestaat niet.`);";
    expect(keys(source, 'a.ts')).toEqual(['Factuur {0} bestaat niet.']);
    expect(transform(source, 'a.ts').code).toBe(source);
  });
});
