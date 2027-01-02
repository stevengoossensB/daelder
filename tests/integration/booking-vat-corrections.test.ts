import '../helpers/storage';
import { afterEach, describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { supplementDueDate } from '../../src/core/vat-correction';
import { ownerDb } from '../../src/db/admin';
import { setExtractor } from '../../src/lib/extraction';
import { updateAdministration } from '../../src/services/administration';
import { type VatQuarter, closeFiscalYear, closeVatQuarter, getVatQuarter, setVatReturnFiledOn } from '../../src/services/closing';
import { getJournalEntry } from '../../src/services/journal';
import { createManualEntryDraft, getManualEntry, postManualEntry, updateManualEntryDraft } from '../../src/services/manual-entries';
import { type PurchaseDocument, bookPurchaseDocument, getPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { reopenPeriod } from '../../src/services/reopen';
import { accountId, asOwner, createTenant, inAppTransaction, ownerUrl, vatCodeId } from '../helpers/db';
import { importAuditfile } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { euCustomerId } from '../helpers/sales';
import { declaredIn } from '../helpers/vat-corrections';

// docs/voorstel-suppletie.md, points 1 to 3 and 7: booking a correction on a closed VAT quarter from a purchase or a
// memoriaal, and closing a quarter with the choice whether small corrections go along (B250, B251, B253, B255).

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type Line = [account: string, amountCents: number, vatCode?: string];
afterEach(() => setExtractor(null));

const Q = (quarter: number, year = 2026) => ({ year, quarter });
const [Q1, Q2, Q3] = [Q(1), Q(2), Q(3)];

/** Books with the first quarters of a year closed and nothing in them. */
async function closedBooks(name: string, through = 2, year = 2026): Promise<Tenant> {
  const t = await createTenant(name);
  await updateAdministration(t.ctx, { bookkeepingStartDate: `${year}-01-01` });
  for (let quarter = 1; quarter <= through; quarter++) await closeVatQuarter(t.ctx, { year, quarter });
  return t;
}

/** A sale or purchase that only shows its VAT: 21% due over `base`, or input VAT. */
const due = (vat: number, base = Math.round(vat / 0.21)): Line[] => [['0510', base + vat], ['8000', -base, 'V21'], ['1500', -vat, 'V21']];
const input = (vat: number): Line[] => [['1400', vat, 'I21'], ['4200', -vat]];
const euService = (base: number): Line[] => [['0510', base], ['8000', -base, 'VEUD']];

async function memoDraft(t: Tenant, date: string, lines: Line[], correctsQuarter?: { year: number; quarter: number } | null) {
  return createManualEntryDraft(t.ctx, {
    date,
    description: 'Correctie',
    correctsQuarter,
    lines: await Promise.all(lines.map(async ([account, amountCents, code]) => ({ ledgerAccountId: await accountId(t.administrationId, account), amountCents, ...(code ? { vatCodeId: await vatCodeId(t.administrationId, code) } : {}), ...(code === 'VEUD' ? { contactId: await euCustomerId(t.ctx) } : {}) }))),
  });
}
const memo = async (...args: Parameters<typeof memoDraft>) => postManualEntry(args[0].ctx, { id: (await memoDraft(...args)).id });

const DUTCH = { companyName: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57', countryCode: 'NL' };
const GERMAN = { companyName: 'Beispiel GmbH', vatId: 'DE123456789', countryCode: 'DE' };
/** A receipt of EUR 400 with EUR 84 VAT, unless `over` says otherwise. */
async function receipt(t: Tenant, date: string, over: Parameters<typeof answer>[0] = {}, supplier = DUTCH): Promise<PurchaseDocument> {
  extractorAnswers(answer({
    supplier: { name: supplier.companyName, vat_id: supplier.vatId, kvk_number: null, country_code: supplier.countryCode, iban: null },
    invoice_date: date, due_date: date, total_amount: '484.00', vat_lines: [{ rate_percent: '21', base_amount: '400.00', vat_amount: '84.00' }], ...over,
  }));
  const doc = await uploadPurchaseDocument(t.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
  return updatePurchaseDocumentDraft(t.ctx, { id: doc.id, ...(doc.contactId ? {} : { newSupplier: supplier }) });
}
const euReceipt = (t: Tenant, date: string, delivery: string | null = null) =>
  receipt(t, date, { delivery_date: delivery, vat_lines: [], total_amount: '1000.00', amount_due: null, vat_treatment: 'reverse_charge', supply_type: 'services' }, GERMAN);

const quarter = (t: Tenant, q: { year: number; quarter: number }) => getVatQuarter(t.ctx, q);
const dates = async (t: Tenant, entryId: string | null) => {
  const { date, vatDate } = await getJournalEntry(t.ctx, entryId!);
  return { date, vatDate };
};
const vat5b = (q: VatQuarter) => q.vatReturn!.rubrics['5b']!.exact.vatCents;
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code: string; message: string; details?: unknown }) => e);
/** What is on the two VAT accounts in total. */
const onVatAccounts = async (t: Tenant) =>
  (await asOwner<{ code: string; cents: string }>(`select a.code, sum(l.amount_cents)::text as cents from journal_lines l join ledger_accounts a on a.id = l.ledger_account_id where l.administration_id = $1 and a.system_role in ('vat_payable', 'vat_receivable') group by 1 order by 1`, [t.administrationId])).rows.map((r) => [r.code, Number(r.cents)]);

async function reopen(t: Tenant, target: { year: number; quarter: number }) {
  const { db, close } = ownerDb(ownerUrl());
  try {
    return await reopenPeriod(db, { administrationId: t.administrationId, email: `${t.userId}@example.test`, reason: 'Vergissing', target: { kind: 'quarter', ...target }, notFiled: true }, { confirm: true });
  } finally {
    await close();
  }
}

describe('a forgotten receipt from a closed quarter (the example of the design)', () => {
  async function booked(name: string) {
    const t = await closedBooks(name);
    const draft = await receipt(t, '2026-02-12');
    return { t, draft, doc: await bookPurchaseDocument(t.ctx, { id: draft.id, vatCorrection: true }) };
  }

  it('is refused without the confirmation, and names the quarter for the question', async () => {
    const t = await closedBooks('Vergeten bon vraag');
    const doc = await receipt(t, '2026-02-12');
    expect(doc.correctsQuarter).toEqual(Q1);
    expect(await refusal(bookPurchaseDocument(t.ctx, { id: doc.id }))).toMatchObject({
      code: 'validation',
      message: expect.stringMatching(/^De btw van Q1 2026 is al afgesloten\. Deze boeking wordt een correctie op die aangifte\./),
      details: { vatCorrection: Q1 },
    });
    expect(await refusal(bookPurchaseDocument(t.ctx, { id: doc.id, vatCorrection: false }))).toMatchObject({ details: { vatCorrection: Q1 } });
    expect(await declaredIn(t)).toEqual({});
  });

  it('is booked on its own date with its VAT date in the first quarter without a return', async () => {
    const { t, doc } = await booked('Vergeten bon geboekt');
    expect(doc).toMatchObject({ status: 'booked', correctsQuarter: Q1 });
    expect(await dates(t, doc.journalEntryId)).toEqual({ date: '2026-02-12', vatDate: '2026-07-01' });
    const open = {
      ...Q1, periodStart: '2026-01-01', periodEnd: '2026-03-31', netVatCents: -8400, verdict: 'may_join', joinsQuarter: Q3, supplementDueDate: supplementDueDate(today()), correctableThrough: '2031-12-31', termPassed: false, termNotice: null,
      rubrics: [{ rubric: '5b', baseCents: 40000, vatCents: 8400 }],
      entries: [expect.objectContaining({ journalEntryId: doc.journalEntryId, date: '2026-02-12', vatDate: '2026-07-01', description: expect.stringContaining('Voorbeeld Hosting'), sourceType: 'purchase_document', purchaseDocumentId: doc.id, manualEntryId: null, bookedOn: today(), netVatCents: -8400 })],
    };
    const first = await quarter(t, Q1);
    // The base of a domestic purchase is in no rubric.
    const rubrics = first.openCorrections!.rubrics;
    expect(first.openCorrections).toEqual({ ...open, rubrics });
    expect(rubrics).toEqual([{ rubric: '5b', baseCents: 0, vatCents: 8400 }]);
    expect(first).toMatchObject({ closed: true, includedCorrections: [], waitingCorrections: [], payableCents: 0 });
    expect((await quarter(t, Q2)).openCorrections).toBeNull();
    // Q3 shows it apart: it is not in the figures while nobody has chosen.
    const third = await quarter(t, Q3);
    expect(third.waitingCorrections).toEqual([{ ...open, rubrics, choiceNeeded: true }]);
    expect(third).toMatchObject({ closed: false, canClose: true, payableCents: 0, openCorrections: null, includedCorrections: [] });
    expect((await getVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] })).payableCents).toBe(-8400);
    // A later quarter is not the one it can join.
    expect((await quarter(t, Q(4))).waitingCorrections).toEqual([]);
  });

  it('closing asks for the choice, and refuses one for another quarter or twice', async () => {
    const { t } = await booked('Vergeten bon kiezen');
    expect(await refusal(closeVatQuarter(t.ctx, Q3))).toMatchObject({ code: 'validation', message: 'Kies eerst of de correcties op Q1 2026 meegaan in deze aangifte.', details: { correctionChoices: [Q1] } });
    expect(await refusal(closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }, { ...Q2, include: true }] }))).toMatchObject({ code: 'validation', message: expect.stringContaining('geen correcties op Q2 2026 open') });
    expect(await refusal(closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }, { ...Q1, include: false }] }))).toMatchObject({ code: 'validation', message: expect.stringContaining('één keer') });
    expect((await quarter(t, Q3)).closed).toBe(false);
  });

  it('along: 5b of the third quarter has it, and the stored return shows both parts', async () => {
    const { t, doc } = await booked('Vergeten bon mee');
    await bookPurchaseDocument(t.ctx, { id: (await receipt(t, '2026-08-20', { invoice_number: 'VH-8', total_amount: '121.00', vat_lines: [{ rate_percent: '21', base_amount: '100.00', vat_amount: '21.00' }] })).id });
    const closed = await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }], idempotencyKey: 'q3' });
    expect(vat5b(closed)).toBe(10500);
    expect(closed.payableCents).toBe(-10500);
    expect(closed.parts!['5b']).toEqual({ quarter: { baseCents: 0, vatCents: 2100 }, corrections: { baseCents: 0, vatCents: 8400 } });
    expect(closed.includedCorrections).toMatchObject([{ ...Q1, netVatCents: -8400, entries: [{ purchaseDocumentId: doc.id }] }]);
    expect(await quarter(t, Q3)).toEqual(closed);
    expect(await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }], idempotencyKey: 'q3' })).toEqual(closed);
    expect(await setVatReturnFiledOn(t.ctx, { vatReturnId: closed.vatReturnId!, filedOn: '2026-10-10' })).toMatchObject({ filedOn: '2026-10-10', parts: closed.parts });
    expect((await quarter(t, Q1)).openCorrections).toBeNull();
    expect(await onVatAccounts(t)).toEqual([['1400', 0]]);
  });

  it('not along: the third quarter closes without it and it stays open on the first', async () => {
    const { t, doc } = await booked('Vergeten bon niet mee');
    const closed = await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: false }] });
    expect(closed).toMatchObject({ payableCents: 0, includedCorrections: [] });
    expect(closed.parts!['5b']!.corrections.vatCents).toBe(0);
    expect((await quarter(t, Q1)).openCorrections).toMatchObject({ verdict: 'may_join', joinsQuarter: Q(4) });
    expect(await declaredIn(t)).toEqual({ [doc.journalEntryId!]: null });
    expect(await onVatAccounts(t)).toEqual([['1400', 8400]]);
  });
});

