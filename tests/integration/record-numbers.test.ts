import '../helpers/storage';
import { extractText } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { updateAdministration } from '../../src/services/administration';
import { createContact, getContact, listContacts, updateContact } from '../../src/services/contacts';
import { createProduct, getProduct, listProducts, updateProduct } from '../../src/services/products';
import { getRecordNumbering, numberExisting, setRecordNumbering } from '../../src/services/record-numbers';
import { getSalesInvoicePdf } from '../../src/services/sales-invoices';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// PLAN.md fase 21: numbers of customers and products (B197).

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const on = (T: Tenant, start = '00001', prefix = 'K') => setRecordNumbering(T.ctx, { kind: 'customer', enabled: true, prefix, start });
const customer = async (T: Tenant, over: Partial<Parameters<typeof createContact>[1]> = {}) => createContact(T.ctx, { companyName: 'Klant', ...over });

afterAll(async () => {
  await closePdfBrowser();
});

describe('customer numbers', () => {
  it('are off until turned on, and then only new customers get one', async () => {
    const T = await createTenant('Nummers aan');
    const first = await customer(T);
    expect(first.customerNumber).toBeNull();
    expect((await getRecordNumbering(T.ctx)).customer).toEqual({ enabled: false, prefix: 'K', start: '00001', nextNumber: null, withoutNumber: 1 });
    expect(await on(T)).toMatchObject({ enabled: true, nextNumber: 'K00001', withoutNumber: 1 });
    expect((await customer(T)).customerNumber).toBe('K00001');
    expect((await getContact(T.ctx, first.id)).customerNumber).toBeNull();
    expect((await customer(T, { isCustomer: false, isSupplier: true })).customerNumber).toBeNull();
  });

  it('skip a number somebody typed, and refuse one in use whatever its case', async () => {
    const T = await createTenant('Nummers eigen');
    await on(T);
    const own = await customer(T, { customerNumber: ' k00001 ' });
    expect(own.customerNumber).toBe('k00001');
    const next = await customer(T);
    expect(next.customerNumber).toBe('K00002');
    await expect(customer(T, { customerNumber: 'K00002' })).rejects.toThrow('Dit klantnummer is al in gebruik.');
    await expect(updateContact(T.ctx, { id: own.id, customerNumber: 'k00002' })).rejects.toThrow('Dit klantnummer is al in gebruik.');
    // A number that was given once does not come back by itself.
    await updateContact(T.ctx, { id: next.id, customerNumber: 'OUD-7' });
    expect((await customer(T)).customerNumber).toBe('K00003');
    // An archived customer keeps the number.
    await updateContact(T.ctx, { id: next.id, archived: true });
    await expect(customer(T, { customerNumber: 'oud-7' })).rejects.toThrow('al in gebruik');
  });

  it('go to a supplier who becomes a customer, and stay empty when somebody empties them', async () => {
    const T = await createTenant('Nummers leverancier');
    await on(T);
    const s = await customer(T, { isCustomer: false, isSupplier: true });
    expect((await updateContact(T.ctx, { id: s.id, city: 'Leiden' })).customerNumber).toBeNull();
    expect((await updateContact(T.ctx, { id: s.id, isCustomer: true, customerNumber: '' })).customerNumber).toBe('K00001');
    expect((await updateContact(T.ctx, { id: s.id, isCustomer: true, customerNumber: '' })).customerNumber).toBeNull();
    const own = await customer(T, { isCustomer: false, isSupplier: true });
    expect((await updateContact(T.ctx, { id: own.id, isCustomer: true, customerNumber: 'X1' })).customerNumber).toBe('X1');
  });

  it('are different for customers who are added at the same moment', async () => {
    const T = await createTenant('Nummers tegelijk');
    await on(T);
    const made = await Promise.all(Array.from({ length: 6 }, () => customer(T)));
    expect(made.map((c) => c.customerNumber).sort()).toEqual(['K00001', 'K00002', 'K00003', 'K00004', 'K00005', 'K00006']);
  });

  it('follow new settings only for new customers', async () => {
    const T = await createTenant('Nummers wijzigen');
    await on(T);
    const a = await customer(T);
    // Another prefix or length goes on counting; another first number starts there.
    expect((await on(T, '001', 'C')).nextNumber).toBe('C002');
    expect((await on(T, '500', 'C')).nextNumber).toBe('C500');
    expect((await customer(T)).customerNumber).toBe('C500');
    expect((await getContact(T.ctx, a.id)).customerNumber).toBe('K00001');
    await setRecordNumbering(T.ctx, { kind: 'customer', enabled: false, prefix: '', start: '' });
    expect((await customer(T)).customerNumber).toBeNull();
    await expect(on(T, '0')).rejects.toThrow('eerste nummer');
  });

  it('can be given to everybody who has none, in the order in which they were added', async () => {
    const T = await createTenant('Nummers bestaand');
    const ids = [];
    for (const over of [{}, { customerNumber: 'K00002' }, {}, { isCustomer: false, isSupplier: true }, {}]) ids.push((await customer(T, over)).id);
    await updateContact(T.ctx, { id: ids[2]!, archived: true });
    await expect(numberExisting(T.ctx, { kind: 'customer' })).rejects.toThrow('Zet eerst de nummering aan.');
    await on(T);
    expect(await numberExisting(T.ctx, { kind: 'customer' })).toMatchObject({ withoutNumber: 0, nextNumber: 'K00005' });
    const numbers = [];
    for (const id of ids) numbers.push((await getContact(T.ctx, id)).customerNumber);
    expect(numbers).toEqual(['K00001', 'K00002', 'K00003', null, 'K00004']);
    // Nothing left to do.
    expect(await numberExisting(T.ctx, { kind: 'customer' })).toMatchObject({ nextNumber: 'K00005' });
  });

  it('are per administration, and can be searched for', async () => {
    const [A, B] = [await createTenant('Nummers A'), await createTenant('Nummers B')];
    await on(A);
    const a = await customer(A);
    expect((await customer(B, { customerNumber: 'K00001' })).customerNumber).toBe('K00001');
    expect((await listContacts(A.ctx, { search: 'k0000' })).items.map((c) => c.id)).toEqual([a.id]);
    expect((await getRecordNumbering(B.ctx)).customer.enabled).toBe(false);
    await numberExisting(A.ctx, { kind: 'customer' });
    const rows = await asOwner<{ n: number }>(`select count(*)::int as n from number_sequences where administration_id = $1 and kind = 'customer'`, [B.administrationId]);
    expect(rows.rows[0]!.n).toBe(0);
  });
});

