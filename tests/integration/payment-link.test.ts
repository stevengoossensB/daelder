import '../helpers/storage';
import { getDocumentProxy } from 'unpdf';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { getAdministration, updateAdministration } from '../../src/services/administration';
import { type Ctx, ServiceError } from '../../src/services/context';
import { mailInvoice, previewInvoiceMail, restoreMailTemplate, saveMailTemplate } from '../../src/services/invoice-mails';
import { createCreditNoteDraft, createSalesInvoiceDraft, finalizeSalesInvoice, getSalesInvoice, getSalesInvoicePdf, updateSalesInvoiceDraft } from '../../src/services/sales-invoices';
import { asOwner, createTenant, vatCodeId } from '../helpers/db';
import { mailToFolder } from '../helpers/mail';
import { tenantWithRoles } from '../helpers/members';
import { completeSeller, draft, dutchCustomer, finalInvoice } from '../helpers/sales';

// PLAN.md fase 24, B223: a link to pay online, fixed in the settings or pasted on a draft.

const FIXED = 'https://betalen.example/i?amount={bedrag}&ref={factuurnummer}';
const PASTED = 'https://verzoek.example/r/abc123';
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof ServiceError ? `${e.code}: ${e.message}` : String(e)));

let T: Awaited<ReturnType<typeof createTenant>>;
let customer: string;

