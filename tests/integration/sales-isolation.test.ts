import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as downloadDocument } from '../../src/app/api/documenten/[id]/route';
import { signDocumentUrl, verifyDocumentUrl } from '../../src/lib/signed-url';
import { LocalStorage, assertStorageKey, storageKey } from '../../src/lib/storage';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { type Ctx, ServiceError } from '../../src/services/context';
import { createContact, getContact, listContacts, updateContact } from '../../src/services/contacts';
import { getDocument, readDocument } from '../../src/services/documents';
import { createProduct, getProduct, listProducts, updateProduct } from '../../src/services/products';
import {
  createCreditNoteDraft,
  createSalesInvoiceDraft,
  deleteSalesInvoiceDraft,
  finalizeSalesInvoice,
  getSalesInvoice,
  getSalesInvoicePdf,
  listSalesInvoices,
  setInvoiceNumbering,
  updateSalesInvoiceDraft,
} from '../../src/services/sales-invoices';
import { getLogoDocumentId, removeLogo, uploadLogo } from '../../src/services/settings';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { completeSeller, draft, belgianCustomer, finalInvoice } from '../helpers/sales';

// PLAN.md fase 3: every new service with two administrations; A reads and changes nothing of B.

let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const b: { contact: string; product: string; draft: string; invoice: string; pdf: string; logo: string } = { contact: '', product: '', draft: '', invoice: '', pdf: '', logo: '' };
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));
const aClaimingB = (): Ctx => ({ ...A.ctx, administrationId: B.administrationId });
// 1x1 transparent PNG.
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));

async function snapshotB() {
  const out: Record<string, unknown> = {};
  for (const t of ['administrations', 'contacts', 'products', 'sales_invoices', 'sales_invoice_lines', 'documents', 'journal_entries', 'journal_lines', 'number_sequences']) {
    const col = t === 'administrations' ? 'id' : 'administration_id';
    out[t] = (await asOwner(`select * from ${t} where ${col} = $1 order by 1`, [B.administrationId])).rows;
  }
  return out;
}

beforeAll(async () => {
  A = await createTenant('Verkoop A');
  B = await createTenant('Verkoop B');
  await completeSeller(A.ctx, 'Verkoop A');
  await completeSeller(B.ctx, 'Verkoop B');
  b.contact = (await belgianCustomer(B.ctx, { companyName: 'Klant van B' })).id;
  b.product = (await createProduct(B.ctx, { name: 'Product van B', unitPriceCents: 5000, vatCodeId: await vatCodeId(B.administrationId, 'V21'), revenueAccountId: await accountId(B.administrationId, '700000') })).id;
  b.draft = (await draft(B.ctx, b.contact)).id;
  b.invoice = (await finalInvoice(B.ctx, b.contact)).id;
  b.pdf = (await getSalesInvoicePdf(B.ctx, b.invoice)).documentId!;
  b.logo = (await uploadLogo(B.ctx, { filename: 'logo.png', mimeType: 'image/png', bytes: PNG })).id;
});

afterAll(async () => {
  await closePdfBrowser();
});

describe('A cannot read B', () => {
  it('contacts', async () => {
    await expect(getContact(A.ctx, b.contact)).rejects.toSatisfy((e) => code(e) === 'not_found');
    expect((await listContacts(A.ctx, { includeArchived: true })).items.map((c) => c.id)).not.toContain(b.contact);
    expect((await listContacts(A.ctx, { search: 'van B' })).items).toEqual([]);
    await expect(listContacts(aClaimingB())).rejects.toSatisfy((e) => code(e) === 'forbidden');
  });

  it('products', async () => {
    await expect(getProduct(A.ctx, b.product)).rejects.toSatisfy((e) => code(e) === 'not_found');
    expect((await listProducts(A.ctx, { includeArchived: true })).items.map((p) => p.id)).not.toContain(b.product);
    await expect(listProducts(aClaimingB())).rejects.toSatisfy((e) => code(e) === 'forbidden');
  });

  it('sales invoices and their PDF', async () => {
    for (const id of [b.draft, b.invoice]) {
      await expect(getSalesInvoice(A.ctx, id)).rejects.toSatisfy((e) => code(e) === 'not_found');
      await expect(getSalesInvoicePdf(A.ctx, id)).rejects.toSatisfy((e) => code(e) === 'not_found');
    }
    expect((await listSalesInvoices(A.ctx)).items.map((i) => i.id)).not.toContain(b.invoice);
    await expect(listSalesInvoices(aClaimingB())).rejects.toSatisfy((e) => code(e) === 'forbidden');
  });

  it('documents', async () => {
    for (const id of [b.pdf, b.logo]) {
      await expect(getDocument(A.ctx, id)).rejects.toSatisfy((e) => code(e) === 'not_found');
      await expect(readDocument(A.ctx, id)).rejects.toSatisfy((e) => code(e) === 'not_found');
    }
    await expect(getDocument(aClaimingB(), b.pdf)).rejects.toSatisfy((e) => code(e) === 'forbidden');
    expect(await getLogoDocumentId(A.ctx)).toBeNull();
  });
});

