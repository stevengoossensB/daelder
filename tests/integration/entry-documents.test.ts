import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools } from '../../src/db/pools';
import { listAuditLog } from '../../src/services/audit-log';
import { bookBankTransaction, getBankTransaction, importBankFile, listBankTransactions, reverseBankBooking } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { getDocument, readDocument } from '../../src/services/documents';
import { attachEntryDocument, removeEntryDocument } from '../../src/services/entry-documents';
import { requestExport } from '../../src/services/export';
import { createManualEntryDraft, deleteManualEntryDraft, getManualEntry, listManualEntries, postManualEntry, reverseManualEntry } from '../../src/services/manual-entries';
import { READ_ONLY_REFUSAL } from '../../src/services/permissions';
import { uploadPurchaseDocument } from '../../src/services/purchases';
import { FIXTURE_IBAN, ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { tenantWithRoles } from '../helpers/members';
import { pdfBytes } from '../helpers/purchases';
import { switchReadOnly } from '../helpers/read-only';
import { parseCsv, readZip } from '../helpers/zip';

// PLAN.md fase 27, punt 9 (B238): the contract, letter or calculation behind a manual entry or a bank transaction.
// Invented data only.

afterAll(() => closePools());

const file = (filename = 'contract.pdf', bytes = pdfBytes()) => ({ filename, bytes });
const entriesOf = async (administrationId: string) => (await asOwner('select 1 from journal_entries where administration_id = $1', [administrationId])).rowCount;
const linksOf = async (administrationId: string) => (await asOwner<{ id: string }>('select id from entry_documents where administration_id = $1 order by id', [administrationId])).rows.map((r) => r.id);
const names = (x: { documents: { filename: string }[] }) => x.documents.map((d) => d.filename);

async function draft(ctx: Ctx, date = '2025-02-01') {
  const [debit, credit] = [await accountId(ctx.administrationId, '4900'), await accountId(ctx.administrationId, '0510')];
  return createManualEntryDraft(ctx, { date, description: 'Correctie', lines: [{ ledgerAccountId: debit, amountCents: 1000 }, { ledgerAccountId: credit, amountCents: -1000 }] });
}

/** One transaction that waits. */
async function transaction(ctx: Ctx, date = '2025-02-03') {
  const name = `Tegenpartij ${randomUUID().slice(0, 8)}`;
  await importBankFile(ctx, { filename: 'bank.csv', bytes: ingCsv(FIXTURE_IBAN, [{ date, amountCents: -2500, name }]) });
  return (await listBankTransactions(ctx, { search: name })).items[0]!.id;
}

const bookDirect = async (ctx: Ctx, id: string) => bookBankTransaction(ctx, { id, booking: { type: 'direct', ledgerAccountId: await accountId(ctx.administrationId, '4900') } });

describe('with a manual entry', () => {
  it('goes with a draft, stays when it is posted, and can still be added then', async () => {
    const { ctx, administrationId } = await createTenant('Stukken memoriaal');
    const entry = await draft(ctx);
    expect(entry.documents).toEqual([]);
    const bytes = pdfBytes();
    const added = await attachEntryDocument(ctx, { target: { manualEntryId: entry.id }, filename: 'Huurcontract 2025.PDF', bytes });
    expect(added).toMatchObject({ filename: 'Huurcontract 2025.pdf', mimeType: 'application/pdf', sizeBytes: bytes.byteLength, alreadyAttached: false });
    // It changes nothing about the draft, so a form that is open can still be saved.
    const seen = await getManualEntry(ctx, entry.id);
    expect(seen).toMatchObject({ version: entry.version, documents: [{ id: added.id, documentId: added.documentId }] });
    expect(names((await listManualEntries(ctx)).items[0]!)).toEqual(['Huurcontract 2025.pdf']);
    expect(await getDocument(ctx, added.documentId)).toMatchObject({ kind: 'attachment', originalFilename: 'Huurcontract 2025.pdf' });
    expect(Buffer.from((await readDocument(ctx, added.documentId)).bytes).equals(Buffer.from(bytes))).toBe(true);
    // Nothing was read or made into a receipt.
    for (const table of ['extractions', 'purchase_documents']) expect((await asOwner(`select 1 from ${table} where administration_id = $1`, [administrationId])).rowCount, table).toBe(0);

    await postManualEntry(ctx, { id: entry.id });
    const before = await entriesOf(administrationId);
    await attachEntryDocument(ctx, { target: { manualEntryId: entry.id }, ...file('brief.pdf') });
    expect(names(await getManualEntry(ctx, entry.id))).toEqual(['Huurcontract 2025.pdf', 'brief.pdf']);
    expect(await entriesOf(administrationId)).toBe(before);

    await expect(removeEntryDocument(ctx, { id: added.id })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('definitief') });
    await reverseManualEntry(ctx, { id: entry.id, date: '2025-02-02' });
    await expect(removeEntryDocument(ctx, { id: added.id })).rejects.toMatchObject({ code: 'conflict' });
    expect(await linksOf(administrationId)).toHaveLength(2);
  });

  it('can be taken away from a draft; the file stays, and the log says both', async () => {
    const { ctx } = await createTenant('Stukken weghalen');
    const entry = await draft(ctx);
    const added = await attachEntryDocument(ctx, { target: { manualEntryId: entry.id }, ...file() });
    expect(await removeEntryDocument(ctx, { id: added.id })).toEqual({ id: added.id });
    expect((await getManualEntry(ctx, entry.id)).documents).toEqual([]);
    expect((await readDocument(ctx, added.documentId)).meta.id).toBe(added.documentId);
    await expect(removeEntryDocument(ctx, { id: added.id })).rejects.toMatchObject({ code: 'not_found' });
    const log = (await listAuditLog(ctx)).items.filter((i) => i.action.startsWith('entry_document.'));
    expect(log.map((i) => [i.description, i.details, i.entityId])).toEqual([
      ['Stuk weggehaald', 'contract.pdf', added.id],
      ['Stuk toegevoegd', 'contract.pdf', added.id],
    ]);
    const summaries = await asOwner(`select summary from audit_log where administration_id = $1 and entity_type = 'entry_document'`, [ctx.administrationId]);
    for (const { summary } of summaries.rows) expect(summary).toMatchObject({ documentId: added.documentId, manualEntryId: entry.id });
  });

  it('goes with the draft when that is deleted', async () => {
    const { ctx, administrationId } = await createTenant('Stukken concept weg');
    const entry = await draft(ctx);
    const added = await attachEntryDocument(ctx, { target: { manualEntryId: entry.id }, ...file() });
    await deleteManualEntryDraft(ctx, { id: entry.id });
    expect(await linksOf(administrationId)).toEqual([]);
    expect((await readDocument(ctx, added.documentId)).meta.id).toBe(added.documentId);
  });
});

