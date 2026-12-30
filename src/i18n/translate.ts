import type { Language } from './languages';

/**
 * Looks up Dutch texts in another language (BE86). Pure: the catalog comes in as an argument, so that this works in the
 * browser, on the server and in a test. What is not in the catalog stays as it is.
 */

/** Dutch text, with `{0}` for what is filled in, and its translation. */
export type Catalog = Record<string, string>;

const MONTHS: Record<Exclude<Language, 'nl'>, string[]> = {
  fr: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};
const DUTCH_MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

const NUMBER = /^((?:EUR|€)[ \u00a0]|)(-?)(\d{1,3}(?:\.\d{3})+|\d+)(,\d+)?([ \u00a0]?%|)$/;
const DATE = /^(\d{2})-(\d{2})-(\d{4})$/;
const LONG_DATE = new RegExp(`^(?:(\\d{1,2}) )?(${DUTCH_MONTHS.join('|')})(?: (\\d{4}))?(?: om (\\d{2}:\\d{2}))?$`);

/** An amount, percentage or date in the notation of the language. Anything else comes back unchanged. */
export function notation(language: Language, value: string): string {
  if (language === 'nl') return value;
  const n = NUMBER.exec(value);
  if (n) {
    const [, currency = '', sign = '', whole = '', decimals = '', percent = ''] = n;
    // Digits alone can be a year or a number of an account.
    if (!whole.includes('.') && !decimals) return value;
    // "1.234" without a currency or decimals can just as well be a version or a code.
    if (!currency && !decimals) return value;
    return language === 'fr'
      ? `${currency}${sign}${whole.replaceAll('.', '\u00a0')}${decimals}${percent}`
      : `${currency}${sign}${whole.replaceAll('.', ',')}${decimals.replace(',', '.')}${percent}`;
  }
  const d = DATE.exec(value);
  if (d) return `${d[1]}/${d[2]}/${d[3]}`;
  // A month on its own can start with a capital, as the heading of a choice.
  const name = value.charAt(0).toLowerCase() + value.slice(1);
  if (name !== value && DUTCH_MONTHS.includes(name)) {
    const month = MONTHS[language][DUTCH_MONTHS.indexOf(name)]!;
    return month.charAt(0).toUpperCase() + month.slice(1);
  }
  const l = LONG_DATE.exec(value);
  if (l) {
    const month = MONTHS[language][DUTCH_MONTHS.indexOf(l[2]!)]!;
    const day = l[1] === '1' && language === 'fr' ? '1er' : l[1];
    return [day, month, l[3], l[4] && `${language === 'fr' ? 'à' : 'at'} ${l[4]}`].filter(Boolean).join(' ');
  }
  return value;
}

/** Puts the values in the places of a text. */
export const fill = (text: string, values: readonly unknown[]): string => text.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)]));

const HOLE = /\{\d+\}/;
const LETTERS = /[a-zà-ÿ]/gi;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Pattern {
  /** The longest piece of fixed text: a quick way to pass over most patterns. */
  piece: string;
  test: RegExp;
  /** Which value stands in which place. */
  places: number[];
  translation: string;
  weight: number;
}

/** How many different texts are remembered. */
const REMEMBERED = 5000;

export class Translator {
  private readonly patterns: Pattern[] = [];
  private readonly found = new Map<string, string>();

  constructor(
    readonly language: Language,
    private readonly catalog: Catalog,
  ) {
    for (const [key, translation] of Object.entries(catalog)) {
      if (!HOLE.test(key)) continue;
      const pieces = key.split(/\{\d+\}/);
      const weight = pieces.join('').match(LETTERS)?.length ?? 0;
      // Too little fixed text to be sure that it is this text, and not something a user typed.
      if (weight < 8 || !pieces.some((p) => /[a-zà-ÿ]{4}/i.test(p))) continue;
      this.patterns.push({
        piece: pieces.reduce((a, b) => (b.length > a.length ? b : a)),
        test: new RegExp(`^${pieces.map(escape).join('([^]*?)')}$`),
        places: [...key.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1])),
        translation,
        weight,
      });
    }
    this.patterns.sort((a, b) => b.weight - a.weight);
  }

  /** A text that stands in the code, with the spaces around it as they were. */
  text(value: string): string {
    const key = value.replace(/\s+/g, ' ').trim();
    const translation = Object.hasOwn(this.catalog, key) ? this.catalog[key]! : null;
    if (translation === null) return value;
    return `${/^\s/.test(value) ? ' ' : ''}${translation}${/\s$/.test(value) ? ' ' : ''}`;
  }

  /** A text that was put together elsewhere, such as the message of a service. */
  message(value: string): string {
    const known = this.found.get(value);
    if (known !== undefined) return known;
    const translation = this.whole(value) ?? this.sentences(value) ?? notation(this.language, value);
    if (this.found.size >= REMEMBERED) this.found.clear();
    this.found.set(value, translation);
    return translation;
  }

  private whole(value: string): string | null {
    const key = value.replace(/\s+/g, ' ').trim();
    if (Object.hasOwn(this.catalog, key)) return this.text(value);
    for (const p of this.patterns) {
      if (!key.includes(p.piece.trim())) continue;
      const m = p.test.exec(key);
      if (!m) continue;
      const values: string[] = [];
      p.places.forEach((place, i) => (values[place] = this.value(m[i + 1]!)));
      return fill(p.translation, values);
    }
    return null;
  }

  /** What was filled in: an amount, a date, or a word of the app such as "facturen" or "3 dagen". Names stay as they are. */
  private value(value: string): string {
    // A part that is only there sometimes brings its own space: "De kosten{0} tellen dubbel" with " en de btw".
    const inside = value.trim();
    // "De vergelijking met de aangiften" in "{0} is er alleen voor een vennootschap": more than a word, so no name.
    if (/\S\s+\S/.test(value) && Object.hasOwn(this.catalog, value)) return this.text(value);
    // The country of a supplier, in "een Belgisch btw-nummer".
    if (/^(Belgisch|Nederlands)e?$/.test(value)) return this.language === 'fr' ? this.text(value).toLowerCase() : this.text(value);
    if (inside !== value) return inside ? value.replace(inside, () => this.value(inside)) : value;
    if (/^[a-zà-ÿ]/.test(value)) return this.whole(value) ?? notation(this.language, value);
    const counted = /^(\d+) ([a-zà-ÿ][a-zà-ÿ -]*)$/.exec(value);
    if (counted) {
      const date = notation(this.language, value);
      return date === value ? `${counted[1]} ${this.text(counted[2]!)}` : date;
    }
    return /[a-z]{4}.*[.!?]$/.test(value) ? this.message(value) : notation(this.language, value);
  }

  /** Several messages in a row. */
  private sentences(value: string): string | null {
    const parts = value.split(/(?<=[.!?:]) (?=\S)/);
    if (parts.length < 2) return null;
    // As many sentences together as are known: a message can hold more than one.
    const out: string[] = [];
    let some = false;
    for (let from = 0; from < parts.length; ) {
      let to = Math.min(parts.length, from + 6);
      let translation: string | null = null;
      for (; to > from; to--) {
        translation = this.whole(parts.slice(from, to).join(' '));
        if (translation !== null) break;
      }
      if (translation === null) {
        out.push(parts[from]!);
        from++;
      } else {
        some = true;
        out.push(translation);
        from = to;
      }
    }
    return some ? out.join(' ') : null;
  }
}
