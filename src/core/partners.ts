import { type JournalLineDraft, assertValidJournalLines } from './journal';
import { type LedgerAccountDef } from './ledger-chart';
import { type Cents, allocate, assertCents, formatEuro } from './money';
import { type AccountBalance, type YearClosing, isYearClosingAccount } from './vat-closing';

/**
 * The partners of a vof or maatschap (PLAN.md fase 14): their share of the result, their own equity accounts,
 * the division of the result when a year is closed, and the capital per partner.
 */

export const MIN_PARTNERS = 2;
/** The position of a partner is one digit: the key after P when processing bank transactions. */
export const MAX_PARTNERS = 9;
/** A share is an integer in parts per million: 1,000,000 is 100%, so four decimals of a percentage fit (B139). */
export const FULL_SHARE_PPM = 1_000_000;

export const PARTNER_ROLES = ['capital', 'deposits', 'withdrawals', 'income_tax'] as const;
export type PartnerRole = (typeof PARTNER_ROLES)[number];

/** Digit after "09" + position in the code of the account, and its name. Only capital keeps its balance over the years. */
const ACCOUNTS: Record<PartnerRole, { digit: number; name: (partner: string) => string }> = {
  capital: { digit: 0, name: (n) => `Kapitaal ${n}` },
  deposits: { digit: 1, name: (n) => `Privéstortingen ${n}` },
  withdrawals: { digit: 2, name: (n) => `Privé-opnamen ${n}` },
  income_tax: { digit: 3, name: (n) => `Privé: inkomstenbelasting en Zvw ${n}` },
};

/** The codes 0910 to 0993 are for partners in every administration, so an own audit file tells them apart. */
export const isPartnerAccountCode = (code: string): boolean => /^09[1-9][0-3]$/.test(code);

/** The role of an account by its own name, as this app writes it ("Kapitaal Anna"); null for any other name. */
export function partnerRoleOfName(name: string): PartnerRole | null {
  return PARTNER_ROLES.find((role) => name.startsWith(ACCOUNTS[role].name('')) && name.length > ACCOUNTS[role].name('').length) ?? null;
}

export const partnerAccountName = (role: PartnerRole, partnerName: string): string => ACCOUNTS[role].name(partnerName);

export interface PartnerShare {
  name: string;
  /** Parts per million of the result; all partners together 1,000,000. */
  profitSharePpm: number;
}

// ===== Percentages =====

/** "33,3333" (percent, at most four decimals) to parts per million; null when it is not a percentage from 0 to 100. */
export function parseSharePercentage(input: string): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,4}))?$/.exec(input.trim().replace(/\s*%$/, ''));
  if (!m) return null;
  const ppm = Number(m[1]) * 10_000 + Number((m[2] ?? '').padEnd(4, '0'));
  return ppm <= FULL_SHARE_PPM ? ppm : null;
}

/** Parts per million as a percentage: "33,3333", "50". */
export function formatSharePercentage(ppm: number): string {
  const decimals = String(ppm % 10_000).padStart(4, '0').replace(/0+$/, '');
  return `${Math.trunc(ppm / 10_000)}${decimals ? `,${decimals}` : ''}`;
}

/** Equal shares that add up to exactly 100%. */
export const equalShares = (count: number): number[] => allocate(FULL_SHARE_PPM, Array.from({ length: count }, () => 1));

const nameKey = (name: string) => name.trim().toLowerCase();

/** Dutch error messages; empty when the partners are complete. */
export function validatePartners(partners: readonly PartnerShare[]): string[] {
  const errors: string[] = [];
  if (partners.length < MIN_PARTNERS || partners.length > MAX_PARTNERS) errors.push(`Een vof of maatschap heeft ${MIN_PARTNERS} tot ${MAX_PARTNERS} vennoten.`);
  if (partners.some((p) => !p.name.trim())) errors.push('Vul van elke vennoot de naam in.');
  if (new Set(partners.map((p) => nameKey(p.name))).size !== partners.length) errors.push('Elke vennoot heeft een eigen naam nodig, zodat je ze uit elkaar kunt houden.');
  if (partners.some((p) => !Number.isSafeInteger(p.profitSharePpm) || p.profitSharePpm < 0 || p.profitSharePpm > FULL_SHARE_PPM)) errors.push('Een winstpercentage is een getal van 0 tot en met 100, met hoogstens vier decimalen.');
  else {
    const total = partners.reduce((a, p) => a + p.profitSharePpm, 0);
    if (partners.length > 0 && total !== FULL_SHARE_PPM) errors.push(`De winstpercentages zijn samen ${formatSharePercentage(total)}%; dat moet precies 100% zijn.`);
  }
  return errors;
}

// ===== Accounts =====

export type PartnerAccountDef = LedgerAccountDef & { role: PartnerRole };