describe('a purchase draft says beforehand what booking it corrects (B250)', () => {
  /** The quarter that the draft names, and the one that booking asks a confirmation for. */
  const namedAndAsked = async (t: Tenant, id: string) => [(await getPurchaseDocument(t.ctx, id)).correctsQuarter, ((await refusal(bookPurchaseDocument(t.ctx, { id })))?.details as { vatCorrection?: object } | undefined)?.vatCorrection ?? null];

  it('by the same rule as booking: the dates, the codes and a credit note decide the quarter', async () => {
    const t = await closedBooks('Concept vooraf');
    const doc = await receipt(t, '2026-02-12');
    expect(await namedAndAsked(t, doc.id)).toEqual([Q1, Q1]);
    await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, invoiceDate: '2026-05-12' });
    expect(await namedAndAsked(t, doc.id)).toEqual([Q2, Q2]);
    // A service from abroad: the delivery decides, whatever the date of the invoice.
    const service = await euReceipt(t, '2026-07-10', '2026-03-31');
    expect(await namedAndAsked(t, service.id)).toEqual([Q1, Q1]);
    expect((await updatePurchaseDocumentDraft(t.ctx, { id: service.id, deliveryDate: null })).correctsQuarter).toBeNull();
    // A credit note counts on its own date.
    const { ledgerAccountId, vatCodeId: code } = service.lines[0]!;
    const credit = await updatePurchaseDocumentDraft(t.ctx, { id: service.id, deliveryDate: '2026-03-31', lines: [{ description: 'Creditnota', ledgerAccountId, vatCodeId: code, amountCents: -100000 }] });
    expect(credit.correctsQuarter).toBeNull();
    expect(await bookPurchaseDocument(t.ctx, { id: service.id })).toMatchObject({ status: 'booked', correctsQuarter: null });
  });

  it('without VAT for the return, in an open quarter or incomplete it names none', async () => {
    const t = await closedBooks('Concept geen correctie');
    expect((await receipt(t, '2026-08-20')).correctsQuarter).toBeNull();
    const doc = await receipt(t, '2026-02-12', { invoice_number: 'VH-2' });
    expect((await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, invoiceDate: null })).correctsQuarter).toBeNull();
    expect((await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, invoiceDate: '2026-02-12' })).correctsQuarter).toEqual(Q1);
    const line = { description: 'Hosting', ledgerAccountId: doc.lines[0]!.ledgerAccountId, vatCodeId: doc.lines[0]!.vatCodeId };
    expect((await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, currency: 'USD', fxRateE6: null, lines: [{ ...line, foreignAmountCents: 40000 }] })).correctsQuarter).toBeNull();
    expect((await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, currency: 'USD', fxRateE6: 1_085_000, lines: [{ ...line, foreignAmountCents: 40000 }] })).correctsQuarter).toEqual(Q1);
    expect((await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, lines: [] })).correctsQuarter).toBeNull();
    const none = { ...line, vatCodeId: await vatCodeId(t.administrationId, 'IGEEN'), amountCents: 500 };
    expect((await updatePurchaseDocumentDraft(t.ctx, { id: doc.id, currency: 'EUR', fxRateE6: null, lines: [none] })).correctsQuarter).toBeNull();
  });

  it('a new document names it before its supplier is chosen', async () => {
    const t = await closedBooks('Concept zonder leverancier');
    extractorAnswers(answer({ invoice_date: '2026-02-12', due_date: null }));
    expect(await uploadPurchaseDocument(t.ctx, { filename: 'bon.pdf', bytes: pdfBytes() })).toMatchObject({ contactId: null, correctsQuarter: Q1 });
  });

  it('names none where booking is refused altogether: a closed fiscal year, or too long ago', async () => {
    const t = await closedBooks('Concept gesloten jaar', 4, 2025);
    await closeFiscalYear(t.ctx, { year: 2025 });
    expect((await receipt(t, '2025-11-12')).correctsQuarter).toBeNull();
    const old = await createTenant('Concept te laat');
    await closeVatQuarter(old.ctx, { year: 2020, quarter: 1 });
    expect((await receipt(old, '2020-02-12')).correctsQuarter).toBeNull();
  });
});

