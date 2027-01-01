import '../../helpers/storage';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePools } from '../../../src/db/pools';
import { listAuditLog } from '../../../src/services/audit-log';
import * as accruals from '../../../src/services/belgium/accruals';
import { saveAnnualAccounts } from '../../../src/services/belgium/annual-accounts';
import { saveFilingContact } from '../../../src/services/belgium/filing-contact';
import { setCarVat } from '../../../src/services/belgium/car-vat';
import * as cars from '../../../src/services/belgium/cars';
import { closeVatPeriod, setVatPeriodFiledOn } from '../../../src/services/belgium/closing';
import { saveCorporateTax } from '../../../src/services/belgium/corporate-tax';
import * as currency from '../../../src/services/belgium/currency';
import { startDocumentReview } from '../../../src/services/belgium/document-review';
import { confirmExpertmImport, listPaidExpertmInvoices, uploadExpertmFile } from '../../../src/services/belgium/expertm-import';
import { readPurchaseBatch } from '../../../src/services/belgium/purchase-batch';
import * as fees from '../../../src/services/belgium/fee-slips';
import * as listed from '../../../src/services/belgium/listed-states';
import * as filed from '../../../src/services/belgium/filed-accounts';
import * as assets from '../../../src/services/belgium/fixed-assets';
import { attachPleoReceipts, createStripeDrafts } from '../../../src/services/belgium/payment-services';
import { createInterestDraft } from '../../../src/services/belgium/current-account-interest';
import * as dividend from '../../../src/services/belgium/dividend';
import * as loans from '../../../src/services/belgium/loans';
import * as payroll from '../../../src/services/belgium/payroll';
import { fetchPeppolInbox } from '../../../src/services/belgium/peppol-receive';
import { sendPeppolInvoice } from '../../../src/services/belgium/peppol-send';
import { removePeppolSettings, savePeppolSettings } from '../../../src/services/belgium/peppol-settings';
import { BELGIAN_PERMISSIONS, type BelgianAction } from '../../../src/services/belgium/permissions';
import { importSalesInvoices } from '../../../src/services/belgium/sales-import';
import { saveTaxAdvice } from '../../../src/services/belgium/tax-advice';
import { createVatCorrectionDraft } from '../../../src/services/belgium/vat-corrections';
import { type Ctx, ServiceError } from '../../../src/services/context';
import { requestExport } from '../../../src/services/export';
import { type Action, type MembershipRole, ROLES, refusal } from '../../../src/services/permissions';
import { mutate } from '../../../src/services/run';
import { accountId } from '../../helpers/db';
import { tenantWithRoles } from '../../helpers/members';
import { PLANNED } from '../../helpers/roles';

// BE45: every Belgian action with every role, through the real services, like ../roles.test.ts for the rest.

// The real check, but it remembers what was asked.
const asked = vi.hoisted(() => ({ calls: [] as [string, string][] }));
vi.mock('../../../src/services/permissions', async (original) => {
  const real = await original<typeof import('../../../src/services/permissions')>();
  return { ...real, can: (role: MembershipRole, action: Action) => (asked.calls.push([role, action]), real.can(role, action)) };
});

let T: Awaited<ReturnType<typeof tenantWithRoles>>;
let costs: string;
let machines: string;

beforeAll(async () => {
  T = await tenantWithRoles('Rollen België', { country: 'BE', legalForm: 'company', vatPeriod: 'quarter' });
  costs = await accountId(T.administrationId, '610000');
  machines = await accountId(T.administrationId, '230000');
});
afterEach(() => void (asked.calls.length = 0));
afterAll(() => closePools());

const id = () => randomUUID();
const text = (s: string) => new TextEncoder().encode(s);
const rate = { rateE6: 1_085_000, source: 'ECB' };

