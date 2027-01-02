import '../helpers/storage';
import { afterEach, describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { ownerDb } from '../../src/db/admin';
import { setExtractor } from '../../src/lib/extraction';
import { updateAdministration } from '../../src/services/administration';
import { bookBankTransaction, confirmRuleProposals, createBookingRule, getBankTransaction, importBankFile, listBankTransactions, reverseBankBooking } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter, getVatQuarter, setVatReturnFiledOn } from '../../src/services/closing';
import { getJournalEntry, reverseJournalEntry } from '../../src/services/journal';
import { createManualEntryDraft, getManualEntry, postManualEntry, reverseManualEntry } from '../../src/services/manual-entries';
import { bookPurchaseDocument, getPurchaseDocument, reversePurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { reopenPeriod } from '../../src/services/reopen';
import { createCreditNoteDraft, finalizeSalesInvoice, getSalesInvoice } from '../../src/services/sales-invoices';
import { closeVatSupplement } from '../../src/services/vat-supplement';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, ownerUrl, vatCodeId } from '../helpers/db';
import { importAuditfile } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, draft, dutchCustomer, euCustomerId, germanCustomer } from '../helpers/sales';
import { type RawLine, addEntry, attempt, declaredIn, euSale, insertCorrection, sale } from '../helpers/vat-corrections';

// docs/voorstel-suppletie.md, points 1 and 5: a reversal, a bank booking and a sales invoice as a correction on a VAT
// quarter whose return is closed (B250, B253, B254). A purchase and a memoriaal are in booking-vat-corrections.test.ts.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type Quarter = { year: number; quarter: number };
type Line = [account: string, amountCents: number, vatCode?: string];
afterEach(() => setExtractor(null));

const [Q1, Q2, Q3] = [1, 2, 3].map((quarter) => ({ year: 2026, quarter })) as [Quarter, Quarter, Quarter];

async function books(name: string, through = 0, year = 2026): Promise<Tenant> {
  const t = await createTenant(name);
  await updateAdministration(t.ctx, { bookkeepingStartDate: `${year}-01-01` });
  for (let quarter = 1; quarter <= through; quarter++) await closeVatQuarter(t.ctx, { year, quarter });
  return t;
}
const due = (vat: number, base = Math.round(vat / 0.21)): Line[] => [['0510', base + vat], ['8000', -base, 'V21'], ['1500', -vat, 'V21']];
const euService = (base: number): Line[] => [['0510', base], ['8000', -base, 'VEUD']];

async function memo(t: Tenant, date: string, lines: Line[], correctsQuarter?: Quarter) {
  const d = await createManualEntryDraft(t.ctx, {
    date,
    description: 'Correctie',
    correctsQuarter,
    lines: await Promise.all(lines.map(async ([account, amountCents, code]) => ({ ledgerAccountId: await accountId(t.administrationId, account), amountCents, ...(code ? { vatCodeId: await vatCodeId(t.administrationId, code) } : {}), ...(code === 'VEUD' ? { contactId: await euCustomerId(t.ctx) } : {}) }))),
  });
  return postManualEntry(t.ctx, { id: d.id });
}