describe('booking a purchase as a correction (B250)', () => {
  it('booked on 10 July with the second quarter open, it goes into the return of the second', async () => {
    const t = await closedBooks('Correctie op 10 juli', 1);
    // Services from abroad: the invoice is of July, the VAT belongs to the delivery in March.
    const draft = await euReceipt(t, '2026-07-10', '2026-03-31');
    expect(await refusal(bookPurchaseDocument(t.ctx, { id: draft.id }))).toMatchObject({ code: 'validation', details: { vatCorrection: Q1 } });
    const doc = await bookPurchaseDocument(t.ctx, { id: draft.id, vatCorrection: true });
    expect(await dates(t, doc.journalEntryId)).toEqual({ date: '2026-07-10', vatDate: '2026-06-30' });
    expect((await quarter(t, Q2)).waitingCorrections).toMatchObject([{ ...Q1, joinsQuarter: Q2 }]);
  });

  it('a reverse-charged purchase changes 4b and 5b, and may go along although no VAT is left to pay', async () => {
    const t = await closedBooks('Correctie verlegd');
    await bookPurchaseDocument(t.ctx, { id: (await euReceipt(t, '2026-02-12')).id, vatCorrection: true });
    const [waiting] = (await quarter(t, Q3)).waitingCorrections;
    expect(waiting).toMatchObject({ netVatCents: 0, verdict: 'may_join', choiceNeeded: true, rubrics: [{ rubric: '4b', baseCents: 100000, vatCents: 21000 }, { rubric: '5b', vatCents: 21000 }] });
    const closed = await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
    expect(closed.vatReturn!.rubrics['4b']!.exact).toEqual({ baseCents: 100000, vatCents: 21000 });
    expect([vat5b(closed), closed.payableCents]).toEqual([21000, 0]);
    expect(await onVatAccounts(t)).toEqual([['1400', 0], ['1500', 0]]);
  });

  it('is not possible for an open quarter, nor without VAT for the return', async () => {
    const t = await closedBooks('Geen correctie');
    const open = await receipt(t, '2026-08-20');
    expect(await refusal(bookPurchaseDocument(t.ctx, { id: open.id, vatCorrection: true }))).toMatchObject({ code: 'validation', message: expect.stringMatching(/hoort bij Q3 2026\. Daarvan is in Daelder geen btw-aangifte afgesloten/) });
    expect(await bookPurchaseDocument(t.ctx, { id: open.id })).toMatchObject({ correctsQuarter: null });
    const without = await receipt(t, '2026-02-13', { invoice_number: 'VH-9' });
    await updatePurchaseDocumentDraft(t.ctx, { id: without.id, lines: [{ description: 'Porto', ledgerAccountId: await accountId(t.administrationId, '4200'), vatCodeId: await vatCodeId(t.administrationId, 'IGEEN'), amountCents: 500 }] });
    expect(await refusal(bookPurchaseDocument(t.ctx, { id: without.id, vatCorrection: true }))).toMatchObject({ message: expect.stringContaining('geen btw voor de aangifte') });
    const booked = await bookPurchaseDocument(t.ctx, { id: without.id });
    expect(await dates(t, booked.journalEntryId)).toEqual({ date: '2026-02-13', vatDate: '2026-02-13' });
    expect(await declaredIn(t)).toEqual({});
  });

  it('ends five years after the year of the quarter', async () => {
    const t = await createTenant('Correctie te laat');
    await closeVatQuarter(t.ctx, { year: 2020, quarter: 1 });
    const doc = await receipt(t, '2020-02-12');
    for (const vatCorrection of [undefined, true]) {
      expect(await refusal(bookPurchaseDocument(t.ctx, { id: doc.id, vatCorrection }))).toMatchObject({ code: 'validation', message: 'De btw van Q1 2020 is niet meer te corrigeren: dat kon tot en met 31-12-2025.' });
    }
    expect(await refusal(memoDraft(t, '2026-08-01', input(8400), Q(1, 2020)))).toMatchObject({ message: expect.stringContaining('31-12-2025') });
  });

  it('a date in a closed fiscal year points to a memoriaal in an open one, and that works', async () => {
    const t = await closedBooks('Correctie in gesloten jaar', 4, 2025);
    await closeFiscalYear(t.ctx, { year: 2025 });
    const doc = await receipt(t, '2025-11-12');
    for (const vatCorrection of [undefined, true]) {
      const e = await refusal(bookPurchaseDocument(t.ctx, { id: doc.id, vatCorrection }));
      expect(e).toMatchObject({ code: 'validation', message: expect.stringMatching(/12-11-2025 ligt in een afgesloten boekjaar\. Maak een memoriaalboeking.*Q4 2025/) });
      expect(e!.details).toBeUndefined();
    }
    const m = await memo(t, '2026-02-01', input(8400), Q(4, 2025));
    expect(await dates(t, m.journalEntryId)).toEqual({ date: '2026-02-01', vatDate: '2026-02-01' });
  });

  it('a quarter that was closed by an import stays closed, as before', async () => {
    const t = await createTenant('Correctie import');
    await importAuditfile(t.ctx, miniXaf({ startDate: '2025-01-01', opening: [['1300', 2000], ['0500', -2000]], txs: [{ date: '2025-04-10', lines: [['1300', 10000, 'A'], ['8000', -10000]] }] }), 'import.xaf');
    await closeVatQuarter(t.ctx, Q1);
    const doc = await receipt(t, '2025-11-12');
    expect((await refusal(bookPurchaseDocument(t.ctx, { id: doc.id })))!.message).toMatch(/historie is alleen-lezen/);
    expect((await refusal(bookPurchaseDocument(t.ctx, { id: doc.id, vatCorrection: true })))!.message).toMatch(/Q4 2025\. Daarvan is in Daelder geen btw-aangifte afgesloten/);
    const service = await euReceipt(t, '2026-04-02', '2025-12-30');
    expect(await refusal(bookPurchaseDocument(t.ctx, { id: service.id }))).toMatchObject({ code: 'conflict', message: expect.stringMatching(/leverdatum 30-12-2025.*geïmporteerd uit een auditfile/) });
    expect((await refusal(memoDraft(t, '2026-05-01', input(8400), Q(4, 2025))))!.message).toMatch(/^Van Q4 2025 is in Daelder geen btw-aangifte afgesloten/);
  });
});

