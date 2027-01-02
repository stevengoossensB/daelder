import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeVatPeriod, getVatPeriod } from '../../../src/services/belgium/closing';
import { confirmExpertmImport, previewExpertmImport, uploadExpertmFile } from '../../../src/services/belgium/expertm-import';
import { getBelgianVatReport, getClientListing, getIntraListing } from '../../../src/services/belgium/reports';
import { closeFiscalYear } from '../../../src/services/closing';
import { requestExport } from '../../../src/services/export';
import { createManualEntryDraft, postManualEntry, reverseManualEntry } from '../../../src/services/manual-entries';
import { getDashboard, getPeriodStatus } from '../../../src/services/reports';
import { updateContact } from '../../../src/services/contacts';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, vatCodeId } from '../../helpers/db';
import { bookingLine as l, DossierBuilder } from '../../helpers/expertm';

// BE122: phase 31 of Daelder (B257-B265) in a Belgian administration.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;

/** One fiscal year from Expert/M that ends on 15 May 2025, in the middle of a VAT period. */
function dossier(): DossierBuilder {
  const d = new DossierBuilder().add({ t: 'year', id: 1, label: '2025', from: '2025-01-01', to: '2025-05-15', closed: true, opening: null }, { t: 'period', y: 1, nr: 1, from: '2025-01-01', to: '2025-05-15' });
  d.add(
    ...([['100000', 'Kapitaal'], ['550000', 'KBC zichtrekening'], ['700000', 'Omzet'], ['451000', 'Te betalen btw']] as const).map(([code, name]) => ({ t: 'account', code, name })),
    { t: 'journal', id: 'K', name: 'KBC', kind: 'bank', iban: 'BE68 5390 0754 7034', account: '550000', currency: 'EUR' },
  );
  d.entry('K1', 1, 1, '2025-01-02', 'K', [l('550000', 100000), l('100000', -100000)]);
  return d.entry('K2', 1, 1, '2025-05-05', 'K', [l('550000', 12100), l('700000', -10000), l('451000', -2100)]);
}

async function importedTenant(name: string, vatPeriod: 'quarter' | 'month') {
  const T = await createBelgianTenant(name, 'owner', { vatPeriod });
  await completeBelgianSeller(T.ctx);
  await asOwner('update administrations set enterprise_number = $2, vat_id = $3 where id = $1', [T.administrationId, '0123456749', 'BE0123456749']);
  const r = await uploadExpertmFile(T.ctx, { filename: 'dossier.ndjson', chunks: (async function* () { yield new TextEncoder().encode(dossier().text()); })() });
  if (r.kind !== 'document') throw new Error('expected a document');
  const p = await previewExpertmImport(T.ctx, { documentId: r.documentId });
  const accountMapping = Object.fromEntries(p.accounts.map((a) => [a.code, a.suggestion.kind === 'existing' ? { kind: 'existing' as const, ledgerAccountId: a.suggestion.ledgerAccountId } : a.suggestion]));
  const result = await confirmExpertmImport(T.ctx, { documentId: r.documentId, firstYear: 1, lastYear: 1, accountMapping });
  return { T, warnings: [p.warnings, result.warnings] };
}

async function sale(T: Tenant, date: string) {
  const v21 = await vatCodeId(T.administrationId, 'V21');
  const d = await createManualEntryDraft(T.ctx, {
    date, description: 'Omzet', lines: [
      { ledgerAccountId: await accountId(T.administrationId, '100000'), amountCents: 24200 },
      { ledgerAccountId: await accountId(T.administrationId, '700000'), amountCents: -20000, vatCodeId: v21 },
      { ledgerAccountId: await accountId(T.administrationId, '451000'), amountCents: -4200, vatCodeId: v21 },
    ],
  });
  return postManualEntry(T.ctx, { id: d.id });
}

const nothingDutch = (value: unknown) => expect(JSON.stringify(value)).not.toMatch(/auditfile|suppletie|Btw-afdracht|ICP/);

