import { describe, expect, it } from 'vitest';
import { painErrors, schemaIsUnchanged } from '../../tests/helpers/sepa';
import { type PaymentChoice, combinePayments, ibanProblem, paymentFileXml, paymentReference, pendingCents, sepaText, settledPayments, showReference } from './payment-file';
import { child, children, parseXml, textAt } from './xml';

const IBAN = 'BE68 5390 0754 7034';
const NL = 'NL91ABNA0417164300';
let n = 0;
const choice = (over: Partial<PaymentChoice> = {}): PaymentChoice => ({ documentId: `d${++n}`, contactId: 'c1', supplier: 'Drukkerij Voorbeeld BV', number: 'F-1', iban: IBAN, reference: 'F-1', amountCents: 12_100, ...over });
const file = (choices: PaymentChoice[], enterpriseNumber: string | null = '0999999922') =>
  paymentFileXml({ messageId: 'BET-20261230-1a2b3c4d', createdAt: '2026-12-30T14:05:00', executionDate: '2027-01-04', debtor: { name: 'Frugal & Zonen BV', iban: NL, enterpriseNumber }, payments: combinePayments(choices) });
const initiation = (xml: string) => child(parseXml(xml), 'CstmrCdtTrfInitn')!;

describe('the text of a payment', () => {
  it('keeps only what every bank takes', () => {
    expect(sepaText('Café Müller & Søn “Größe” №5_a\n<b>', 70)).toBe("Cafe Muller + Son Grosse 5-a b");
    expect(sepaText('a'.repeat(80), 70)).toHaveLength(70);
    expect(sepaText('日本', 70)).toBe('');
  });

  it('recognises a structured reference and leaves everything else as text', () => {
    expect(paymentReference('+++010/8068/17183+++')).toEqual({ kind: 'ogm', value: '010806817183' });
    expect(paymentReference(' 010806817183 ')).toEqual({ kind: 'ogm', value: '010806817183' });
    expect(paymentReference('rf18 5390 0754 7034')).toEqual({ kind: 'rf', value: 'RF18539007547034' });
    // Wrong check digits, or a structured one inside a sentence.
    expect(paymentReference('+++010/8068/17184+++')).toEqual({ kind: 'text', value: '+++010/8068/17184+++' });
    expect(paymentReference('factuur 010806817183')).toMatchObject({ kind: 'text' });
    expect(paymentReference('RF19539007547034')).toMatchObject({ kind: 'text' });
    expect(showReference(paymentReference('010806817183'))).toBe('+++010/8068/17183+++');
  });

  it('says what is wrong with an account', () => {
    expect(ibanProblem(IBAN)).toBeNull();
    expect(ibanProblem(NL)).toBeNull();
    expect(ibanProblem('')).toContain('geen IBAN');
    expect(ibanProblem('BE68539007547035')).toContain('controlegetal');
    expect(ibanProblem('GB82WEST12345698765432')).toContain('buiten');
  });
});

describe('from invoices to payments', () => {
  it('pays every invoice on its own', () => {
    const p = combinePayments([choice(), choice({ number: 'F-2', reference: '010806817183', amountCents: 5_000 })]);
    expect(p.map((x) => [x.amountCents, x.reference.kind])).toEqual([[12_100, 'text'], [5_000, 'ogm']]);
  });

  it('settles a credit note with the invoices of the same supplier and account', () => {
    const p = combinePayments([choice(), choice({ number: 'C-1', reference: 'C-1', amountCents: -2_100 }), choice({ contactId: 'c2', number: 'X' })]);
    expect(p).toHaveLength(2);
    expect(p[0]).toMatchObject({ amountCents: 10_000, reference: { kind: 'text', value: 'F-1 C-1' }, iban: 'BE68539007547034' });
    expect(p[0]!.documents.map((d) => d.amountCents)).toEqual([12_100, -2_100]);
  });

  it('never cuts an invoice number in two', () => {
    const many = Array.from({ length: 20 }, (_, i) => choice({ number: `FACT-2026-${1000 + i}` }));
    const [p] = combinePayments([...many, choice({ number: 'C-1', amountCents: -100 })]);
    expect(p!.reference.value.length).toBeLessThanOrEqual(140);
    expect(p!.reference.value).toMatch(/^(FACT-2026-\d{4} )+e\.a\.$/);
  });

  it('refuses what cannot be paid', () => {
    const refuse = (c: PaymentChoice[], text: string) => expect(() => combinePayments(c)).toThrow(text);
    refuse([], 'minstens één');
    refuse([choice({ amountCents: -100 })], 'niets te betalen');
    refuse([choice({ amountCents: 100 }), choice({ amountCents: -100 })], 'niets te betalen');
    refuse([choice({ amountCents: 0 })], 'is 0');
    refuse([choice({ iban: 'BE00' })], 'Drukkerij Voorbeeld BV F-1: IBAN BE00 klopt niet');
    refuse([choice({ reference: '' })], 'mededeling');
    refuse([choice({ amountCents: 100_000_000_000 })], 'te groot');
    const c = choice();
    refuse([c, c], 'twee keer');
  });
});