async function pdf(ctx: Ctx, id: string) {
  const doc = await getDocumentProxy(new Uint8Array((await getSalesInvoicePdf(ctx, id)).bytes));
  const page = await doc.getPage(1);
  const text = (await page.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ').replace(/\s+/g, ' ');
  const links = ((await page.getAnnotations()) as { url?: string }[]).flatMap((a) => (a.url ? [a.url] : []));
  return { text, links: [...new Set(links)], pages: doc.numPages };
}

beforeAll(async () => {
  T = await createTenant('Betaallink BV');
  await completeSeller(T.ctx, 'Betaallink');
  customer = (await dutchCustomer(T.ctx, { email: 'klant@example.test' })).id;
});
beforeEach(async () => {
  await updateAdministration(T.ctx, { paymentLink: null, paymentQr: false });
});
afterAll(() => closePdfBrowser());

describe('the fixed link', () => {
  it('is filled in for every new invoice, and a final one keeps it', async () => {
    const before = await finalInvoice(T.ctx, customer);
    await updateAdministration(T.ctx, { paymentLink: ` ${FIXED} ` });
    expect((await getAdministration(T.ctx)).paymentLink).toBe(FIXED);
    const inv = await finalInvoice(T.ctx, customer, { amountCents: 123456 });
    await updateAdministration(T.ctx, { paymentLink: 'https://ander.example/' });

    const link = `https://betalen.example/i?amount=1493.82&ref=${inv.number}`;
    expect(inv.paymentLink).toBe(link);
    // Its PDF is made only now, after the setting changed.
    const r = await pdf(T.ctx, inv.id);
    expect(r.links).toEqual([link]);
    expect(r.text).toContain('Online betalen via betalen.example');
    expect(r.text).toContain('scan de code');
    expect((await pdf(T.ctx, before.id)).links).toEqual([]);
    await expect(asOwner(`update sales_invoices set payment_link = 'https://evil.example/' where id = $1`, [inv.id])).rejects.toThrow('cannot be changed');
  });

  it('is refused when it is wrong, and can be taken away', async () => {
    for (const paymentLink of ['http://betalen.example/', 'https://betalen.example/{totaal}', 'https://a@b.example/', 'x']) expect(await refusal(updateAdministration(T.ctx, { paymentLink })), paymentLink).toMatch(/^validation: .*(betaallink|Invulvelden)/i);
    await updateAdministration(T.ctx, { paymentLink: FIXED });
    await updateAdministration(T.ctx, { paymentLink: '' });
    expect((await getAdministration(T.ctx)).paymentLink).toBeNull();
    expect((await finalInvoice(T.ctx, customer)).paymentLink).toBeNull();
  });

  it('is only for the owner to change', async () => {
    const { people } = await tenantWithRoles('Betaallink rollen');
    expect(await refusal(updateAdministration(people.bookkeeper.ctx, { paymentLink: FIXED }))).toMatch(/^forbidden/);
  });

  it('takes the place of the SEPA QR code, so there is one code to scan', async () => {
    await updateAdministration(T.ctx, { paymentLink: FIXED, paymentQr: true });
    const { text } = await pdf(T.ctx, (await finalInvoice(T.ctx, customer)).id);
    expect(text).toContain('Online betalen via');
    expect(text).not.toContain('bankapp');
    // Who does not want to pay online still sees where to pay.
    expect(text).toContain('NL91ABNA0417164300');
  });
});

describe('a link on the draft', () => {
  it('goes before the fixed one, can be taken away, and is not on the PDF of a draft', async () => {
    await updateAdministration(T.ctx, { paymentLink: FIXED });
    const d = await draft(T.ctx, customer);
    expect(d.paymentLink).toBeNull();
    expect((await updateSalesInvoiceDraft(T.ctx, { id: d.id, paymentLink: PASTED })).paymentLink).toBe(PASTED);
    // Another change leaves it alone.
    expect((await updateSalesInvoiceDraft(T.ctx, { id: d.id, notes: 'x' })).paymentLink).toBe(PASTED);
    expect((await pdf(T.ctx, d.id)).links).toEqual([]);
    expect((await finalizeSalesInvoice(T.ctx, { id: d.id })).paymentLink).toBe(PASTED);
    expect((await pdf(T.ctx, d.id)).links).toEqual([PASTED]);

    const other = await draft(T.ctx, customer);
    await updateSalesInvoiceDraft(T.ctx, { id: other.id, paymentLink: PASTED });
    expect((await updateSalesInvoiceDraft(T.ctx, { id: other.id, paymentLink: '' })).paymentLink).toBeNull();
    expect((await finalizeSalesInvoice(T.ctx, { id: other.id })).paymentLink).toMatch(/^https:\/\/betalen\.example/);
  });

  it('is refused when it is wrong', async () => {
    const d = await draft(T.ctx, customer);
    expect(await refusal(updateSalesInvoiceDraft(T.ctx, { id: d.id, paymentLink: 'javascript:alert(1)' }))).toMatch(/^validation: .*https/);
    expect(await refusal(createSalesInvoiceDraft(T.ctx, { contactId: customer, paymentLink: 'https://x.example/{nummer}' }))).toContain('{nummer}');
    expect((await getSalesInvoice(T.ctx, d.id)).paymentLink).toBeNull();
  });

  it('that gets too long when it is filled in, uses no number', async () => {
    const start = 'https://betalen.example/{factuurnummer}?x=';
    const d = await draft(T.ctx, customer);
    await updateSalesInvoiceDraft(T.ctx, { id: d.id, paymentLink: start + 'é'.repeat(500) });
    expect(await refusal(finalizeSalesInvoice(T.ctx, { id: d.id }))).toContain('1000 tekens');
    expect((await updateSalesInvoiceDraft(T.ctx, { id: d.id, paymentLink: start + 'a'.repeat(500) })).status).toBe('draft');
    const next = await finalInvoice(T.ctx, customer);
    const long = await finalizeSalesInvoice(T.ctx, { id: d.id });
    expect(Number(long.number!.slice(-4))).toBe(Number(next.number!.slice(-4)) + 1);
    // Too long for a code that can be scanned from paper: only the link.
    const r = await pdf(T.ctx, long.id);
    expect(r.links).toEqual([long.paymentLink]);
    expect(r.text).not.toContain('scan de code');
  });
});

describe('no link', () => {
  it('on a credit note, not even with a fixed one', async () => {
    const inv = await finalInvoice(T.ctx, customer);
    await updateAdministration(T.ctx, { paymentLink: FIXED });
    const d = await createCreditNoteDraft(T.ctx, { invoiceId: inv.id, invoiceDate: '2026-06-20' });
    expect(await refusal(updateSalesInvoiceDraft(T.ctx, { id: d.id, paymentLink: PASTED }))).toContain('creditfactuur heeft geen betaallink');
    // As the screen saves it: with an empty field.
    await updateSalesInvoiceDraft(T.ctx, { id: d.id, paymentLink: '' });
    const cn = await finalizeSalesInvoice(T.ctx, { id: d.id });
    expect(cn.paymentLink).toBeNull();
    expect((await pdf(T.ctx, cn.id)).links).toEqual([]);
    await expect(asOwner(`insert into sales_invoices (administration_id, kind, contact_id, credited_invoice_id, invoice_date, payment_link) values ($1, 'credit_note', $2, $3, '2026-06-20', $4)`, [T.administrationId, customer, inv.id, PASTED])).rejects.toThrow('payment_link_check');
  });

  it('on an invoice of nothing, which stays a draft', async () => {
    const vat = await vatCodeId(T.administrationId, 'V21');
    const line = (unitPriceCents: number) => ({ description: 'Werk', unitPriceCents, vatCodeId: vat });
    const d = await createSalesInvoiceDraft(T.ctx, { contactId: customer, invoiceDate: '2026-06-15', paymentLink: PASTED, lines: [line(10000), line(-10000)] });
    // Such an invoice cannot become final at all; see printedPaymentLink for the link.
    expect(await refusal(finalizeSalesInvoice(T.ctx, { id: d.id }))).toMatch(/^validation/);
  });
});

describe('in the mail', () => {
  const folder = mailToFolder();
  beforeEach(() => folder.on());

  it('fills in {betaallink}, and does not send a mail in which it is still open', async () => {
    await saveMailTemplate(T.ctx, { kind: 'invoice', language: 'nl', subject: 'Factuur {factuurnummer}', body: 'Betaal via {betaallink}.' });
    const without = await finalInvoice(T.ctx, customer);
    await updateAdministration(T.ctx, { paymentLink: FIXED });
    const inv = await finalInvoice(T.ctx, customer);
    expect((await previewInvoiceMail(T.ctx, inv.id)).body).toBe(`Betaal via ${inv.paymentLink}.`);

    const { to, subject, body, sequenceNo } = await previewInvoiceMail(T.ctx, without.id);
    expect(body).toBe('Betaal via {betaallink}.');
    expect(await refusal(mailInvoice(T.ctx, { invoiceId: without.id, to, subject, body, sequenceNo }))).toContain('{betaallink}');
    await restoreMailTemplate(T.ctx, { kind: 'invoice', language: 'nl' });
  });
});

describe('in another language', () => {
  it('has its own words', async () => {
    await updateAdministration(T.ctx, { invoiceLanguages: ['en', 'de', 'fr'], paymentLink: FIXED });
    for (const [language, words] of [['en', 'Pay online at betalen.example'], ['de', 'Online bezahlen über betalen.example'], ['fr', 'Payer en ligne sur betalen.example']] as const) {
      const abroad = (await dutchCustomer(T.ctx, { companyName: `Klant ${language}`, language })).id;
      expect((await pdf(T.ctx, (await finalInvoice(T.ctx, abroad)).id)).text).toContain(words);
    }
  });
});