/** The four equity accounts of the partner at `position` (1-9), on the next free code when one is taken. */
export function partnerAccounts(partner: { name: string; position: number }, takenCodes: ReadonlySet<string>): PartnerAccountDef[] {
  const taken = new Set(takenCodes);
  return PARTNER_ROLES.map((role) => {
    const { digit, name } = ACCOUNTS[role];
    let n = 900 + partner.position * 10 + digit;
    while (taken.has(String(n).padStart(4, '0'))) n++;
    const code = String(n).padStart(4, '0');
    taken.add(code);
    return { role, code, name: name(partner.name), type: 'equity', systemRole: null, defaultVatCode: null, closesAtYearEnd: role !== 'capital' };
  });
}

// ===== Accounts of another package =====

export interface PartnerTarget {
  code: string;
  position: number;
  partnerName: string;
  role: PartnerRole;
}

/** The part of a partner in RGS 3.9: BEivKap for the first, BEivKa2 to BEivKa5 for the next, with the same endings. */
const RGS_PARTNER = /^BEivKa(p|[2-5])(.*)$/;
export const rgsPartnerPosition = (rgs: string | null): number | null => {
  const m = RGS_PARTNER.exec(rgs ?? '');
  return m ? (m[1] === 'p' ? 1 : Number(m[1])) : null;
};

function rgsPartnerRole(rgs: string | null): PartnerRole | null {
  const ending = RGS_PARTNER.exec(rgs ?? '')?.[2];
  if (ending === undefined) return null;
  if (ending.startsWith('Prs')) return 'deposits';
  if (/^(Pbe|Ppr|ProPri|ProPpr)/.test(ending)) return 'income_tax';
  return /^(Pro|Poc|Png)/.test(ending) ? 'withdrawals' : 'capital';
}

/** The role that a description says, for an account without an RGS code; a "Kapitaalverzekering" is no capital. */
export function describedRole(description: string): PartnerRole | null {
  const capital = /\bkapitaal(rekening)?\b|\beigen vermogen\b/i.test(description);
  if (!capital && !/priv[eé]/i.test(description)) return null;
  if (/belasting|premie|zvw/i.test(description)) return 'income_tax';
  if (/storting/i.test(description)) return 'deposits';
  if (/opname|onttrekking/i.test(description)) return 'withdrawals';
  return capital ? 'capital' : null;
}

/**
 * The account of a partner that an equity account of another package means: by the name of the partner in the
 * description, else by the number in the RGS code when `numbered`: the file has codes for more than one partner.
 * Null when it does not say whose it is; then it is up to the user (B143).
 */
export function partnerTarget(a: { description: string; rgsCode: string | null }, targets: readonly PartnerTarget[], numbered: boolean): PartnerTarget | null {
  const role = rgsPartnerRole(a.rgsCode) ?? (a.rgsCode ? null : describedRole(a.description));
  if (!role) return null;
  const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  const named = targets.filter((t) => t.role === role && words(a.description).includes(words(t.partnerName)));
  if (named.length > 0) return named.length === 1 ? named[0]! : null;
  const position = numbered ? rgsPartnerPosition(a.rgsCode) : null;
  return targets.find((t) => t.role === role && t.position === position) ?? null;
}

// ===== Division of the result =====

export interface PartnerAmount {
  partnerId: string;
  /** Share of the result: positive is profit, negative is loss. */
  amountCents: Cents;
}

/**
 * The result divided by percentage, to the cent. Cents that are left go to the largest fractions, then to the
 * first partner (B140). A loss is divided in the same way.
 */
export function proposeDistribution(resultCents: Cents, partners: readonly { partnerId: string; profitSharePpm: number }[]): PartnerAmount[] {
  const amounts = allocate(resultCents, partners.map((p) => p.profitSharePpm));
  return partners.map((p, i) => ({ partnerId: p.partnerId, amountCents: amounts[i]! }));
}

/** Dutch error messages; empty when every partner has one amount and together they are exactly the result. */
export function validateDistribution(resultCents: Cents, partnerIds: readonly string[], distribution: readonly PartnerAmount[]): string[] {
  const given = distribution.map((d) => d.partnerId);
  if (new Set(given).size !== given.length || given.length !== partnerIds.length || given.some((id) => !partnerIds.includes(id))) return ['Geef van elke vennoot precies één bedrag op.'];
  const total = distribution.reduce((a, d) => {
    assertCents(d.amountCents);
    return a + BigInt(d.amountCents);
  }, 0n);
  if (total === BigInt(resultCents)) return [];
  return [`De verdeling is samen ${formatEuro(Number(total))}, maar het te verdelen resultaat is ${formatEuro(resultCents)}. Dat moet precies gelijk zijn.`];
}

export type PartnerBalance = AccountBalance & { partnerId: string | null };

