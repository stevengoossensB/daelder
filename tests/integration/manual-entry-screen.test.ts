import '../helpers/storage';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadFormOptions } from '../../src/app/(app)/memoriaal/form-data';
import { createManualEntryDraft, getManualEntry, postManualEntry, updateManualEntryDraft } from '../../src/services/manual-entries';
import { type Ctx } from '../../src/services/context';
import { accountId, createTenant, vatCodeId } from '../helpers/db';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { pdfBytes } from '../helpers/purchases';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// Issue 19: the memoriaal form offers every invoice and purchase document, and two tabs cannot
// overwrite the same draft. All data is invented.

const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('@/lib/session', () => ({ requireSessionCtx: async () => session.ctx as Ctx }));

let T: Awaited<ReturnType<typeof createTenant>>;

beforeAll(async () => {
  T = await createTenant('Memoriaalscherm');
  session.ctx = T.ctx;
});

describe('the choices in the memoriaal form', () => {
  it('lists more than 100 final invoices and booked purchase documents', { timeout: 240_000 }, async () => {
    await completeSeller(T.ctx);
    const customer = await dutchCustomer(T.ctx);
    const times = async (n: number, make: (i: number) => Promise<unknown>) => {
      for (let start = 0; start < n; start += 8) await Promise.all(Array.from({ length: Math.min(8, n - start) }, (_, i) => make(start + i)));
    };
    await times(101, () => finalInvoice(T.ctx, customer.id));
    const account = await accountId(T.administrationId, '4200');
    const code = await vatCodeId(T.administrationId, 'IGEEN');
    await times(101, async (i) => {
      const doc = await uploadPurchaseDocument(T.ctx, { filename: `bon-${i}.pdf`, bytes: pdfBytes() });
      await updatePurchaseDocumentDraft(T.ctx, { id: doc.id, contactId: customer.id, invoiceNumber: `BON-${i}`, invoiceDate: '2026-05-01', lines: [{ ledgerAccountId: account, vatCodeId: code, amountCents: 100 }] });
      await bookPurchaseDocument(T.ctx, { id: doc.id });
    });
    const options = await loadFormOptions();
    expect(options.salesInvoices).toHaveLength(101);
    expect(options.purchaseDocuments).toHaveLength(101);
  });
});

describe('versions of a memoriaal draft', () => {
  const stale = 'Dit concept is intussen ergens anders gewijzigd.';

  it('refuses a change or a posting based on an older version, and accepts a call without one', async () => {
    const costs = await accountId(T.administrationId, '4200');
    const lines = [
      { ledgerAccountId: costs, amountCents: 100 },
      { ledgerAccountId: costs, amountCents: -100 },
    ];
    const draft = await createManualEntryDraft(T.ctx, { date: '2026-05-01', description: 'Concept', lines });
    expect(draft.version).toEqual(expect.any(String));
    expect((await getManualEntry(T.ctx, draft.id)).version).toBe(draft.version);

    const first = await updateManualEntryDraft(T.ctx, { id: draft.id, expectedVersion: draft.version, description: 'Eerste' });
    expect(first.version).not.toBe(draft.version);
    await expect(updateManualEntryDraft(T.ctx, { id: draft.id, expectedVersion: draft.version, description: 'Tweede' })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining(stale) });
    await expect(postManualEntry(T.ctx, { id: draft.id, expectedVersion: draft.version })).rejects.toMatchObject({ code: 'conflict' });
    expect((await getManualEntry(T.ctx, draft.id)).description).toBe('Eerste');

    const without = await updateManualEntryDraft(T.ctx, { id: draft.id, description: 'Zonder versie' });
    const posted = await postManualEntry(T.ctx, { id: draft.id, expectedVersion: without.version });
    expect(posted.status).toBe('posted');
  });
});
