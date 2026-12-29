import '../helpers/storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvForTests } from '../../src/env';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { listAuditLog } from '../../src/services/audit-log';
import { type Ctx, ServiceError } from '../../src/services/context';
import { connectGmail, disconnectMailAccount, finishMicrosoftSignIn, getMailSettings, mailCollecting, saveMailbox, saveSender, startMicrosoftSignIn } from '../../src/services/mail-accounts';
import { collectPurchaseMail, listMailReceipts } from '../../src/services/mail-collect';
import { runMailRound } from '../../src/services/mail-round';
import { deletePurchaseDocumentDraft, getPurchaseDocument, listPurchaseDocuments } from '../../src/services/purchases';
import { createBelgianTenant } from '../helpers/belgium';
import { asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { FAKE_SECRET, startFakeMicrosoft } from '../helpers/fake-microsoft';
import { imapServer } from '../helpers/imap-server';
import { tenantWithRoles } from '../helpers/members';
import { invoiceText, pdfBytes, textPdf } from '../helpers/purchases';
import { rawMail } from '../helpers/raw-mail';
import { certificate, mailServer, trust } from '../helpers/smtp-server';
import { ublBytes } from '../helpers/ubl';

// BE72: purchase invoices from a mailbox, against local stand-ins for Microsoft and Google.

const FOLDER = 'inbox/facturen=';
const own = certificate();
let distrust: () => void;
let ms: Awaited<ReturnType<typeof startFakeMicrosoft>>;
let A: Ctx;

function set(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
  resetEnvForTests();
}
async function connected(ctx: Ctx, over: { mailbox?: string; collect?: boolean } = {}) {
  const { url, ticket } = await startMicrosoftSignIn(ctx, { read: true });
  const q = new URL(ms.approve(url)).searchParams;
  await finishMicrosoftSignIn(ctx, ticket, { code: q.get('code'), state: q.get('state'), error: null });
  const accountId = (await getMailSettings(ctx)).accounts[0]!.id;
  await saveMailbox(ctx, { accountId, folderId: FOLDER, processedFolderId: 'verwerkt', collect: true, ...over });
  return accountId;
}
let n = 0;
const arrives = (raw: string, folder = FOLDER) => {
  const m = { id: `mail/${++n}=`, folder, raw };
  ms.box.push(m);
  return m;
};
const pdf = (name = 'factuur.pdf', bytes: Uint8Array = pdfBytes()) => ({ name, bytes });
const drafts = async (ctx: Ctx) => (await listPurchaseDocuments(ctx)).items;
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof ServiceError ? e.message : String(e)));
const NOTHING = { mails: 0, drafts: 0, unreadable: 0, withoutInvoice: 0, more: false };

beforeAll(() => void (distrust = trust(own)));
beforeEach(async () => {
  ms = await startFakeMicrosoft();
  set({ MICROSOFT_LOGIN_URL: ms.url, MICROSOFT_GRAPH_URL: ms.url, MICROSOFT_CLIENT_ID: 'app-id', MICROSOFT_CLIENT_SECRET: FAKE_SECRET, MICROSOFT_TENANT_ID: 'tenant-id', APP_URL: 'https://boeken.example.test' });
  A = (await createTenant('Ophalen A')).ctx;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  await ms.close();
});
afterAll(async () => {
  distrust();
  await closePdfBrowser();
});