/** A purchase of EUR 100 with EUR 21 VAT. */
async function purchase(t: Tenant, date: string) {
  extractorAnswers(answer({ invoice_date: date, due_date: date }));
  const doc = await uploadPurchaseDocument(t.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
  await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, ...(doc.contactId ? {} : { newSupplier: { companyName: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57', countryCode: 'NL' } }) });
  return bookPurchaseDocument(t.ctx, { id: doc.id });
}

const importTx = async (t: Tenant, date: string, amountCents = -12100) => {
  const imported = await importBankFile(t.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', [{ date, amountCents, name: 'Voorbeeld Hosting B.V.' }]) });
  const [tx] = (await listBankTransactions(t.ctx, { status: 'unprocessed' })).items;
  return { id: tx!.id, warnings: imported.warnings };
};
const costs = async (t: Tenant, code: string | null = 'I21') => ({ type: 'direct' as const, ledgerAccountId: await accountId(t.administrationId, '4220'), vatCodeId: code && (await vatCodeId(t.administrationId, code)) });

const quarter = (t: Tenant, q: Quarter) => getVatQuarter(t.ctx, q);
const open = async (t: Tenant, q: Quarter) => (await quarter(t, q)).openCorrections;
const dates = async (t: Tenant, entryId: string | null) => {
  const { date, vatDate } = await getJournalEntry(t.ctx, entryId!);
  return { date, vatDate };
};
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code: string; message: string; details?: unknown }) => e);
/** Every correction row: which quarter it corrects, and that of its rubric 3b. */
const rows = async (t: Tenant) =>
  (await asOwner<{ entry: string; on: string; rubric3b: string | null }>(`select entry_id as entry, period_start::text as on, rubric_3b_period_start::text as rubric3b from vat_corrections where administration_id = $1`, [t.administrationId])).rows;
const rowOf = async (t: Tenant, entryId: string | null) => {
  const row = (await rows(t)).find((r) => r.entry === entryId);
  return row && [row.on, row.rubric3b];
};

/** A VAT lock without a return in the app, as for a quarter that was closed elsewhere. */
const lockElsewhere = (t: Tenant) => asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2026-01-01', '2026-03-31')`, [t.administrationId]);

describe('the reversal of an entry in a closed return (B254)', () => {
  it('a purchase reversed and booked again with other amounts: together the difference, and closing asks once', async () => {
    const t = await books('Tegenboeken en opnieuw');
    const doc = await purchase(t, '2026-02-12');
    await closeVatQuarter(t.ctx, Q1);
    const again = await reversePurchaseDocument(t.ctx, { id: doc.id, vatCorrection: true });
    const { ledgerAccountId, vatCodeId: code } = again.lines[0]!;
    await updatePurchaseDocumentDraft(t.ctx, { id: again.id, lines: [{ description: 'Hosting', ledgerAccountId, vatCodeId: code, amountCents: 15000, vatCents: 3150 }] });
    const booked = await bookPurchaseDocument(t.ctx, { id: again.id, vatCorrection: true });
    expect(booked.correctsQuarter).toEqual(Q1);
    expect(await open(t, Q1)).toMatchObject({ netVatCents: -1050, verdict: 'may_join', entries: [{ purchaseDocumentId: doc.id }, { purchaseDocumentId: again.id }].map((e) => expect.objectContaining(e)) });
    expect(await refusal(closeVatQuarter(t.ctx, Q2))).toMatchObject({ details: { correctionChoices: [Q1] } });
    expect(await closeVatQuarter(t.ctx, { ...Q2, corrections: [{ ...Q1, include: true }] })).toMatchObject({ includedCorrections: [{ ...Q1, netVatCents: -1050 }] });
    expect((await getVatQuarter(t.ctx, Q2)).payableCents).toBe((await getVatQuarter(t.ctx, Q2)).vatReturn!.total.roundedCents);
    expect(Object.values(await declaredIn(t)).every((r) => r !== null)).toBe(true);
  });

  it('is refused until it is confirmed, and the same key gives the same answer', async () => {
    const t = await books('Bevestigen');
    const doc = await purchase(t, '2026-02-12');
    await closeVatQuarter(t.ctx, Q1);
    for (const vatCorrection of [undefined, false]) {
      expect(await refusal(reversePurchaseDocument(t.ctx, { id: doc.id, vatCorrection }))).toMatchObject({
        code: 'validation',
        message: 'De btw van Q1 2026 is al afgesloten. Deze tegenboeking wordt een correctie op die aangifte. Bevestig dat om te boeken.',
        details: { vatCorrection: Q1 },
      });
    }
    expect((await getPurchaseDocument(t.ctx, doc.id)).status).toBe('booked');
    expect(await rows(t)).toEqual([]);
    const input = { id: doc.id, vatCorrection: true, idempotencyKey: 'tegen' };
    expect((await reversePurchaseDocument(t.ctx, input)).id).toBe((await reversePurchaseDocument(t.ctx, input)).id);
    expect(await rows(t)).toHaveLength(1);
  });

  it('is not possible for an entry in an open quarter', async () => {
    const t = await books('Open kwartaal', 1);
    const m = await memo(t, '2026-05-01', due(2100));
    expect(await refusal(reverseManualEntry(t.ctx, { id: m.id, date: '2026-05-01', vatCorrection: true }))).toMatchObject({ code: 'validation', message: expect.stringContaining('geen correctie') });
    await reverseManualEntry(t.ctx, { id: m.id, date: '2026-05-01' });
    expect(await rows(t)).toEqual([]);
  });

  it('a journal entry without a memoriaal follows the same rule', async () => {
    const t = await books('Journaalpost');
    const m = await memo(t, '2026-02-01', due(2100));
    await closeVatQuarter(t.ctx, Q1);
    const input = { entryId: m.journalEntryId!, date: '2026-04-05' };
    expect(await refusal(reverseJournalEntry(t.ctx, input))).toMatchObject({ details: { vatCorrection: Q1 } });
    const reversal = await reverseJournalEntry(t.ctx, { ...input, vatCorrection: true });
    expect(await rowOf(t, reversal.id)).toEqual(['2026-01-01', null]);
  });

  it('in a closed fiscal year asks for a date in an open one', async () => {
    const t = await books('Gesloten jaar', 3, 2025);
    const m = await memo(t, '2025-11-01', due(2100));
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 4 });
    await closeFiscalYear(t.ctx, { year: 2025 });
    expect(await refusal(reverseManualEntry(t.ctx, { id: m.id, date: '2025-11-01', vatCorrection: true }))).toMatchObject({ message: expect.stringMatching(/afgesloten boekjaar\. Kies voor de tegenboeking een datum in een open boekjaar\.$/) });
    const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-01-05', vatCorrection: true });
    expect(await rowOf(t, reversed.reversalEntryId)).toEqual(['2025-10-01', null]);
  });
});

