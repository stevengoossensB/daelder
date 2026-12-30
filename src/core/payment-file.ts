/**
 * A SEPA payment file for supplier invoices (ISO 20022 pain.001.001.09; docs/beslissingen-belgie.md BE92). The user uploads
 * it at the bank: Daelder never pays anything itself.
 *
 * - Febelfin/Belfius, "Standard credit transfer XML" v2023: version 09, UTF-8 with the Latin characters below, SLEV for
 *   the costs, no BIC needed, the structured communication as SCOR with issuer BBA.
 * - Betaalvereniging Nederland, IG C2B SEPA Credit Transfer 2023 v1.0: the same version 09.
 */
import { findStructuredCommunications } from './belgium/identifiers';
import { type Cents, assertCents, centsAsDecimal, formatEuro } from './money';
import { inEea } from './payment-qr';
import { isValidIban } from './xaf';

/** The most a SEPA payment can be, EUR 999,999,999.99. */
const MAX_CENTS = 99_999_999_999;
const MAX_NAME = 70;
const MAX_TEXT = 140;
/** Far more than a small company pays at once; a bank has its own limit. */
export const MAX_PAYMENTS = 500;

// ===== Text and accounts =====

const LETTERS: Record<string, string> = { ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ð: 'd', Ð: 'D', þ: 'th', Þ: 'Th', ı: 'i', '&': '+', '’': "'", '‘': "'", '–': '-', '—': '-', _: '-' };