describe('product numbers', () => {
  it('work in the same way, with their own counter', async () => {
    const T = await createTenant('Productnummers');
    const refs = { unitPriceCents: 100, vatCodeId: await vatCodeId(T.administrationId, 'V21'), revenueAccountId: await accountId(T.administrationId, '8000') };
    const old = await createProduct(T.ctx, { name: 'Oud', ...refs });
    await on(T);
    await setRecordNumbering(T.ctx, { kind: 'product', enabled: true, prefix: 'P', start: '001' });
    const p = await createProduct(T.ctx, { name: 'Nieuw', ...refs });
    expect([old.productNumber, p.productNumber]).toEqual([null, 'P001']);
    await expect(updateProduct(T.ctx, { id: old.id, productNumber: 'p001' })).rejects.toThrow('Dit productnummer is al in gebruik.');
    await numberExisting(T.ctx, { kind: 'product' });
    expect((await getProduct(T.ctx, old.id)).productNumber).toBe('P002');
    expect((await listProducts(T.ctx, { search: 'p002' })).items.map((x) => x.id)).toEqual([old.id]);
  });
});

describe('the customer number on an invoice', () => {
  let T: Tenant;
  const text = async (id: string) => (await extractText(new Uint8Array((await getSalesInvoicePdf(T.ctx, id)).bytes), { mergePages: true })).text;
  beforeAll(async () => {
    T = await createTenant('Klantnummer op factuur');
    await completeSeller(T.ctx);
  });

  it('is printed only when asked for, and a final invoice keeps the number it was made with', async () => {
    const c = await dutchCustomer(T.ctx, { customerNumber: 'K00042' });
    const without = await finalInvoice(T.ctx, c.id);
    await updateAdministration(T.ctx, { customerNumberOnInvoice: true });
    const withNumber = await finalInvoice(T.ctx, c.id);
    await updateContact(T.ctx, { id: c.id, customerNumber: 'K00043' });
    expect(await text(without.id)).not.toContain('Klantnummer');
    expect(await text(withNumber.id)).toMatch(/Klantnummer\s+K00042/);
    const nobody = await finalInvoice(T.ctx, (await dutchCustomer(T.ctx)).id);
    expect(await text(nobody.id)).not.toContain('Klantnummer');
  });
});
