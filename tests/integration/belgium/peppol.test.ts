import '../../helpers/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePools } from '../../../src/db/pools';
import { closePdfBrowser } from '../../../src/lib/pdf/render';
import { fetchPeppolInbox, listPeppolDocuments } from '../../../src/services/belgium/peppol-receive';
import { runPeppolRound } from '../../../src/services/belgium/peppol-round';
import { listPeppolDeliveries, previewPeppolInvoice, refreshPeppolDeliveries, sendPeppolInvoice } from '../../../src/services/belgium/peppol-send';
import { getPeppolSettings, peppolStatus, removePeppolSettings, savePeppolSettings } from '../../../src/services/belgium/peppol-settings';
import { listAuditLog } from '../../../src/services/audit-log';
import type { Ctx } from '../../../src/services/context';
import { readDocument } from '../../../src/services/documents';
import { requestExport } from '../../../src/services/export';
import { deletePurchaseDocumentDraft, getPurchaseDocument, listPurchaseDocuments } from '../../../src/services/purchases';
import { createCreditNoteDraft, finalizeSalesInvoice } from '../../../src/services/sales-invoices';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { asOwner, createTenant, inAppTransaction } from '../../helpers/db';
import { PEPPYRUS_KEY, startFakePeppyrus } from '../../helpers/fake-peppyrus';
import { finalInvoice } from '../../helpers/sales';
import { ublBytes } from '../../helpers/ubl';
import { readZip } from '../../helpers/zip';

// BE67: sending and receiving through a Peppol provider, against a stand-in for Peppyrus.

let fake: Awaited<ReturnType<typeof startFakePeppyrus>>;
let A: Ctx;
let customer: string;

async function company(name: string): Promise<Ctx> {
  const { ctx } = await createBelgianTenant(name);
  await completeBelgianSeller(ctx);
  return ctx;
}
const connect = (ctx: Ctx, over: Partial<Parameters<typeof savePeppolSettings>[1]> = {}) => savePeppolSettings(ctx, { environment: 'production', apiKey: PEPPYRUS_KEY, receive: true, ...over });
const customerOf = async (ctx: Ctx) => (await belgianCustomer(ctx, { vatId: 'BE0876543270', enterpriseNumber: '0876543270' })).id;
const send = async (ctx: Ctx, invoiceId: string) => {
  const p = await previewPeppolInvoice(ctx, invoiceId);
  return sendPeppolInvoice(ctx, { invoiceId, environment: p.environment, recipient: p.recipient });
};
const posts = () => fake.state.requests.filter((r) => r === 'POST /message').length;
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

beforeAll(async () => {
  fake = await startFakePeppyrus();
  process.env.PEPPYRUS_URL = fake.url;
  A = await company('Peppol A');
  customer = await customerOf(A);
});
beforeEach(() => {
  Object.assign(fake.state, { messages: [], requests: [], folder: 'Outbox', sendProblem: null, confirmProblem: false, broken: new Set(), organization: { name: 'Frugal Test', VAT: 'BE0999999922' }, own: { participantId: '0208:0999999922', canReceive: true, iSender: true } });
});
afterAll(async () => {
  delete process.env.PEPPYRUS_URL;
  await fake.close();
  await closePdfBrowser();
  await closePools();
});

describe('the settings', () => {
  it('are saved only when the provider accepts the key, and keep the key to themselves', async () => {
    await expect(connect(A, { apiKey: 'een-verkeerde-sleutel' })).rejects.toThrow(/weigert de API-sleutel/);
    expect(await getPeppolSettings(A)).toBeNull();
    await connect(A);
    const saved = await getPeppolSettings(A);
    expect(saved).toMatchObject({ environment: 'production', keyLast4: '1234', keyReadable: true, participantId: '0208:0999999922', receive: true });
    const [row] = (await asOwner(`select * from peppol_settings where administration_id = $1`, [A.administrationId])).rows;
    const log = (await listAuditLog(A)).items[0];
    const { files } = { files: readZip((await readDocument(A, (await requestExport(A, { kind: 'tables_csv' })).id)).bytes) };
    const csv = Buffer.from(files.get('peppol_settings.csv')!).toString('utf8');
    for (const text of [JSON.stringify([saved, row, log]), csv]) expect(text).not.toContain(PEPPYRUS_KEY);
    expect(csv).not.toContain('v1.');
    expect(log).toMatchObject({ action: 'peppol_settings.save', description: 'Peppol-koppeling gewijzigd' });
  });

  it('refuse the key of another company, and receiving that is not on at the provider', async () => {
    fake.state.organization.VAT = 'BE0876543270';
    await expect(connect(A)).rejects.toThrow(/niet bij de onderneming van deze administratie/);
    fake.state.organization.VAT = 'BE0999999922';
    fake.state.own = { participantId: '0208:0999999922', canReceive: false, iSender: true };
    await expect(connect(A)).rejects.toThrow(/ontvangen nog niet aan/);
    await connect(A, { receive: false });
    fake.state.own = { participantId: null, canReceive: true, iSender: true };
    await expect(connect(A)).rejects.toThrow(/nog geen Peppol-adres/);
  });

  it('ask for a new key when the environment changes', async () => {
    await expect(savePeppolSettings(A, { environment: 'test', receive: false })).rejects.toThrow(/voor deze omgeving/);
    await savePeppolSettings(A, { environment: 'production', receive: true });
  });

  it('are for a Belgian administration only', async () => {
    const { ctx } = await createTenant('Peppol NL');
    await expect(connect(ctx)).rejects.toThrow(/alleen voor een Belgische/);
    expect(await peppolStatus(ctx)).toBeNull();
  });
});

