/**
 * What a password must be (PLAN.md fase 18, B184): long, and not one that is tried first. No rules about digits or
 * punctuation. The check is done here, so no password ever goes to another service.
 */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export type PasswordProblem = 'too_short' | 'too_long' | 'common' | 'personal';

/** What has to be left after taking out common words, rows and years. */
const ENOUGH = 5;

/** Words and rows of keys that the lists of leaked passwords are full of, Dutch and English. */
const COMMON = `
wachtwoord wachtwoorden password passwort passw0rd passwd pass welkom welcome geheim secret hallo hello
qwertyuiop asdfghjkl zxcvbnm qwerty qwertz azerty asdfgh asdf zxcvbn qazwsx wsxedc 1q2w3e4r5t6y 1q2w3e4r5t 1q2w3e4r 1q2w3e 1qaz2wsx 3edc q1w2e3r4t5y6 q1w2e3r4 zaq12wsx
abc abcd abc123 test testtest tester demo admin administrator beheerder beheer root user gebruiker guest gast login inloggen letmein access toegang master changeme veranderen default
iloveyou ikhouvanjou ikhouvan lovelove love liefde schatje schat lieverd liefje knuffel princess prinses sunshine zonnetje flower bloem bloemen monkey dragon shadow superman batman pokemon starwars football voetbal baseball basketball hockey hond poes
ajax feyenoord psv amsterdam rotterdam utrecht eindhoven groningen nederland holland oranje belgie europa
januari februari maart april juni juli augustus september oktober november december january february march june july august october
maandag dinsdag woensdag donderdag vrijdag zaterdag zondag monday tuesday wednesday thursday friday saturday sunday
winter zomer herfst lente voorjaar najaar summer spring autumn
boekhouding boekhouden administratie accounting bookkeeping factuur facturen belasting belastingdienst bedrijf company zakelijk kantoor office computer internet google facebook instagram linkedin microsoft windows apple samsung iphone
michael jennifer jessica daniel thomas charlie jordan ashley nicole jeroen sander marieke
trustno1 whatever freedom killer ninja mustang jezus jesus god vader moeder mama papa mijn my nieuw new
`.trim().split(/\s+/);

/** Rows that somebody types or counts along, forwards and backwards. */
const ROWS = ['abcdefghijklmnopqrstuvwxyz', '01234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'].flatMap((r) => [r, [...r].reverse().join('')]);

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };
/** One character in, one out, so that places in the two stay the same. */
const plain = (text: string) => [...text].map((c) => LEET[c] ?? c).join('');

/** Replaces what was found by a space, so that what was on both sides of it does not become a new word. */
function takeOut(text: string, words: string[]): string {
  let left = text;
  for (const word of [...words].sort((a, b) => b.length - a.length)) {
    for (const [seen, wanted] of [[(t: string) => t, word], [plain, plain(word)]] as [(t: string) => string, string][]) {
      for (let at = seen(left).indexOf(wanted); at >= 0; at = seen(left).indexOf(wanted)) left = left.slice(0, at) + ' '.repeat(wanted.length) + left.slice(at + wanted.length);
    }
  }
  return left;
}

/** Runs of three or more that repeat (aaa) or follow a row (123, cba). */
function withoutRuns(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; ) {
    let n = 1;
    while (i + n < text.length && text[i + n] === text[i]) n++;
    if (n < 3) {
      n = 1;
      while (i + n < text.length && ROWS.some((r) => r.includes(text.slice(i, i + n + 1)))) n++;
    }
    out += n >= 3 ? ' ' : text.slice(i, i + n);
    i += n;
  }
  return out;
}

const enoughLeft = (text: string) =>
  [...withoutRuns(text.replace(/(?:19|20)\d\d/g, ' ')).replace(/[\s!-/:-@[-`{-~]/g, '')].length >= ENOUGH;

/** A password of the same few characters over and over (abcabcabc). */
const repeats = (text: string) => /^(.{1,6}?)\1{2,}.{0,5}$/su.test(text);

/** What is wrong with this password for this person, or null. */
export function passwordProblem(password: string, person: { name: string; email: string }): PasswordProblem | null {
  if (password.length < PASSWORD_MIN) return 'too_short';
  if (password.length > PASSWORD_MAX) return 'too_long';
  const text = password.toLowerCase();
  const left = takeOut(text, COMMON);
  if (repeats(text) || !enoughLeft(left)) return 'common';
  const own = [...person.name.toLowerCase().split(/[^\p{L}\p{N}]+/u), ...person.email.toLowerCase().split(/[^\p{L}\p{N}]+/u), 'daelder'].filter((w) => w.length >= 2);
  if (!enoughLeft(takeOut(left, own)) || !enoughLeft(takeOut(takeOut(text, own), COMMON))) return 'personal';
  return null;
}