describe('the limit of EUR 1.000 net per quarter (B251)', () => {
  it('two corrections of EUR 900 on one quarter need a supplement: never along, and closing goes on', async () => {
    const t = await closedBooks('Twee keer 900');
    await memo(t, '2026-08-01', due(90000), Q1);
    await memo(t, '2026-08-02', due(90000), Q1);
    const [waiting] = (await quarter(t, Q3)).waitingCorrections;
    expect(waiting).toMatchObject({ netVatCents: 180000, verdict: 'supplement', choiceNeeded: false, joinsQuarter: null, supplementDueDate: supplementDueDate(today()) });
    for (const include of [true, false]) {
      expect(await refusal(closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include }] }))).toMatchObject({ message: expect.stringMatching(/Q1 2026 zijn per saldo meer dan EUR 1\.000.*suppletie nodig/) });
    }
    expect(await closeVatQuarter(t.ctx, Q3)).toMatchObject({ payableCents: 0, includedCorrections: [] });
    expect((await quarter(t, Q1)).openCorrections).toMatchObject({ netVatCents: 180000, verdict: 'supplement', entries: [{ sourceType: 'manual' }, { sourceType: 'manual' }] });
  });

  it('the limit counts per corrected quarter, and exactly EUR 1.000 may go along', async () => {
    const t = await closedBooks('Precies 1000');
    await memo(t, '2026-08-01', due(100000), Q1);
    await memo(t, '2026-08-01', input(90000), Q2);
    expect(await refusal(closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q2, include: true }] }))).toMatchObject({ details: { correctionChoices: [Q1] } });
    expect(await refusal(closeVatQuarter(t.ctx, Q3))).toMatchObject({ message: expect.stringContaining('Q1 2026 en Q2 2026'), details: { correctionChoices: [Q1, Q2] } });
    const closed = await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }, { ...Q2, include: false }] });
    expect(closed).toMatchObject({ payableCents: 100000, includedCorrections: [Q1] });
    expect((await quarter(t, Q2)).openCorrections).toMatchObject({ netVatCents: -90000 });
  });

  it('EUR 1.500 more due and EUR 800 more input is EUR 700 net: along, and both rubrics change', async () => {
    const t = await closedBooks('Per saldo 700');
    await memo(t, '2026-08-01', due(150000), Q1);
    await memo(t, '2026-08-01', input(80000), Q1);
    expect((await quarter(t, Q1)).openCorrections).toMatchObject({ netVatCents: 70000, verdict: 'may_join' });
    const { vatReturn, payableCents } = await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
    expect([vatReturn!.rubrics['1a']!.exact.vatCents, vatReturn!.rubrics['5b']!.exact.vatCents, payableCents]).toEqual([150000, 80000, 70000]);
    expect(await onVatAccounts(t)).toEqual([['1400', 0], ['1500', 0]]);
  });

  it('a large correction can go along once a later one brings the net under the limit', async () => {
    const t = await closedBooks('Groot en terug', 2, 2025);
    await memo(t, '2025-08-01', due(150000), Q(1, 2025));
    await closeVatQuarter(t.ctx, Q(3, 2025));
    await memo(t, '2025-11-01', due(-60000), Q(1, 2025));
    expect((await quarter(t, Q(4, 2025))).waitingCorrections).toMatchObject([{ netVatCents: 90000, verdict: 'may_join', entries: [{ vatDate: '2025-08-01' }, { vatDate: '2025-11-01' }] }]);
    const closed = await closeVatQuarter(t.ctx, { ...Q(4, 2025), corrections: [{ ...Q(1, 2025), include: true }] });
    expect(closed).toMatchObject({ payableCents: 90000, includedCorrections: [{ netVatCents: 90000 }] });
    expect(await onVatAccounts(t)).toEqual([['1500', 0]]);
  });

  it('a correction is in one return only', async () => {
    const t = await closedBooks('Een aangifte', 2, 2025);
    const m = await memo(t, '2025-08-01', due(10000), Q(1, 2025));
    const third = await closeVatQuarter(t.ctx, { ...Q(3, 2025), corrections: [{ ...Q(1, 2025), include: true }] });
    expect((await quarter(t, Q(4, 2025))).waitingCorrections).toEqual([]);
    expect(await refusal(closeVatQuarter(t.ctx, { ...Q(4, 2025), corrections: [{ ...Q(1, 2025), include: true }] }))).toMatchObject({ code: 'validation' });
    expect(await closeVatQuarter(t.ctx, Q(4, 2025))).toMatchObject({ payableCents: 0, includedCorrections: [] });
    expect(await declaredIn(t)).toEqual({ [m.journalEntryId!]: third.vatReturnId });
  });
});