/** Only the characters every bank takes: a-z A-Z 0-9 / - ? : ( ) . , ' + and space. */
export function sepaText(value: string, max: number): string {
  return value
    .replace(/[^\0-\x7f]|[&_]/g, (c) => LETTERS[c] ?? c)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-zA-Z0-9/\-?:().,'+ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

export const compactIban = (value: string | null | undefined): string => (value ?? '').replace(/\s/g, '').toUpperCase();

/** Why a payment file cannot pay to this account; null when it can. */
export function ibanProblem(value: string | null | undefined): string | null {
  const iban = compactIban(value);
  if (iban === '') return 'Er is geen IBAN bekend. Neem het over van de factuur.';
  if (!isValidIban(iban)) return `IBAN ${iban.slice(0, 34)} klopt niet: het controlegetal past er niet bij. Kijk het na op de factuur.`;
  if (!inEea(iban)) return `IBAN ${iban} is van buiten de Europese Economische Ruimte. Daarvoor vraagt de bank meer gegevens: betaal deze factuur bij je bank zelf.`;
  return null;
}

// ===== The reference for the supplier =====

export interface PaymentReference {
  /** `ogm`: the Belgian structured communication, twelve digits. `rf`: the ISO 11649 creditor reference. */
  kind: 'ogm' | 'rf' | 'text';
  value: string;
}

function isCreditorReference(ref: string): boolean {
  if (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(ref)) return false;
  const digits = [...(ref.slice(4) + ref.slice(0, 4))].map((c) => String(parseInt(c, 36))).join('');
  return BigInt(digits) % 97n === 1n;
}

/** A reference that is wholly a structured one goes along as such, so that the supplier's program recognises it. */
export function paymentReference(typed: string): PaymentReference {
  const t = typed.trim();
  const ogm = /^[+*]{0,3}\s*\d{3}\s?\/?\s?\d{4}\s?\/?\s?\d{5}\s*[+*]{0,3}$/.test(t) ? findStructuredCommunications(t)[0] : undefined;
  if (ogm) return { kind: 'ogm', value: ogm };
  const rf = t.replace(/\s/g, '').toUpperCase();
  if (isCreditorReference(rf)) return { kind: 'rf', value: rf };
  return { kind: 'text', value: sepaText(t, MAX_TEXT) };
}

/** 010806817183 -> +++010/8068/17183+++ */
export const showReference = (r: PaymentReference): string => (r.kind === 'ogm' ? `+++${r.value.slice(0, 3)}/${r.value.slice(3, 7)}/${r.value.slice(7)}+++` : r.value);

// ===== From invoices to payments =====

export interface PaymentChoice {
  documentId: string;
  contactId: string | null;
  supplier: string;
  number: string | null;
  iban: string;
  reference: string;
  /** What is paid of an invoice; negative for a credit note that is settled with it. */
  amountCents: Cents;
}

export interface Payment {
  contactId: string | null;
  name: string;
  iban: string;
  amountCents: Cents;
  reference: PaymentReference;
  documents: { documentId: string; amountCents: Cents }[];
}

export class PaymentFileError extends Error {}

/**
 * One payment for each invoice, so that every structured communication stays with its own amount. Only with a credit
 * note the invoices of that supplier to that account become one payment, with all numbers as the reference.
 */
export function combinePayments(choices: readonly PaymentChoice[]): Payment[] {
  if (choices.length === 0) throw new PaymentFileError('Kies minstens één factuur.');
  if (new Set(choices.map((c) => c.documentId)).size !== choices.length) throw new PaymentFileError('Een factuur staat twee keer in de keuze.');
  const groups = new Map<string, PaymentChoice[]>();
  for (const c of choices) {
    assertCents(c.amountCents);
    if (c.amountCents === 0) throw new PaymentFileError(`Het bedrag voor ${c.supplier} ${c.number ?? ''} is 0.`.replace('  ', ' '));
    const problem = ibanProblem(c.iban);
    if (problem) throw new PaymentFileError(`${[c.supplier, c.number].filter(Boolean).join(' ')}: ${problem}`);
    const party = `${c.contactId ?? c.documentId} ${compactIban(c.iban)}`;
    groups.set(party, [...(groups.get(party) ?? []), c]);
  }
  const payments = [...groups.values()].flatMap((group) => (group.some((c) => c.amountCents < 0) ? [together(group)] : group.map((c) => payment([c], paymentReference(c.reference)))));
  if (payments.length > MAX_PAYMENTS) throw new PaymentFileError(`Een bestand heeft hoogstens ${MAX_PAYMENTS} betalingen.`);
  return payments;
}

function together(group: readonly PaymentChoice[]): Payment {
  const numbers = group.map((c) => c.number ?? c.reference);
  let text = numbers.join(' ');
  // What does not fit is left out as a whole: half a number would point to another invoice.
  for (let n = numbers.length; sepaText(text, 1000).length > MAX_TEXT && n > 0; ) text = `${numbers.slice(0, --n).join(' ')} e.a.`;
  return payment(group, { kind: 'text', value: sepaText(text, MAX_TEXT) });
}

function payment(group: readonly PaymentChoice[], reference: PaymentReference): Payment {
  const amountCents = group.reduce((n, c) => n + c.amountCents, 0);
  const { supplier, contactId, iban } = group[0]!;
  if (amountCents <= 0) throw new PaymentFileError(`Bij ${supplier} zijn de creditnota’s samen niet kleiner dan de facturen: er blijft niets te betalen (${formatEuro(amountCents)}).`);
  if (amountCents > MAX_CENTS) throw new PaymentFileError(`Het bedrag voor ${supplier} is te groot voor een SEPA-betaling.`);
  const name = sepaText(supplier, MAX_NAME);
  if (name === '') throw new PaymentFileError('De naam van een leverancier ontbreekt.');
  if (reference.value === '') throw new PaymentFileError(`Vul voor ${supplier} een mededeling in, bijvoorbeeld het factuurnummer.`);
  return { contactId, name, iban: compactIban(iban), amountCents, reference, documents: group.map((c) => ({ documentId: c.documentId, amountCents: c.amountCents })) };
}

// ===== The file =====

export interface PaymentFile {
  /** At most 30 characters, unique for every file: a bank refuses the same one twice. */
  messageId: string;
  /** `2026-12-30T14:05:00` */
  createdAt: string;
  executionDate: string;
  debtor: { name: string; iban: string; /** Ten digits, Belgium only. */ enterpriseNumber: string | null };
  payments: readonly Payment[];
}

const tag = (name: string, ...content: string[]) => `<${name}>${content.join('')}</${name}>`;
/** After sepaText only an apostrophe is left, and that is allowed in text; identifiers come from the app itself. */
const leaf = (name: string, value: string) => {
  if (/[<>&]/.test(value)) throw new PaymentFileError(`Ongeldige tekens in ${name}`);
  return `<${name}>${value}</${name}>`;
};

function remittance({ kind, value }: PaymentReference): string {
  if (kind === 'text') return tag('RmtInf', leaf('Ustrd', value));
  return tag('RmtInf', tag('Strd', tag('CdtrRefInf', tag('Tp', tag('CdOrPrtry', leaf('Cd', 'SCOR')), leaf('Issr', kind === 'ogm' ? 'BBA' : 'ISO')), leaf('Ref', value))));
}

/** The number of a payment in the file; it comes back in the bank statement. */
export const endToEndId = (messageId: string, index: number): string => `${messageId}-${String(index + 1).padStart(3, '0')}`;

export function paymentFileXml(f: PaymentFile): string {
  if (!/^[A-Za-z0-9-]{1,30}$/.test(f.messageId)) throw new PaymentFileError('Ongeldig kenmerk van het bestand');
  if (f.payments.length === 0) throw new PaymentFileError('Een betaalbestand zonder betalingen kan niet.');
  const problem = ibanProblem(f.debtor.iban);
  if (problem) throw new PaymentFileError(`Je eigen bankrekening: ${problem}`);
  const name = sepaText(f.debtor.name, MAX_NAME);
  const count = String(f.payments.length);
  const sum = centsAsDecimal(f.payments.reduce((n, p) => n + p.amountCents, 0));
  const id = f.debtor.enterpriseNumber ? tag('Id', tag('OrgId', tag('Othr', leaf('Id', f.debtor.enterpriseNumber), leaf('Issr', 'KBO-BCE')))) : '';
  const account = (iban: string) => tag('Id', leaf('IBAN', compactIban(iban)));
  const transactions = f.payments.map((p, i) =>
    tag(
      'CdtTrfTxInf',
      tag('PmtId', leaf('EndToEndId', endToEndId(f.messageId, i))),
      tag('Amt', `<InstdAmt Ccy="EUR">${centsAsDecimal(p.amountCents)}</InstdAmt>`),
      tag('Cdtr', leaf('Nm', p.name)),
      tag('CdtrAcct', account(p.iban)),
      remittance(p.reference),
    ),
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">${tag(
    'CstmrCdtTrfInitn',
    tag('GrpHdr', leaf('MsgId', f.messageId), leaf('CreDtTm', f.createdAt), leaf('NbOfTxs', count), leaf('CtrlSum', sum), tag('InitgPty', leaf('Nm', name), id)),
    tag(
      'PmtInf',
      leaf('PmtInfId', f.messageId),
      leaf('PmtMtd', 'TRF'),
      // Every payment on its own line of the bank statement, so that it can be matched with its invoice.
      leaf('BtchBookg', 'false'),
      leaf('NbOfTxs', count),
      leaf('CtrlSum', sum),
      tag('PmtTpInf', leaf('InstrPrty', 'NORM'), tag('SvcLvl', leaf('Cd', 'SEPA'))),
      tag('ReqdExctnDt', leaf('Dt', f.executionDate)),
      tag('Dbtr', leaf('Nm', name)),
      tag('DbtrAcct', account(f.debtor.iban)),
      // The schema wants the bank of the payer; without a BIC it says so.
      tag('DbtrAgt', tag('FinInstnId', tag('Othr', leaf('Id', 'NOTPROVIDED')))),
      leaf('ChrgBr', 'SLEV'),
      ...transactions,
    ),
  )}</Document>\n`;
}

// ===== Did the payment come in? =====

/** What one file pays of one invoice, in the order the files were made. */
export interface PlannedPayment {
  amountCents: Cents;
  /** Open in the books when the file was made. */
  openCents: Cents;
}

/**
 * Which of these payments are in the books by now. The books only know what is open, so the oldest payment counts as
 * the first one that came in. Files that were withdrawn must not be among them.
 */
export function settledPayments(planned: readonly PlannedPayment[], openCents: Cents): boolean[] {
  // Open must come down to this before the payment is there. A credit note is the same below zero.
  const down: number[] = [];
  for (const [i, p] of planned.entries()) {
    const sign = Math.sign(p.amountCents);
    const waiting = planned.slice(0, i).reduce((n, q, j) => (p.openCents * sign > down[j]! ? n + q.amountCents * sign : n), 0);
    down.push((p.openCents - p.amountCents) * sign - waiting);
  }
  return planned.map((p, i) => openCents * Math.sign(p.amountCents) <= down[i]!);
}

/** What is still on its way to the supplier. */
export function pendingCents(planned: readonly PlannedPayment[], openCents: Cents): Cents {
  const settled = settledPayments(planned, openCents);
  return planned.reduce((n, p, i) => (settled[i] ? n : n + p.amountCents), 0);
}