describe('with a bank transaction', () => {
  it('goes with one that waits, whatever it is booked as, and stays after a reversal', async () => {
    const { ctx, administrationId } = await createTenant('Stukken bank');
    const id = await transaction(ctx);
    const wrong = await attachEntryDocument(ctx, { target: { bankTransactionId: id }, ...file('verkeerd.pdf') });
    await removeEntryDocument(ctx, { id: wrong.id });
    const added = await attachEntryDocument(ctx, { target: { bankTransactionId: id }, ...file() });
    expect(names(await getBankTransaction(ctx, id))).toEqual(['contract.pdf']);

    expect(names(await bookDirect(ctx, id))).toEqual(['contract.pdf']);
    await expect(removeEntryDocument(ctx, { id: added.id })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('geboekt') });
    await attachEntryDocument(ctx, { target: { bankTransactionId: id }, ...file('beschikking.pdf') });

    const reversed = await reverseBankBooking(ctx, { id });
    expect(reversed).toMatchObject({ booking: null, reversedBookings: 1 });
    expect(names(reversed)).toEqual(['contract.pdf', 'beschikking.pdf']);
    await expect(removeEntryDocument(ctx, { id: added.id })).rejects.toMatchObject({ code: 'conflict' });
    expect(await linksOf(administrationId)).toHaveLength(2);

    // Not only with a direct booking.
    const other = await transaction(ctx, '2025-02-04');
    await bookBankTransaction(ctx, { id: other, booking: { type: 'private' } });
    await attachEntryDocument(ctx, { target: { bankTransactionId: other }, ...file() });
    expect(names(await getBankTransaction(ctx, other))).toEqual(['contract.pdf']);
  });
});