describe('the reversal of a correction (B254)', () => {
  for (const [vat, verdict] of [[8400, 'may_join'], [150000, 'supplement']] as const) {
    it(`that is still open (${verdict}): the pair cancels out and is linked at the next closing without a question`, async () => {
      const t = await books(`Open correctie ${verdict}`, 2);
      const m = await memo(t, '2026-08-01', due(vat), Q1);
      expect(await open(t, Q1)).toMatchObject({ verdict });
      expect((await getManualEntry(t.ctx, m.id)).reversal).toMatchObject({ correctsQuarter: Q1, notice: expect.stringMatching(/staat nog in geen aangifte of suppletie.*Samen heffen ze elkaar op\.$/) });
      expect(await refusal(reverseManualEntry(t.ctx, { id: m.id, date: '2026-08-02' }))).toMatchObject({ details: { vatCorrection: Q1 } });
      const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-08-02', vatCorrection: true });
      expect(await rowOf(t, reversed.reversalEntryId)).toEqual(['2026-01-01', null]);
      expect(await open(t, Q1)).toMatchObject({ netVatCents: 0, rubrics: [], verdict: 'nothing_to_declare' });
      const closed = await closeVatQuarter(t.ctx, Q3);
      expect(closed.payableCents).toBe(0);
      expect(await declaredIn(t)).toEqual({ [m.journalEntryId!]: closed.vatReturnId, [reversed.reversalEntryId!]: closed.vatReturnId });
    });
  }

  it('that waited for a supplement while a quarter was closed: the pair is linked at the closing after that', async () => {
    const t = await books('Wachtte op suppletie', 1);
    const m = await memo(t, '2026-05-01', due(150000), Q1);
    await closeVatQuarter(t.ctx, Q2);
    const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-07-02', vatCorrection: true });
    const closed = await closeVatQuarter(t.ctx, Q3);
    expect(closed.payableCents).toBe(0);
    expect(await declaredIn(t)).toEqual({ [m.journalEntryId!]: closed.vatReturnId, [reversed.reversalEntryId!]: closed.vatReturnId });
  });

  it('that went along in the return of the third quarter: it corrects the third, and 3b of the first', async () => {
    const t = await books('Meegegaan in Q3', 2);
    const m = await memo(t, '2026-08-01', [...due(8400), ...euService(50000)], Q1);
    await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
    expect((await getManualEntry(t.ctx, m.id)).reversal).toMatchObject({ correctsQuarter: Q3, notice: expect.stringContaining('aangifte over het derde kwartaal van 2026') });
    expect(await refusal(reverseManualEntry(t.ctx, { id: m.id, date: '2026-10-02' }))).toMatchObject({ details: { vatCorrection: Q3 } });
    const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-10-02', vatCorrection: true });
    expect(await rowOf(t, reversed.reversalEntryId)).toEqual(['2026-07-01', '2026-01-01']);
    expect(await open(t, Q3)).toMatchObject({ netVatCents: -8400, verdict: 'may_join' });
    expect(await open(t, Q1)).toBeNull();
  });

  it('that was declared in a supplement over the first quarter: it corrects the first', async () => {
    const t = await books('In een suppletie');
    const first = await closeVatQuarter(t.ctx, Q1);
    await setVatReturnFiledOn(t.ctx, { vatReturnId: first.vatReturnId!, filedOn: '2026-04-20' });
    const m = await memo(t, '2026-05-01', due(150000), Q1);
    const supplement = await closeVatSupplement(t.ctx, Q1);
    expect(await declaredIn(t)).toEqual({ [m.journalEntryId!]: supplement.vatReturnId });
    const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-05-02', vatCorrection: true });
    expect(await rowOf(t, reversed.reversalEntryId)).toEqual(['2026-01-01', null]);
    expect(await open(t, Q1)).toMatchObject({ netVatCents: -150000, verdict: 'supplement' });
  });

  it('waits while the quarter it corrects is reopened', async () => {
    const t = await books('Heropend', 2);
    const m = await memo(t, '2026-08-01', due(8400), Q2);
    const { db, close } = ownerDb(ownerUrl());
    try {
      await reopenPeriod(db, { administrationId: t.administrationId, email: `${t.userId}@example.test`, reason: 'Vergissing', target: { kind: 'quarter', ...Q2 }, notFiled: true }, { confirm: true });
    } finally {
      await close();
    }
    const waits = 'Deze boeking is een correctie op Q2 2026, en dat kwartaal is heropend. Sluit het eerst weer af; daarna kun je tegenboeken.';
    expect((await getManualEntry(t.ctx, m.id)).reversal).toMatchObject({ correctsQuarter: null, notice: waits });
    expect(await refusal(reverseManualEntry(t.ctx, { id: m.id, date: '2026-08-02', vatCorrection: true }))).toMatchObject({ code: 'validation', message: waits });
  });
});

