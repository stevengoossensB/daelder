import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { getBelgianVatReport } from '../../../src/services/belgium/reports';
import { listCorrectableQuarters } from '../../../src/services/correctable-quarters';
import { createManualEntryDraft, getManualEntry, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { createVatCode, listVatCodes, updateVatCode } from '../../../src/services/vat-codes';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, vatCodeId } from '../../helpers/db';
import { finalInvoice } from '../../helpers/sales';

// BE116: the corrections and the supplement of Daelder (B250-B256) are for the Netherlands. In Belgium a correction is an
// ordinary booking in an open period, whatever its size (BE16).

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
const corrections = async (t: Tenant) => (await asOwner('select entry_id from vat_corrections where administration_id = $1', [t.administrationId])).rows;
const sale = async (t: Tenant, netCents: number, vatCents: number) => {
  const v21 = await vatCodeId(t.administrationId, 'V21');
  return [
    { ledgerAccountId: await accountId(t.administrationId, '100000'), amountCents: netCents + vatCents },
    { ledgerAccountId: await accountId(t.administrationId, '700000'), amountCents: -netCents, vatCodeId: v21 },
    { ledgerAccountId: await accountId(t.administrationId, '451000'), amountCents: -vatCents, vatCodeId: v21 },
  ];
};

describe.each(['quarter', 'month'] as const)('a closed return, with a return per %s', (vatPeriod) => {
  let T: Tenant;
  let entry: string;
  const second = vatPeriod === 'month' ? { year: 2025, month: 2 } : { year: 2025, quarter: 2 };
  const openDate = vatPeriod === 'month' ? '2025-02-10' : '2025-05-10';

  beforeAll(async () => {
    T = await createBelgianTenant(`Gesloten ${vatPeriod}`, 'owner', { vatPeriod });
    const draft = await createManualEntryDraft(T.ctx, { date: '2025-01-15', description: 'Omzet', lines: await sale(T, 1_000_000, 210_000) });
    entry = (await postManualEntry(T.ctx, { id: draft.id })).id;
    await closeVatPeriod(T.ctx, vatPeriod === 'month' ? { year: 2025, month: 1 } : { year: 2025, quarter: 1 });
  });

  it('offers no quarter to correct, and refuses one that is named', async () => {
    expect(await listCorrectableQuarters(T.ctx)).toEqual([]);
    const draft = { date: openDate, description: 'Verbetering', lines: await sale(T, 1000, 210), correctsQuarter: { year: 2025, quarter: 1 } };
    await expect(createManualEntryDraft(T.ctx, draft)).rejects.toThrow(/In België boek je de correctie in een open periode/);
  });

  it('reverses in an open period without a correction or a limit, and says so in Belgian words', async () => {
    const before = await getManualEntry(T.ctx, entry);
    expect(JSON.stringify(before)).not.toMatch(/suppletie|Belastingdienst/);
    await reverseManualEntry(T.ctx, { id: entry, date: openDate });
    expect(await corrections(T)).toEqual([]);
    const { grids, totalCents } = await getBelgianVatReport(T.ctx, second);
    expect({ sales: grids['03'], vat: grids['54'], totalCents }).toEqual({ sales: -1_000_000, vat: -210_000, totalCents: -210_000 });
    await closeVatPeriod(T.ctx, second);
  });
});

describe('a Belgian sales invoice', () => {
  it('keeps the date of the invoice for the VAT, also when it comes late (OE74)', async () => {
    const T = await createBelgianTenant('Late factuur');
    await completeBelgianSeller(T.ctx);
    const customer = await belgianCustomer(T.ctx);
    const invoice = await finalInvoice(T.ctx, customer.id, { invoiceDate: '2025-05-20', deliveryDate: '2025-02-10', amountCents: 10_000 });
    expect(invoice).toMatchObject({ vatDate: '2025-05-20', lateInvoice: null, correctsQuarter: null });
  });
});

describe('the VAT codes of a Belgian administration', () => {
  it('cannot be added, and keep their long text when the name changes', async () => {
    const T = await createBelgianTenant('Codes');
    const codes = (await listVatCodes(T.ctx, { limit: 100 })).items;
    const long = codes.find((c) => (c.invoiceNote?.length ?? 0) > 200)!;
    const renamed = await updateVatCode(T.ctx, { id: long.id, name: 'Andere naam', invoiceNote: long.invoiceNote });
    expect(renamed).toMatchObject({ name: 'Andere naam', invoiceNote: long.invoiceNote });
    await expect(createVatCode(T.ctx, { code: 'V9', name: 'Nieuw', direction: 'sales', rateBps: 900, mechanism: 'charged', baseRubric: '1b', vatRubric: '1b' })).rejects.toMatchObject({ code: 'validation' });
  });
});
