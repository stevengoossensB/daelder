import { describe, expect, it } from 'vitest';
import texts from './catalog.json';
import collector from './collect.cjs';

const catalog = texts as unknown as Record<string, string[]>;
const found = collector.collect();
const holes = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])];

describe('the translations of the app', () => {
  it('has French and English for every text of a screen (add them with `pnpm i18n`)', () => {
    const missing = [...found].filter(([key]) => !catalog[key]?.[0] || !catalog[key]?.[1]).map(([key, place]) => `${place}: ${key}`);
    expect(missing).toEqual([]);
  });

  it('has no texts that are gone (take them out with `pnpm i18n`)', () => {
    expect(Object.keys(catalog).filter((key) => !found.has(key))).toEqual([]);
  });

  it('fills in nothing that the Dutch text does not have', () => {
    const wrong = Object.entries(catalog).filter(([key, translations]) => translations.length !== 2 || translations.some((t) => holes(t).some((h) => !holes(key).includes(h))));
    expect(wrong).toEqual([]);
  });

  it('leaves out at most the ending of a plural', () => {
    const wrong = Object.entries(catalog).filter(([key, translations]) => translations.some((t) => holes(key).some((h) => !holes(t).includes(h) && !new RegExp(`[a-z]\\${h.slice(0, -1)}\\}`).test(key))));
    expect(wrong).toEqual([]);
  });
});