describe('a correction that belongs in the return of its quarter after all (B255)', () => {
  it('is reversed while the quarter is closed, and booked again after reopening: the new return has it', async () => {
    const t = await books('Volgorde heropenen', 2);
    const reopen = async (confirm: boolean) => {
      const { db, close } = ownerDb(ownerUrl());
      try {
        return await reopenPeriod(db, { administrationId: t.administrationId, email: `${t.userId}@example.test`, reason: 'Vergeten factuur', target: { kind: 'quarter', ...Q2 }, notFiled: true }, { confirm });
      } finally {
        await close();
      }
    };
    extractorAnswers(answer({ invoice_date: '2026-06-20', due_date: '2026-06-20' }));
    const doc = await uploadPurchaseDocument(t.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(t.ctx, {
      id: doc.id,
      newSupplier: { companyName: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57', countryCode: 'NL' },
      lines: [{ description: 'Server', ledgerAccountId: await accountId(t.administrationId, '4220'), vatCodeId: await vatCodeId(t.administrationId, 'I21'), amountCents: 600000, vatCents: 126000 }],
    });
    const booked = await bookPurchaseDocument(t.ctx, { id: doc.id, vatCorrection: true });
    expect(booked.correctsQuarter).toEqual(Q2);
    expect(await open(t, Q2)).toMatchObject({ netVatCents: -126000, verdict: 'supplement' });
    expect((await reopen(false)).notes.join(' ')).toContain('houd dan deze volgorde aan');

    const again = await reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-08-15', vatCorrection: true });
    const undone = 'Dit concept vervangt een stuk dat een correctie was op de aangifte over het tweede kwartaal van 2026. De tegenboeking heeft die correctie opgeheven.';
    expect(again.warnings.find((w) => w.code === 'replaces_filed_document')?.message).toBe(`${undone} Hoort de btw van dit concept ook in dat kwartaal, dan wordt het bij het boeken weer een correctie op die aangifte.`);
    expect(await open(t, Q2)).toMatchObject({ netVatCents: 0, verdict: 'nothing_to_declare' });
    // The pair leaves nothing to move, so the order is not named any more.
    expect((await reopen(true)).notes.join(' ')).not.toContain('volgorde');

    const draftNow = await getPurchaseDocument(t.ctx, again.id);
    expect(draftNow.correctsQuarter).toBeNull();
    expect(draftNow.warnings.find((w) => w.code === 'replaces_filed_document')?.message).toBe(`${undone} Dat kwartaal is heropend. Hoort de btw van dit concept erin, dan komt ze bij het boeken in de aangifte over dat kwartaal zelf.`);
    const ordinary = await bookPurchaseDocument(t.ctx, { id: again.id });
    expect(ordinary.correctsQuarter).toBeNull();
    expect(await dates(t, ordinary.journalEntryId)).toEqual({ date: '2026-06-20', vatDate: '2026-06-20' });

    const second = await closeVatQuarter(t.ctx, Q2);
    expect(second).toMatchObject({ payableCents: -126000, vatReturn: { input5b: { exactCents: 126000 } }, openCorrections: { netVatCents: 0, verdict: 'nothing_to_declare' }, supplement: null });
    expect((await quarter(t, Q3)).waitingCorrections).toMatchObject([{ ...Q2, choiceNeeded: false }]);
    const third = await closeVatQuarter(t.ctx, Q3);
    expect(third).toMatchObject({ payableCents: 0, vatReturn: { input5b: { exactCents: 0 } } });
    const pair = await rows(t);
    expect(pair.map((r) => r.on)).toEqual(['2026-04-01', '2026-04-01']);
    expect(await declaredIn(t)).toEqual(Object.fromEntries(pair.map((r) => [r.entry, third.vatReturnId])));
    expect(await quarter(t, Q2)).toMatchObject({ payableCents: -126000, openCorrections: null });
  });
});

describe('the reversal of an entry in a return that is too long ago to correct (B250)', () => {
  const old = { year: 2020, quarter: 1 };
  const notice =
    'De btw van Q1 2020 is niet meer te corrigeren: dat kon tot en met 31-12-2025. De tegenboeking zou zo\'n correctie zijn, dus tegenboeken kan niet meer. ' +
    'Klopt de boeking niet, herstel dan de kosten of de omzet met een memoriaalboeking zonder btw-code in een open periode. De btw blijft zoals ze is aangegeven.';
  const none = { correctsQuarter: null, notice };

  it('says beforehand what the refusal says, for a purchase, a memoriaal and a bank transaction', async () => {
    const t = await createTenant('Te lang geleden');
    const doc = await purchase(t, '2020-02-12');
    const m = await memo(t, '2020-02-13', due(2100));
    const { id } = await importTx(t, '2020-02-14');
    await bookBankTransaction(t.ctx, { id, booking: await costs(t) });
    await closeVatQuarter(t.ctx, old);
    expect((await getPurchaseDocument(t.ctx, doc.id)).reversal).toMatchObject({ vatDate: null, ...none });
    expect((await getManualEntry(t.ctx, m.id)).reversal).toMatchObject({ vatDate: null, ...none });
    expect((await getBankTransaction(t.ctx, id)).booking!.reversal).toEqual(none);
    for (const vatCorrection of [undefined, true]) {
      const refused = { code: 'validation', message: notice };
      expect(await refusal(reversePurchaseDocument(t.ctx, { id: doc.id, vatCorrection }))).toMatchObject(refused);
      expect(await refusal(reverseManualEntry(t.ctx, { id: m.id, date: today(), vatCorrection }))).toMatchObject(refused);
      expect(await refusal(reverseBankBooking(t.ctx, { id, vatCorrection }))).toMatchObject(refused);
    }
    expect(await rows(t)).toEqual([]);
    // What the notice advises is possible.
    await memo(t, today(), [['4220', -10000], ['0510', 10000]]);
  });
});

describe('the database on the reversal of an entry in a closed return (B254)', () => {
  const opposite = (lines: RawLine[]) => lines.map(([account, amount, ...rest]) => [account, -amount, ...rest] as RawLine);
  const reverse = (t: Tenant, entryId: string, lines: RawLine[], on?: string, rubric3b: string | null = null, date = '2026-07-02') =>
    attempt(t, async (c) => {
      const id = await addEntry(c, t, { date, lines: opposite(lines), reverses: entryId });
      if (on) await insertCorrection(c, t, id, on, rubric3b);
    });

  it('refuses one without a correction, on another quarter, or with another quarter of 3b', async () => {
    const t = await books('Database tegenboeking');
    const domestic = (await memo(t, '2026-02-01', due(2100))).journalEntryId!;
    const service = (await memo(t, '2026-02-01', euService(50000))).journalEntryId!;
    for (const q of [Q1, Q2]) await closeVatQuarter(t.ctx, q);
    expect(await reverse(t, domestic, sale(2100))).toMatch(/must be a VAT correction on 2026-01-01 .*not on no quarter/);
    expect(await reverse(t, domestic, sale(2100), '2026-04-01')).toMatch(/must be a VAT correction on 2026-01-01 .*not on 2026-04-01/);
    expect(await reverse(t, domestic, sale(2100), '2026-01-01')).toBe('allowed');
    expect(await reverse(t, service, euSale(50000), '2026-01-01', '2026-04-01')).toMatch(/with rubric 3b of 2026-01-01, not on 2026-01-01 with 2026-04-01/);
    expect(await reverse(t, service, euSale(50000), '2026-01-01', '2026-01-01')).toBe('allowed');
  });

  it('refuses one that does not follow where the correction was declared', async () => {
    const t = await books('Database correctie', 2);
    const m = (await memo(t, '2026-08-01', due(8400), Q1)).journalEntryId!;
    expect(await reverse(t, m, sale(8400))).toMatch(/must be a VAT correction on 2026-01-01/);
    await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
    expect(await reverse(t, m, sale(8400), '2026-01-01', null, '2026-10-02')).toMatch(/must be a VAT correction on 2026-07-01 .*not on 2026-01-01/);
    expect(await reverse(t, m, sale(8400), '2026-07-01', null, '2026-10-02')).toBe('allowed');
  });

  it('refuses a correction where the reversal is none, and leaves an entry without VAT alone', async () => {
    const t = await books('Database gewoon', 1);
    const inOpen = (await memo(t, '2026-05-01', due(2100))).journalEntryId!;
    const without = (await memo(t, '2026-02-01', [['4200', 100], ['4210', -100]])).journalEntryId!;
    expect(await reverse(t, inOpen, sale(2100), '2026-01-01', null, '2026-05-02')).toMatch(/must be a VAT correction on no quarter/);
    expect(await reverse(t, inOpen, sale(2100), undefined, null, '2026-05-02')).toBe('allowed');
    expect(await reverse(t, without, [['4200', 100], ['4210', -100]], undefined, null, '2026-02-02')).toBe('allowed');
  });
});

describe('a bank transaction in a closed quarter (B28, B250)', () => {
  it('with a VAT code it is a correction once confirmed, on its own date; its reversal too', async () => {
    const t = await books('Bank correctie', 2);
    const { id, warnings } = await importTx(t, '2026-02-10');
    expect(warnings.find((w) => w.code === 'vat_period_closed')?.message).toMatch(/^1 transactie\(s\) .*zonder btw boek je ze gewoon, en met een btw-code wordt de boeking een correctie op die aangifte/);
    const booking = await costs(t);
    expect(await refusal(bookBankTransaction(t.ctx, { id, booking }))).toMatchObject({ code: 'validation', message: expect.stringContaining('Deze boeking wordt een correctie'), details: { vatCorrection: Q1 } });
    expect(await getBankTransaction(t.ctx, id)).toMatchObject({ status: 'unprocessed', booking: null });
    const booked = await bookBankTransaction(t.ctx, { id, booking, vatCorrection: true });
    expect(booked.booking).toMatchObject({ correctsQuarter: Q1, reversal: { correctsQuarter: Q1, notice: expect.stringMatching(/^Deze boeking is een correctie op de aangifte over het eerste kwartaal van 2026.*Samen heffen ze elkaar op\.$/) } });
    expect(booked.reversalCorrectsQuarter).toBeNull();
    expect(await dates(t, booked.journalEntryId)).toEqual({ date: '2026-02-10', vatDate: '2026-07-01' });
    expect(await open(t, Q1)).toMatchObject({ netVatCents: -2100, entries: [{ bankTransactionId: id }] });

    expect(await refusal(reverseBankBooking(t.ctx, { id }))).toMatchObject({ message: expect.stringContaining('Deze tegenboeking'), details: { vatCorrection: Q1 } });
    expect(await reverseBankBooking(t.ctx, { id, vatCorrection: true })).toMatchObject({ status: 'unprocessed', booking: null, reversedBookings: 1, reversalCorrectsQuarter: Q1 });
    expect(await open(t, Q1)).toMatchObject({ rubrics: [], verdict: 'nothing_to_declare' });
    const reversal = await asOwner<{ date: string; vat: string }>(`select date::text, vat_date::text as vat from journal_entries where reverses_entry_id = $1`, [booked.journalEntryId]);
    expect(reversal.rows).toEqual([{ date: '2026-02-10', vat: '2026-07-01' }]);
  });

  it('booked before the quarter was closed: the reversal takes the VAT out as a correction', async () => {
    const t = await books('Bank later dicht');
    const { id } = await importTx(t, '2026-02-10');
    const booked = await bookBankTransaction(t.ctx, { id, booking: await costs(t) });
    expect(booked.booking!.reversal).toEqual({ correctsQuarter: null, notice: null });
    await closeVatQuarter(t.ctx, Q1);
    const { reversal } = (await getBankTransaction(t.ctx, id)).booking!;
    expect(reversal).toEqual({ correctsQuarter: Q1, notice: expect.stringMatching(/^De btw van deze boeking zit in de afgesloten aangifte over het eerste kwartaal van 2026\. De tegenboeking wordt een correctie op die aangifte\./) });
    await reverseBankBooking(t.ctx, { id, vatCorrection: true });
    expect(await open(t, Q1)).toMatchObject({ netVatCents: 2100, verdict: 'may_join' });
  });

  it('names the last reversal, which can be an ordinary one', async () => {
    const t = await books('Bank twee tegenboekingen');
    const { id } = await importTx(t, '2026-02-10');
    await bookBankTransaction(t.ctx, { id, booking: await costs(t) });
    expect(await reverseBankBooking(t.ctx, { id })).toMatchObject({ reversedBookings: 1, reversalCorrectsQuarter: null });
    await bookBankTransaction(t.ctx, { id, booking: await costs(t) });
    await closeVatQuarter(t.ctx, Q1);
    expect(await reverseBankBooking(t.ctx, { id, vatCorrection: true })).toMatchObject({ reversedBookings: 2, reversalCorrectsQuarter: Q1 });
    await bookBankTransaction(t.ctx, { id, booking: await costs(t, null) });
    expect(await reverseBankBooking(t.ctx, { id })).toMatchObject({ reversedBookings: 3, reversalCorrectsQuarter: null });
  });

  it('says nothing beforehand about a reversal that a closed fiscal year refuses, and says that a reopened quarter comes first', async () => {
    const t = await books('Bank gesloten jaar', 0, 2025);
    const { id } = await importTx(t, '2025-02-10');
    await bookBankTransaction(t.ctx, { id, booking: await costs(t) });
    for (const q of [1, 2, 3, 4]) await closeVatQuarter(t.ctx, { year: 2025, quarter: q });
    expect((await getBankTransaction(t.ctx, id)).booking!.reversal.correctsQuarter).toEqual({ year: 2025, quarter: 1 });
    await closeFiscalYear(t.ctx, { year: 2025 });
    expect((await getBankTransaction(t.ctx, id)).booking!.reversal).toEqual({ correctsQuarter: null, notice: null });
    expect(await refusal(reverseBankBooking(t.ctx, { id, vatCorrection: true }))).toMatchObject({ code: 'validation', message: expect.stringContaining('afgesloten boekjaar') });

    const r = await books('Bank heropend kwartaal', 1);
    const tx = await importTx(r, '2026-02-10');
    await bookBankTransaction(r.ctx, { id: tx.id, booking: await costs(r), vatCorrection: true });
    const { db, close } = ownerDb(ownerUrl());
    try {
      await reopenPeriod(db, { administrationId: r.administrationId, email: `${r.userId}@example.test`, reason: 'Vergissing', target: { kind: 'quarter', ...Q1 }, notFiled: true }, { confirm: true });
    } finally {
      await close();
    }
    const { reversal } = (await getBankTransaction(r.ctx, tx.id)).booking!;
    expect(reversal).toEqual({ correctsQuarter: null, notice: expect.stringMatching(/^Deze boeking is een correctie op Q1 2026, en dat kwartaal is heropend\./) });
    expect(await refusal(reverseBankBooking(r.ctx, { id: tx.id, vatCorrection: true }))).toMatchObject({ message: reversal.notice });
  });

  it('without VAT it is booked and reversed as always', async () => {
    const t = await books('Bank zonder btw', 1);
    const { id } = await importTx(t, '2026-02-10');
    const booking = await costs(t, null);
    expect(await refusal(bookBankTransaction(t.ctx, { id, booking, vatCorrection: true }))).toMatchObject({ code: 'validation', message: expect.stringContaining('geen btw voor de aangifte') });
    const booked = await bookBankTransaction(t.ctx, { id, booking });
    expect(booked.booking).toMatchObject({ correctsQuarter: null });
    expect(await dates(t, booked.journalEntryId)).toEqual({ date: '2026-02-10', vatDate: '2026-02-10' });
    await reverseBankBooking(t.ctx, { id });
    expect(await rows(t)).toEqual([]);
  });

  it('a booking rule with a VAT code never books a correction without the question', async () => {
    const t = await books('Bank regel', 1);
    const { id } = await importTx(t, '2026-02-10');
    const { ledgerAccountId, vatCodeId: code } = await costs(t);
    await createBookingRule(t.ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'Voorbeeld', action: 'book', ledgerAccountId, vatCodeId: code });
    expect(await confirmRuleProposals(t.ctx, {})).toEqual({ booked: [], failed: [{ id, message: expect.stringMatching(/valt in Q1 2026, waarvan de btw al is afgesloten.*een correctie op die aangifte\. Verwerk deze transactie apart/) }] });
    expect(await rows(t)).toEqual([]);
  });

  it('in a closed fiscal year it points to a memoriaal', async () => {
    const t = await books('Bank gesloten jaar', 3, 2025);
    const { id } = await importTx(t, '2025-11-10');
    await bookBankTransaction(t.ctx, { id, booking: await costs(t) });
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 4 });
    await closeFiscalYear(t.ctx, { year: 2025 });
    expect(await refusal(reverseBankBooking(t.ctx, { id, vatCorrection: true }))).toMatchObject({ message: expect.stringMatching(/afgesloten boekjaar\. Maak een memoriaalboeking.*Q4 2025/) });
  });
});