it('is possible in a closed year, and changes no booking there', async () => {
  const { ctx, administrationId } = await createTenant('Stukken afgesloten');
  const entry = await draft(ctx);
  await postManualEntry(ctx, { id: entry.id });
  const id = await transaction(ctx);
  await bookDirect(ctx, id);
  for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(ctx, { year: 2025, quarter });
  await closeFiscalYear(ctx, { year: 2025 });
  const before = await entriesOf(administrationId);
  const one = await attachEntryDocument(ctx, { target: { manualEntryId: entry.id }, ...file() });
  const two = await attachEntryDocument(ctx, { target: { bankTransactionId: id }, ...file() });
  expect(await entriesOf(administrationId)).toBe(before);
  for (const link of [one, two]) await expect(removeEntryDocument(ctx, { id: link.id })).rejects.toMatchObject({ code: 'conflict' });
});

describe('the file', () => {
  it('is there once when it is added twice, and can go with several bookings', async () => {
    const { ctx, administrationId } = await createTenant('Stukken dubbel');
    const [a, b] = [await draft(ctx), await draft(ctx)];
    const bytes = pdfBytes();
    const first = await attachEntryDocument(ctx, { target: { manualEntryId: a.id }, ...file('a.pdf', bytes) });
    expect(await attachEntryDocument(ctx, { target: { manualEntryId: a.id }, ...file('b.pdf', bytes) })).toMatchObject({ id: first.id, alreadyAttached: true });
    expect(await attachEntryDocument(ctx, { target: { manualEntryId: b.id }, ...file('a.pdf', bytes) })).toMatchObject({ documentId: first.documentId, alreadyAttached: false });
    expect(await linksOf(administrationId)).toHaveLength(2);
    expect((await asOwner(`select 1 from documents where administration_id = $1`, [administrationId])).rowCount).toBe(1);
  });

  it('may already be a receipt, and may become one', async () => {
    const { ctx } = await createTenant('Stukken en bonnen');
    const entry = await draft(ctx);
    const [receipt, letter] = [pdfBytes(), pdfBytes()];
    const purchase = await uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: receipt, extract: false });
    expect(await attachEntryDocument(ctx, { target: { manualEntryId: entry.id }, ...file('x.pdf', receipt) })).toMatchObject({ documentId: purchase.documentId, filename: 'bon.pdf' });
    const added = await attachEntryDocument(ctx, { target: { manualEntryId: entry.id }, ...file('y.pdf', letter) });
    expect(await uploadPurchaseDocument(ctx, { filename: 'bon2.pdf', bytes: letter, extract: false })).toMatchObject({ documentId: added.documentId, duplicate: false });
  });

  it('is a pdf, photo or xml, needs a booking, and is one per key', async () => {
    const { ctx, administrationId } = await createTenant('Stukken weigeren');
    const entry = await draft(ctx);
    const target = { manualEntryId: entry.id };
    await expect(attachEntryDocument(ctx, { target, ...file('x.pdf', new TextEncoder().encode('<html>geen pdf</html>')) })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('een pdf, een foto') });
    await expect(attachEntryDocument(ctx, { target, ...file('groot.pdf', new Uint8Array(20 * 1024 * 1024 + 1)) })).rejects.toMatchObject({ message: 'Het bestand is groter dan 20 MB.' });
    await expect(attachEntryDocument(ctx, { target: { manualEntryId: entry.id, bankTransactionId: entry.id } as never, ...file() })).rejects.toMatchObject({ code: 'validation' });
    await expect(attachEntryDocument(ctx, { target: {} as never, ...file() })).rejects.toMatchObject({ code: 'validation' });
    await expect(attachEntryDocument(ctx, { target: { bankTransactionId: entry.id }, ...file() })).rejects.toMatchObject({ code: 'not_found' });
    expect(await linksOf(administrationId)).toEqual([]);

    const same = { target, ...file(), idempotencyKey: 'k1' };
    const added = await attachEntryDocument(ctx, same);
    expect(await attachEntryDocument(ctx, same)).toEqual(added);
    await expect(attachEntryDocument(ctx, { ...same, bytes: pdfBytes() })).rejects.toMatchObject({ code: 'conflict' });
    // After it was taken away the key does not say that it is still there.
    await removeEntryDocument(ctx, { id: added.id });
    await expect(attachEntryDocument(ctx, same)).rejects.toMatchObject({ code: 'conflict' });
  });
});

