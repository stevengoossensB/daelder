import '../helpers/storage';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as pdfRoute } from '../../src/app/(app)/verkoop/[id]/pdf/route';
import { type DraftValues, saveAndFinalize } from '../../src/app/(app)/verkoop/actions';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { type Ctx } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { requestExport } from '../../src/services/export';
import { createCreditNoteDraft, finalizeSalesInvoice, getSalesInvoice, getSalesInvoicePdf } from '../../src/services/sales-invoices';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { startWith, typedInvoice } from '../helpers/opening-balance';
import { completeSeller, draft, dutchCustomer, finalInvoice } from '../helpers/sales';
import { parseCsv, readZip } from '../helpers/zip';

// The pdf of every final invoice made in Daelder is in the export of documents, also when nobody opened it, and the
// export names the invoices without one (B200 for the imported ones).

/** `html` is what was rendered since the last test. `instead` takes the place of Chromium. */
const renderer = vi.hoisted(() => ({ html: [] as string[], instead: null as null | ((html: string) => Uint8Array) }));
vi.mock('@/lib/pdf/render', async (original) => {
  const real = await original<typeof import('../../src/lib/pdf/render')>();
  return {
    ...real,
    renderPdf: async (html: string) => {
      renderer.html.push(html);
      return renderer.instead ? renderer.instead(html) : real.renderPdf(html);
    },
  };
});

