import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePools } from '../../src/db/pools';
import { removeAiSettings, saveAiSettings } from '../../src/services/ai-settings';
import { connectGmail, disconnectMailAccount, saveSender } from '../../src/services/mail-accounts';
import { saveBudget } from '../../src/services/budget';
import { deleteExpectedPayment, saveExpectedPayment } from '../../src/services/cash-forecast';
import { attachPaymentDocument, detachPaymentDocument } from '../../src/services/payment-documents';
import { createPaymentFile, withdrawPaymentFile } from '../../src/services/payment-files';
import { createRecurringInvoice, prepareRecurringInvoices } from '../../src/services/recurring-invoices';
import { collectPurchaseMail } from '../../src/services/mail-collect';
import * as admin from '../../src/services/administration';
import * as bank from '../../src/services/bank';
import { confirmBankUpToDate } from '../../src/services/bank-round';
import * as closing from '../../src/services/closing';
import * as contacts from '../../src/services/contacts';
import { dismissRuleSuggestion } from '../../src/services/rule-suggestions';
import { checkContactVatId } from '../../src/services/vat-id-checks';
import { ServiceError } from '../../src/services/context';
import { requestExport } from '../../src/services/export';
import { BELGIAN_PERMISSIONS, type BelgianAction } from '../../src/services/belgium/permissions';
import * as entryDocuments from '../../src/services/entry-documents';
import * as mails from '../../src/services/invoice-mails';
import * as journal from '../../src/services/journal';
import * as accounts from '../../src/services/ledger-accounts';
import * as ledgerImport from '../../src/services/ledger-import';
import * as openingBalance from '../../src/services/opening-balance';
import * as manual from '../../src/services/manual-entries';
import * as members from '../../src/services/members';
import { type Action, type MembershipRole, PERMISSIONS, ROLES, can, refusal } from '../../src/services/permissions';
import * as products from '../../src/services/products';
import * as purchases from '../../src/services/purchases';
import * as reports from '../../src/services/reports';
import { createResultAppropriationDraft } from '../../src/services/result-appropriation';
import { updatePartners } from '../../src/services/partners';
import { mutate } from '../../src/services/run';
import * as numbers from '../../src/services/record-numbers';
import * as sales from '../../src/services/sales-invoices';
import { removeLogo, uploadLogo } from '../../src/services/settings';
import * as vat from '../../src/services/vat-codes';
import { explainVatFinding, withdrawVatExplanation } from '../../src/services/vat-check';
import { explainFinding, withdrawExplanation } from '../../src/services/year-check';
import { closeVatSupplement } from '../../src/services/vat-supplement';
import { FIXTURE_IBAN, ingCsv } from '../helpers/bank';
import { accountId, forgetInvoicePdfs, vatCodeId } from '../helpers/db';
import { type Person, tenantWithRoles } from '../helpers/members';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { PLANNED } from '../helpers/roles';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// PLAN.md fase 12: every action with every role, through the real services.

// The real check, but it remembers what was asked.
const asked = vi.hoisted(() => ({ calls: [] as [string, string][] }));
vi.mock('../../src/services/permissions', async (original) => {
  const real = await original<typeof import('../../src/services/permissions')>();
  return { ...real, can: (role: MembershipRole, action: Action) => (asked.calls.push([role, action]), real.can(role, action)) };
});

let T: Awaited<ReturnType<typeof tenantWithRoles>>;
let cash: string;
let costs: string;
let invoiceId: string;

beforeAll(async () => {
  T = await tenantWithRoles('Rollen BV');
  const owner = T.people.owner.ctx;
  cash = await accountId(T.administrationId, '1000');
  costs = await accountId(T.administrationId, '4900');
  await completeSeller(owner);
  invoiceId = (await finalInvoice(owner, (await dutchCustomer(owner)).id)).id;
  extractorAnswers(answer());
});
afterEach(() => void (asked.calls.length = 0));
afterAll(() => closePools());

const id = () => randomUUID();
const unique = () => randomUUID().slice(0, 8);
const LINES = () => [{ ledgerAccountId: cash, amountCents: 100 }, { ledgerAccountId: costs, amountCents: -100 }];

/** The Belgian actions have their own test: belgium/roles.test.ts. */
type TestedHere = Exclude<Action, BelgianAction>;