describe('sending', () => {
  beforeAll(() => connect(A));

  it('sends the invoice with its PDF, and follows it until it is delivered', async () => {
    const inv = await finalInvoice(A, customer);
    expect(await previewPeppolInvoice(A, inv.id)).toMatchObject({ number: inv.number, customer: 'Klant BV', recipient: '0208:0876543270', environment: 'production' });
    expect(posts()).toBe(0);
    expect(await send(A, inv.id)).toEqual({ status: 'accepted', problem: null });
    const m = fake.state.messages[0]!;
    expect(m).toMatchObject({ sender: '0208:0999999922', recipient: '0208:0876543270' });
    const xml = Buffer.from(m.fileContent, 'base64').toString('utf8');
    expect(xml).toContain('application/pdf');
    // What was sent is kept as it went.
    const [row] = (await asOwner<{ document_id: string }>(`select document_id from peppol_deliveries where sales_invoice_id = $1`, [inv.id])).rows;
    expect(Buffer.from((await readDocument(A, row!.document_id)).bytes).toString('utf8')).toBe(xml);

    m.folder = 'Sent';
    expect(await refreshPeppolDeliveries(A, { invoiceId: inv.id })).toBe(1);
    expect(await listPeppolDeliveries(A, inv.id)).toMatchObject([{ status: 'sent', problem: null }]);
    expect(await refreshPeppolDeliveries(A, { invoiceId: inv.id })).toBe(0);
  });

  it('never sends a second time, also when asked twice at once', async () => {
    const inv = await finalInvoice(A, customer);
    const input = { invoiceId: inv.id, environment: 'production', recipient: '0208:0876543270' } as const;
    const results = await Promise.allSettled([sendPeppolInvoice(A, input), sendPeppolInvoice(A, input), sendPeppolInvoice(A, input)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await expect(sendPeppolInvoice(A, input)).rejects.toMatchObject({ code: 'conflict' });
    expect(posts()).toBe(1);
  });

  it('may be sent again after a refusal', async () => {
    const inv = await finalInvoice(A, customer);
    fake.state.sendProblem = { status: 422, body: 'Invalid document' };
    expect(await send(A, inv.id)).toEqual({ status: 'failed', problem: 'Peppyrus weigert dit: Invalid document' });
    fake.state.sendProblem = { status: 402, body: '' };
    expect((await send(A, inv.id)).problem).toMatch(/betalend abonnement/);
    expect((await send(A, inv.id)).status).toBe('accepted');
  });

  it('finds out what happened when the answer was lost, and does not send again before that', async () => {
    const inv = await finalInvoice(A, customer);
    await send(A, (await finalInvoice(A, customer)).id);
    fake.state.sendProblem = 'answer lost';
    expect((await send(A, inv.id)).status).toBe('unknown');
    await expect(send(A, inv.id)).rejects.toThrow(/nog niet bekend/);
    fake.state.messages.at(-1)!.folder = 'Sent';
    await refreshPeppolDeliveries(A, { invoiceId: inv.id });
    expect((await listPeppolDeliveries(A, inv.id))[0]).toMatchObject({ status: 'sent' });
    expect(posts()).toBe(2);
  });

  it('only says that it did not arrive after a while, and then it can go again', async () => {
    const inv = await finalInvoice(A, customer);
    fake.state.sendProblem = 'request lost';
    expect((await send(A, inv.id)).status).toBe('unknown');
    expect(await refreshPeppolDeliveries(A, { invoiceId: inv.id })).toBe(0);
    expect(await refreshPeppolDeliveries(A, { invoiceId: inv.id }, later(20))).toBe(1);
    expect((await listPeppolDeliveries(A, inv.id))[0]).toMatchObject({ status: 'failed', problem: expect.stringContaining('niet aangekomen') });
    expect((await send(A, inv.id)).status).toBe('accepted');
  });

  it('shows why the network refused it', async () => {
    const inv = await finalInvoice(A, customer);
    await send(A, inv.id);
    fake.state.messages[0]!.folder = 'Failed';
    // The stand-in forgot the messages of the tests before this one; that does not keep this one waiting.
    await expect(refreshPeppolDeliveries(A)).rejects.toThrow(/kent dit bericht niet/);
    expect((await listPeppolDeliveries(A, inv.id))[0]).toMatchObject({ status: 'failed', problem: 'Ontvanger weigert het bestand.' });
  });

  it('refuses a customer who is not on Peppol or does not receive this kind', async () => {
    const other = await belgianCustomer(A, { companyName: 'Nog Niet BV', enterpriseNumber: '0123456749' });
    await expect(previewPeppolInvoice(A, (await finalInvoice(A, other.id)).id)).rejects.toThrow(/niet te vinden op Peppol/);
    fake.state.participants.set('0208:0123456749', ['Invoice']);
    const inv = await finalInvoice(A, other.id);
    expect((await send(A, inv.id)).status).toBe('accepted');
    const credit = await finalizeSalesInvoice(A, { id: (await createCreditNoteDraft(A, { invoiceId: inv.id })).id });
    await expect(previewPeppolInvoice(A, credit.id)).rejects.toThrow(/geen creditfacturen/);
  });

  it('is not possible through MCP', async () => {
    await expect(sendPeppolInvoice({ ...A, source: 'mcp' }, { invoiceId: (await finalInvoice(A, customer)).id, environment: 'production', recipient: '0208:0876543270' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(posts()).toBe(0);
  });

  it('is kept once by the database, which does not let a delivery change either', async () => {
    const inv = await finalInvoice(A, customer);
    await send(A, inv.id);
    const change = (sql: string) => inAppTransaction({ administrationId: A.administrationId, userId: A.userId }, async (c) => void (await c.query(sql, [inv.id])));
    expect(await change(`insert into peppol_deliveries (administration_id, sales_invoice_id, provider, environment, sender, recipient, document_id, created_by_user_id) select administration_id, sales_invoice_id, provider, environment, sender, recipient, document_id, created_by_user_id from peppol_deliveries where sales_invoice_id = $1`)).toMatchObject({ code: '23505' });
    expect(await change(`update peppol_deliveries set recipient = '0208:0123456749' where sales_invoice_id = $1`)).toMatchObject({ message: expect.stringContaining('cannot be changed') });
    expect(await change(`delete from peppol_deliveries where sales_invoice_id = $1`)).toMatchObject({ code: '42501' });
  });

  it('goes to the own test address in the test environment, and does not count for the real one', async () => {
    const T = await company('Peppol test');
    await connect(T, { environment: 'test' });
    const inv = await finalInvoice(T, await customerOf(T));
    expect(await previewPeppolInvoice(T, inv.id)).toMatchObject({ environment: 'test', recipient: '0208:0999999922' });
    await send(T, inv.id);
    await connect(T, { environment: 'production' });
    expect((await send(T, inv.id)).status).toBe('accepted');
    expect((await listPeppolDeliveries(T, inv.id)).map((d) => d.environment)).toEqual(['production', 'test']);
  });
});

describe('receiving', () => {
  let R: Ctx;
  beforeAll(async () => {
    R = await company('Peppol ontvangst');
    await connect(R);
  });
  const receipts = async () => (await listPeppolDocuments(R)).received;

  it('makes a draft of an invoice, keeps the original and confirms it after that', async () => {
    const bytes = ublBytes({ id: 'P-1' });
    const m = fake.deliver(bytes);
    expect(await fetchPeppolInbox(R)).toEqual({ received: 1, unreadable: 0 });
    const [r] = await receipts();
    expect(await getPurchaseDocument(R, r!.purchaseDocumentId!)).toMatchObject({ status: 'draft', invoiceNumber: 'P-1', totalCents: 12_100 });
    expect(Buffer.from((await readDocument(R, r!.documentId)).bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(m.confirmed).toBe(true);
    expect(await fetchPeppolInbox(R)).toEqual({ received: 0, unreadable: 0 });
  });

  it('keeps what it cannot read, with the reason, and goes on', async () => {
    const odd = fake.deliver('<ApplicationResponse/>');
    fake.deliver(ublBytes({ id: 'P-2' }));
    expect(await fetchPeppolInbox(R)).toEqual({ received: 2, unreadable: 1 });
    const kept = (await receipts()).find((r) => r.problem)!;
    expect(kept.purchaseDocumentId).toBeNull();
    expect(Buffer.from((await readDocument(R, kept.documentId)).bytes).toString()).toBe('<ApplicationResponse/>');
    expect(odd.confirmed).toBe(true);
  });

  it('does not store twice when the confirmation failed', async () => {
    fake.state.confirmProblem = true;
    const m = fake.deliver(ublBytes({ id: 'P-3' }));
    await expect(fetchPeppolInbox(R)).rejects.toThrow(/mis bij Peppyrus/);
    expect((await getPeppolSettings(R))!.problem).toMatch(/mis bij Peppyrus/);
    const before = await receipts();
    fake.state.confirmProblem = false;
    expect(await fetchPeppolInbox(R)).toEqual({ received: 0, unreadable: 0 });
    expect(await receipts()).toEqual(before);
    expect(m.confirmed).toBe(true);
    expect((await getPeppolSettings(R))!.problem).toBeNull();
  });

  it('leaves a message it could not fetch unconfirmed, and still takes the others', async () => {
    const bad = fake.deliver(ublBytes({ id: 'P-4' }));
    const good = fake.deliver(ublBytes({ id: 'P-5' }));
    fake.state.broken.add(bad.id);
    await expect(fetchPeppolInbox(R)).rejects.toThrow();
    expect([bad.confirmed, good.confirmed]).toEqual([false, true]);
  });

  it('does not bring back a draft that was deleted', async () => {
    fake.deliver(ublBytes({ id: 'P-6' }));
    await fetchPeppolInbox(R);
    const [r] = await receipts();
    await deletePurchaseDocumentDraft(R, { id: r!.purchaseDocumentId! });
    fake.state.messages[0]!.confirmed = false;
    await fetchPeppolInbox(R);
    expect((await receipts())[0]).toEqual({ ...r, purchaseDocumentId: null });
    expect((await listPurchaseDocuments(R, {})).items.map((d) => d.invoiceNumber)).not.toContain('P-6');
  });

  it('takes more than one page', async () => {
    for (let i = 0; i < 12; i++) fake.deliver(ublBytes({ id: `Q-${i}` }));
    expect((await fetchPeppolInbox(R)).received).toBe(12);
  });

  it('does nothing when receiving is off', async () => {
    await connect(R, { receive: false });
    fake.deliver(ublBytes({ id: 'P-7' }));
    await expect(fetchPeppolInbox(R)).rejects.toThrow(/staat uit/);
    expect(fake.state.requests.filter((r) => r.includes('/message'))).toEqual([]);
    await connect(R);
  });

  it('shows nothing of another administration', async () => {
    const other = await company('Peppol ander');
    expect(await listPeppolDocuments(other)).toEqual({ received: [], sent: [] });
    expect(await getPeppolSettings(other)).toBeNull();
    for (const t of ['peppol_settings', 'peppol_deliveries', 'peppol_receipts']) {
      expect(await inAppTransaction({ administrationId: other.administrationId, userId: other.userId }, async (c) => {
        expect((await c.query(`select * from ${t}`)).rows).toEqual([]);
        expect((await c.query(`update ${t} set provider = provider`)).rowCount).toBe(0);
      }), t).toBeUndefined();
    }
  });
});

it('the hourly round receives and follows, under the rights of the owner who set it up', async () => {
  const H = await company('Peppol ronde');
  await connect(H);
  const inv = await finalInvoice(H, await customerOf(H));
  await send(H, inv.id);
  fake.state.messages[0]!.folder = 'Sent';
  // The other administrations of this file ask the same stand-in, so only this one may be left.
  await asOwner(`delete from peppol_settings where administration_id <> $1`, [H.administrationId]);
  fake.deliver(ublBytes({ id: 'H-1' }));
  await runPeppolRound();
  expect(await listPeppolDocuments(H)).toMatchObject({ received: [{ problem: null }], sent: [{ status: 'sent' }] });
  expect((await listAuditLog(H)).items[0]).toMatchObject({ action: 'peppol.receive', source: 'system' });

  await removePeppolSettings(H);
  fake.state.requests = [];
  await runPeppolRound();
  expect(fake.state.requests).toEqual([]);
});