describe.each(['quarter', 'month'] as const)('an import that stops inside a VAT period, with a return per %s', (kind) => {
  let T: Tenant;
  let warnings: string[][];
  const split = kind === 'quarter' ? { year: 2025, quarter: 2 } : { year: 2025, month: 5 };
  const before = kind === 'quarter' ? { year: 2025, quarter: 1 } : { year: 2025, month: 4 };

  beforeAll(async () => {
    ({ T, warnings } = await importedTenant(`Gedeeld ${kind}`, kind));
    await sale(T, '2025-05-20');
  });

  it('warns at the import', () => {
    for (const w of warnings) expect(w.join(' ')).toMatch(/tot en met 15-05-2025, en dat is niet de laatste dag van een btw-periode/);
  });

  it('closes the period over the days after the import, and says which days to take over', async () => {
    const open = await getVatPeriod(T.ctx, split);
    expect(open).toMatchObject({ state: 'open', canClose: true, payableCents: 4200, outsideReturn: { reason: 'imported', through: '2025-05-15' } });
    nothingDutch(open);
    const closed = await closeVatPeriod(T.ctx, split);
    expect(closed).toMatchObject({ state: 'closed', payableCents: 4200, outsideReturn: { through: '2025-05-15' } });
    const r = await asOwner<{ cents: string }>(
      `select sum(l.amount_cents)::text as cents from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
        where l.administration_id = $1 and a.system_role = 'vat_payable'`, [T.administrationId]);
    // What is left is the VAT of the imported days.
    expect(Number(r.rows[0]!.cents)).toBe(-2100);
    const file = await requestExport(T.ctx, { kind: 'intervat_vat_return', ...split });
    expect(file.notices?.join(' ')).toMatch(/15-05-2025.*Intervat/);
  });

  it('calls an earlier period imported, and does not close it', async () => {
    expect(await getVatPeriod(T.ctx, before)).toMatchObject({ state: 'imported', canClose: false, blockers: null, vatReturn: null, outsideReturn: null });
    await expect(closeVatPeriod(T.ctx, before)).rejects.toThrow(/is geïmporteerd: de aangifte erover heb je met je vorige programma gedaan/);
  });

  it('shows the same in the period status and on the dashboard, in Belgian words', async () => {
    const status = await getPeriodStatus(T.ctx, { year: 2025 });
    expect(status.vatPeriods!.map((p) => p.state)).toEqual(kind === 'quarter' ? ['imported', 'closed', 'open', 'open'] : [...Array<string>(4).fill('imported'), 'closed', ...Array<string>(7).fill('open')]);
    expect(status.quartersToClose).toEqual([]);
    expect(status.warnings).toEqual([expect.stringMatching(/Een deel van dit boekjaar is geïmporteerd/)]);
    nothingDutch(status);
    const { vat, previousQuarterVat } = await getDashboard(T.ctx, { date: kind === 'quarter' ? '2025-08-01' : '2025-06-10' });
    expect(vat).toMatchObject({ state: 'open', outsideReturn: null });
    expect(previousQuarterVat).toMatchObject({ state: 'closed', totalCents: 4200, outsideReturn: { through: '2025-05-15' } });
    nothingDutch({ vat, previousQuarterVat });
  });

  it('takes no entry before the imported years', async () => {
    await expect(sale(T, '2024-12-20')).rejects.toThrow(/ligt voor de geïmporteerde periode/);
  });

  it('closes the year once the periods after the import are closed', async () => {
    await expect(closeFiscalYear(T.ctx, { year: 2025 })).rejects.toThrow(/Sluit eerst de btw-perioden af/);
    for (const n of kind === 'quarter' ? [3, 4] : [6, 7, 8, 9, 10, 11, 12]) await closeVatPeriod(T.ctx, { year: 2025, ...(kind === 'quarter' ? { quarter: n } : { month: n }) });
    await closeFiscalYear(T.ctx, { year: 2025 });
  });
});

describe('a general journal entry with a code that needs the VAT number of the customer', () => {
  it('asks for the customer, keeps the number and puts the sale on the listing', async () => {
    const T = await createBelgianTenant('Memoriaal met klant');
    await completeBelgianSeller(T.ctx);
    const berlin = await belgianCustomer(T.ctx, { companyName: 'Kunde GmbH', city: 'Berlin', postalCode: '10115', countryCode: 'DE', vatId: 'DE123456789' });
    const ghent = await belgianCustomer(T.ctx, { vatId: 'BE0123456749' });
    const entry = async (code: string, contactId: string | null) => {
      const d = await createManualEntryDraft(T.ctx, {
        date: '2025-02-10', description: 'Verkoop', lines: [
          { ledgerAccountId: await accountId(T.administrationId, '100000'), amountCents: 50000 },
          { ledgerAccountId: await accountId(T.administrationId, '700000'), amountCents: -50000, vatCodeId: await vatCodeId(T.administrationId, code), ...(contactId ? { contactId } : {}) },
        ],
      });
      return postManualEntry(T.ctx, { id: d.id });
    };
    await expect(entry('VEUD', null)).rejects.toThrow(/vraagt het btw-nummer van de klant/);
    await expect(entry('VEUD', ghent.id)).rejects.toThrow(/een ander EU-land/);
    await expect(entry('VVERL', berlin.id)).rejects.toThrow(/Belgisch btw-nummer/);
    const services = await entry('VEUD', berlin.id);
    await entry('VVERL', ghent.id);

    // A later change of the contact does not change what was booked.
    await updateContact(T.ctx, { id: berlin.id, vatId: 'DE987654321' });
    const quarter = { year: 2025, quarter: 1 };
    expect((await getIntraListing(T.ctx, quarter)).items).toEqual([expect.objectContaining({ vatId: 'DE123456789' })]);
    expect((await getClientListing(T.ctx, { year: 2025 })).items).toEqual([expect.objectContaining({ vatId: 'BE0123456749', turnoverCents: 50000 })]);
    expect((await getBelgianVatReport(T.ctx, quarter)).grids).toMatchObject({ '44': 50000, '45': 50000 });
    await reverseManualEntry(T.ctx, { id: services.id, date: '2025-03-01' });
    expect((await getBelgianVatReport(T.ctx, quarter)).grids['44']).toBe(0);
  });
});