/**
 * The year closing entry of a vof or maatschap per 31-12: revenue and expenses go to 0 against the capital of the
 * partners, in the given division, and the private accounts of each partner go to that partner's own capital.
 */
export function buildPartnershipClosing(input: { balances: readonly PartnerBalance[]; capitalAccounts: ReadonlyMap<string, string>; distribution: readonly PartnerAmount[] }): YearClosing {
  const lines: JournalLineDraft[] = [];
  const priv = new Map<string, bigint>();
  let result = 0n;
  for (const b of input.balances) {
    assertCents(b.balanceCents);
    if (!isYearClosingAccount(b) || b.balanceCents === 0) continue;
    if (b.type === 'equity') {
      if (!b.partnerId) throw new Error(`Equity account ${b.accountId} closes at year end but belongs to no partner`);
      priv.set(b.partnerId, (priv.get(b.partnerId) ?? 0n) + BigInt(b.balanceCents));
    } else {
      result -= BigInt(b.balanceCents);
    }
    lines.push({ accountId: b.accountId, amountCents: -b.balanceCents, description: 'Afsluiting boekjaar' });
  }
  const resultCents = norm(result);
  const errors = validateDistribution(resultCents, [...input.capitalAccounts.keys()], input.distribution);
  if (errors.length > 0) throw new DistributionError(errors[0]!);
  for (const [partnerId, accountId] of input.capitalAccounts) {
    const share = input.distribution.find((d) => d.partnerId === partnerId)!.amountCents;
    if (share !== 0) lines.push({ accountId, amountCents: -share, description: share > 0 ? 'Aandeel in de winst' : 'Aandeel in het verlies' });
    const own = norm(priv.get(partnerId) ?? 0n);
    if (own !== 0) lines.push({ accountId, amountCents: own, description: 'Privé naar kapitaal' });
  }
  if (lines.length > 0) assertValidJournalLines(lines);
  return { resultCents, privateCents: norm([...priv.values()].reduce((a, v) => a + v, 0n)), lines };
}

export class DistributionError extends Error {}

const norm = (n: bigint): Cents => {
  const v = Number(n);
  assertCents(v);
  return v === 0 ? 0 : v;
};

// ===== Capital per partner =====

export interface PartnerAccountRef {
  accountId: string;
  partnerId: string;
  role: PartnerRole;
}

export interface CapitalLine {
  date: string;
  sourceType: string;
  /** A line of the entry that closed a year, also of one that came in with an auditfile. */
  isClosing?: boolean;
  accountId: string;
  amountCents: Cents;
}

/**
 * Credit positive, as a reader expects of equity: what raises the capital is positive, a withdrawal is negative.
 * Opening plus the five movements is always the closing balance.
 */
export interface PartnerCapital {
  partnerId: string;
  /** On 1 January, with an opening balance of that day. */
  openingCents: Cents;
  depositsCents: Cents;
  withdrawalsCents: Cents;
  incomeTaxCents: Cents;
  /** Booked straight on the capital account, such as a contribution of an asset. */
  otherCents: Cents;
  /** From the closing entry; 0 while the year is not closed. */
  profitShareCents: Cents;
  closingCents: Cents;
}

/** The capital of every partner over a calendar year, from the journal lines alone. */
export function partnerCapital(partnerIds: readonly string[], accounts: readonly PartnerAccountRef[], lines: readonly CapitalLine[], year: number): PartnerCapital[] {
  const from = `${String(year).padStart(4, '0')}-01-01`;
  const to = `${String(year).padStart(4, '0')}-12-31`;
  const refs = new Map(accounts.map((a) => [a.accountId, a]));
  const sums = new Map(partnerIds.map((id) => [id, { opening: 0n, capital: 0n, deposits: 0n, withdrawals: 0n, income_tax: 0n, profit: 0n }]));
  for (const l of lines) {
    const ref = refs.get(l.accountId);
    const s = ref && sums.get(ref.partnerId);
    if (!ref || !s || l.date > to) continue;
    const credit = -BigInt(l.amountCents);
    if (l.date < from || (l.sourceType === 'opening_balance' && l.date === from)) s.opening += credit;
    // Private to capital cancels out within the partner, so what is left of the closing entry is the share.
    else if (l.isClosing) s.profit += credit;
    else s[ref.role] += credit;
  }
  return partnerIds.map((partnerId) => {
    const s = sums.get(partnerId)!;
    return {
      partnerId,
      openingCents: norm(s.opening),
      depositsCents: norm(s.deposits),
      withdrawalsCents: norm(s.withdrawals),
      incomeTaxCents: norm(s.income_tax),
      otherCents: norm(s.capital),
      profitShareCents: norm(s.profit),
      closingCents: norm(s.opening + s.deposits + s.withdrawals + s.income_tax + s.capital + s.profit),
    };
  });
}