describe('collecting from Office 365', () => {
  it('makes a draft of every invoice, books nothing, and moves the mail', async () => {
    await connected(A);
    const [first, second] = [arrives(rawMail({ files: [pdf('een.pdf', textPdf(invoiceText('M-1')))] })), arrives(rawMail({ subject: 'Twee facturen', files: [pdf('a.pdf'), pdf('b.pdf')] }))];
    const elsewhere = arrives(rawMail({ files: [pdf()] }), 'inbox');
    expect(await collectPurchaseMail(A)).toEqual({ ...NOTHING, mails: 2, drafts: 3 });
    expect([first.folder, second.folder, elsewhere.folder]).toEqual(['verwerkt', 'verwerkt', 'inbox']);
    expect((await drafts(A)).map((d) => d.status)).toEqual(['draft', 'draft', 'draft']);
    expect((await asOwner(`select 1 from journal_entries where administration_id = $1`, [A.administrationId])).rowCount).toBe(0);
    const { items } = await listMailReceipts(A);
    expect(items.map((i) => [i.subject, i.sender, i.readable, i.note, i.documents.map((d) => d.filename)])).toEqual([
      ['Twee facturen', 'Drukkerij Voorbeeld <facturen@drukkerij.example.test>', true, null, ['a.pdf', 'b.pdf']],
      ['Factuur 12', 'Drukkerij Voorbeeld <facturen@drukkerij.example.test>', true, null, ['een.pdf']],
    ]);
    expect(await getPurchaseDocument(A, items[1]!.documents[0]!.purchaseDocumentId!)).toMatchObject({ invoiceNumber: 'M-1' });
    expect(await mailCollecting(A)).toEqual({ checkedAt: expect.any(String), problem: null });
    expect(await collectPurchaseMail(A)).toEqual(NOTHING);
  });

  it('reads a shared mailbox', async () => {
    await connected(A, { mailbox: 'facturen@example.test' });
    arrives(rawMail({ files: [pdf()] }));
    expect(await collectPurchaseMail(A)).toMatchObject({ drafts: 1 });
    expect(ms.requests.filter((r) => r.path.includes('/messages')).every((r) => r.path.startsWith('/v1.0/users/facturen'))).toBe(true);
  });

  it('takes the e-invoice and not the pdf of the same invoice, and the pdf when the e-invoice cannot be read', async () => {
    const { ctx } = await createBelgianTenant('Ophalen BE');
    await connected(ctx);
    arrives(rawMail({ files: [pdf('Factuur.pdf'), { name: 'ubl.xml', bytes: ublBytes() }] }));
    expect(await collectPurchaseMail(ctx)).toMatchObject({ mails: 1, drafts: 1 });
    expect((await listMailReceipts(ctx)).items[0]!.documents.map((d) => d.filename)).toEqual(['ubl.xml']);
    arrives(rawMail({ files: [pdf('Factuur.pdf'), { name: 'kapot.xml', bytes: new TextEncoder().encode('<?xml version="1.0"?><Iets/>') }] }));
    expect(await collectPurchaseMail(ctx)).toMatchObject({ mails: 1, drafts: 1, unreadable: 0 });
    const [last] = (await listMailReceipts(ctx)).items;
    expect(last).toMatchObject({ readable: true, note: expect.stringContaining('kapot.xml: '), documents: [{ filename: 'Factuur.pdf' }] });
  });

  it('keeps the text when the mail itself is the invoice, never as HTML', async () => {
    await connected(A);
    arrives(rawMail({ subject: 'Uw betaalbewijs / december', html: '<p>Betaalbewijs</p><p>Totaal: &euro; 12,50</p><script>alert(1)</script><img src="https://volg.example.test/x.png">' }));
    expect(await collectPurchaseMail(A)).toMatchObject({ mails: 1, drafts: 1 });
    const [mail] = (await listMailReceipts(A)).items;
    expect(mail!.documents).toMatchObject([{ filename: 'Uw betaalbewijs december.pdf', known: false }]);
  });

  it('leaves a mail without an invoice alone, looks at it once and keeps nothing about it', async () => {
    await connected(A);
    const [chat, contract] = [arrives(rawMail({ subject: 'Zomerfeest', text: 'Kom je ook?' })), arrives(rawMail({ subject: 'Contract', files: [{ name: 'contract.docx', bytes: new TextEncoder().encode('PK something') }] }))];
    expect(await collectPurchaseMail(A)).toEqual({ ...NOTHING, withoutInvoice: 2 });
    expect([chat.folder, contract.folder]).toEqual([FOLDER, FOLDER]);
    expect((await listMailReceipts(A)).items).toEqual([]);
    const kept = JSON.stringify([(await asOwner(`select * from mail_receipts where administration_id = $1`, [A.administrationId])).rows, await listAuditLog(A, {})]);
    expect(kept).not.toMatch(/Zomerfeest|Contract|drukkerij/i);
    const before = ms.requests.length;
    expect(await collectPurchaseMail(A)).toEqual(NOTHING);
    expect(ms.requests.slice(before).some((r) => r.path.endsWith('$value'))).toBe(false);
  });

  it('shows an invoice that it cannot read, and leaves that mail in the folder', async () => {
    await connected(A);
    const mail = arrives(rawMail({ subject: 'Factuur 9', files: [{ name: 'factuur.docx', bytes: new TextEncoder().encode('PK something') }] }));
    expect(await collectPurchaseMail(A)).toEqual({ ...NOTHING, unreadable: 1 });
    expect(mail.folder).toBe(FOLDER);
    expect((await listMailReceipts(A)).items).toMatchObject([{ readable: false, note: 'Niet ingelezen: factuur.docx', documents: [] }]);
  });
});