/** For every action a call that reaches the check of the role. Mostly on something that does not exist. */
const CALLS: Record<BelgianAction, (ctx: Ctx) => Promise<unknown>> = {
  'accrual.create_draft': (ctx) => accruals.createAccrualDraft(ctx, { journalEntryId: id(), direction: 'next', amountCents: 100 }),
  'accrual.delete_draft': (ctx) => accruals.deleteAccrualDraft(ctx, { id: id() }),
  'accrual.post': (ctx) => accruals.postAccrual(ctx, { id: id() }),
  'accrual.reverse': (ctx) => accruals.reverseAccrual(ctx, { id: id() }),
  'administration.set_car_vat': (ctx) => setCarVat(ctx, { vatCodeId: id() }),
  'annual_accounts.save': (ctx) => saveAnnualAccounts(ctx, { year: 2025, details: {} }),
  'filing_contact.save': (ctx) => saveFilingContact(ctx, { contact: null }),
  'car.assign_costs': (ctx) => cars.assignCarCosts(ctx, { journalLineIds: [id()], carId: null }),
  'car.save': (ctx) => cars.saveCar(ctx, { id: id(), name: 'Auto', fuel: 'electric', orderedOn: '2025-01-01', inUseFrom: '2025-01-01' }),
  'car.set_benefit': (ctx) => cars.setCarBenefit(ctx, { year: 2025, carId: id(), benefitCents: 0, privateFuel: false }),
  'corporate_tax.save': (ctx) => saveCorporateTax(ctx, { year: 2025, details: {} }),
  'currency.create_account': (ctx) => currency.createCurrencyAccount(ctx, { name: 'Dollar', kind: 'bank', currency: 'USD', ledgerAccountId: id() }),
  'currency.movement': (ctx) => currency.createCurrencyMovement(ctx, { accountId: id(), date: '2026-06-01', description: 'Kosten', direction: 'out', foreignCents: 100, counterpart: { type: 'transfer' }, rate }),
  'currency.statement': (ctx) => currency.setCurrencyStatement(ctx, { accountId: id(), date: '2026-06-01', foreignCents: 100 }),
  'currency.valuation': (ctx) => currency.createCurrencyValuation(ctx, { year: 2025, currency: 'USD', rate }),
  'document_review.start': (ctx) => startDocumentReview(ctx, { year: 2025, sampleSize: 1 }),
  // Part of a sample that was started, so there is no call for it alone.
  'document_review.result': (ctx) => mutate(ctx, { action: 'document_review.result', entityType: 'purchase_document', input: {} }, async () => ({ result: null })),
  'expertm.import': (ctx) => confirmExpertmImport(ctx, { documentId: id(), firstYear: 1, lastYear: 1, accountMapping: {} }),
  'expertm.list_paid': (ctx) => listPaidExpertmInvoices(ctx),
  'expertm.upload': (ctx) => uploadExpertmFile(ctx, { filename: 'dossier.bak', chunks: (async function* () { yield text('geen dossier'); })() }),
  'fee_slips.accounts': (ctx) => fees.setFeeAccounts(ctx, { year: 2025, accounts: ['699999'] }),
  'fee_slips.decide': (ctx) => fees.saveFeeDecision(ctx, { year: 2025, contactId: id(), slip: 'auto' }),
  'fee_slips.identity': (ctx) => fees.saveFeeIdentity(ctx, { contactId: id(), kind: 'company', name: 'Voorbeeld' }),
  'listed_states.add_country': (ctx) => listed.addListedState(ctx, { year: 2025, country: 'MT', source: 'Lijst van Staten' }),
  'listed_states.confirm': (ctx) => listed.confirmPayeeCountry(ctx, { year: 2025, key: 'x', country: 'AE' }),
  'listed_states.remove_country': (ctx) => listed.removeListedState(ctx, { year: 2025, country: 'TR' }),
  'purchase_batch.read': (ctx) => readPurchaseBatch(ctx, { maxUsdCents: 0, maxDocuments: 0 }),
  'fee_slips.identity_delete': (ctx) => fees.deleteFeeIdentity(ctx, { contactId: id() }),
  'filed_accounts.delete': (ctx) => filed.deleteFiledAccounts(ctx, { id: id() }),
  'filed_accounts.import': (ctx) => filed.importFiledAccounts(ctx, { filename: 'jaarrekening.xbrl', bytes: text('geen jaarrekening') }),
  'fixed_asset.create': (ctx) => assets.createFixedAsset(ctx, { name: 'Machine', assetAccountId: machines, costCents: 100000, inUseOn: '2025-01-01', lifeMonths: 60, purchaseDocumentId: id() }),
  'fixed_asset.create_depreciation_draft': (ctx) => assets.createDepreciationDraft(ctx, { year: 2020 }),
  'fixed_asset.create_disposal_draft': (ctx) => assets.createAssetDisposalDraft(ctx, { id: id(), kind: 'scrapping', date: '2025-06-01' }),
  'fixed_asset.delete': (ctx) => assets.deleteFixedAsset(ctx, { id: id() }),
  'current_account.interest_draft': (ctx) => createInterestDraft(ctx, { year: 2024, debitRateBps: 0 }),
  'dividend.create_draft': (ctx) => dividend.createDividendDraft(ctx, { year: 2025, date: '2025-12-31' }),
  'dividend.create_grant_draft': (ctx) => dividend.createDividendGrantDraft(ctx, { year: 2025, id: id(), grantedOn: '2026-06-01', parts: [{ kind: 'ordinary', cents: 100 }] }),
  'dividend.save_documents': (ctx) => dividend.saveDividendDocuments(ctx, { year: 2025, id: id(), minutes: 'x' }),
  'loan.create': (ctx) => loans.createLoan(ctx, { name: 'Lening', lender: 'Bank', startOn: '2025-01-01', principalCents: 1000, method: 'own', instalments: [] }),
  'loan.delete': (ctx) => loans.deleteLoan(ctx, { id: id() }),
  'loan.reschedule': (ctx) => loans.rescheduleLoan(ctx, { id: id(), fromOn: '2025-01-01', method: 'own', instalments: [] }),
  'loan.year_end': (ctx) => loans.createLoanYearEndDrafts(ctx, { year: 2020 }),
  'payroll.explain': (ctx) => payroll.explainPayrollDifference(ctx, { year: 2025, key: '620000', differenceCents: 1, name: 'Iemand', text: 'Klopt zo' }),
  'payroll.no_wages': (ctx) => payroll.setNoWages(ctx, { year: 2020, noWages: true }),
  'payroll.save': (ctx) => payroll.savePayrollStatement(ctx, { period: '2024-01', staffGrossCents: 10000, netCents: 10000 }),
  'peppol.receive': (ctx) => fetchPeppolInbox(ctx),
  'peppol_settings.save': (ctx) => savePeppolSettings(ctx, { environment: 'test', receive: false }),
  'peppol_settings.remove': (ctx) => removePeppolSettings(ctx),
  'sales_invoice.send_peppol': (ctx) => sendPeppolInvoice(ctx, { invoiceId: id(), environment: 'test', recipient: '0208:0876543270' }),
  'pleo_receipt.attach': (ctx) => attachPleoReceipts(ctx, { files: [{ filename: '1.pdf', bytes: text('%PDF-1.4') }] }),
  'sales_invoice.import': (ctx) => importSalesInvoices(ctx, { files: [{ filename: 'facturen.csv', bytes: text('geen tabel') }], token: '0'.repeat(64), numbers: ['1'] }),
  'stripe_payout.create_drafts': (ctx) => createStripeDrafts(ctx, { bytes: text('geen rapport'), salesAccountId: id(), salesVatCodeId: id(), feesAccountId: id(), feesVatCodeId: id() }),
  'tax_advice.save': (ctx) => saveTaxAdvice(ctx, { year: 2025, summary: 'Samenvatting van het advies', assumptions: '', recommendations: [{ title: 'Voorafbetalen', text: 'Betaal op tijd vooraf.', legalBasis: 'art. 218 WIB 92', amountCents: 100, deadline: '2026-04-10' }] }),
  'vat_correction.create_draft': (ctx) => createVatCorrectionDraft(ctx, { grid: '61', date: '2026-06-01', amountCents: 100, ledgerAccountId: costs, reason: 'Vergissing' }),
  'vat_period.close': (ctx) => closeVatPeriod(ctx, { year: 2024, quarter: 1 }),
};