describe('a sales invoice whose VAT belongs in a closed quarter (B232, B250)', () => {
  async function seller(name: string, through: number) {
    const t = await books(name, through);
    await completeSeller(t.ctx);
    return t;
  }

  it('late with Dutch VAT: a correction, and the revenue stays on the invoice date', async () => {
    const t = await seller('Late factuur', 2);
    const d = await draft(t.ctx, (await dutchCustomer(t.ctx)).id, { invoiceDate: '2026-10-05', deliveryDate: '2026-01-20' });
    expect(d).toMatchObject({ correctsQuarter: Q1, vatDate: '2026-09-30' });
    expect(await refusal(finalizeSalesInvoice(t.ctx, { id: d.id, confirmedVatDate: d.vatDate! }))).toMatchObject({ code: 'validation', details: { vatCorrection: Q1 } });
    const inv = await finalizeSalesInvoice(t.ctx, { id: d.id, confirmedVatDate: d.vatDate!, vatCorrection: true });
    expect(inv).toMatchObject({ status: 'final', invoiceDate: '2026-10-05', vatDate: '2026-09-30', correctsQuarter: Q1 });
    expect(await dates(t, inv.journalEntryId)).toEqual({ date: '2026-10-05', vatDate: '2026-09-30' });
    expect(await open(t, Q1)).toMatchObject({ netVatCents: 2100, verdict: 'may_join', joinsQuarter: Q3 });
    // What the invoice shows does not change when the return is closed.
    await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
    expect(await getSalesInvoice(t.ctx, inv.id)).toEqual(inv);
  });

  it('a late service to an EU customer changes 3b only: handled at the next closing without a question', async () => {
    const t = await seller('Late EU-dienst', 2);
    const d = await draft(t.ctx, (await germanCustomer(t.ctx)).id, { code: 'VEUD', invoiceDate: '2026-08-05', deliveryDate: '2026-01-20' });
    expect(await refusal(finalizeSalesInvoice(t.ctx, { id: d.id }))).toMatchObject({ details: { vatCorrection: Q1 } });
    const inv = await finalizeSalesInvoice(t.ctx, { id: d.id, vatCorrection: true });
    expect(await rowOf(t, inv.journalEntryId)).toEqual(['2026-01-01', '2026-01-01']);
    expect(await open(t, Q1)).toMatchObject({ verdict: 'nothing_to_declare', rubrics: [{ rubric: '3b', baseCents: 10000 }] });
    const closed = await closeVatQuarter(t.ctx, Q3);
    expect(closed.vatReturn!.rubrics['3b']!.exact.baseCents).toBe(0);
    expect(await declaredIn(t)).toEqual({ [inv.journalEntryId!]: closed.vatReturnId });
  });

  it('dated in the closed quarter itself: the same, and an invoice without VAT to correct takes no confirmation', async () => {
    const t = await seller('Factuur in gesloten kwartaal', 1);
    const customer = (await dutchCustomer(t.ctx)).id;
    const d = await draft(t.ctx, customer, { invoiceDate: '2026-03-20' });
    expect(d).toMatchObject({ correctsQuarter: Q1, lateInvoice: null, notices: [expect.stringMatching(/^De btw van deze factuur hoort in het eerste kwartaal van 2026, en die aangifte is al afgesloten/)] });
    expect(await finalizeSalesInvoice(t.ctx, { id: d.id, vatCorrection: true })).toMatchObject({ invoiceDate: '2026-03-20', vatDate: '2026-04-01', correctsQuarter: Q1 });
    const inTime = await draft(t.ctx, customer, { invoiceDate: '2026-04-20' });
    expect(await refusal(finalizeSalesInvoice(t.ctx, { id: inTime.id, vatCorrection: true }))).toMatchObject({ code: 'validation', message: expect.stringContaining('geen correctie') });
    expect(await finalizeSalesInvoice(t.ctx, { id: inTime.id })).toMatchObject({ correctsQuarter: null, notices: [] });
  });

  it('a credit note counts in the quarter of its own date and is never a correction', async () => {
    const t = await seller('Creditfactuur', 0);
    const d = await draft(t.ctx, (await dutchCustomer(t.ctx)).id, { invoiceDate: '2026-02-20' });
    await finalizeSalesInvoice(t.ctx, { id: d.id });
    await closeVatQuarter(t.ctx, Q1);
    const credit = await createCreditNoteDraft(t.ctx, { invoiceId: d.id, invoiceDate: '2026-04-10' });
    expect(credit.correctsQuarter).toBeNull();
    expect(await refusal(finalizeSalesInvoice(t.ctx, { id: credit.id, vatCorrection: true }))).toMatchObject({ code: 'validation', message: expect.stringMatching(/^Een creditfactuur telt in het kwartaal van haar eigen datum/) });
    expect(await finalizeSalesInvoice(t.ctx, { id: credit.id })).toMatchObject({ vatDate: '2026-04-10', correctsQuarter: null });
    expect(await rows(t)).toEqual([]);
  });
});