/** For every action a call that reaches the check of the role. Mostly on something that does not exist. */
const CALLS: Record<TestedHere, (p: Person) => Promise<unknown>> = {
  'export.request': ({ ctx }) => requestExport(ctx, { kind: 'tables_csv' }),
  'sales_invoice.store_pdf': async ({ ctx }) => {
    // Kept once per invoice; without the document every role is the first to open it.
    await forgetInvoicePdfs(T.administrationId);
    const pdf = await sales.getSalesInvoicePdf(ctx, invoiceId);
    expect(pdf.documentId).not.toBeNull();
  },
  'contact.create': ({ ctx }) => contacts.createContact(ctx, { companyName: 'Nieuw' }),
  'contact.update': ({ ctx }) => contacts.updateContact(ctx, { id: id(), companyName: 'x' }),
  'contact.check_vat_id': ({ ctx }) => checkContactVatId(ctx, { contactId: id() }),
  'product.create': async ({ ctx }) => products.createProduct(ctx, { name: 'Uur', unitPriceCents: 100, vatCodeId: await vatCodeId(T.administrationId, 'V21'), revenueAccountId: await accountId(T.administrationId, '8000') }),
  'product.update': ({ ctx }) => products.updateProduct(ctx, { id: id(), name: 'x' }),
  'sales_invoice.create_draft': ({ ctx }) => sales.createSalesInvoiceDraft(ctx, { contactId: id(), lines: [] }),
  'sales_invoice.update_draft': ({ ctx }) => sales.updateSalesInvoiceDraft(ctx, { id: id(), notes: 'x' }),
  'sales_invoice.delete_draft': ({ ctx }) => sales.deleteSalesInvoiceDraft(ctx, { id: id() }),
  'sales_invoice.create_credit_note_draft': ({ ctx }) => sales.createCreditNoteDraft(ctx, { invoiceId: id() }),
  'manual_entry.create_draft': ({ ctx }) => manual.createManualEntryDraft(ctx, { date: '2026-06-01', description: 'Concept', lines: LINES() }),
  'manual_entry.update_draft': ({ ctx }) => manual.updateManualEntryDraft(ctx, { id: id(), description: 'x' }),
  'manual_entry.delete_draft': ({ ctx }) => manual.deleteManualEntryDraft(ctx, { id: id() }),
  'result_appropriation.create_draft': ({ ctx }) => createResultAppropriationDraft(ctx, { year: 2025, date: '2026-06-01' }),
  'purchase_document.request_upload': ({ ctx }) => purchases.requestDocumentUpload(ctx),
  'purchase_document.upload': ({ ctx }) => purchases.uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdfBytes(), extract: false }),
  'purchase_document.extract': ({ ctx }) => purchases.extractPurchaseDocument(ctx, { id: id() }),
  'purchase_document.update': ({ ctx }) => purchases.updatePurchaseDocumentDraft(ctx, { id: id(), description: 'x' }),
  'purchase_document.delete': ({ ctx }) => purchases.deletePurchaseDocumentDraft(ctx, { id: id() }),
  'bank_account.confirm_through': ({ ctx }) => confirmBankUpToDate(ctx, { bankAccountId: id() }),
  'bank_file.import': ({ ctx }) => bank.importBankFile(ctx, { filename: 'x.csv', bytes: new TextEncoder().encode('geen bankbestand') }),
  'purchase_mail.collect': ({ ctx }) => collectPurchaseMail(ctx),
  'budget.save': ({ ctx }) => saveBudget(ctx, { year: 2026, lines: [{ ledgerAccountId: id(), yearCents: 1200 }] }),
  'expected_payment.save': ({ ctx }) => saveExpectedPayment(ctx, { description: 'Huur', amountCents: -1, firstOn: '2099-01-01' }),
  'expected_payment.delete': ({ ctx }) => deleteExpectedPayment(ctx, { id: id() }),
  'recurring_invoice.save': ({ ctx }) => createRecurringInvoice(ctx, { invoiceId: id(), intervalMonths: 1, nextDate: '2099-01-01' }),
  'recurring_invoice.prepare': ({ ctx }) => prepareRecurringInvoices(ctx),
  'payment_file.create': ({ ctx }) => createPaymentFile(ctx, { bankAccountId: id(), executionDate: '2099-01-01', items: [{ documentId: id(), amountCents: 1 }] }),
  'payment_file.withdraw': ({ ctx }) => withdrawPaymentFile(ctx, { id: id() }),
  'payment_document.attach': ({ ctx }) => attachPaymentDocument(ctx, { id: id(), filename: 'bon.pdf', bytes: new TextEncoder().encode('%PDF-1.4 een bon') }),
  'payment_document.detach': ({ ctx }) => detachPaymentDocument(ctx, { id: id() }),
  'purchase_document.book': ({ ctx }) => purchases.bookPurchaseDocument(ctx, { id: id() }),
  'purchase_document.private_payment': ({ ctx }) => purchases.registerPrivatePayment(ctx, { id: id() }),
  'purchase_document.reverse_private_payment': ({ ctx }) => purchases.reversePrivatePayment(ctx, { id: id(), date: '2026-06-01' }),
  'purchase_document.reverse': ({ ctx }) => purchases.reversePurchaseDocument(ctx, { id: id(), date: '2026-06-01' }),
  'bank_transaction.book': ({ ctx }) => bank.bookBankTransaction(ctx, { id: id(), booking: { type: 'private' } }),
  'bank_transaction.reverse': ({ ctx }) => bank.reverseBankBooking(ctx, { id: id() }),
  'bank_transaction.mark_duplicate': ({ ctx }) => bank.markBankTransactionDuplicate(ctx, { id: id(), duplicateOfId: id() }),
  'bank_transaction.unmark_duplicate': ({ ctx }) => bank.unmarkBankTransactionDuplicate(ctx, { id: id() }),
  'bank_transaction.confirm_proposals': ({ ctx }) => bank.confirmRuleProposals(ctx),
  'entry_document.attach': ({ ctx }) => entryDocuments.attachEntryDocument(ctx, { target: { bankTransactionId: id() }, filename: 'brief.pdf', bytes: pdfBytes() }),
  'entry_document.remove': ({ ctx }) => entryDocuments.removeEntryDocument(ctx, { id: id() }),
  'booking_rule.create': ({ ctx }) => bank.createBookingRule(ctx, { name: 'Regel', matchField: 'description', matchOperator: 'contains', matchValue: unique(), action: 'private' }),
  'booking_rule.update': ({ ctx }) => bank.updateBookingRule(ctx, { id: id(), name: 'x' }),
  'booking_rule.delete': ({ ctx }) => bank.deleteBookingRule(ctx, { id: id() }),
  'booking_rule.dismiss_suggestion': ({ ctx }) => dismissRuleSuggestion(ctx, { matchField: 'counterparty_name', matchValue: unique(), direction: 'out' }),
  'sales_invoice.finalize': ({ ctx }) => sales.finalizeSalesInvoice(ctx, { id: id() }),
  'sales_invoice.mail': ({ ctx }) => mails.mailInvoice(ctx, { invoiceId: id(), to: 'klant@example.test', subject: 'x', body: 'x', sequenceNo: 1 }),
  'manual_entry.post': ({ ctx }) => manual.postManualEntry(ctx, { id: id() }),
  'manual_entry.reverse': ({ ctx }) => manual.reverseManualEntry(ctx, { id: id(), date: '2026-06-01' }),
  'journal_entry.post': ({ ctx }) => journal.postJournalEntry(ctx, { date: '2026-06-01', description: 'Post', lines: LINES() }),
  'journal_entry.reverse': ({ ctx }) => journal.reverseJournalEntry(ctx, { entryId: id(), date: '2026-06-01' }),
  'vat_quarter.close': ({ ctx }) => closing.closeVatQuarter(ctx, { year: 2024, quarter: 1 }),
  'vat_supplement.close': ({ ctx }) => closeVatSupplement(ctx, { year: 2024, quarter: 1 }),
  'vat_return.set_filed_on': ({ ctx }) => closing.setVatReturnFiledOn(ctx, { vatReturnId: id(), filedOn: '2026-06-01' }),
  'fiscal_year.close': ({ ctx }) => closing.closeFiscalYear(ctx, { year: 2023 }),
  'ledger_file.upload': ({ ctx }) => ledgerImport.uploadLedgerFile(ctx, { filename: 'x.xaf', bytes: new TextEncoder().encode('geen auditfile') }),
  'ledger_import.confirm': ({ ctx }) => ledgerImport.confirmLedgerImport(ctx, { documentId: id(), accountMapping: {}, vatCodeMapping: {} }),
  'opening_balance.confirm': ({ ctx }) => openingBalance.confirmOpeningBalance(ctx, { startYear: 2026, balances: [] }),
  'ledger_account.create': ({ ctx }) => accounts.createLedgerAccount(ctx, { code: String(4300 + ROLES.length + Math.floor(Math.random() * 90)), name: 'Extra', type: 'expense' }),
  'ledger_account.update': ({ ctx }) => accounts.updateLedgerAccount(ctx, { id: id(), name: 'x' }),
  'ledger_account.delete': ({ ctx }) => accounts.deleteLedgerAccount(ctx, { id: id() }),
  'vat_code.create': ({ ctx }) => vat.createVatCode(ctx, { code: `X${unique()}`.toUpperCase().slice(0, 8), name: 'x', direction: 'purchase', rateBps: 0, mechanism: 'none' }),
  'vat_code.update': ({ ctx }) => vat.updateVatCode(ctx, { id: id(), name: 'x' }),
  'bank_account.create': ({ ctx }) => bank.createBankAccount(ctx, { iban: 'geen iban', name: 'x' }),
  'bank_account.update': ({ ctx }) => bank.updateBankAccount(ctx, { id: id(), name: 'x' }),
  'year_check.explain': ({ ctx }) => explainFinding(ctx, { year: 2026, key: 'niets', fingerprint: '', reason: 'Klopt zo' }),
  'year_check.withdraw': ({ ctx }) => withdrawExplanation(ctx, { year: 2026, key: 'niets' }),
  'vat_check.explain': ({ ctx }) => explainVatFinding(ctx, { year: 2026, key: 'vat_check:niets', fingerprint: '', reason: 'Klopt zo' }),
  'vat_check.withdraw': ({ ctx }) => withdrawVatExplanation(ctx, { year: 2026, key: 'vat_check:niets' }),
  'administration.update': ({ ctx }) => admin.updateAdministration(ctx, { city: 'Gouda' }),
  'administration.upload_logo': ({ ctx }) => uploadLogo(ctx, { filename: 'logo.png', mimeType: 'image/png', bytes: PNG }),
  'administration.remove_logo': ({ ctx }) => removeLogo(ctx),
  'administration.invoice_numbering': ({ ctx }) => sales.setInvoiceNumbering(ctx, { format: '{jjjj}-{nnnn}' }),
  'administration.record_numbering': ({ ctx }) => numbers.setRecordNumbering(ctx, { kind: 'product', enabled: true, prefix: 'P', start: '001' }),
  'administration.number_existing': ({ ctx }) => numbers.numberExisting(ctx, { kind: 'product' }),
  'administration.mail_texts': ({ ctx }) => mails.restoreMailTemplate(ctx, { kind: 'invoice', language: 'nl' }),
  'partner.update': ({ ctx }) => updatePartners(ctx, { partners: [] }),
  'administration.onboard': ({ ctx }) => admin.completeOnboarding(ctx, { legalForm: 'sole_proprietorship' }),
  'ai_settings.save': ({ ctx }) => saveAiSettings(ctx, { provider: 'local' }),
  'ai_settings.remove': ({ ctx }) => removeAiSettings(ctx),
  'mail_account.connect': ({ ctx }) => connectGmail(ctx, { email: 'x@example.test', password: 'abcdefghijklmnop' }),
  'mail_account.disconnect': ({ ctx }) => disconnectMailAccount(ctx, { id: id() }),
  'mail_settings.save': ({ ctx }) => saveSender(ctx, { accountId: null }),
  'member.invite': ({ ctx, session }) => members.inviteMember(ctx, session, { name: 'Nieuw', email: `${unique()}@example.test`, role: 'viewer' }),
  'member.revoke_invitation': ({ ctx, session }) => members.revokeInvitation(ctx, session, { id: id() }),
  'member.change_role': ({ ctx, session }) => members.changeMemberRole(ctx, session, { userId: 'niemand', role: 'viewer' }),
  'member.remove': ({ ctx, session }) => members.removeMember(ctx, session, { userId: 'niemand' }),
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('permissions.ts', () => {
  it('has exactly the actions of the plan, with the same answer for every role', () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual(Object.keys(PLANNED).sort());
    for (const action of Object.keys(PLANNED) as Action[]) for (const role of ROLES) expect([action, role, can(role, action)]).toEqual([action, role, PLANNED[action][role]]);
  });

  it('has exactly the actions the services know', () => {
    const dir = path.resolve(import.meta.dirname, '../../src/services');
    const used = new Set<string>();
    for (const file of readdirSync(dir)) {
      // The folder belgium has its own test.
      if (!file.endsWith('.ts') || file === 'permissions.ts' || file === 'audit-log.ts') continue;
      const code = readFileSync(path.join(dir, file), 'utf8');
      const calls = code.match(/\bmutate(<[^(]*>)?\(/g)?.length ?? 0;
      const named = [...code.matchAll(/\bmutate(?:<[^(]*>)?\(ctx, \{ action(?:: '([a-z_]+\.[a-z_]+)')?,/g)];
      // run.ts defines it. Every other call names its action on the same line, or passes on the constant.
      if (file !== 'run.ts') expect([file, named.length]).toEqual([file, calls]);
      for (const m of named) if (m[1]) used.add(m[1]);
      for (const m of code.matchAll(/const action = '([a-z_]+\.[a-z_]+)'/g)) used.add(m[1]!);
      for (const m of code.matchAll(/requirePermission\(ctx, '([^']+)'\)/g)) expect(Object.keys(PERMISSIONS)).toContain(m[1]);
    }
    expect([...used].sort()).toEqual(Object.keys(PERMISSIONS).filter((a) => !Object.hasOwn(BELGIAN_PERMISSIONS, a)).sort());
  });

  it('refuses an action or role it does not know, for the owner too', async () => {
    for (const unknown of ['contact.destroy', 'constructor', '__proto__', '']) expect(can('owner', unknown as Action), unknown).toBe(false);
    for (const role of ['admin', '', 'Owner']) expect(can(role as MembershipRole, 'export.request'), role).toBe(false);
    let ran = false;
    const call = mutate(T.people.owner.ctx, { action: 'contact.destroy' as Action, entityType: 'contact', input: {} }, async () => ((ran = true), { result: null }));
    await expect(call).rejects.toMatchObject({ code: 'forbidden' });
    expect(ran).toBe(false);
  });
});

describe.each(ROLES)('as %s', (role) => {
  it.each(Object.keys(CALLS) as TestedHere[])('%s', async (action) => {
    const outcome = await CALLS[action](T.people[role]).then(
      () => null,
      (e: unknown) => e,
    );
    if (outcome !== null && !(outcome instanceof ServiceError)) throw outcome;
    // The service asked about this action, for this role.
    expect(asked.calls).toContainEqual([role, action]);
    if (PLANNED[action][role]) expect(outcome?.code).not.toBe('forbidden');
    else expect(outcome).toMatchObject({ code: 'forbidden', message: refusal(action) });
  });

  it('sees everything', async () => {
    const { ctx } = T.people[role];
    expect((await admin.getAdministration(ctx)).id).toBe(T.administrationId);
    expect((await sales.getSalesInvoice(ctx, invoiceId)).id).toBe(invoiceId);
    expect((await reports.searchJournalEntries(ctx)).items.length).toBeGreaterThan(0);
    expect((await reports.getBalanceSheet(ctx, { date: '2026-12-31' })).date).toBe('2026-12-31');
  });
});

describe('a bank file for an account that is not known yet', () => {
  it('is refused for who may not add an account, and nothing is stored', async () => {
    const { people } = await tenantWithRoles('Bank BV');
    const file = () => ({ filename: 'bank.csv', bytes: ingCsv(FIXTURE_IBAN, [{ date: '2026-06-01', amountCents: 1000, name: 'Iemand' }]) });
    await expect(bank.importBankFile(people.preparer.ctx, file())).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('nog niet bekend') });
    expect((await bank.listBankAccounts(people.preparer.ctx)).items).toEqual([]);
    expect(await bank.importBankFile(people.bookkeeper.ctx, file())).toBeTruthy();
    // Once it is there, uploading is enough.
    expect(await bank.importBankFile(people.preparer.ctx, { filename: 'bank2.csv', bytes: ingCsv(FIXTURE_IBAN, [{ date: '2026-06-02', amountCents: 500, name: 'Ander' }], 101000) })).toBeTruthy();
    expect((await bank.listBankTransactions(people.viewer.ctx)).items).toHaveLength(2);
  });
});