it('has exactly the actions the Belgian services know', () => {
  const dir = path.resolve(import.meta.dirname, '../../../src/services/belgium');
  const used = new Set<string>();
  for (const file of readdirSync(dir)) for (const m of readFileSync(path.join(dir, file), 'utf8').matchAll(/\baction: '([a-z_]+\.[a-z_]+)'/g)) used.add(m[1]!);
  // This one is the same for both countries.
  used.delete('vat_return.set_filed_on');
  expect([...used].sort()).toEqual(Object.keys(BELGIAN_PERMISSIONS).sort());
});

describe.each(ROLES)('as %s', (role) => {
  const outcomeOf = (call: Promise<unknown>) => call.then(() => null, (e: unknown) => e);

  it.each(Object.keys(CALLS) as BelgianAction[])('%s', async (action) => {
    const outcome = await outcomeOf(CALLS[action](T.people[role].ctx));
    if (outcome !== null && !(outcome instanceof ServiceError)) throw outcome;
    // The service asked about this action, for this role.
    expect(asked.calls).toContainEqual([role, action]);
    if (PLANNED[action][role]) expect(outcome?.code).not.toBe('forbidden');
    else expect(outcome).toMatchObject({ code: 'forbidden', message: refusal(action) });
  });

  it('sets the filing date of a period only with the same right as in the Netherlands', async () => {
    const outcome = await outcomeOf(setVatPeriodFiledOn(T.people[role].ctx, { vatReturnId: id(), filedOn: '2026-06-01' }));
    expect((outcome as ServiceError).code === 'forbidden').toBe(!PLANNED['vat_return.set_filed_on'][role]);
  });

  it('exports, but not the Dutch auditfile', async () => {
    const { ctx } = T.people[role];
    expect((await requestExport(ctx, { kind: 'tables_csv' })).fileCount).toBeGreaterThan(1);
    await expect(requestExport(ctx, { kind: 'auditfile_xaf', year: 2025 })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('Nederlandse administratie') });
  });
});

it('shows Belgian actions in Dutch words in "Wie deed wat"', async () => {
  await payroll.setNoWages(T.people.owner.ctx, { year: 2021, noWages: true });
  const { items } = await listAuditLog(T.people.viewer.ctx);
  expect(items.find((i) => i.action === 'payroll.no_wages')).toMatchObject({ description: 'Jaar zonder lonen vastgelegd', details: '2021' });
});
