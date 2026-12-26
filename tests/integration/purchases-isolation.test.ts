import '../helpers/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setExtractor } from '../../src/lib/extraction';
import { type Ctx, ServiceError } from '../../src/services/context';
import { getDocument } from '../../src/services/documents';
import {
  bookPurchaseDocument,
  deletePurchaseDocumentDraft,
  extractPurchaseDocument,
  getPurchaseDocument,
  listPurchaseDocuments,
  registerPrivatePayment,
  reversePrivatePayment,
  reversePurchaseDocument,
  updatePurchaseDocumentDraft,
  uploadPurchaseDocument,
} from '../../src/services/purchases';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';

// PLAN.md fase 4: every purchase service with two administrations; A reads and changes nothing of B.

let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const b = { draft: '', booked: '', contact: '', document: '', bytes: pdfBytes('van-b') };
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));
const aClaimingB = (): Ctx => ({ ...A.ctx, administrationId: B.administrationId });

async function snapshotB() {
  const out: Record<string, unknown> = {};
  for (const t of ['contacts', 'documents', 'extractions', 'purchase_documents', 'purchase_document_lines', 'journal_entries', 'journal_lines']) {
    out[t] = (await asOwner(`select * from ${t} where administration_id = $1 order by 1`, [B.administrationId])).rows;
  }
  return out;
}

beforeAll(async () => {
  A = await createTenant('Inkoop isolatie A');
  B = await createTenant('Inkoop isolatie B');
  extractorAnswers(answer({ supplier: { name: 'Geheime leverancier van B', vat_id: 'NL000000002B02', kvk_number: null, country_code: 'NL', iban: null } }));
  const draft = await uploadPurchaseDocument(B.ctx, { filename: 'b-concept.pdf', bytes: b.bytes });
  b.draft = draft.id;
  b.document = draft.documentId!;
  const booked = await uploadPurchaseDocument(B.ctx, { filename: 'b-geboekt.pdf', bytes: pdfBytes() });
  const withSupplier = await updatePurchaseDocumentDraft(B.ctx, { id: booked.id, newSupplier: { companyName: 'Geheime leverancier van B', vatId: 'NL000000002B02' } });
  b.contact = withSupplier.contactId!;
  b.booked = (await bookPurchaseDocument(B.ctx, { id: booked.id })).id;
});

afterAll(() => setExtractor(null));

describe('A never reads B', () => {
  it('list and get return only A', async () => {
    const list = await listPurchaseDocuments(A.ctx, {});
    expect(list.items.map((i) => i.id)).not.toContain(b.draft);
    expect(list.items.map((i) => i.id)).not.toContain(b.booked);
    expect(code(await getPurchaseDocument(A.ctx, b.draft).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await getPurchaseDocument(A.ctx, b.booked).catch((e: unknown) => e))).toBe('not_found');
    expect(code(await getDocument(A.ctx, b.document).catch((e: unknown) => e))).toBe('not_found');
  });

  it('a context of A that claims B is refused', async () => {
    for (const fn of [() => listPurchaseDocuments(aClaimingB(), {}), () => getPurchaseDocument(aClaimingB(), b.draft)]) {
      expect(code(await fn().catch((e: unknown) => e))).toBe('forbidden');
    }
  });

  it('the same file uploaded by A becomes a separate document of A, without B data', async () => {
    extractorAnswers(answer());
    const mine = await uploadPurchaseDocument(A.ctx, { filename: 'zelfde.pdf', bytes: b.bytes });
    expect(mine.duplicate).toBe(false);
    expect(mine.id).not.toBe(b.draft);
    expect(mine.documentId).not.toBe(b.document);
    // The supplier of B is not matched for A.
    extractorAnswers(answer({ supplier: { name: 'Geheime leverancier van B', vat_id: 'NL000000002B02', kvk_number: null, country_code: 'NL', iban: null } }));
    const other = await uploadPurchaseDocument(A.ctx, { filename: 'ander.pdf', bytes: pdfBytes() });
    expect(other.contactId).toBeNull();
  });
});

describe('A never changes B', () => {
  it('every write service refuses B ids, and B is unchanged', async () => {
    const before = await snapshotB();
    const attempts: (() => Promise<unknown>)[] = [
      () => updatePurchaseDocumentDraft(A.ctx, { id: b.draft, description: 'gekaapt' }),
      () => bookPurchaseDocument(A.ctx, { id: b.draft }),
      () => deletePurchaseDocumentDraft(A.ctx, { id: b.draft }),
      () => extractPurchaseDocument(A.ctx, { id: b.draft }),
      () => registerPrivatePayment(A.ctx, { id: b.booked }),
      () => reversePrivatePayment(A.ctx, { id: b.booked, date: '2026-12-01' }),
      () => reversePurchaseDocument(A.ctx, { id: b.booked, date: '2026-12-01' }),
      () => updatePurchaseDocumentDraft(aClaimingB(), { id: b.draft, description: 'gekaapt' }),
      () => bookPurchaseDocument(aClaimingB(), { id: b.draft }),
      () => uploadPurchaseDocument(aClaimingB(), { filename: 'x.pdf', bytes: pdfBytes() }),
    ];
    for (const attempt of attempts) {
      const e = await attempt().catch((x: unknown) => x);
      expect(['not_found', 'forbidden'], String(e)).toContain(code(e));
    }
    expect(await snapshotB()).toEqual(before);
  });

  it('a draft of A cannot use a contact, account or VAT code of B', async () => {
    extractorAnswers(answer());
    const mine = await uploadPurchaseDocument(A.ctx, { filename: 'mijn.pdf', bytes: pdfBytes() });
    expect(code(await updatePurchaseDocumentDraft(A.ctx, { id: mine.id, contactId: b.contact }).catch((e: unknown) => e))).toBe('validation');
    const lineWith = async (account: string, vat: string) =>
      updatePurchaseDocumentDraft(A.ctx, { id: mine.id, lines: [{ ledgerAccountId: account, vatCodeId: vat, amountCents: 100 }] }).catch((e: unknown) => e);
    expect(code(await lineWith(await accountId(B.administrationId, '4220'), await vatCodeId(A.administrationId, 'I21')))).toBe('validation');
    expect(code(await lineWith(await accountId(A.administrationId, '4220'), await vatCodeId(B.administrationId, 'I21')))).toBe('validation');
  });
});