describe('who may', () => {
  let T: Awaited<ReturnType<typeof tenantWithRoles>>;
  let entryId: string;
  let link: Awaited<ReturnType<typeof attachEntryDocument>>;
  beforeAll(async () => {
    T = await tenantWithRoles('Stukken rollen');
    entryId = (await draft(T.people.owner.ctx)).id;
    link = await attachEntryDocument(T.people.bookkeeper.ctx, { target: { manualEntryId: entryId }, ...file() });
  });

  it('opens but does not add or take away as a viewer or preparer', async () => {
    for (const role of ['viewer', 'preparer'] as const) {
      const { ctx } = T.people[role];
      expect(names(await getManualEntry(ctx, entryId))).toEqual(['contract.pdf']);
      expect((await readDocument(ctx, link.documentId)).meta.id).toBe(link.documentId);
      await expect(attachEntryDocument(ctx, { target: { manualEntryId: entryId }, ...file() })).rejects.toMatchObject({ code: 'forbidden' });
      await expect(removeEntryDocument(ctx, { id: link.id })).rejects.toMatchObject({ code: 'forbidden' });
    }
  });

  it('nobody in a read-only administration, also not past the services', async () => {
    const { ctx, userId } = T.people.owner;
    await switchReadOnly(T.administrationId, true);
    try {
      await expect(attachEntryDocument(ctx, { target: { manualEntryId: entryId }, ...file() })).rejects.toMatchObject({ code: 'forbidden', message: READ_ONLY_REFUSAL });
      await expect(removeEntryDocument(ctx, { id: link.id })).rejects.toMatchObject({ code: 'forbidden', message: READ_ONLY_REFUSAL });
      const e = await inAppTransaction({ userId, administrationId: T.administrationId }, async (c) => void (await c.query('delete from entry_documents where id = $1', [link.id])));
      expect(e?.message).toMatch(/read-only/);
      expect((await readDocument(ctx, link.documentId)).meta.id).toBe(link.documentId);
    } finally {
      await switchReadOnly(T.administrationId, false);
    }
  });
});