describe('a memoriaal that corrects a quarter (B250)', () => {
  it('keeps the quarter on the draft, and applies it when it is made final', async () => {
    const t = await closedBooks('Memoriaal kwartaal');
    const draft = await memoDraft(t, '2026-10-05', input(8400));
    expect(draft.correctsQuarter).toBeNull();
    expect(await updateManualEntryDraft(t.ctx, { id: draft.id, correctsQuarter: Q1 })).toMatchObject({ correctsQuarter: Q1 });
    expect(await updateManualEntryDraft(t.ctx, { id: draft.id, description: 'Anders' })).toMatchObject({ correctsQuarter: Q1, description: 'Anders' });
    expect(await updateManualEntryDraft(t.ctx, { id: draft.id, correctsQuarter: null })).toMatchObject({ correctsQuarter: null });
    await updateManualEntryDraft(t.ctx, { id: draft.id, correctsQuarter: Q2 });
    const posted = await postManualEntry(t.ctx, { id: draft.id });
    expect(posted).toMatchObject({ status: 'posted', correctsQuarter: Q2, warnings: [] });
    // Booked after the first quarter without a return: its last day.
    expect(await dates(t, posted.journalEntryId)).toEqual({ date: '2026-10-05', vatDate: '2026-09-30' });
    expect((await quarter(t, Q2)).openCorrections).toMatchObject({ entries: [{ manualEntryId: draft.id, purchaseDocumentId: null }] });
  });

  it('without a quarter it counts in the quarter of its date, as before', async () => {
    const t = await closedBooks('Memoriaal gewoon');
    const m = await memo(t, '2026-08-01', input(8400));
    expect(await dates(t, m.journalEntryId)).toEqual({ date: '2026-08-01', vatDate: '2026-08-01' });
    expect(await quarter(t, Q3)).toMatchObject({ payableCents: -8400, waitingCorrections: [] });
    expect((await refusal(memo(t, '2026-02-12', input(8400))))!.message).toMatch(/btw-periode.*afgesloten/);
  });

  it('on a date in a closed quarter without naming one it says what to do', async () => {
    const t = await closedBooks('Memoriaal vergeten kwartaal');
    const advice = "De btw-periode van deze boeking is afgesloten, met de btw-aangifte over Q1 2026. Verbetert de boeking die aangifte, kies dan Q1 2026 bij 'Verbetert de btw-aangifte over'";
    const other = 'Is het geen correctie, kies dan een datum in een kwartaal waarvan de btw nog open is.';
    const draft = await memoDraft(t, '2026-02-12', input(8400));
    expect(await refusal(postManualEntry(t.ctx, { id: draft.id }))).toMatchObject({ code: 'validation', message: `${advice}. ${other}` });
    // A transfer between the VAT accounts has no codes, and a correction needs them.
    expect(await refusal(memo(t, '2026-02-12', [['1500', 100], ['1550', -100]]))).toMatchObject({ code: 'validation', message: `${advice} en geef de regels een btw-code. ${other}` });
    // Both ways out work, and an entry without VAT is not held up.
    await updateManualEntryDraft(t.ctx, { id: draft.id, correctsQuarter: Q1 });
    expect(await postManualEntry(t.ctx, { id: draft.id })).toMatchObject({ status: 'posted', correctsQuarter: Q1 });
    expect(await memo(t, '2026-07-12', input(100))).toMatchObject({ status: 'posted', correctsQuarter: null });
    expect(await memo(t, '2026-02-12', [['4200', 100], ['4210', -100]])).toMatchObject({ status: 'posted' });
  });

  it('keeps the short text for a quarter closed elsewhere and for one that cannot be corrected any more', async () => {
    const plain = { message: 'De btw-periode van deze boeking is afgesloten.' };
    const t = await createTenant('Memoriaal elders gesloten');
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2026-01-01', '2026-03-31')`, [t.administrationId]);
    expect(await refusal(memo(t, '2026-02-12', input(8400)))).toMatchObject(plain);
    const old = await createTenant('Memoriaal te laat');
    await closeVatQuarter(old.ctx, { year: 2020, quarter: 1 });
    expect(await refusal(memo(old, '2020-02-12', input(8400)))).toMatchObject(plain);
  });

  it('is refused without VAT codes and for a quarter without a return, also one that was reopened since', async () => {
    const t = await closedBooks('Memoriaal weigeren');
    expect(await refusal(memo(t, '2026-08-01', [['4200', 100], ['4210', -100]], Q1))).toMatchObject({ code: 'validation', message: expect.stringMatching(/minstens één regel met een btw-code/) });
    expect(await refusal(memoDraft(t, '2026-08-01', input(100), Q3))).toMatchObject({ code: 'validation', message: expect.stringMatching(/^Van Q3 2026 is in Daelder geen btw-aangifte afgesloten/) });
    const draft = await memoDraft(t, '2026-08-01', input(100), Q2);
    await reopen(t, Q2);
    expect(await updateManualEntryDraft(t.ctx, { id: draft.id, description: 'Blijft te wijzigen', correctsQuarter: Q2 })).toMatchObject({ correctsQuarter: Q2 });
    expect((await refusal(postManualEntry(t.ctx, { id: draft.id })))!.message).toMatch(/^Van Q2 2026/);
    expect((await getManualEntry(t.ctx, draft.id)).status).toBe('draft');
  });

  it('is left out of the warning about more than EUR 1.000 of VAT, for itself and for other entries', async () => {
    const t = await closedBooks('Memoriaal melding');
    expect((await memo(t, '2026-08-01', due(150000), Q1)).warnings).toEqual([]);
    expect((await memo(t, '2026-08-01', due(90000))).warnings).toEqual([]);
    expect((await memo(t, '2026-08-01', due(20000))).warnings).toEqual([{ code: 'suppletion', message: expect.stringMatching(/kies daarbij het kwartaal dat ze verbetert\. Is het een geïmporteerd kwartaal of een van voor de start in Daelder.*zonder btw-codes.*Btw-afdracht\.$/) }]);
  });

  it('with only 3b it counts as handled at the next closing without a question, and 3b of that return stays as it is', async () => {
    const t = await closedBooks('Memoriaal 3b');
    const m = await memo(t, '2026-08-01', euService(50000), Q1);
    await memo(t, '2026-08-02', euService(20000));
    const third = await quarter(t, Q3);
    expect(third.waitingCorrections).toMatchObject([{ ...Q1, verdict: 'nothing_to_declare', choiceNeeded: false, supplementDueDate: null, netVatCents: 0, rubrics: [{ rubric: '3b', baseCents: 50000 }] }]);
    expect(third.vatReturn!.rubrics['3b']!.exact.baseCents).toBe(20000);
    expect((await refusal(closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] })))!.message).toMatch(/geen correcties op Q1 2026 open die mee kunnen/);
    const closed = await closeVatQuarter(t.ctx, Q3);
    expect(closed.vatReturn!.rubrics['3b']!.exact.baseCents).toBe(20000);
    expect(closed.includedCorrections).toMatchObject([Q1]);
    expect(await declaredIn(t)).toEqual({ [m.journalEntryId!]: closed.vatReturnId });
    expect((await asOwner<{ d: string }>('select rubric_3b_period_start::text as d from vat_corrections where administration_id = $1', [t.administrationId])).rows).toEqual([{ d: '2026-01-01' }]);
  });

  it('the database refuses a posted one that does not say which quarter its entry corrects', async () => {
    const t = await closedBooks('Memoriaal database');
    const draft = await memoDraft(t, '2026-08-01', input(8400), Q1);
    const [account, cost, code] = [await accountId(t.administrationId, '1400'), await accountId(t.administrationId, '4200'), await vatCodeId(t.administrationId, 'I21')];
    const post = (on: string | null) =>
      inAppTransaction(t, async (c) => {
        const adm = t.administrationId;
        const { rows } = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, manual_entry_id, created_via) values ($1, 9001, '2026-08-01', '2026-08-01', 'x', 'manual', $2, 'ui') returning id`, [adm, draft.id]);
        await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_code_id, vat_rubric, vat_component) values ($1, $2, 1, $3, 8400, $5, '5b', 'vat'), ($1, $2, 2, $4, -8400, null, null, null)`, [adm, rows[0]!.id, account, cost, code]);
        if (on) await c.query('insert into vat_corrections (administration_id, entry_id, period_start) values ($1, $2, $3)', [adm, rows[0]!.id, on]);
        await c.query(`update manual_entries set status = 'posted', posted_at = now() where id = $1`, [draft.id]);
      });
    expect((await post(null))?.message).toMatch(/does not match the VAT quarter it corrects/);
    expect((await post('2026-04-01'))?.message).toMatch(/does not match the VAT quarter it corrects/);
    const day = await inAppTransaction(t, async (c) => void (await c.query(`update manual_entries set corrects_period_start = '2026-02-01' where id = $1`, [draft.id])));
    expect(day?.message).toMatch(/manual_entries_corrects_period_start_check/);
    expect(await post('2026-01-01')).toBeUndefined();
  });
});