describe('the file', () => {
  it('is valid against the schema of ISO 20022', async () => {
    expect(schemaIsUnchanged()).toBe(true);
    const all = [choice({ supplier: "L'Été & Co <x>" }), choice({ reference: '010806817183' }), choice({ reference: 'RF18539007547034', iban: NL })];
    expect(await painErrors(file(all))).toEqual([]);
    expect(await painErrors(file(all, null))).toEqual([]);
    // The check itself finds a mistake.
    expect(await painErrors(file(all).replace('<ChrgBr>SLEV', '<ChrgBr>X'))).not.toEqual([]);
  });

  it('has the totals, the date and the reference in the right place', () => {
    const root = initiation(file([choice(), choice({ reference: '010806817183', amountCents: 5 })]));
    expect(textAt(root, 'GrpHdr', 'NbOfTxs')).toBe('2');
    expect(textAt(root, 'GrpHdr', 'CtrlSum')).toBe('121.05');
    expect(textAt(root, 'GrpHdr', 'InitgPty', 'Id', 'OrgId', 'Othr', 'Id')).toBe('0999999922');
    const block = child(root, 'PmtInf')!;
    expect(textAt(block, 'ReqdExctnDt', 'Dt')).toBe('2027-01-04');
    expect(textAt(block, 'Dbtr', 'Nm')).toBe('Frugal + Zonen BV');
    expect(textAt(block, 'DbtrAcct', 'Id', 'IBAN')).toBe(NL);
    const [first, second] = children(block, 'CdtTrfTxInf');
    expect(textAt(first!, 'RmtInf', 'Ustrd')).toBe('F-1');
    expect(textAt(second!, 'Amt', 'InstdAmt')).toBe('0.05');
    expect(textAt(second!, 'RmtInf', 'Strd', 'CdtrRefInf', 'Ref')).toBe('010806817183');
    expect(textAt(second!, 'RmtInf', 'Strd', 'CdtrRefInf', 'Tp', 'Issr')).toBe('BBA');
    expect(textAt(second!, 'PmtId', 'EndToEndId')).toBe('BET-20261230-1a2b3c4d-002');
  });
});

describe('whether a payment came in', () => {
  const p = (amountCents: number, openCents: number) => ({ amountCents, openCents });
  it('follows what is open in the books', () => {
    expect(settledPayments([p(100, 100)], 100)).toEqual([false]);
    expect(settledPayments([p(100, 100)], 40)).toEqual([false]);
    expect(settledPayments([p(100, 100)], 0)).toEqual([true]);
    expect(settledPayments([p(60, 100)], 40)).toEqual([true]);
    expect(pendingCents([p(60, 100)], 100)).toBe(60);
  });
  it('counts the oldest of two files first', () => {
    const two = [p(50, 100), p(50, 100)];
    expect(settledPayments(two, 100)).toEqual([false, false]);
    expect(settledPayments(two, 50)).toEqual([true, false]);
    expect(settledPayments(two, 0)).toEqual([true, true]);
    // The second was made after the first came in.
    expect(settledPayments([p(50, 100), p(30, 50)], 20)).toEqual([true, true]);
    expect(pendingCents(two, 50)).toBe(50);
  });
  it('is the same below zero for a credit note', () => {
    expect(settledPayments([p(-30, -30)], -30)).toEqual([false]);
    expect(settledPayments([p(-30, -30)], 0)).toEqual([true]);
    expect(pendingCents([p(-30, -30)], -30)).toBe(-30);
  });
});