describe('a period that was closed elsewhere stays as it was', () => {
  it('reversals take the VAT out of the quarter of the reversal, and need no confirmation', async () => {
    const t = await books('Elders gesloten tegenboeken');
    const doc = await purchase(t, '2026-02-12');
    const m = await memo(t, '2026-02-13', due(2100));
    await lockElsewhere(t);
    expect((await getPurchaseDocument(t.ctx, doc.id)).reversal).toMatchObject({ date: today(), vatDate: null, correctsQuarter: null, notice: expect.stringContaining('De tegenboeking haalt de btw daarom uit het kwartaal waarin je tegenboekt.') });
    expect(await refusal(reverseManualEntry(t.ctx, { id: m.id, date: '2026-04-10', vatCorrection: true }))).toMatchObject({ code: 'validation', message: expect.stringContaining('geen correctie') });
    expect(await dates(t, (await reverseManualEntry(t.ctx, { id: m.id, date: '2026-04-10' })).reversalEntryId)).toEqual({ date: '2026-04-10', vatDate: '2026-04-10' });
    await reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-04-10' });
    expect(await rows(t)).toEqual([]);
    expect((await quarter(t, Q2)).payableCents).toBe(0);
  });

  it('a bank transaction is booked without VAT only, and the import says so', async () => {
    const t = await books('Elders gesloten bank');
    const before = await importTx(t, '2026-02-10');
    await bookBankTransaction(t.ctx, { id: before.id, booking: await costs(t) });
    await lockElsewhere(t);
    const { id, warnings } = await importTx(t, '2026-02-11');
    expect(warnings.find((w) => w.code === 'vat_period_closed')?.message).toMatch(/die kunnen alleen zonder btw worden geboekt\.$/);
    expect((await getBankTransaction(t.ctx, before.id)).booking!.reversal).toEqual({ correctsQuarter: null, notice: null });
    expect(await refusal(reverseBankBooking(t.ctx, { id: before.id }))).toMatchObject({ message: expect.stringMatching(/btw-periode/) });
    const booking = await costs(t);
    expect(await refusal(bookBankTransaction(t.ctx, { id, booking }))).toMatchObject({ message: expect.stringMatching(/btw-periode/) });
    expect(await refusal(bookBankTransaction(t.ctx, { id, booking, vatCorrection: true }))).toMatchObject({ code: 'validation', message: expect.stringContaining('geen btw-aangifte afgesloten') });
    await bookBankTransaction(t.ctx, { id, booking: await costs(t, null) });
    expect(await rows(t)).toEqual([]);
  });

  it('a late invoice from an imported year keeps its VAT in the quarter of the invoice date; an EU service is refused', async () => {
    const t = await createTenant('Import en late factuur');
    await completeSeller(t.ctx);
    await importAuditfile(t.ctx, miniXaf({ startDate: '2025-01-01', opening: [['1300', 2000], ['0500', -2000]], txs: [{ date: '2025-04-10', lines: [['1300', 10000, 'A'], ['8000', -10000]] }] }), 'import.xaf');
    const d = await draft(t.ctx, (await dutchCustomer(t.ctx)).id, { invoiceDate: '2026-02-05', deliveryDate: '2025-11-10' });
    expect(d).toMatchObject({ vatDate: '2026-02-05', correctsQuarter: null, lateInvoice: { moved: false }, notices: [expect.stringContaining('Daarom komt de btw in het eerste kwartaal van 2026.')] });
    expect(await refusal(finalizeSalesInvoice(t.ctx, { id: d.id, vatCorrection: true }))).toMatchObject({ message: expect.stringContaining('geen correctie') });
    expect(await finalizeSalesInvoice(t.ctx, { id: d.id })).toMatchObject({ vatDate: '2026-02-05', correctsQuarter: null });
    const service = await draft(t.ctx, (await germanCustomer(t.ctx)).id, { code: 'VEUD', invoiceDate: '2026-02-05', deliveryDate: '2025-11-10' });
    expect(await refusal(finalizeSalesInvoice(t.ctx, { id: service.id }))).toMatchObject({ message: expect.stringMatching(/historie is alleen-lezen|auditfile/) });
    expect(await rows(t)).toEqual([]);
  });

  it('a late invoice from an imported year, dated in a quarter closed in the app, is a correction on that quarter in the draft, the entry and the final view', async () => {
    const t = await createTenant('Import en gesloten kwartaal');
    await completeSeller(t.ctx);
    await importAuditfile(t.ctx, miniXaf({ startDate: '2025-01-01', opening: [['1300', 2000], ['0500', -2000]], txs: [{ date: '2025-04-10', lines: [['1300', 10000, 'A'], ['8000', -10000]] }] }), 'import.xaf');
    const d = await draft(t.ctx, (await dutchCustomer(t.ctx)).id, { invoiceDate: '2026-02-05', deliveryDate: '2025-11-10' });
    await closeVatQuarter(t.ctx, Q1);
    const lateInvoice = { deliveryDate: '2025-11-10', latestInvoiceDate: '2025-12-15', belongsIn: { year: 2025, quarter: 4 }, moved: false };
    expect(await getSalesInvoice(t.ctx, d.id)).toMatchObject({
      vatDate: '2026-04-01', correctsQuarter: Q1, lateInvoice,
      notices: [expect.stringMatching(/De btw hoorde in het vierde kwartaal van 2025, maar .*De aangifte over het eerste kwartaal van 2026 is al afgesloten, dus definitief maken boekt een correctie op die aangifte\./)],
    });
    expect(await refusal(finalizeSalesInvoice(t.ctx, { id: d.id }))).toMatchObject({ message: expect.stringContaining('Q1 2026'), details: { vatCorrection: Q1 } });
    const final = await finalizeSalesInvoice(t.ctx, { id: d.id, vatCorrection: true });
    expect(final).toMatchObject({
      vatDate: '2026-04-01', correctsQuarter: Q1, lateInvoice,
      notices: [expect.stringMatching(/maar telt in het eerste kwartaal van 2026\..*De aangifte over het eerste kwartaal van 2026 was al afgesloten, dus de factuur is een correctie op die aangifte\.$/)],
    });
    expect(await rowOf(t, final.journalEntryId)).toEqual(['2026-01-01', null]);
    // What is booked stays what the invoice says, also when more quarters are closed.
    await closeVatQuarter(t.ctx, { ...Q2, corrections: [{ ...Q1, include: true }] });
    expect(await getSalesInvoice(t.ctx, d.id)).toMatchObject({ vatDate: '2026-04-01', correctsQuarter: Q1, notices: final.notices });
  });
});