describe('the same mail', () => {
  it('gives no second draft when moving it failed, and is moved the next time', async () => {
    await connected(A);
    const mail = arrives(rawMail({ files: [pdf()] }));
    ms.options.fail = { path: /\/move$/, status: 503 };
    expect(await refusal(collectPurchaseMail(A))).toContain('storing');
    expect(await mailCollecting(A)).toMatchObject({ problem: expect.stringContaining('storing') });
    expect(mail.folder).toBe(FOLDER);
    ms.options.fail = null;
    expect(await collectPurchaseMail(A)).toEqual(NOTHING);
    expect(mail.folder).toBe('verwerkt');
    expect(await drafts(A)).toHaveLength(1);
    expect(await mailCollecting(A)).toMatchObject({ problem: null });
  });

  it('gives no second draft after a round that stopped before it was written down, also for a mail that is the invoice', async () => {
    await connected(A);
    arrives(rawMail({ id: 'vast', files: [pdf()] }));
    arrives(rawMail({ id: 'tekst', text: 'Factuur 3, totaal € 20,00' }));
    await collectPurchaseMail(A);
    // As if the app stopped between storing the draft and remembering the mail.
    await asOwner(`delete from mail_receipt_documents where administration_id = $1`, [A.administrationId]);
    await asOwner(`delete from mail_receipts where administration_id = $1`, [A.administrationId]);
    for (const m of ms.box) m.folder = FOLDER;
    expect(await collectPurchaseMail(A)).toEqual({ ...NOTHING, mails: 2, drafts: 0 });
    expect(await drafts(A)).toHaveLength(2);
    expect((await listMailReceipts(A)).items.flatMap((i) => i.documents.map((d) => d.known))).toEqual([true, true]);
  });

  it('is known when it is put back under another number, also when its draft was deleted', async () => {
    await connected(A);
    const raw = rawMail({ files: [pdf()] });
    arrives(raw);
    await collectPurchaseMail(A);
    await deletePurchaseDocumentDraft(A, { id: (await drafts(A))[0]!.id });
    const again = arrives(raw);
    expect(await collectPurchaseMail(A)).toEqual(NOTHING);
    expect(again.folder).toBe('verwerkt');
    expect(await drafts(A)).toEqual([]);
    expect((await listMailReceipts(A)).items).toMatchObject([{ documents: [{ purchaseDocumentId: null }] }]);
  });

  it('gives the draft that is there when another mail has the same file', async () => {
    await connected(A);
    const file = pdf();
    arrives(rawMail({ files: [file] }));
    arrives(rawMail({ subject: 'Herinnering', files: [file] }));
    expect(await collectPurchaseMail(A)).toEqual({ ...NOTHING, mails: 2, drafts: 1 });
  });

  it('is asked for once when two people press the button', async () => {
    await connected(A);
    arrives(rawMail({ files: [pdf()] }));
    const [x, y] = await Promise.all([collectPurchaseMail(A), collectPurchaseMail(A)]);
    expect(x).toEqual(y);
    expect(await drafts(A)).toHaveLength(1);
  });
});

describe('when something is wrong', () => {
  it('one mail does not keep the others waiting', async () => {
    await connected(A);
    const bad = arrives(rawMail({ files: [pdf()] }));
    const good = arrives(rawMail({ files: [pdf()] }));
    ms.options.fail = { path: new RegExp(`${n - 1}(%3D|=)/\\$value$`), status: 404 };
    expect(await refusal(collectPurchaseMail(A))).toContain('was weg');
    expect([bad.folder, good.folder]).toEqual([FOLDER, 'verwerkt']);
    expect(await drafts(A)).toHaveLength(1);
  });

  it('says so when the folder is gone or signing in is needed, and stops', async () => {
    await connected(A);
    ms.options.fail = { path: /messages$/, status: 404 };
    expect(await refusal(collectPurchaseMail(A))).toContain('kiest de mappen opnieuw');
    ms.options.fail = null;
    ms.live.refresh.clear();
    ms.live.access.clear();
    expect(await refusal(collectPurchaseMail(A))).toContain('meldt zich opnieuw aan');
    expect((await getMailSettings(A)).mailbox).toMatchObject({ problem: expect.stringContaining('meldt zich opnieuw aan') });
  });

  it('takes fifty mails at a time', async () => {
    await connected(A);
    for (let i = 0; i < 51; i++) arrives(rawMail({ subject: `Bericht ${i}`, text: 'Hallo' }));
    expect(await collectPurchaseMail(A)).toEqual({ ...NOTHING, withoutInvoice: 50, more: true });
    expect(await collectPurchaseMail(A)).toEqual({ ...NOTHING, withoutInvoice: 1 });
  });
});