describe('the database', () => {
  let A: Awaited<ReturnType<typeof createTenant>>;
  let B: Awaited<ReturnType<typeof createTenant>>;
  const a = { draft: '', transaction: '', document: '', link: '' };
  const b = { draft: '', transaction: '', document: '', link: '' };
  const run = (t: typeof A, text: string, values: unknown[]) => inAppTransaction(t, async (c) => void (await c.query(text, values)));
  const insert = 'insert into entry_documents (administration_id, document_id, manual_entry_id, bank_transaction_id, attached_via) values ($1, $2, $3, $4, \'ui\')';

  beforeAll(async () => {
    for (const [t, ids, name] of [[(A = await createTenant('Stukken A')), a, 'a'], [(B = await createTenant('Stukken B')), b, 'b']] as const) {
      ids.draft = (await draft(t.ctx)).id;
      ids.transaction = await transaction(t.ctx);
      const link = await attachEntryDocument(t.ctx, { target: { manualEntryId: ids.draft }, ...file(`${name}.pdf`) });
      [ids.link, ids.document] = [link.id, link.documentId];
    }
  });

  it('wants exactly one target', async () => {
    for (const targets of [[null, null], [a.draft, a.transaction]]) expect((await run(A, insert, [A.administrationId, a.document, ...targets]))?.message).toMatch(/entry_documents_target_check/);
    expect((await run(A, insert, [A.administrationId, a.document, a.draft, null]))?.message).toMatch(/entry_documents_manual_entry_key/);
  });

  it('keeps two administrations apart', async () => {
    await expect(getManualEntry(A.ctx, b.draft)).rejects.toMatchObject({ code: 'not_found' });
    await expect(attachEntryDocument(A.ctx, { target: { manualEntryId: b.draft }, ...file() })).rejects.toMatchObject({ code: 'not_found' });
    await expect(attachEntryDocument(A.ctx, { target: { bankTransactionId: b.transaction }, ...file() })).rejects.toMatchObject({ code: 'not_found' });
    await expect(removeEntryDocument(A.ctx, { id: b.link })).rejects.toMatchObject({ code: 'not_found' });
    // And past the services: not seen, not taken away, not written for B, not linked to a file or booking of B.
    await inAppTransaction(A, async (c) => {
      expect((await c.query('select id from entry_documents')).rows).toEqual([{ id: a.link }]);
      expect((await c.query('delete from entry_documents where id = $1', [b.link])).rowCount).toBe(0);
    });
    expect((await run(A, insert, [B.administrationId, b.document, b.draft, null]))?.message).toMatch(/row-level security/);
    expect((await run(A, insert, [A.administrationId, b.document, a.draft, null]))?.message).toMatch(/entry_documents_document_fk/);
    expect((await run(A, insert, [A.administrationId, a.document, b.draft, null]))?.message).toMatch(/entry_documents_manual_entry_fk/);
    expect((await run(A, insert, [A.administrationId, a.document, null, b.transaction]))?.message).toMatch(/entry_documents_bank_transaction_fk/);
    expect(await linksOf(B.administrationId)).toEqual([b.link]);
  });

  it('keeps a link as it is, and keeps it for good once something was booked', async () => {
    const T = await createTenant('Stukken vast');
    const entry = await draft(T.ctx);
    const id = await transaction(T.ctx);
    const one = await attachEntryDocument(T.ctx, { target: { manualEntryId: entry.id }, ...file() });
    const two = await attachEntryDocument(T.ctx, { target: { bankTransactionId: id }, ...file() });
    expect((await run(T, 'update entry_documents set attached_via = $1', ['mcp']))?.message).toMatch(/permission denied/);
    await expect(asOwner(`update entry_documents set attached_via = 'mcp' where id = $1`, [one.id])).rejects.toThrow(/immutable/);
    await postManualEntry(T.ctx, { id: entry.id });
    await bookDirect(T.ctx, id);
    await reverseBankBooking(T.ctx, { id });
    const remove = 'delete from entry_documents where id = $1';
    expect((await run(T, remove, [one.id]))?.message).toMatch(/Document of posted manual entry .* stays/);
    expect((await run(T, remove, [two.id]))?.message).toMatch(/Document of booked bank transaction .* stays/);
    // Also for the role that owns the tables.
    for (const link of [one, two]) await expect(asOwner(remove, [link.id])).rejects.toThrow(/stays/);
  });
});

it('the export has the file, and says which booking it belongs to', async () => {
  const { ctx } = await createTenant('Stukken export');
  const entry = await draft(ctx);
  const waiting = await transaction(ctx);
  const bytes = pdfBytes();
  const added = await attachEntryDocument(ctx, { target: { manualEntryId: entry.id }, ...file('contract.pdf', bytes) });
  await attachEntryDocument(ctx, { target: { bankTransactionId: waiting }, ...file('contract.pdf', bytes) });
  const { entryNo } = await postManualEntry(ctx, { id: entry.id });
  // An auditfile from the app that somebody keeps with a booking is evidence as well.
  const auditfile = await requestExport(ctx, { kind: 'auditfile_xaf', year: 2025 });
  await attachEntryDocument(ctx, { target: { bankTransactionId: waiting }, ...file('a.xml', new Uint8Array((await readDocument(ctx, auditfile.id)).bytes)) });

  const zip = async (kind: 'documents_zip' | 'tables_csv') => readZip((await readDocument(ctx, (await requestExport(ctx, { kind })).id)).bytes);
  const documents = await zip('documents_zip');
  const { header, rows } = parseCsv(documents.get('documenten.csv')!.toString('utf8'));
  const row = (id: string) => Object.fromEntries(rows.find((r) => r[0] === id)!.map((v, i) => [header[i], v]));
  expect(row(added.documentId)).toMatchObject({ kind: 'attachment', manual_entry_ids: entry.id, bank_transaction_ids: waiting, entry_nos: String(entryNo) });
  expect(documents.get(row(added.documentId).bestand!)!.equals(Buffer.from(bytes))).toBe(true);
  expect(row(auditfile.id)).toMatchObject({ kind: 'export', bank_transaction_ids: waiting });

  const links = parseCsv((await zip('tables_csv')).get('entry_documents.csv')!.toString('utf8'));
  expect(links.rows).toHaveLength(3);
  expect(links.header).toEqual(expect.arrayContaining(['document_id', 'manual_entry_id', 'bank_transaction_id', 'attached_by_user_id', 'attached_at']));
});