describe('A cannot change B', () => {
  it('nothing of B changes, whatever A tries', async () => {
    const before = await snapshotB();
    const aV21 = await vatCodeId(A.administrationId, 'V21');
    const aContact = (await belgianCustomer(A.ctx, { companyName: 'Klant van A' })).id;
    const aDraft = (await draft(A.ctx, aContact)).id;
    const attempts: [string, () => Promise<unknown>, string][] = [
      ['updateContact of B', () => updateContact(A.ctx, { id: b.contact, companyName: 'Hacked' }), 'not_found'],
      ['createContact with B claimed', () => createContact(aClaimingB(), { companyName: 'Hacked' }), 'forbidden'],
      ['createContact in A with a VAT code of B', async () => createContact(A.ctx, { companyName: 'x', defaultSalesVatCodeId: await vatCodeId(B.administrationId, 'V21') }), 'validation'],
      ['updateProduct of B', () => updateProduct(A.ctx, { id: b.product, name: 'Hacked' }), 'not_found'],
      ['createProduct in A on the revenue account of B', async () => createProduct(A.ctx, { name: 'x', unitPriceCents: 1, vatCodeId: aV21, revenueAccountId: await accountId(B.administrationId, '700000') }), 'validation'],
      ['createProduct with B claimed', () => createProduct(aClaimingB(), { name: 'x', unitPriceCents: 1, vatCodeId: aV21, revenueAccountId: aV21 }), 'forbidden'],
      ['createSalesInvoiceDraft in A for the contact of B', () => createSalesInvoiceDraft(A.ctx, { contactId: b.contact }), 'validation'],
      ['createSalesInvoiceDraft in A with the product of B', () => createSalesInvoiceDraft(A.ctx, { contactId: aContact, lines: [{ productId: b.product }] }), 'validation'],
      ['updateSalesInvoiceDraft of B', () => updateSalesInvoiceDraft(A.ctx, { id: b.draft, notes: 'Hacked' }), 'not_found'],
      ['updateSalesInvoiceDraft of A to the contact of B', () => updateSalesInvoiceDraft(A.ctx, { id: aDraft, contactId: b.contact }), 'validation'],
      ['deleteSalesInvoiceDraft of B', () => deleteSalesInvoiceDraft(A.ctx, { id: b.draft }), 'not_found'],
      ['finalizeSalesInvoice of B', () => finalizeSalesInvoice(A.ctx, { id: b.draft }), 'not_found'],
      ['finalizeSalesInvoice with B claimed', () => finalizeSalesInvoice(aClaimingB(), { id: b.draft }), 'forbidden'],
      ['createCreditNoteDraft of B', () => createCreditNoteDraft(A.ctx, { invoiceId: b.invoice }), 'not_found'],
      ['setInvoiceNumbering with B claimed', () => setInvoiceNumbering(aClaimingB(), { nextValue: 99 }), 'forbidden'],
      ['uploadLogo with B claimed', () => uploadLogo(aClaimingB(), { filename: 'x.png', mimeType: 'image/png', bytes: PNG }), 'forbidden'],
      ['removeLogo with B claimed', () => removeLogo(aClaimingB()), 'forbidden'],
    ];
    for (const [name, attempt, expected] of attempts) {
      await expect(attempt(), name).rejects.toSatisfy((e) => code(e) === expected);
    }
    expect(await snapshotB()).toEqual(before);
  });

  it('the same logo bytes in A are a separate document under A’s prefix', async () => {
    const doc = await uploadLogo(A.ctx, { filename: 'logo.png', mimeType: 'image/png', bytes: PNG });
    expect(doc.id).not.toBe(b.logo);
    const r = await asOwner<{ storage_key: string }>('select storage_key from documents where id = $1', [doc.id]);
    expect(r.rows[0]?.storage_key.startsWith(`adm/${A.administrationId}/logo/`)).toBe(true);
    expect(await getLogoDocumentId(A.ctx)).toBe(doc.id);
  });

  it('a storage key outside the administration prefix is refused by the database', async () => {
    const err = await asOwner(
      `insert into documents (administration_id, storage_key, original_filename, mime_type, size_bytes, sha256, kind, uploaded_via) values ($1, $2, 'x', 'image/png', 1, $3, 'logo', 'ui')`,
      [A.administrationId, `adm/${B.administrationId}/logo/${'a'.repeat(64)}.png`, 'a'.repeat(64)],
    ).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/documents_storage_key_prefix_check/);
  });
});

