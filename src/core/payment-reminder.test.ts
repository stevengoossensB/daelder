import { describe, expect, it } from 'vitest';
import { INVOICE_LANGUAGES } from './invoice-language';
import { EXAMPLE_VALUES, fillMailText, mailTemplateErrors, placeholdersLeft } from './invoice-mail';
import { DEFAULT_REMINDER_DAYS, REMINDER_KINDS, defaultReminderText, reminderKind, reminderState } from './payment-reminder';

// BE78: when an invoice gets a reminder, and what it says. All data is invented.

describe('reminderState', () => {
  const invoice = { kind: 'invoice', status: 'final', dueDate: '2026-03-01', openCents: 12100, reminders: 0, lastReminderOn: null };
  const at = (today: string, over: Partial<Parameters<typeof reminderState>[0]> = {}) => reminderState({ ...invoice, ...over }, DEFAULT_REMINDER_DAYS, today);
  it('is nothing for what is paid, credited, not due or not final', () => {
    expect(at('2026-03-01')).toBeNull();
    expect(at('2026-04-01', { openCents: 0 })).toBeNull();
    expect(at('2026-04-01', { openCents: -100 })).toBeNull();
    expect(at('2026-04-01', { kind: 'credit_note' })).toBeNull();
    expect(at('2026-04-01', { status: 'draft' })).toBeNull();
    expect(at('2026-04-01', { dueDate: null })).toBeNull();
  });
  it('waits the days of the settings after the due date', () => {
    expect(at('2026-03-02')).toEqual({ due: false, from: '2026-03-08', number: 1, daysLate: 1 });
    expect(at('2026-03-08')).toEqual({ due: true, from: '2026-03-08', number: 1, daysLate: 7 });
  });
  it('and then after the last reminder', () => {
    expect(at('2026-03-20', { reminders: 1, lastReminderOn: '2026-03-10' })).toEqual({ due: false, from: '2026-03-24', number: 2, daysLate: 19 });
    expect(at('2026-03-24', { reminders: 1, lastReminderOn: '2026-03-10' })).toMatchObject({ due: true, number: 2 });
  });
});

describe('the standard texts', () => {
  it('are there for the first and a later reminder, in every language and for both countries', () => {
    for (const language of INVOICE_LANGUAGES) {
      for (const country of ['NL', 'BE'] as const) {
        const [first, next] = REMINDER_KINDS.map((kind) => defaultReminderText(country, kind, language));
        expect(first).not.toEqual(next);
        for (const t of [first!, next!]) {
          expect(mailTemplateErrors(t)).toEqual([]);
          for (const p of ['{openstaand}', '{vervaldatum}', '{factuurnummer}', '{iban}']) expect(t.body).toContain(p);
          expect(placeholdersLeft(fillMailText(t, { ...EXAMPLE_VALUES, language }))).toEqual([]);
        }
      }
    }
  });
  it('ask for the open amount and nothing else, with the Belgian payment reference in Belgium', () => {
    const say = (country: 'NL' | 'BE') => fillMailText(defaultReminderText(country, 'first', 'nl'), { ...EXAMPLE_VALUES, openCents: 5000, language: 'nl' }).body;
    expect(say('NL')).toContain('EUR 50,00');
    expect(say('NL')).toContain('onder vermelding van het factuurnummer');
    expect(say('BE')).toContain('met de mededeling die op de factuur staat');
    expect(say('NL')).not.toMatch(/kosten|rente|aanmaning/i);
  });
  it('count from the second one as later', () => {
    expect([1, 2, 3].map(reminderKind)).toEqual(['first', 'next', 'next']);
  });
});