describe('turning it on and off', () => {
  it('is off unless an owner turns it on, and stops with the account', async () => {
    const accountId = await connected(A, { collect: false });
    expect(await refusal(collectPurchaseMail(A))).toContain('staat uit');
    expect(await mailCollecting(A)).toBeNull();
    await saveMailbox(A, { accountId, folderId: FOLDER, processedFolderId: 'verwerkt', collect: true });
    // The sender is another choice.
    await saveSender(A, { accountId });
    expect(await mailCollecting(A)).not.toBeNull();
    expect((await disconnectMailAccount(A, { id: accountId })).mailbox).toBeNull();
    expect(await refusal(collectPurchaseMail(A))).toContain('staat uit');
  });

  it('the hourly round works for whoever has it on, and one that fails does not stop the others', async () => {
    const [B, C] = [(await createTenant('Ophalen B')).ctx, (await createTenant('Ophalen C')).ctx];
    await connected(B);
    await connected(C, { collect: false });
    await connected(A);
    await asOwner(`update mail_accounts set ended = true where administration_id = $1`, [B.administrationId]);
    arrives(rawMail({ files: [pdf()] }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await runMailRound();
    expect(warn.mock.calls.flat().filter((l) => String(l).includes(B.administrationId))).toEqual([`Mail round failed for administration ${B.administrationId} (validation)`]);
    warn.mockRestore();
    expect([await drafts(A), await drafts(B), await drafts(C)].map((d) => d.length)).toEqual([1, 0, 0]);
  });
});

it('collects from Gmail', async () => {
  const login = { user: 'eva@gmail.example.test', pass: 'abcdefghijklmnop' };
  const [smtp, imap] = [await mailServer(own), await imapServer(own, login)];
  try {
    set({ GMAIL_SMTP_URL: `smtp://localhost:${smtp.port}`, GMAIL_IMAP_URL: `imaps://localhost:${imap.port}` });
    const accountId = (await connectGmail(A, { email: login.user, password: login.pass })).accounts[0]!.id;
    await saveMailbox(A, { accountId, folderId: 'Facturen', processedFolderId: 'Facturen/Verwerkt', collect: true });
    imap.mails.push({ uid: 5, folder: 'Facturen', raw: rawMail({ files: [pdf()] }) }, { uid: 9, folder: 'Facturen', raw: rawMail({ subject: 'Hallo', text: 'Dag' }) }, { uid: 3, folder: 'INBOX', raw: rawMail({ files: [pdf()] }) });
    expect(await collectPurchaseMail(A)).toEqual({ ...NOTHING, mails: 1, drafts: 1, withoutInvoice: 1 });
    expect(imap.mails.map((m) => m.folder)).toEqual(['Facturen/Verwerkt', 'Facturen', 'INBOX']);
    expect(await collectPurchaseMail(A)).toEqual(NOTHING);
    // Looking does not mark a mail as read, and nothing is deleted.
    expect(imap.heard.filter((l) => /BODY\[|STORE|EXPUNGE/i.test(l)).length).toBe(0);
    expect(imap.heard.some((l) => /BODY\.PEEK\[/i.test(l))).toBe(true);
  } finally {
    await Promise.all([smtp.close(), imap.close()]);
  }
}, 60_000);

describe('who may do this', () => {
  it('everybody who may upload, with the account of the owner', async () => {
    const { people } = await tenantWithRoles('Ophalen rollen');
    await connected(people.owner.ctx);
    arrives(rawMail({ files: [pdf()] }));
    await expect(collectPurchaseMail(people.viewer.ctx)).rejects.toMatchObject({ code: 'forbidden' });
    expect(await collectPurchaseMail(people.preparer.ctx)).toMatchObject({ drafts: 1 });
    expect((await listMailReceipts(people.viewer.ctx)).items).toHaveLength(1);
  });

  it('one administration never sees the mails of another', async () => {
    await connected(A);
    arrives(rawMail({ files: [pdf()] }));
    await collectPurchaseMail(A);
    const B = (await createTenant('Ophalen vreemd')).ctx;
    expect((await listMailReceipts(B)).items).toEqual([]);
    const failed = await inAppTransaction(B, async (q) => {
      for (const table of ['mail_receipts', 'mail_receipt_documents']) expect((await q.query(`select 1 from ${table}`)).rowCount, table).toBe(0);
      expect((await q.query(`update mail_receipts set note = 'x'`)).rowCount).toBe(0);
    });
    expect(failed).toBeUndefined();
  });
});