describe('signed download URLs (get_document)', () => {
  it('download only with a valid, unexpired signature for this document', async () => {
    const { downloadUrl } = await getDocument(B.ctx, b.pdf);
    const url = new URL(downloadUrl);
    const call = (u: URL, id = b.pdf) => downloadDocument(new Request(u), { params: Promise.resolve({ id }) });
    const ok = await call(url);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await ok.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');

    const tampered = new URL(url);
    tampered.searchParams.set('a', A.administrationId);
    expect((await call(tampered)).status).toBe(403);
    expect((await call(url, b.logo)).status).toBe(403);

    const expired = signDocumentUrl({ administrationId: B.administrationId, userId: B.userId, documentId: b.pdf }, Date.now() - 301_000);
    expect(verifyDocumentUrl(b.pdf, new URL(expired.url).searchParams)).toBeNull();
    expect((await call(new URL(expired.url))).status).toBe(403);

    // A correctly signed URL for a user without membership finds nothing.
    const stranger = signDocumentUrl({ administrationId: B.administrationId, userId: `user_${randomUUID()}`, documentId: b.pdf });
    expect((await call(new URL(stranger.url))).status).toBe(403);
  });
});

describe('storage adapter', () => {
  it('only accepts keys under an administration prefix', () => {
    expect(() => assertStorageKey('adm/../../etc/passwd')).toThrow();
    expect(() => assertStorageKey(`adm/${A.administrationId}/logo/../x`)).toThrow();
    expect(storageKey(A.administrationId, 'sales_pdf', 'f'.repeat(64), 'pdf')).toBe(`adm/${A.administrationId}/sales_pdf/${'f'.repeat(64)}.pdf`);
  });

  it('local storage round-trips bytes', async () => {
    const s = new LocalStorage(process.env.STORAGE_DIR!);
    const key = storageKey(A.administrationId, 'export', 'e'.repeat(64));
    await s.put(key, Uint8Array.from([1, 2, 3]), 'application/octet-stream');
    expect([...(await s.get(key))]).toEqual([1, 2, 3]);
  });
});

describe('contacts and products', () => {
  it('normalizes the VAT id and refuses an invalid one', async () => {
    const c = await createContact(A.ctx, { companyName: 'Normaal BV', vatId: 'be 0999.999.922' });
    expect(c.vatId).toBe('BE0999999922');
    await expect(createContact(A.ctx, { companyName: 'Fout BV', vatId: '12' })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(createContact(A.ctx, { companyName: 'Fout BV', vatId: 'BE0999999923' })).rejects.toSatisfy((e) => code(e) === 'validation');
    const archived = await updateContact(A.ctx, { id: c.id, archived: true });
    expect(archived.archived).toBe(true);
    expect((await listContacts(A.ctx)).items.map((x) => x.id)).not.toContain(c.id);
  });

  it('a product sells: a purchase VAT code or a cost account is refused', async () => {
    const revenue = await accountId(A.administrationId, '700000');
    await expect(createProduct(A.ctx, { name: 'x', unitPriceCents: 1, vatCodeId: await vatCodeId(A.administrationId, 'I21'), revenueAccountId: revenue })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(createProduct(A.ctx, { name: 'x', unitPriceCents: 1, vatCodeId: await vatCodeId(A.administrationId, 'V21'), revenueAccountId: await accountId(A.administrationId, '619000') })).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('a draft line takes description, price, VAT code and account from the product', async () => {
    const p = await createProduct(A.ctx, { name: 'Consult', unit: 'uur', unitPriceCents: 9500, vatCodeId: await vatCodeId(A.administrationId, 'V6'), revenueAccountId: await accountId(A.administrationId, '743000') });
    const contact = (await belgianCustomer(A.ctx, { companyName: 'Product BV' })).id;
    const d = await createSalesInvoiceDraft(A.ctx, { contactId: contact, lines: [{ productId: p.id, quantityMilli: 2000 }] });
    expect(d.lines[0]).toMatchObject({ description: 'Consult', unitPriceCents: 9500, lineTotalCents: 19000, vatCode: 'V6', vatRateBps: 600, revenueAccountId: p.revenueAccountId, productId: p.id });
    expect(d).toMatchObject({ subtotalCents: 19000, vatCents: 1140, totalCents: 20140 });
  });

  it('idempotency: the same key gives the same draft once', async () => {
    const contact = (await belgianCustomer(A.ctx, { companyName: 'Idem BV' })).id;
    const input = { contactId: contact, idempotencyKey: 'draft-1', lines: [{ description: 'x', unitPriceCents: 100 }] };
    const first = await createSalesInvoiceDraft(A.ctx, input);
    expect(await createSalesInvoiceDraft(A.ctx, input)).toEqual(first);
    const r = await asOwner<{ n: number }>('select count(*)::int as n from sales_invoices where administration_id = $1 and contact_id = $2', [A.administrationId, contact]);
    expect(r.rows[0]?.n).toBe(1);
  });
});
