import { describe, expect, it } from 'vitest';
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from './password';

const me = { name: 'Bo Boekhouder', email: 'bo.boekhouder@tulpenveld.example' };
const problem = (password: string) => passwordProblem(password, me);

describe('passwordProblem', () => {
  it.each(['paard-gitaar-wolk', 'zeventien blauwe emmers', 'x7$Kq9!vLm2#Tz', 'Tr0ubadour&fietsbel', '73910482650184', 'mijn oma bakt taart', 'żółw i kaczka idą', '🦊🐢🌵🚲🧀🎈🪁🧲🍋🥨🪐🧦'])('takes %s, without rules about which characters', (p) => {
    expect(problem(p)).toBeNull();
  });

  it('wants 12 to 128 characters', () => {
    expect([PASSWORD_MIN, PASSWORD_MAX]).toEqual([12, 128]);
    expect(problem('fietsbel-wo')).toBe('too_short');
    expect(problem('fietsbel-wol')).toBeNull();
    const long = 'paard gitaar wolk '.repeat(8);
    expect(problem(long.slice(0, 128))).toBeNull();
    expect(problem(long.slice(0, 129))).toBe('too_long');
    // Counted as Better Auth counts, or it would refuse later what was taken here.
    expect(problem('🦊🐢🌵🚲🧀')).toBe('too_short');
  });

  it.each(['wachtwoord123', 'Wachtwoord2026!', 'W@chtw00rd!!!', 'password1234', 'P@ssw0rd2026', 'welkom01welkom01', 'qwertyuiop12', 'qwerty123456', '123456789012', '210987654321', 'aaaaaaaaaaaa', 'abcabcabcabc', 'abcdefghijkl', 'Januari2026!!', 'administrator', 'iloveyou1234', 'letmein-letmein', '            ', 'boekhouding2026', '1q2w3e4r5t6y'])('refuses the common %s', (p) => {
    expect(problem(p)).toBe('common');
  });

  it.each(['boekhouder2026', 'Tulpenveld!!2026', 'BoBoekhouder12', 'tulpenveld.example', 'bo.boekhouder@tulpenveld.example', 'daelder-daelder'])('refuses %s: the name, the address or the app', (p) => {
    expect(problem(p)).toBe('personal');
  });

  it('takes a name with enough next to it', () => {
    expect(problem('tulpenveld-gitaar-wolk')).toBeNull();
  });

  it('does not trip over characters that mean something in a pattern', () => {
    expect(passwordProblem('paard-gitaar-wolk', { name: '((( .* [a', email: 'a+b(c@x.example' })).toBeNull();
  });
});