/** The signed-in user, and what Next.js runs after the answer to the browser. */
const request = vi.hoisted(() => ({ ctx: null as unknown, after: [] as (() => unknown)[] }));
vi.mock('@/lib/session', () => ({ requireSessionCtx: async () => request.ctx as Ctx, requireActionCtx: async () => request.ctx as Ctx }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/server', () => ({ after: (fn: () => unknown) => void request.after.push(fn) }));

afterEach(() => {
  renderer.html = [];
  renderer.instead = null;
  request.after = [];
  vi.restoreAllMocks();
});
afterAll(closePdfBrowser);

async function tenant(name: string) {
  const t = await createTenant(name);
  await completeSeller(t.ctx, name);
  return { ...t, customer: (await dutchCustomer(t.ctx)).id };
}

const pdfsOf = async (administrationId: string) =>
  (await asOwner<{ id: string; sales_invoice_id: string; sha256: string }>(`select id, sales_invoice_id, sha256 from documents where administration_id = $1 and kind = 'sales_pdf' order by id`, [administrationId])).rows;

async function exported(ctx: Ctx) {
  const made = await requestExport(ctx, { kind: 'documents_zip' });
  const files = readZip((await readDocument(ctx, made.id)).bytes);
  const { header, rows } = parseCsv(files.get('documenten.csv')!.toString('utf8'));
  const column = (r: string[], name: string) => r[header.indexOf(name)]!;
  const pdfs = new Map(rows.filter((r) => column(r, 'kind') === 'sales_pdf').map((r) => [column(r, 'sales_invoice_id'), files.get(column(r, 'bestand'))!]));
  return { made, pdfs, list: files.get('niet-in-de-export.txt')?.toString('utf8') ?? null };
}

describe('the export of documents', () => {
  it('has the pdf of a final invoice and a credit invoice that nobody opened, and not of a draft', async () => {
    const [A, B] = [await tenant('Nooit geopend'), await tenant('Andere administratie')];
    const invoice = await finalInvoice(A.ctx, A.customer);
    const credit = await finalizeSalesInvoice(A.ctx, { id: (await createCreditNoteDraft(A.ctx, { invoiceId: invoice.id, invoiceDate: '2026-06-20' })).id });
    await draft(A.ctx, A.customer);
    await finalInvoice(B.ctx, B.customer);

    const { made, pdfs, list } = await exported(A.ctx);
    expect([...pdfs.keys()].sort()).toEqual([invoice.id, credit.id].sort());
    for (const bytes of pdfs.values()) expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');
    expect({ notices: made.notices, list, fileCount: made.fileCount }).toEqual({ notices: undefined, list: null, fileCount: 3 });
    // The pdf route gives the same file afterwards.
    expect(Buffer.from((await getSalesInvoicePdf(A.ctx, invoice.id)).bytes).equals(pdfs.get(invoice.id)!)).toBe(true);
    expect(await pdfsOf(B.administrationId)).toEqual([]);
  });

  it('leaves a stored pdf as it is', async () => {
    const { ctx, customer, administrationId } = await tenant('Al bewaard');
    const invoice = await finalInvoice(ctx, customer);
    const stored = await getSalesInvoicePdf(ctx, invoice.id);
    const before = await pdfsOf(administrationId);
    renderer.html = [];
    expect((await exported(ctx)).pdfs.get(invoice.id)!.equals(Buffer.from(stored.bytes))).toBe(true);
    expect(renderer.html).toEqual([]);
    expect(await pdfsOf(administrationId)).toEqual(before);
  });

  it('goes on when a pdf cannot be made, names that invoice, and has it the next time', async () => {
    const { ctx, customer } = await tenant('Mislukt');
    const [first, second] = [await finalInvoice(ctx, customer), await finalInvoice(ctx, customer)];
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderer.instead = (html) => {
      if (html.includes(first.number!)) throw new Error('Chromium stopped');
      return Buffer.from(`%PDF-1.4 ${second.number}`);
    };
    const { made, pdfs, list } = await exported(ctx);
    expect([...pdfs.keys()]).toEqual([second.id]);
    expect(made.notices).toEqual([expect.stringContaining(`Van 1 verkoopfactuur kon geen pdf worden gemaakt, dus die zit niet in de zip: ${first.number}.`), expect.stringContaining('niet-in-de-export.txt')]);
    expect(list).toContain(`- Factuur ${first.number} van 15-06-2026, Klant BV`);
    expect(list).not.toContain(second.number);
    expect(said.mock.calls).toEqual([[`Pdf of sales invoice ${first.id}: Chromium stopped`]]);

    renderer.instead = null;
    const again = await exported(ctx);
    expect([...again.pdfs.keys()].sort()).toEqual([first.id, second.id].sort());
    expect(again.made.notices).toBeUndefined();
  });

  it('stops making pdfs after half a minute, says how many are left, and goes on with the next export', async () => {
    const { ctx, customer } = await tenant('Veel facturen');
    const ids: string[] = [];
    for (const invoiceDate of ['2026-06-01', '2026-06-02', '2026-06-03']) ids.push((await finalInvoice(ctx, customer, { invoiceDate })).id);
    let passed = 0;
    const now = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => now() + passed);
    renderer.instead = () => {
      passed += 16_000;
      return Buffer.from(`%PDF-1.4 ${passed}`);
    };
    const { made, pdfs, list } = await exported(ctx);
    expect([...pdfs.keys()].sort()).toEqual(ids.slice(0, 2).sort());
    expect(made.notices![0]).toMatch(/hooguit een halve minuut lang .* Van 1 verkoopfactuur is er nog geen/);
    expect(list).toContain('van 03-06-2026');
    expect([...(await exported(ctx)).pdfs.keys()].sort()).toEqual([...ids].sort());
  });
});

describe('an imported invoice', () => {
  it('is named in the export, and gets no pdf there or by its address', async () => {
    const { ctx, administrationId } = await tenant('Vorige pakket');
    await startWith(ctx, 2025, { '1000': 100000, '1100': 121000, '0500': -221000 }, { sales: [typedInvoice('F2024-0040', 121000)] });
    const id = (await asOwner<{ id: string }>('select id from sales_invoices where administration_id = $1', [administrationId])).rows[0]!.id;
    const refusal = 'Deze factuur is gemaakt in je vorige pakket, dus Daelder heeft er geen pdf van. Het origineel staat in dat pakket.';
    await expect(getSalesInvoicePdf(ctx, id)).rejects.toMatchObject({ code: 'validation', message: refusal });
    request.ctx = ctx;
    const answer = await pdfRoute(new Request(`http://localhost/verkoop/${id}/pdf`), { params: Promise.resolve({ id }) });
    expect([answer.status, await answer.text()]).toEqual([400, refusal]);

    const { made, pdfs, list } = await exported(ctx);
    expect(pdfs.size).toBe(0);
    expect(made.notices![0]).toContain('1 verkoopfactuur komt uit je vorige pakket en zit niet in de zip: F2024-0040.');
    expect(list).toContain('- Factuur F2024-0040 van 02-12-2024, Klant Zonnebloem B.V.');
    expect(renderer.html).toEqual([]);
    expect(await pdfsOf(administrationId)).toEqual([]);
  });
});

describe('making an invoice final in the screen', () => {
  let T: Awaited<ReturnType<typeof tenant>>;
  let values: DraftValues;
  beforeAll(async () => {
    T = await tenant('Definitief');
    values = {
      invoiceDate: '2026-06-15', deliveryDate: '', reference: '', notes: '', language: 'nl',
      lines: [{ productId: '', description: 'Werk', quantity: '1', price: '100,00', vatCodeId: await vatCodeId(T.administrationId, 'V21'), revenueAccountId: await accountId(T.administrationId, '8000') }],
    };
  });

  const finalize = async (d: { id: string; version: string }) => {
    request.ctx = T.ctx;
    expect(await saveAndFinalize(d.id, values, d.version)).toMatchObject({ ok: true });
    // Nothing is made before the answer: the invoice is final whatever happens next.
    expect(renderer.html).toEqual([]);
    expect((await getSalesInvoice(T.ctx, d.id)).status).toBe('final');
    for (const fn of request.after) await fn();
    return getSalesInvoice(T.ctx, d.id);
  };

  it('keeps the pdf, also of a credit invoice', async () => {
    const invoice = await finalize(await draft(T.ctx, T.customer));
    renderer.html = [];
    request.after = [];
    const credit = await finalize(await createCreditNoteDraft(T.ctx, { invoiceId: invoice.id, invoiceDate: '2026-06-15' }));
    expect([invoice.pdfDocumentId, credit.pdfDocumentId]).toEqual([expect.any(String), expect.any(String)]);
  });

  it('leaves the invoice final when the pdf cannot be made', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderer.instead = () => {
      throw new Error('Chromium stopped');
    };
    const invoice = await finalize(await draft(T.ctx, T.customer));
    expect(invoice).toMatchObject({ status: 'final', number: expect.any(String), pdfDocumentId: null });
    expect(said).toHaveBeenCalledWith(`Pdf of sales invoice ${invoice.id}: Chromium stopped`);
  });
});
