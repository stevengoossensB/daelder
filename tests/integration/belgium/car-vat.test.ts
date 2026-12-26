import '../../helpers/storage';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setExtractor } from '../../../src/lib/extraction';
import { getCarVat, setCarVat } from '../../../src/services/belgium/car-vat';
import { getBelgianVatReport } from '../../../src/services/belgium/reports';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../../src/services/purchases';
import { belgianAnswer, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, vatCodeId } from '../../helpers/db';
import { extractorAnswers, pdfBytes } from '../../helpers/purchases';

// BE27: the owner chooses the VAT code that the car accounts suggest; what is booked does not change.

let A: Awaited<ReturnType<typeof createBelgianTenant>>;
let B: Awaited<ReturnType<typeof createBelgianTenant>>;
beforeAll(async () => {
  A = await createBelgianTenant('Auto A');
  B = await createBelgianTenant('Auto B');
});
afterEach(() => setExtractor(null));

const defaults = async (administrationId: string) =>
  (await asOwner<{ code: string; vat: string | null }>(`select a.code, v.code as vat from ledger_accounts a left join vat_codes v on v.id = a.default_vat_code_id where a.administration_id = $1 order by a.code`, [administrationId])).rows;
const carCodes = async (administrationId: string) => (await defaults(administrationId)).filter((a) => a.vat?.startsWith('I21A')).map((a) => [a.code, a.vat]);

const invoice = (n: string) => belgianAnswer({ invoice_number: n, invoice_date: '2026-05-04', delivery_date: null, supplier: { ...belgianAnswer().supplier, name: 'Garage Voorbeeld' } });
async function upload(n: string) {
  extractorAnswers(invoice(n));
  return uploadPurchaseDocument(A.ctx, { filename: `${n}.pdf`, bytes: pdfBytes() });
}

describe('the VAT code of the car accounts', () => {
  it('starts with 50% and offers the flat rate of 35%', async () => {
    const v = await getCarVat(A.ctx);
    expect(v.vatCodeId).toBe(await vatCodeId(A.administrationId, 'I21A50'));
    expect(v.accounts.map((a) => a.code)).toEqual(['241000', '614100']);
    expect(v.options.map((o) => [o.code, o.deductibleBps])).toEqual([['I21A50', 5000], ['I21A35', 3500]]);
  });

  it('decides what the next purchase suggests; an earlier booking stays', async () => {
    const car = await accountId(A.administrationId, '614100');
    const first = await upload('G-1');
    const draft = await updatePurchaseDocumentDraft(A.ctx, { id: first.id, newSupplier: { companyName: 'Garage Voorbeeld', countryCode: 'BE' } });
    const half = await vatCodeId(A.administrationId, 'I21A50');
    await updatePurchaseDocumentDraft(A.ctx, { id: first.id, lines: draft.lines.map((l) => ({ description: l.description, ledgerAccountId: car, vatCodeId: half, amountCents: l.amountCents!, vatCents: l.vatCents })) });
    await bookPurchaseDocument(A.ctx, { id: first.id });
    const before = (await getBelgianVatReport(A.ctx, { year: 2026, quarter: 2 })).grids;

    const flat = await vatCodeId(A.administrationId, 'I21A35');
    expect((await setCarVat(A.ctx, { vatCodeId: flat })).vatCodeId).toBe(flat);
    expect(await carCodes(A.administrationId)).toEqual([['241000', 'I21A35'], ['614100', 'I21A35']]);
    expect((await getBelgianVatReport(A.ctx, { year: 2026, quarter: 2 })).grids).toEqual(before);

    const contactId = (await asOwner<{ id: string }>(`select contact_id as id from purchase_documents where id = $1`, [first.id])).rows[0]!.id;
    const second = await upload('G-2');
    const proposed = second.contactId ? second : await updatePurchaseDocumentDraft(A.ctx, { id: second.id, contactId });
    expect(proposed.lines.map((l) => [l.ledgerAccountId, l.vatCodeId])).toEqual(draft.lines.map(() => [car, flat]));
    await bookPurchaseDocument(A.ctx, { id: second.id });
    const after = (await getBelgianVatReport(A.ctx, { year: 2026, quarter: 2 })).grids;
    const vat = draft.lines.reduce((s, l) => s + (l.vatCents ?? 0), 0);
    expect(vat % 100).toBe(0);
    expect(after['59'] - before['59']).toBe((vat * 35) / 100);
  });

  it('refuses a code that is not for a car, and one of another administration', async () => {
    for (const code of ['I21', 'INAFTR', 'V21']) await expect(setCarVat(A.ctx, { vatCodeId: await vatCodeId(A.administrationId, code) })).rejects.toMatchObject({ code: 'validation' });
    await expect(setCarVat(A.ctx, { vatCodeId: await vatCodeId(B.administrationId, 'I21A35') })).rejects.toMatchObject({ code: 'validation' });
    expect(await carCodes(B.administrationId)).toEqual([['241000', 'I21A50'], ['614100', 'I21A50']]);
  });

  it('is for the owner, and for Belgium only', async () => {
    const viewer = await createBelgianTenant('Auto kijker', 'viewer');
    await expect(setCarVat(viewer.ctx, { vatCodeId: await vatCodeId(viewer.administrationId, 'I21A35') })).rejects.toMatchObject({ code: 'forbidden' });
    const nl = await createTenant('Auto NL');
    await expect(getCarVat(nl.ctx)).rejects.toMatchObject({ code: 'validation' });
    await expect(setCarVat(nl.ctx, { vatCodeId: await vatCodeId(nl.administrationId, 'I21') })).rejects.toMatchObject({ code: 'validation' });
  });
});