describe('reopening (B255)', () => {
  it('the return that took corrections along: they are open again, and closing asks again', async () => {
    const t = await closedBooks('Heropenen met correcties');
    const m = await memo(t, '2026-08-01', due(10000), Q1);
    const choice = { ...Q3, corrections: [{ ...Q1, include: true }] };
    const first = await closeVatQuarter(t.ctx, { ...choice, idempotencyKey: 'een' });
    const report = await reopen(t, Q3);
    expect(report.notes.join(' ')).toMatch(/was 1 correctie op een eerder kwartaal meegenomen\. Die staat weer open/);
    expect(await declaredIn(t)).toEqual({ [m.journalEntryId!]: null });
    expect((await quarter(t, Q1)).openCorrections).toMatchObject({ netVatCents: 10000, joinsQuarter: Q3 });
    expect(await refusal(closeVatQuarter(t.ctx, Q3))).toMatchObject({ details: { correctionChoices: [Q1] } });
    const again = await closeVatQuarter(t.ctx, choice);
    expect(again.vatReturnId).not.toBe(first.vatReturnId);
    expect(again.payableCents).toBe(10000);
    expect(await onVatAccounts(t)).toEqual([['1500', 0]]);
  });

  it('the corrected quarter: its correction counts nowhere until it is closed again', async () => {
    const t = await closedBooks('Heropenen gecorrigeerd');
    await memo(t, '2026-08-01', due(10000), Q2);
    await reopen(t, Q2);
    expect(await quarter(t, Q2)).toMatchObject({ closed: false, payableCents: 0, waitingCorrections: [], openCorrections: null });
    expect(await closeVatQuarter(t.ctx, Q2)).toMatchObject({ payableCents: 0, openCorrections: { netVatCents: 10000 } });
    expect((await quarter(t, Q3)).waitingCorrections).toMatchObject([Q2]);
  });
});

it('another administration sees none of it', async () => {
  const [a, b] = [await closedBooks('Correcties A'), await closedBooks('Correcties B')];
  const m = await memo(a, '2026-08-01', due(10000), Q1);
  for (const q of [Q1, Q3]) expect(await quarter(b, q)).toMatchObject({ waitingCorrections: [], openCorrections: null, includedCorrections: [] });
  expect(await refusal(getManualEntry(b.ctx, m.id))).toMatchObject({ code: 'not_found' });
  expect(await closeVatQuarter(b.ctx, Q3)).toMatchObject({ payableCents: 0, includedCorrections: [] });
  expect(await declaredIn(a)).toEqual({ [m.journalEntryId!]: null });
});
