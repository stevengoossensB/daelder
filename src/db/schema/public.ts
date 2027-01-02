import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check, index,
  date,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AccrualDirection } from '../../core/belgium/accruals';
import type { CarFuel } from '../../core/belgium/cars';
import type { LoanMethod } from '../../core/belgium/loans';
import type { CapitalModel } from '../../core/belgium/nbb-rubrics';
import type { PeppolEnvironment, PeppolStatus } from '../../core/belgium/peppol';
import type { FirstYearRule } from '../../core/belgium/fixed-assets';
import type { BookkeepingCountry } from '../../core/countries';
import type { ExtraLanguage, InvoiceLanguage } from '../../core/invoice-language';
import type { MailFailure, MailKind, MailStatus } from '../../core/invoice-mail';
import type { ReminderKind } from '../../core/payment-reminder';
import type { LegalForm } from '../../core/legal-forms';
import type { PartnerRole } from '../../core/partners';
import type { VatPeriod } from '../../core/vat-period';
import { users } from './auth';

// Conventions (PLAN.md 5): uuidv7 ids, administration_id on every table, money as bigint cents,
// UNIQUE (administration_id, id) and composite foreign keys so references stay inside a tenant.
// RLS, grants and triggers live in hand-written SQL migrations.

const id = () => uuid('id').primaryKey().default(sql`uuidv7()`);
const administrationId = () =>
  uuid('administration_id')
    .notNull()
    .references(() => administrations.id);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const money = (name: string) => bigint(name, { mode: 'number' });

export const administrations = pgTable(
  'administrations',
  {
    id: id(),
    name: text('name').notNull(),
    legalName: text('legal_name'),
    addressLine1: text('address_line1'),
    addressLine2: text('address_line2'),
    postalCode: text('postal_code'),
    city: text('city'),
    countryCode: text('country_code').notNull().default('NL'),
    /** Whose bookkeeping and VAT rules apply (BE1); countryCode is only the address. Fixed after the first booking. */
    bookkeepingCountry: text('bookkeeping_country').$type<BookkeepingCountry>().notNull().default('NL'),
    kvkNumber: text('kvk_number'),
    /** Belgium: ten digits (BE9). */
    enterpriseNumber: text('enterprise_number'),
    vatId: text('vat_id'),
    iban: text('iban'),
    /** Printed with the IBAN on invoices to another country (B194). */
    bic: text('bic'),
    bankName: text('bank_name'),
    email: text('email'),
    phone: text('phone'),
    logoDocumentId: uuid('logo_document_id'),
    invoiceNumberFormat: text('invoice_number_format').notNull().default('{jjjj}-{nnnn}'),
    defaultPaymentTermDays: integer('default_payment_term_days').notNull().default(14),
    invoiceFooter: text('invoice_footer'),
    /** Next to Dutch, which is always on (B215). */
    invoiceLanguages: text('invoice_languages').array().$type<ExtraLanguage[]>().notNull().default(sql`'{}'`),
    /** Per other language; without one it prints invoiceFooter. Kept when the language is turned off. */
    invoiceFooters: jsonb('invoice_footers').$type<Partial<Record<ExtraLanguage, string>>>().notNull().default({}),
    /** Numbers of customers and products (B197); without a first number they get none. */
    customerNumberPrefix: text('customer_number_prefix').notNull().default('K'),
    customerNumberStart: text('customer_number_start'),
    productNumberPrefix: text('product_number_prefix').notNull().default('P'),
    productNumberStart: text('product_number_start'),
    customerNumberOnInvoice: boolean('customer_number_on_invoice').notNull().default(false),
    /** Print a SEPA QR code on final invoices (B193). */
    paymentQr: boolean('payment_qr').notNull().default(false),
    /** The fixed link to pay online, with fields that are filled in per invoice (B223). */
    paymentLink: text('payment_link'),
    vatPeriod: text('vat_period').$type<VatPeriod>().notNull().default('quarter'),
    korEnabled: boolean('kor_enabled').notNull().default(false),
    bookkeepingStartDate: date('bookkeeping_start_date'),
    legalForm: text('legal_form').$type<LegalForm>().notNull().default('sole_proprietorship'),
    /** When the owner finished the first setup; null shows the onboarding. */
    onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check('administrations_number_start_check', sql`(${t.customerNumberStart} is null or ${t.customerNumberStart} ~ '^[0-9]{1,9}$') and (${t.productNumberStart} is null or ${t.productNumberStart} ~ '^[0-9]{1,9}$')`),
    // Belgium: per quarter or per month (docs/beslissingen-belgie.md BE5).
    check('administrations_vat_period_check', sql`(${t.bookkeepingCountry} = 'NL' and ${t.vatPeriod} in ('quarter', 'none')) or (${t.bookkeepingCountry} = 'BE' and ${t.vatPeriod} in ('quarter', 'month'))`),
    // B22: KOR is not supported in v1.
    check('administrations_kor_check', sql`${t.korEnabled} = false`),
    // Another legal form needs its own ledger schema and year closing first (B70). The same list as SUPPORTED_LEGAL_FORMS.
    // Belgium has one for the company (BE7).
    check('administrations_legal_form_check', sql`(${t.bookkeepingCountry} = 'NL' and ${t.legalForm} in ('sole_proprietorship', 'partnership', 'private_limited', 'foundation_or_association')) or (${t.bookkeepingCountry} = 'BE' and ${t.legalForm} in ('sole_proprietorship', 'company'))`),
    check('administrations_bookkeeping_country_check', sql`${t.bookkeepingCountry} in ('NL', 'BE')`),
    check('administrations_enterprise_number_check', sql`${t.enterpriseNumber} is null or ${t.enterpriseNumber} ~ '^[01][0-9]{9}$'`),
    check('administrations_payment_term_check', sql`${t.defaultPaymentTermDays} between 0 and 365`),
    check('administrations_invoice_languages_check', sql`array_to_string(${t.invoiceLanguages}, ',', '?') ~ '^([a-z]{2}(,[a-z]{2})*)?$' and not ('nl' = any(${t.invoiceLanguages}))`),
    check('administrations_invoice_footers_check', sql`jsonb_typeof(${t.invoiceFooters}) = 'object'`),
    check('administrations_payment_link_check', sql`${t.paymentLink} ~* '^https://' and length(${t.paymentLink}) <= 1000`),
    check('administrations_country_check', sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
  ],
);

export const memberships = pgTable(
  'memberships',
  {
    administrationId: administrationId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.administrationId, t.userId] }),
    check('memberships_role_check', sql`${t.role} in ('owner', 'bookkeeper', 'preparer', 'viewer')`),
  ],
);

/** Administrations nothing can be changed in (0023_read_only.sql). Only the owner role writes this: scripts/read-only.ts. */
export const readOnlyAdministrations = pgTable('read_only_administrations', {
  administrationId: uuid('administration_id')
    .primaryKey()
    .references(() => administrations.id),
  since: timestamp('since', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * What was mailed to a customer about a final invoice or credit note (0032_invoice_emails.sql). Stored as `sending`
 * before it goes out, gets its result once and never changes after that.
 */
export const invoiceEmails = pgTable(
  'invoice_emails',
  {
    id: id(),
    administrationId: administrationId(),
    salesInvoiceId: uuid('sales_invoice_id').notNull(),
    /** 1, 2, 3 for one invoice. A mail goes out for the number its screen showed, so two tabs never send two. */
    sequenceNo: integer('sequence_no').notNull(),
    kind: text('kind').$type<MailKind>().notNull(),
    recipient: text('recipient').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    /** The stored PDF that went along. */
    documentId: uuid('document_id').notNull(),
    /** The e-invoice (UBL) went along too: only in a Belgian administration (BE66, migrations-belgium/0021). */
    withEInvoice: boolean('with_e_invoice').notNull().default(false),
    /** 1 for the first reminder, null for a mail that is none (BE78, migrations-belgium/0030). */
    reminderNo: integer('reminder_no'),
    status: text('status').$type<MailStatus>().notNull().default('sending'),
    failure: text('failure').$type<MailFailure>(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    unique('invoice_emails_administration_id_id_key').on(t.administrationId, t.id),
    unique('invoice_emails_sequence_key').on(t.administrationId, t.salesInvoiceId, t.sequenceNo),
    uniqueIndex('invoice_emails_one_sending_key').on(t.administrationId, t.salesInvoiceId).where(sql`${t.status} = 'sending'`),
    index('invoice_emails_created_at_idx').on(t.administrationId, t.createdAt),
    foreignKey({ name: 'invoice_emails_sales_invoice_fk', columns: [t.administrationId, t.salesInvoiceId], foreignColumns: [salesInvoices.administrationId, salesInvoices.id] }),
    foreignKey({ name: 'invoice_emails_document_fk', columns: [t.administrationId, t.documentId], foreignColumns: [documents.administrationId, documents.id] }),
    check('invoice_emails_sequence_check', sql`${t.sequenceNo} >= 1`),
    check('invoice_emails_kind_check', sql`${t.kind} in ('invoice', 'credit_note')`),
    check('invoice_emails_recipient_check', sql`length(${t.recipient}) between 3 and 320 and ${t.recipient} !~ '[[:space:][:cntrl:],;<>"]'`),
    check('invoice_emails_subject_check', sql`length(btrim(${t.subject})) between 1 and 200 and ${t.subject} !~ '[[:cntrl:]]'`),
    check('invoice_emails_body_check', sql`length(btrim(${t.body})) between 1 and 5000`),
    check('invoice_emails_status_check', sql`${t.status} in ('sending', 'sent', 'failed', 'unknown')`),
    check('invoice_emails_failure_check', sql`${t.failure} in ('connection', 'tls', 'login', 'sender', 'recipient', 'refused', 'interrupted')`),
    check('invoice_emails_result_check', sql`(${t.status} = 'sending') = (${t.finishedAt} is null) and (${t.status} in ('failed', 'unknown')) = (${t.failure} is not null)`),
  ],
);

/** An own text for a mail; without a row the standard text of src/core/invoice-mail.ts applies. */
export const invoiceEmailTexts = pgTable(
  'invoice_email_texts',
  {
    administrationId: administrationId(),
    kind: text('kind').$type<MailKind>().notNull(),
    language: text('language').$type<InvoiceLanguage>().notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.administrationId, t.kind, t.language] }),
    check('invoice_email_texts_kind_check', sql`${t.kind} in ('invoice', 'credit_note')`),
    check('invoice_email_texts_language_check', sql`${t.language} ~ '^[a-z]{2}$'`),
    check('invoice_email_texts_subject_check', sql`length(btrim(${t.subject})) between 1 and 200 and ${t.subject} !~ '[[:cntrl:]]'`),
    check('invoice_email_texts_body_check', sql`length(btrim(${t.body})) between 1 and 5000`),
  ],
);

/** What is left of a deleted administration (0024_delete_administration.sql). Only the owner role writes this: scripts/delete-administration.ts. */
export const deletedAdministrations = pgTable('deleted_administrations', {
  administrationId: uuid('administration_id').primaryKey(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
  /** The transaction that deleted it; the triggers let only that one through. */
  deletedXact: bigint('deleted_xact', { mode: 'bigint' }).notNull().default(sql`(pg_current_xact_id()::text)::bigint`),
  /** Null while its files may still be in the document storage. */
  filesDeletedAt: timestamp('files_deleted_at', { withTimezone: true }),
});

/** What the management link carried out (0025_management.sql), written by its functions only. Stays when the administration is deleted. */
export const managementCommands = pgTable(
  'management_commands',
  {
    key: text('key').primaryKey(),
    administrationId: uuid('administration_id').notNull(),
    command: text('command').notNull(),
    createdAt: createdAt(),
    /** What the command answered: read-only since, or deleted at. */
    resultAt: timestamp('result_at', { withTimezone: true }),
  },
  (t) => [
    index('management_commands_administration_idx').on(t.administrationId, t.command),
    check('management_commands_key_check', sql`${t.key} ~ '^[A-Za-z0-9_-]{16,100}$'`),
    check('management_commands_command_check', sql`${t.command} in ('create', 'read_only_on', 'read_only_off', 'delete')`),
  ],
);

/** Written by the functions of 0018_access.sql and 0025_management.sql only; the token itself is never stored. */
export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    administrationId: administrationId(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull(),
    /** Null for a start link: that comes from the management link, not from somebody in the app. */
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedByUserId: text('accepted_by_user_id'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** The app sent the link itself, so whoever uses it can read the mail of this address. */
    mailed: boolean('mailed').notNull().default(false),
  },
  (t) => [
    unique('invitations_administration_id_id_key').on(t.administrationId, t.id),
    unique('invitations_token_hash_key').on(t.tokenHash),
    check('invitations_role_check', sql`${t.role} in ('owner', 'bookkeeper', 'preparer', 'viewer')`),
    check('invitations_start_link_check', sql`(${t.role} = 'owner') = (${t.createdByUserId} is null)`),
    check('invitations_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check('invitations_name_check', sql`length(btrim(${t.name})) between 1 and 200 and ${t.name} !~ '[[:cntrl:]]'`),
    check('invitations_email_check', sql`length(${t.email}) between 3 and 320 and ${t.email} = lower(btrim(${t.email}))`),
    check('invitations_accepted_check', sql`(${t.acceptedAt} is null) = (${t.acceptedByUserId} is null) and (${t.acceptedAt} is null or ${t.revokedAt} is null)`),
  ],
);

export const vatCodes = pgTable(
  'vat_codes',
  {
    id: id(),
    administrationId: administrationId(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    direction: text('direction').notNull(),
    rateBps: integer('rate_bps').notNull(),
    mechanism: text('mechanism').notNull(),
    baseRubric: text('base_rubric'),
    vatRubric: text('vat_rubric'),
    deductionRubric: text('deduction_rubric'),
    /** The deductible part of the VAT; less than everything only in Belgium (BE4). */
    deductibleBps: integer('deductible_bps').notNull().default(10000),
    periodBasis: text('period_basis').notNull().default('invoice_date'),
    requiresCustomerVatId: boolean('requires_customer_vat_id').notNull().default(false),
    invoiceNote: text('invoice_note'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('vat_codes_administration_id_id_key').on(t.administrationId, t.id),
    unique('vat_codes_administration_id_code_key').on(t.administrationId, t.code),
    check('vat_codes_direction_check', sql`${t.direction} in ('sales', 'purchase')`),
    check('vat_codes_mechanism_check', sql`${t.mechanism} in ('charged', 'reverse_charge', 'none')`),
    check('vat_codes_rate_check', sql`${t.rateBps} between 0 and 10000`),
    check('vat_codes_period_basis_check', sql`${t.periodBasis} in ('invoice_date', 'delivery_date')`),
    // Same rules as validateVatCodeDef in src/core/vat-validation.ts (the Netherlands) and
    // validateBelgianVatCodeDef in src/core/belgium/vat-validation.ts. A trigger ties them to the country.
    // What reverse charge needs on a Dutch invoice is only checked there (B235).
    check(
      'vat_codes_mapping_check',
      // coalesce: a NULL comparison must not let a row pass the check.
      sql`coalesce((${t.deductibleBps} = 10000 and ((${t.direction} = 'sales' and ${t.deductionRubric} is null and ${t.mechanism} <> 'reverse_charge'
          and (${t.baseRubric} is null or ${t.baseRubric} in ('1a','1b','1c','1d','1e','3a','3b','3c'))
          and ((${t.mechanism} = 'charged' and ${t.rateBps} > 0 and ${t.vatRubric} in ('1a','1b','1c','1d') and ${t.baseRubric} = ${t.vatRubric})
               or (${t.mechanism} = 'none' and ${t.vatRubric} is null)))
        or (${t.direction} = 'purchase' and (
             (${t.mechanism} = 'charged' and ${t.rateBps} > 0 and ${t.baseRubric} is null and ${t.vatRubric} is null and ${t.deductionRubric} = '5b')
          or (${t.mechanism} = 'reverse_charge' and ${t.baseRubric} in ('2a','4a','4b') and ${t.vatRubric} = ${t.baseRubric} and ${t.deductionRubric} = '5b')
          or (${t.mechanism} = 'none' and ${t.baseRubric} is null and ${t.vatRubric} is null and ${t.deductionRubric} is null)))))
        or (${t.direction} = 'sales' and ${t.deductionRubric} is null and ${t.deductibleBps} = 10000 and (
             (${t.mechanism} = 'charged' and ${t.vatRubric} = '54' and (${t.rateBps}, ${t.baseRubric}) in ((600, '01'), (1200, '02'), (2100, '03')))
          or (${t.mechanism} = 'none' and ${t.vatRubric} is null and (${t.baseRubric} is null or ${t.baseRubric} in ('00','44','45','46','47')))))
        or (${t.direction} = 'purchase' and ${t.deductibleBps} between 0 and 10000 and (
             (${t.mechanism} = 'charged' and ${t.rateBps} > 0 and ${t.baseRubric} = 'IN' and ${t.vatRubric} is null and ${t.deductionRubric} = '59')
          or (${t.mechanism} = 'reverse_charge' and (${t.baseRubric}, ${t.vatRubric}) in (('86', '55'), ('87', '56'), ('87', '57'), ('88', '55')) and ${t.deductionRubric} = '59')
          or (${t.mechanism} = 'none' and ${t.deductibleBps} = 10000 and (${t.baseRubric} is null or ${t.baseRubric} = 'IN') and ${t.vatRubric} is null and ${t.deductionRubric} is null))), false)`,
    ),
  ],
);

/** The partners of a vof or maatschap (0019): at commit two to nine, together 100%, each with four ledger accounts. */
export const partners = pgTable(
  'partners',
  {
    id: id(),
    administrationId: administrationId(),
    name: text('name').notNull(),
    /** 1 to 9, fixed: the key after P when processing bank transactions, and part of the account codes. */
    position: integer('position').notNull(),
    /** Parts per million: 1,000,000 is 100%. */
    profitSharePpm: integer('profit_share_ppm').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('partners_administration_id_id_key').on(t.administrationId, t.id),
    unique('partners_administration_id_position_key').on(t.administrationId, t.position),
    uniqueIndex('partners_name_key').on(t.administrationId, sql`lower(btrim(${t.name}))`),
    check('partners_name_check', sql`length(btrim(${t.name})) between 1 and 100 and ${t.name} !~ '[[:cntrl:]]'`),
    check('partners_position_check', sql`${t.position} between 1 and 9`),
    check('partners_profit_share_check', sql`${t.profitSharePpm} between 0 and 1000000`),
  ],
);

export const ledgerAccounts = pgTable(
  'ledger_accounts',
  {
    id: id(),
    administrationId: administrationId(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    systemRole: text('system_role'),
    /** Whether closing a fiscal year brings the account to 0. Fixed once it has journal lines (0015). */
    closesAtYearEnd: boolean('closes_at_year_end').notNull(),
    /** The partner the account belongs to, and what it is for them. Fixed (0019). */
    partnerId: uuid('partner_id'),
    partnerRole: text('partner_role').$type<PartnerRole>(),
    defaultVatCodeId: uuid('default_vat_code_id'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ledger_accounts_administration_id_id_key').on(t.administrationId, t.id),
    unique('ledger_accounts_administration_id_code_key').on(t.administrationId, t.code),
    unique('ledger_accounts_administration_id_system_role_key').on(t.administrationId, t.systemRole),
    foreignKey({
      name: 'ledger_accounts_default_vat_code_fk',
      columns: [t.administrationId, t.defaultVatCodeId],
      foreignColumns: [vatCodes.administrationId, vatCodes.id],
    }),
    unique('ledger_accounts_partner_role_key').on(t.administrationId, t.partnerId, t.partnerRole),
    foreignKey({ name: 'ledger_accounts_partner_fk', columns: [t.administrationId, t.partnerId], foreignColumns: [partners.administrationId, partners.id] }),
    check(
      'ledger_accounts_partner_check',
      sql`case when ${t.partnerId} is null then ${t.partnerRole} is null
            else ${t.partnerRole} is not null and ${t.partnerRole} in ('capital', 'deposits', 'withdrawals', 'income_tax')
              and ${t.type} = 'equity' and ${t.systemRole} is null and ${t.archivedAt} is null and ${t.closesAtYearEnd} = (${t.partnerRole} <> 'capital') end`,
    ),
    check('ledger_accounts_type_check', sql`${t.type} in ('asset', 'liability', 'equity', 'revenue', 'expense')`),
    check(
      'ledger_accounts_system_role_check',
      sql`${t.systemRole} is null or ${t.systemRole} in ('debtors','creditors','vat_receivable','vat_payable','vat_settlement','equity','private_deposits','private_withdrawals','transfers','suspense','payment_differences','fx_differences','vat_rounding','other_reserves','shareholder_current_account','group_current_account','corporate_tax_payable','dividend_payable','dividend_tax_payable','corporate_income_tax','advances_payable')`,
    ),
    check(
      'ledger_accounts_closes_at_year_end_check',
      sql`case when ${t.type} in ('revenue', 'expense') then ${t.closesAtYearEnd}
            when ${t.type} = 'equity' then ${t.systemRole} is distinct from 'equity' or not ${t.closesAtYearEnd}
            else not ${t.closesAtYearEnd} end`,
    ),
    check('ledger_accounts_equity_role_check', sql`${t.type} = 'equity' or ${t.systemRole} is null or ${t.systemRole} not in ('equity', 'private_deposits', 'private_withdrawals')`),
    check(
      'ledger_accounts_private_limited_role_check',
      sql`case when ${t.systemRole} = 'other_reserves' then ${t.type} = 'equity' and not ${t.closesAtYearEnd}
            when ${t.systemRole} in ('shareholder_current_account','group_current_account','corporate_tax_payable','dividend_payable','dividend_tax_payable') then ${t.type} = 'liability'
            when ${t.systemRole} = 'corporate_income_tax' then ${t.type} = 'expense'
            else true end`,
    ),
    check('ledger_accounts_advances_role_check', sql`${t.systemRole} is distinct from 'advances_payable' or ${t.type} = 'liability'`),
    check('ledger_accounts_code_check', sql`${t.code} ~ '^[0-9A-Za-z.-]{1,10}$'`),
    check('ledger_accounts_system_role_not_archived', sql`${t.systemRole} is null or ${t.archivedAt} is null`),
  ],
);

export const numberSequences = pgTable(
  'number_sequences',
  {
    administrationId: administrationId(),
    kind: text('kind').notNull(),
    seriesKey: text('series_key').notNull(),
    nextValue: bigint('next_value', { mode: 'number' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.administrationId, t.kind, t.seriesKey] }),
    check('number_sequences_kind_check', sql`${t.kind} in ('sales_invoice', 'journal_entry', 'customer', 'product')`),
    check('number_sequences_next_value_check', sql`${t.nextValue} >= 1`),
  ],
);

export const journalEntries = pgTable(
  'journal_entries',
  {
    id: id(),
    administrationId: administrationId(),
    entryNo: bigint('entry_no', { mode: 'number' }).notNull(),
    date: date('date').notNull(),
    vatDate: date('vat_date').notNull(),
    description: text('description').notNull(),
    sourceType: text('source_type').notNull(),
    reversesEntryId: uuid('reverses_entry_id'),
    salesInvoiceId: uuid('sales_invoice_id'),
    purchaseDocumentId: uuid('purchase_document_id'),
    bankTransactionId: uuid('bank_transaction_id'),
    manualEntryId: uuid('manual_entry_id'),
    vatReturnId: uuid('vat_return_id'),
    fiscalYearClosingId: uuid('fiscal_year_closing_id'),
    ledgerImportId: uuid('ledger_import_id'),
    createdByUserId: text('created_by_user_id'),
    createdVia: text('created_via').notNull(),
    // Transaction that created the entry: lines can only be added in that same transaction.
    createdXact: bigint('created_xact', { mode: 'number' })
      .notNull()
      .default(sql`(pg_current_xact_id()::text)::bigint`),
    createdAt: createdAt(),
  },
  (t) => [
    unique('journal_entries_administration_id_id_key').on(t.administrationId, t.id),
    unique('journal_entries_administration_id_entry_no_key').on(t.administrationId, t.entryNo),
    unique('journal_entries_reverses_entry_id_key').on(t.administrationId, t.reversesEntryId),
    foreignKey({
      name: 'journal_entries_reverses_fk',
      columns: [t.administrationId, t.reversesEntryId],
      foreignColumns: [t.administrationId, t.id],
    }),
    check(
      'journal_entries_source_type_check',
      sql`${t.sourceType} in ('sales_invoice','purchase_document','bank_transaction','private_payment','manual','vat_return','year_close','opening_balance','ledger_import')`,
    ),
    check('journal_entries_created_via_check', sql`${t.createdVia} in ('ui', 'mcp', 'system')`),
    check('journal_entries_description_check', sql`length(${t.description}) between 1 and 500`),
  ],
);

export const journalLines = pgTable(
  'journal_lines',
  {
    id: id(),
    administrationId: administrationId(),
    entryId: uuid('entry_id').notNull(),
    lineNo: integer('line_no').notNull(),
    ledgerAccountId: uuid('ledger_account_id').notNull(),
    amountCents: money('amount_cents').notNull(),
    description: text('description'),
    vatCodeId: uuid('vat_code_id'),
    vatRubric: text('vat_rubric'),
    vatComponent: text('vat_component'),
    contactId: uuid('contact_id'),
    salesInvoiceId: uuid('sales_invoice_id'),
    purchaseDocumentId: uuid('purchase_document_id'),
    // On a line of a manual entry whose VAT code needs it: the VAT id of the contact when the entry was posted (0049).
    customerVatId: text('customer_vat_id'),
  },
  (t) => [
    unique('journal_lines_administration_id_id_key').on(t.administrationId, t.id),
    unique('journal_lines_entry_id_line_no_key').on(t.entryId, t.lineNo),
    foreignKey({
      name: 'journal_lines_entry_fk',
      columns: [t.administrationId, t.entryId],
      foreignColumns: [journalEntries.administrationId, journalEntries.id],
    }),
    foreignKey({
      name: 'journal_lines_ledger_account_fk',
      columns: [t.administrationId, t.ledgerAccountId],
      foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id],
    }),
    foreignKey({
      name: 'journal_lines_vat_code_fk',
      columns: [t.administrationId, t.vatCodeId],
      foreignColumns: [vatCodes.administrationId, vatCodes.id],
    }),
    check('journal_lines_amount_check', sql`${t.amountCents} <> 0`),
    check('journal_lines_component_values_check', sql`${t.vatComponent} is null or ${t.vatComponent} in ('base', 'vat')`),
    check(
      'journal_lines_component_rubric_check',
      sql`coalesce(${t.vatComponent} is null
        or (${t.vatComponent} = 'base' and ${t.vatRubric} in ('1a','1b','1c','1d','1e','2a','3a','3b','3c','4a','4b'))
        or (${t.vatComponent} = 'vat' and ${t.vatRubric} in ('1a','1b','1c','1d','2a','4a','4b','5b'))
        or (${t.vatComponent} = 'base' and ${t.vatRubric} in ('00','01','02','03','44','45','46','47','48','49','IN','86','87','88','INC','86C','87C','88C'))
        or (${t.vatComponent} = 'vat' and ${t.vatRubric} in ('54','55','56','57','59','61','62','63','64')), false)`,
    ),
    check(
      'journal_lines_rubric_requires_component_and_code',
      sql`(${t.vatRubric} is null and ${t.vatComponent} is null) or (${t.vatRubric} is not null and ${t.vatComponent} is not null and (${t.vatCodeId} is not null or (${t.vatComponent} = 'vat' and ${t.vatRubric} in ('61', '62'))))`,
    ),
    check('journal_lines_customer_vat_id_check', sql`${t.customerVatId} is null or (${t.contactId} is not null and ${t.vatCodeId} is not null)`),
  ],
);

export const periodLocks = pgTable(
  'period_locks',
  {
    id: id(),
    administrationId: administrationId(),
    kind: text('kind').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    vatReturnId: uuid('vat_return_id'),
    closedByUserId: text('closed_by_user_id'),
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
    // Set once by the reopen script (0012): a released lock no longer counts anywhere.
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releasedByUserId: text('released_by_user_id'),
  },
  (t) => [
    unique('period_locks_administration_id_id_key').on(t.administrationId, t.id),
    check('period_locks_kind_check', sql`${t.kind} in ('vat', 'full')`),
    check('period_locks_range_check', sql`${t.startDate} <= ${t.endDate}`),
  ],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    administrationId: administrationId(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    actorUserId: text('actor_user_id'),
    source: text('source').notNull(),
    oauthClientId: text('oauth_client_id'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    idempotencyKey: text('idempotency_key'),
    summary: jsonb('summary').notNull().default({}),
    requestId: text('request_id'),
    /** With occurredAt it finds what changed in record_changes; null from before 0039. */
    createdXact: bigint('created_xact', { mode: 'number' }).default(sql`(pg_current_xact_id()::text)::bigint`),
  },
  (t) => [
    unique('audit_log_administration_id_id_key').on(t.administrationId, t.id),
    index('audit_log_transaction_idx').on(t.administrationId, t.createdXact),
    check('audit_log_source_check', sql`${t.source} in ('ui', 'mcp', 'system')`),
  ],
);

/**
 * The earlier values of master data (0039_record_changes.sql, B237), written by a trigger on the tables in
 * src/db/record-history.ts. The app only reads it.
 */
export const recordChanges = pgTable(
  'record_changes',
  {
    id: id(),
    administrationId: administrationId(),
    /** With createdXact the transaction, as in the audit log. */
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
    createdXact: bigint('created_xact', { mode: 'number' }).notNull().default(sql`(pg_current_xact_id()::text)::bigint`),
    changedByUserId: text('changed_by_user_id'),
    tableName: text('table_name').notNull(),
    /** The id, or the columns that name the row with a slash in between. */
    recordId: text('record_id').notNull(),
    operation: text('operation').$type<'update' | 'delete'>().notNull(),
    /** Update: the changed columns. Delete: the whole row. */
    oldValues: jsonb('old_values').$type<Record<string, unknown>>().notNull(),
    newValues: jsonb('new_values').$type<Record<string, unknown>>(),
  },
  (t) => [
    unique('record_changes_administration_id_id_key').on(t.administrationId, t.id),
    index('record_changes_transaction_idx').on(t.administrationId, t.createdXact),
    index('record_changes_record_idx').on(t.administrationId, t.tableName, t.recordId),
    check('record_changes_operation_check', sql`${t.operation} in ('update', 'delete')`),
    check('record_changes_values_check', sql`(${t.operation} = 'delete') = (${t.newValues} is null)`),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    administrationId: administrationId(),
    action: text('action').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    response: jsonb('response').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.administrationId, t.action, t.key] }),
    check('idempotency_keys_key_check', sql`length(${t.key}) between 1 and 200`),
  ],
);

// ===== Phase 3: documents, contacts, products, sales invoices (PLAN.md 5.4) =====
// Foreign keys from the journal to these tables, the immutability triggers and RLS live in
// migration 0002_sales.sql.

export const documents = pgTable(
  'documents',
  {
    id: id(),
    administrationId: administrationId(),
    storageKey: text('storage_key').notNull(),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    kind: text('kind').notNull(),
    derivedFromDocumentId: uuid('derived_from_document_id'),
    salesInvoiceId: uuid('sales_invoice_id'),
    uploadedByUserId: text('uploaded_by_user_id'),
    uploadedVia: text('uploaded_via').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('documents_administration_id_id_key').on(t.administrationId, t.id),
    unique('documents_administration_id_sha256_key').on(t.administrationId, t.sha256),
    unique('documents_storage_key_key').on(t.storageKey),
    foreignKey({ name: 'documents_derived_from_fk', columns: [t.administrationId, t.derivedFromDocumentId], foreignColumns: [t.administrationId, t.id] }),
    check('documents_kind_check', sql`${t.kind} in ('purchase', 'sales_pdf', 'bank_file', 'ledger_file', 'logo', 'export', 'vat_correction', 'peppol', 'attachment')`),
    check('documents_uploaded_via_check', sql`${t.uploadedVia} in ('ui', 'mcp', 'system')`),
    check('documents_size_check', sql`${t.sizeBytes} >= 0`),
    check('documents_sha256_check', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check('documents_storage_key_prefix_check', sql`starts_with(${t.storageKey}, 'adm/' || ${t.administrationId}::text || '/')`),
    check('documents_sales_pdf_check', sql`(${t.kind} = 'sales_pdf') = (${t.salesInvoiceId} is not null)`),
  ],
);

export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    administrationId: administrationId(),
    isCustomer: boolean('is_customer').notNull().default(true),
    isSupplier: boolean('is_supplier').notNull().default(false),
    companyName: text('company_name').notNull(),
    attention: text('attention'),
    addressLine1: text('address_line1'),
    addressLine2: text('address_line2'),
    postalCode: text('postal_code'),
    city: text('city'),
    countryCode: text('country_code').notNull().default('NL'),
    email: text('email'),
    phone: text('phone'),
    kvkNumber: text('kvk_number'),
    /** Belgium: ten digits (BE9). */
    enterpriseNumber: text('enterprise_number'),
    vatId: text('vat_id'),
    paymentTermDays: integer('payment_term_days'),
    defaultExpenseAccountId: uuid('default_expense_account_id'),
    defaultPurchaseVatCodeId: uuid('default_purchase_vat_code_id'),
    defaultSalesVatCodeId: uuid('default_sales_vat_code_id'),
    externalRef: text('external_ref'),
    /** Own or automatic number (B197); external_ref is of the audit file import. */
    customerNumber: text('customer_number'),
    /** For the invoices to this customer (B196). */
    language: text('language').$type<InvoiceLanguage>().notNull().default('nl'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('contacts_administration_id_id_key').on(t.administrationId, t.id),
    foreignKey({ name: 'contacts_default_expense_account_fk', columns: [t.administrationId, t.defaultExpenseAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    foreignKey({ name: 'contacts_default_purchase_vat_code_fk', columns: [t.administrationId, t.defaultPurchaseVatCodeId], foreignColumns: [vatCodes.administrationId, vatCodes.id] }),
    foreignKey({ name: 'contacts_default_sales_vat_code_fk', columns: [t.administrationId, t.defaultSalesVatCodeId], foreignColumns: [vatCodes.administrationId, vatCodes.id] }),
    uniqueIndex('contacts_customer_number_key').on(t.administrationId, sql`lower(${t.customerNumber})`),
    check('contacts_customer_number_check', sql`${t.customerNumber} is null or length(${t.customerNumber}) between 1 and 30`),
    check('contacts_language_check', sql`${t.language} ~ '^[a-z]{2}$'`),
    check('contacts_country_check', sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
    check('contacts_enterprise_number_check', sql`${t.enterpriseNumber} is null or ${t.enterpriseNumber} ~ '^[01][0-9]{9}$'`),
    check('contacts_payment_term_check', sql`${t.paymentTermDays} is null or ${t.paymentTermDays} between 0 and 365`),
    check('contacts_name_check', sql`length(${t.companyName}) between 1 and 200`),
  ],
);

export const products = pgTable(
  'products',
  {
    id: id(),
    administrationId: administrationId(),
    name: text('name').notNull(),
    description: text('description'),
    unit: text('unit'),
    unitPriceCents: money('unit_price_cents').notNull(),
    vatCodeId: uuid('vat_code_id').notNull(),
    revenueAccountId: uuid('revenue_account_id').notNull(),
    productNumber: text('product_number'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('products_administration_id_id_key').on(t.administrationId, t.id),
    foreignKey({ name: 'products_vat_code_fk', columns: [t.administrationId, t.vatCodeId], foreignColumns: [vatCodes.administrationId, vatCodes.id] }),
    foreignKey({ name: 'products_revenue_account_fk', columns: [t.administrationId, t.revenueAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    uniqueIndex('products_product_number_key').on(t.administrationId, sql`lower(${t.productNumber})`),
    check('products_product_number_check', sql`${t.productNumber} is null or length(${t.productNumber}) between 1 and 30`),
    check('products_name_check', sql`length(${t.name}) between 1 and 200`),
  ],
);

export const salesInvoices = pgTable(
  'sales_invoices',
  {
    id: id(),
    administrationId: administrationId(),
    kind: text('kind').notNull().default('invoice'),
    status: text('status').notNull().default('draft'),
    number: text('number'),
    contactId: uuid('contact_id').notNull(),
    creditedInvoiceId: uuid('credited_invoice_id'),
    invoiceDate: date('invoice_date').notNull(),
    deliveryDate: date('delivery_date'),
    dueDate: date('due_date'),
    reference: text('reference'),
    notes: text('notes'),
    language: text('language').$type<InvoiceLanguage>().notNull().default('nl'),
    /** Draft: the link that was pasted. Final: the link as it is printed (B223). */
    paymentLink: text('payment_link'),
    subtotalCents: money('subtotal_cents'),
    vatCents: money('vat_cents'),
    totalCents: money('total_cents'),
    sellerSnapshot: jsonb('seller_snapshot'),
    buyerSnapshot: jsonb('buyer_snapshot'),
    vatSnapshot: jsonb('vat_snapshot'),
    isImported: boolean('is_imported').notNull().default(false),
    /** The import or start that created this open item (0007_ledger_import.sql); set exactly when is_imported. */
    ledgerImportId: uuid('ledger_import_id'),
    /** The import of past sales invoices this one came with, how it was treated, and the file it was read from (Belgium, BE55). */
    salesImportId: uuid('sales_import_id'),
    importTreatment: text('import_treatment').$type<'reference' | 'open' | 'booked'>(),
    sourceDocumentId: uuid('source_document_id'),
    finalizedAt: timestamp('finalized_at', { withTimezone: true }),
    finalizedByUserId: text('finalized_by_user_id'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('sales_invoices_administration_id_id_key').on(t.administrationId, t.id),
    unique('sales_invoices_administration_id_number_key').on(t.administrationId, t.number),
    foreignKey({ name: 'sales_invoices_contact_fk', columns: [t.administrationId, t.contactId], foreignColumns: [contacts.administrationId, contacts.id] }),
    foreignKey({ name: 'sales_invoices_credited_fk', columns: [t.administrationId, t.creditedInvoiceId], foreignColumns: [t.administrationId, t.id] }),
    check('sales_invoices_language_check', sql`${t.language} ~ '^[a-z]{2}$'`),
    check('sales_invoices_payment_link_check', sql`${t.paymentLink} is null or (${t.kind} = 'invoice' and ${t.paymentLink} ~* '^https://' and length(${t.paymentLink}) <= 1000)`),
    check('sales_invoices_kind_check', sql`${t.kind} in ('invoice', 'credit_note')`),
    check('sales_invoices_status_check', sql`${t.status} in ('draft', 'final')`),
    check(
      'sales_invoices_status_fields_check',
      sql`(${t.status} = 'draft' and ${t.number} is null and ${t.finalizedAt} is null)
        or (${t.status} = 'final' and ${t.number} is not null and ${t.sellerSnapshot} is not null and ${t.buyerSnapshot} is not null
            and ${t.vatSnapshot} is not null and ${t.subtotalCents} is not null and ${t.vatCents} is not null and ${t.totalCents} is not null
            and ${t.dueDate} is not null and ${t.finalizedAt} is not null and ${t.totalCents} = ${t.subtotalCents} + ${t.vatCents})`,
    ),
    check('sales_invoices_credit_check', sql`case when ${t.kind} = 'credit_note' then ${t.creditedInvoiceId} is not null or ${t.salesImportId} is not null else ${t.creditedInvoiceId} is null end`),
    check('sales_invoices_not_self_check', sql`${t.creditedInvoiceId} is null or ${t.creditedInvoiceId} <> ${t.id}`),
  ],
);

export const salesInvoiceLines = pgTable(
  'sales_invoice_lines',
  {
    id: id(),
    administrationId: administrationId(),
    invoiceId: uuid('invoice_id').notNull(),
    position: integer('position').notNull(),
    productId: uuid('product_id'),
    description: text('description').notNull(),
    quantityMilli: bigint('quantity_milli', { mode: 'number' }).notNull(),
    unitPriceCents: money('unit_price_cents').notNull(),
    lineTotalCents: money('line_total_cents').notNull(),
    vatCodeId: uuid('vat_code_id').notNull(),
    vatRateBps: integer('vat_rate_bps').notNull(),
    revenueAccountId: uuid('revenue_account_id').notNull(),
  },
  (t) => [
    unique('sales_invoice_lines_administration_id_id_key').on(t.administrationId, t.id),
    unique('sales_invoice_lines_invoice_position_key').on(t.invoiceId, t.position),
    foreignKey({ name: 'sales_invoice_lines_invoice_fk', columns: [t.administrationId, t.invoiceId], foreignColumns: [salesInvoices.administrationId, salesInvoices.id] }).onDelete('cascade'),
    foreignKey({ name: 'sales_invoice_lines_product_fk', columns: [t.administrationId, t.productId], foreignColumns: [products.administrationId, products.id] }),
    foreignKey({ name: 'sales_invoice_lines_vat_code_fk', columns: [t.administrationId, t.vatCodeId], foreignColumns: [vatCodes.administrationId, vatCodes.id] }),
    foreignKey({ name: 'sales_invoice_lines_revenue_account_fk', columns: [t.administrationId, t.revenueAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    check('sales_invoice_lines_position_check', sql`${t.position} >= 1`),
    check('sales_invoice_lines_description_check', sql`length(${t.description}) between 0 and 2000`),
  ],
);

// ===== Phase 4: extractions and purchase documents (PLAN.md 5.4) =====
// Checks, triggers, RLS and the journal links live in migration 0003_purchases.sql.

export const extractions = pgTable(
  'extractions',
  {
    id: id(),
    administrationId: administrationId(),
    documentId: uuid('document_id').notNull(),
    status: text('status').notNull().default('pending'),
    model: text('model').notNull(),
    /** The model that answered, which can be a fallback or a dated version; null without an answer. */
    answeredModel: text('answered_model'),
    promptVersion: text('prompt_version').notNull(),
    result: jsonb('result'),
    error: text('error'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    createdAt: createdAt(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    unique('extractions_administration_id_id_key').on(t.administrationId, t.id),
    foreignKey({ name: 'extractions_document_fk', columns: [t.administrationId, t.documentId], foreignColumns: [documents.administrationId, documents.id] }),
  ],
);

export const purchaseDocuments = pgTable(
  'purchase_documents',
  {
    id: id(),
    administrationId: administrationId(),
    status: text('status').notNull().default('draft'),
    documentId: uuid('document_id'),
    contactId: uuid('contact_id'),
    invoiceNumber: text('invoice_number'),
    invoiceDate: date('invoice_date'),
    deliveryDate: date('delivery_date'),
    dueDate: date('due_date'),
    description: text('description'),
    currency: text('currency').notNull().default('EUR'),
    totalForeignCents: money('total_foreign_cents'),
    fxRateE6: bigint('fx_rate_e6', { mode: 'number' }),
    subtotalCents: money('subtotal_cents'),
    vatCents: money('vat_cents'),
    totalCents: money('total_cents'),
    customerDetailsOnDocument: boolean('customer_details_on_document'),
    extractionId: uuid('extraction_id'),
    replacesId: uuid('replaces_id'),
    isImported: boolean('is_imported').notNull().default(false),
    /** The import or start that created this open item (0007_ledger_import.sql); set exactly when is_imported. */
    ledgerImportId: uuid('ledger_import_id'),
    /** An invoice of an imported year that is not open, without journal lines of its own (Belgium, BE62). */
    importTreatment: text('import_treatment').$type<'reference' | 'unsettled'>(),
    bookedAt: timestamp('booked_at', { withTimezone: true }),
    bookedByUserId: text('booked_by_user_id'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('purchase_documents_administration_id_id_key').on(t.administrationId, t.id),
    unique('purchase_documents_replaces_key').on(t.administrationId, t.replacesId),
    foreignKey({ name: 'purchase_documents_document_fk', columns: [t.administrationId, t.documentId], foreignColumns: [documents.administrationId, documents.id] }),
    foreignKey({ name: 'purchase_documents_contact_fk', columns: [t.administrationId, t.contactId], foreignColumns: [contacts.administrationId, contacts.id] }),
    foreignKey({ name: 'purchase_documents_extraction_fk', columns: [t.administrationId, t.extractionId], foreignColumns: [extractions.administrationId, extractions.id] }),
    foreignKey({ name: 'purchase_documents_replaces_fk', columns: [t.administrationId, t.replacesId], foreignColumns: [t.administrationId, t.id] }),
    check('purchase_documents_status_check', sql`${t.status} in ('draft', 'booked', 'reversed')`),
  ],
);

export const purchaseDocumentLines = pgTable(
  'purchase_document_lines',
  {
    id: id(),
    administrationId: administrationId(),
    purchaseDocumentId: uuid('purchase_document_id').notNull(),
    position: integer('position').notNull(),
    description: text('description').notNull().default(''),
    ledgerAccountId: uuid('ledger_account_id').notNull(),
    vatCodeId: uuid('vat_code_id').notNull(),
    amountCents: money('amount_cents'),
    vatCents: money('vat_cents'),
    foreignAmountCents: money('foreign_amount_cents'),
    /** For how many lines of the supplier's document this line stands (B243). */
    documentLineCount: integer('document_line_count').notNull().default(1),
  },
  (t) => [
    unique('purchase_document_lines_administration_id_id_key').on(t.administrationId, t.id),
    unique('purchase_document_lines_position_key').on(t.purchaseDocumentId, t.position),
    foreignKey({ name: 'purchase_document_lines_document_fk', columns: [t.administrationId, t.purchaseDocumentId], foreignColumns: [purchaseDocuments.administrationId, purchaseDocuments.id] }).onDelete('cascade'),
    foreignKey({ name: 'purchase_document_lines_account_fk', columns: [t.administrationId, t.ledgerAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    foreignKey({ name: 'purchase_document_lines_vat_code_fk', columns: [t.administrationId, t.vatCodeId], foreignColumns: [vatCodes.administrationId, vatCodes.id] }),
    check('purchase_document_lines_document_line_count_check', sql`${t.documentLineCount} between 1 and 500`),
  ],
);

// ===== Phase 5: bank (PLAN.md 5.5) =====
// RLS, grants, the deferred booking checks and the link from the journal live in 0004_bank.sql.

export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: id(),
    administrationId: administrationId(),
    iban: text('iban').notNull(),
    name: text('name').notNull(),
    ledgerAccountId: uuid('ledger_account_id').notNull(),
    importStartDate: date('import_start_date'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    /** The user confirmed that nothing happened after the last file, up to and including this day (B219). */
    confirmedThrough: date('confirmed_through'),
    /** monthly, quarterly or off (B221). */
    updateReminder: text('update_reminder').notNull().default('monthly'),
  },
  (t) => [
    unique('bank_accounts_administration_id_id_key').on(t.administrationId, t.id),
    unique('bank_accounts_iban_key').on(t.administrationId, t.iban),
    unique('bank_accounts_ledger_account_key').on(t.administrationId, t.ledgerAccountId),
    foreignKey({ name: 'bank_accounts_ledger_account_fk', columns: [t.administrationId, t.ledgerAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
  ],
);

export const bankImports = pgTable(
  'bank_imports',
  {
    id: id(),
    administrationId: administrationId(),
    bankAccountId: uuid('bank_account_id').notNull(),
    documentId: uuid('document_id'),
    format: text('format').notNull(),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    openingBalanceCents: money('opening_balance_cents'),
    closingBalanceCents: money('closing_balance_cents'),
    parsedCount: integer('parsed_count').notNull(),
    insertedCount: integer('inserted_count').notNull(),
    duplicateCount: integer('duplicate_count').notNull(),
    skippedCount: integer('skipped_count').notNull(),
    warnings: jsonb('warnings').notNull().default([]),
    createdByUserId: text('created_by_user_id'),
    createdVia: text('created_via').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('bank_imports_administration_id_id_key').on(t.administrationId, t.id),
    foreignKey({ name: 'bank_imports_bank_account_fk', columns: [t.administrationId, t.bankAccountId], foreignColumns: [bankAccounts.administrationId, bankAccounts.id] }),
    foreignKey({ name: 'bank_imports_document_fk', columns: [t.administrationId, t.documentId], foreignColumns: [documents.administrationId, documents.id] }),
  ],
);

export const bankTransactions = pgTable(
  'bank_transactions',
  {
    id: id(),
    administrationId: administrationId(),
    bankAccountId: uuid('bank_account_id').notNull(),
    importId: uuid('import_id').notNull(),
    bookingDate: date('booking_date').notNull(),
    valueDate: date('value_date').notNull(),
    amountCents: money('amount_cents').notNull(),
    counterpartyName: text('counterparty_name'),
    counterpartyIban: text('counterparty_iban'),
    description: text('description'),
    paymentReference: text('payment_reference'),
    endToEndId: text('end_to_end_id'),
    mandateId: text('mandate_id'),
    bankReference: text('bank_reference'),
    transactionCode: text('transaction_code'),
    balanceAfterCents: money('balance_after_cents'),
    dedupeKey: text('dedupe_key').notNull(),
    dedupeSeq: integer('dedupe_seq').notNull(),
    journalEntryId: uuid('journal_entry_id'),
    /** The same payment, stored earlier or already booked: this one counts nowhere (B231). */
    duplicateOfId: uuid('duplicate_of_id'),
    raw: jsonb('raw').notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    unique('bank_transactions_administration_id_id_key').on(t.administrationId, t.id),
    unique('bank_transactions_dedupe_key').on(t.administrationId, t.bankAccountId, t.dedupeKey, t.dedupeSeq),
    foreignKey({ name: 'bank_transactions_bank_account_fk', columns: [t.administrationId, t.bankAccountId], foreignColumns: [bankAccounts.administrationId, bankAccounts.id] }),
    foreignKey({ name: 'bank_transactions_duplicate_of_fk', columns: [t.administrationId, t.duplicateOfId], foreignColumns: [t.administrationId, t.id] }),
    check('bank_transactions_duplicate_check', sql`${t.duplicateOfId} is null or (${t.duplicateOfId} <> ${t.id} and ${t.journalEntryId} is null)`),
  ],
);

export const bookingRules = pgTable(
  'booking_rules',
  {
    id: id(),
    administrationId: administrationId(),
    name: text('name').notNull(),
    priority: integer('priority').notNull().default(100),
    matchField: text('match_field').notNull(),
    matchOperator: text('match_operator').notNull(),
    matchValue: text('match_value').notNull(),
    direction: text('direction').notNull().default('any'),
    action: text('action').notNull(),
    ledgerAccountId: uuid('ledger_account_id'),
    vatCodeId: uuid('vat_code_id'),
    /** Whose private booking, in a vof or maatschap. */
    partnerId: uuid('partner_id'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('booking_rules_administration_id_id_key').on(t.administrationId, t.id),
    foreignKey({ name: 'booking_rules_ledger_account_fk', columns: [t.administrationId, t.ledgerAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    foreignKey({ name: 'booking_rules_partner_fk', columns: [t.administrationId, t.partnerId], foreignColumns: [partners.administrationId, partners.id] }),
    check('booking_rules_partner_check', sql`${t.partnerId} is null or ${t.action} = 'private'`),
    foreignKey({ name: 'booking_rules_vat_code_fk', columns: [t.administrationId, t.vatCodeId], foreignColumns: [vatCodes.administrationId, vatCodes.id] }),
  ],
);

export const contactIbans = pgTable(
  'contact_ibans',
  {
    id: id(),
    administrationId: administrationId(),
    contactId: uuid('contact_id').notNull(),
    iban: text('iban').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('contact_ibans_administration_id_id_key').on(t.administrationId, t.id),
    unique('contact_ibans_iban_key').on(t.administrationId, t.iban),
    foreignKey({ name: 'contact_ibans_contact_fk', columns: [t.administrationId, t.contactId], foreignColumns: [contacts.administrationId, contacts.id] }),
  ],
);

// ===== Phase 6: closing, memoriaal, ledger import (PLAN.md 5.2, 5.6) =====

export const vatReturns = pgTable(
  'vat_returns',
  {
    id: id(),
    administrationId: administrationId(),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    /** The return as closed: rounded Dutch rubrics, or the exact Belgian grids. */
    rubrics: jsonb('rubrics').notNull(),
    /** To pay (negative: to receive). Of a supplement the difference with what was declared before. */
    payableCents: money('payable_cents').notNull(),
    /** The return of a quarter, or a supplement over a quarter that has one (0042_vat_corrections.sql, B252). */
    kind: text('kind').notNull().default('return'),
    /** Only of a supplement: what the return and the earlier supplements over the quarter came to. */
    priorPayableCents: money('prior_payable_cents'),
    /** Only of a supplement, set by a trigger: 1, 2, 3 over one quarter in the order of closing, the reopened ones included. */
    supplementNo: integer('supplement_no'),
    filedOn: date('filed_on'),
    closedByUserId: text('closed_by_user_id'),
    createdVia: text('created_via').notNull(),
    createdAt: createdAt(),
    // Set by a trigger (0006): closing entries and locks only in the transaction that closes.
    createdXact: bigint('created_xact', { mode: 'number' }).notNull().default(sql`(pg_current_xact_id()::text)::bigint`),
    // Set once by the reopen script (0012), with the release of the lock; the row then no longer counts.
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    reopenedByUserId: text('reopened_by_user_id'),
    reopenReason: text('reopen_reason'),
  },
  (t) => [
    unique('vat_returns_administration_id_id_key').on(t.administrationId, t.id),
    uniqueIndex('vat_returns_period_key').on(t.administrationId, t.periodStart).where(sql`${t.reopenedAt} is null and ${t.kind} = 'return'`),
    uniqueIndex('vat_returns_supplement_key').on(t.administrationId, t.periodStart, t.supplementNo).where(sql`${t.kind} = 'supplement'`),
    check('vat_returns_kind_check', sql`${t.kind} in ('return', 'supplement')`),
    check('vat_returns_supplement_check', sql`(${t.kind} = 'supplement') = (${t.priorPayableCents} is not null) and (${t.kind} = 'supplement') = (${t.supplementNo} is not null)`),
  ],
);

/**
 * A journal entry that corrects a VAT quarter which is already closed (0042_vat_corrections.sql, B250). Made together
 * with the entry; only `declaredInVatReturnId` changes, once, by closing the return or supplement it goes into.
 */
export const vatCorrections = pgTable(
  'vat_corrections',
  {
    administrationId: administrationId(),
    entryId: uuid('entry_id').notNull(),
    /** The first day of the quarter it corrects. */
    periodStart: date('period_start').notNull(),
    /** The quarter of which rubric 3b changes; null without lines in 3b (B253). */
    rubric3bPeriodStart: date('rubric_3b_period_start'),
    /** Null: open. */
    declaredInVatReturnId: uuid('declared_in_vat_return_id'),
    createdXact: bigint('created_xact', { mode: 'number' }).notNull().default(sql`(pg_current_xact_id()::text)::bigint`),
  },
  (t) => [
    primaryKey({ name: 'vat_corrections_pkey', columns: [t.administrationId, t.entryId] }),
    foreignKey({ name: 'vat_corrections_entry_fk', columns: [t.administrationId, t.entryId], foreignColumns: [journalEntries.administrationId, journalEntries.id] }),
    foreignKey({ name: 'vat_corrections_vat_return_fk', columns: [t.administrationId, t.declaredInVatReturnId], foreignColumns: [vatReturns.administrationId, vatReturns.id] }),
  ],
);

export const fiscalYearClosings = pgTable(
  'fiscal_year_closings',
  {
    id: id(),
    administrationId: administrationId(),
    year: integer('year').notNull(),
    closedByUserId: text('closed_by_user_id'),
    createdVia: text('created_via').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
    createdXact: bigint('created_xact', { mode: 'number' }).notNull().default(sql`(pg_current_xact_id()::text)::bigint`),
    // Set once by the reopen script (0012), with the release of the lock; the row then no longer counts.
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    reopenedByUserId: text('reopened_by_user_id'),
    reopenReason: text('reopen_reason'),
  },
  (t) => [
    unique('fiscal_year_closings_administration_id_id_key').on(t.administrationId, t.id),
    uniqueIndex('fiscal_year_closings_year_key').on(t.administrationId, t.year).where(sql`${t.reopenedAt} is null`),
  ],
);

/** The result of a closed year per partner of a vof or maatschap: exactly the result, checked at commit (0019). */
export const profitDistributions = pgTable(
  'profit_distributions',
  {
    administrationId: administrationId(),
    fiscalYearClosingId: uuid('fiscal_year_closing_id').notNull(),
    partnerId: uuid('partner_id').notNull(),
    /** Positive is profit. */
    amountCents: money('amount_cents').notNull(),
    /** The percentage of the partner at that moment. */
    profitSharePpm: integer('profit_share_ppm').notNull(),
  },
  (t) => [
    primaryKey({ name: 'profit_distributions_pkey', columns: [t.administrationId, t.fiscalYearClosingId, t.partnerId] }),
    foreignKey({ name: 'profit_distributions_closing_fk', columns: [t.administrationId, t.fiscalYearClosingId], foreignColumns: [fiscalYearClosings.administrationId, fiscalYearClosings.id] }),
    foreignKey({ name: 'profit_distributions_partner_fk', columns: [t.administrationId, t.partnerId], foreignColumns: [partners.administrationId, partners.id] }),
    check('profit_distributions_profit_share_check', sql`${t.profitSharePpm} between 0 and 1000000`),
  ],
);

export const manualEntries = pgTable(
  'manual_entries',
  {
    id: id(),
    administrationId: administrationId(),
    status: text('status').notNull().default('draft'),
    date: date('date').notNull(),
    description: text('description').notNull(),
    lines: jsonb('lines').notNull(),
    /** What the entry is based on, such as a decision of the tax administration (Belgium, BE28). */
    documentId: uuid('document_id'),
    /** The first day of the closed VAT quarter it corrects; null: it counts in the quarter of its own date (0043, B250). */
    correctsPeriodStart: date('corrects_period_start'),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    postedByUserId: text('posted_by_user_id'),
    createdByUserId: text('created_by_user_id'),
    createdVia: text('created_via').notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('manual_entries_administration_id_id_key').on(t.administrationId, t.id),
    check('manual_entries_corrects_period_start_check', sql`extract(day from ${t.correctsPeriodStart}) = 1 and extract(month from ${t.correctsPeriodStart}) in (1, 4, 7, 10)`),
    foreignKey({ name: 'manual_entries_document_fk', columns: [t.administrationId, t.documentId], foreignColumns: [documents.administrationId, documents.id] }),
  ],
);

/** A document with a manual entry or a bank transaction (0040_entry_documents.sql, B238): exactly one of the two. */
export const entryDocuments = pgTable(
  'entry_documents',
  {
    id: id(),
    administrationId: administrationId(),
    documentId: uuid('document_id').notNull(),
    manualEntryId: uuid('manual_entry_id'),
    bankTransactionId: uuid('bank_transaction_id'),
    attachedByUserId: text('attached_by_user_id'),
    attachedVia: text('attached_via').notNull(),
    attachedAt: timestamp('attached_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('entry_documents_administration_id_id_key').on(t.administrationId, t.id),
    unique('entry_documents_manual_entry_key').on(t.administrationId, t.manualEntryId, t.documentId),
    unique('entry_documents_bank_transaction_key').on(t.administrationId, t.bankTransactionId, t.documentId),
    index('entry_documents_document_idx').on(t.administrationId, t.documentId),
    foreignKey({ name: 'entry_documents_document_fk', columns: [t.administrationId, t.documentId], foreignColumns: [documents.administrationId, documents.id] }),
    foreignKey({ name: 'entry_documents_manual_entry_fk', columns: [t.administrationId, t.manualEntryId], foreignColumns: [manualEntries.administrationId, manualEntries.id] }).onDelete('cascade'),
    foreignKey({ name: 'entry_documents_bank_transaction_fk', columns: [t.administrationId, t.bankTransactionId], foreignColumns: [bankTransactions.administrationId, bankTransactions.id] }),
    check('entry_documents_target_check', sql`num_nonnulls(${t.manualEntryId}, ${t.bankTransactionId}) = 1`),
    check('entry_documents_attached_via_check', sql`${t.attachedVia} in ('ui', 'mcp', 'system')`),
  ],
);

/** The register of fixed assets of a Belgian administration (BE30). */
export const fixedAssets = pgTable(
  'fixed_assets',
  {
    id: id(),
    administrationId: administrationId(),
    name: text('name').notNull(),
    /** The booked purchase the cost comes from; null for an asset from earlier books. */
    purchaseDocumentId: uuid('purchase_document_id'),
    assetAccountId: uuid('asset_account_id').notNull(),
    depreciationAccountId: uuid('depreciation_account_id').notNull(),
    expenseAccountId: uuid('expense_account_id').notNull(),
    costCents: money('cost_cents').notNull(),
    residualCents: money('residual_cents').notNull().default(0),
    inUseOn: date('in_use_on').notNull(),
    /** Exactly one of the two. */
    lifeMonths: integer('life_months'),
    rateBps: integer('rate_bps'),
    firstYear: text('first_year').$type<FirstYearRule>().notNull().default('pro_rata'),
    /** Depreciated in earlier books, up to and including `openingYear`. */
    openingDepreciatedCents: money('opening_depreciated_cents').notNull().default(0),
    openingYear: integer('opening_year'),
    createdByUserId: text('created_by_user_id'),
    createdVia: text('created_via').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('fixed_assets_administration_id_id_key').on(t.administrationId, t.id),
    foreignKey({ name: 'fixed_assets_purchase_document_fk', columns: [t.administrationId, t.purchaseDocumentId], foreignColumns: [purchaseDocuments.administrationId, purchaseDocuments.id] }),
    foreignKey({ name: 'fixed_assets_asset_account_fk', columns: [t.administrationId, t.assetAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    foreignKey({ name: 'fixed_assets_depreciation_account_fk', columns: [t.administrationId, t.depreciationAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    foreignKey({ name: 'fixed_assets_expense_account_fk', columns: [t.administrationId, t.expenseAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
  ],
);

/** Which memoriaal books the depreciation of a year, or the sale or scrapping, of an asset (BE30). */
export const fixedAssetBookings = pgTable(
  'fixed_asset_bookings',
  {
    id: id(),
    administrationId: administrationId(),
    fixedAssetId: uuid('fixed_asset_id').notNull(),
    manualEntryId: uuid('manual_entry_id').notNull(),
    kind: text('kind').$type<'depreciation' | 'sale' | 'scrapping'>().notNull(),
    year: integer('year').notNull(),
    /** The depreciation, or what the sale brought in. */
    amountCents: money('amount_cents').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('fixed_asset_bookings_administration_id_id_key').on(t.administrationId, t.id),
    unique('fixed_asset_bookings_entry_key').on(t.administrationId, t.fixedAssetId, t.manualEntryId),
    foreignKey({ name: 'fixed_asset_bookings_asset_fk', columns: [t.administrationId, t.fixedAssetId], foreignColumns: [fixedAssets.administrationId, fixedAssets.id] }),
    foreignKey({ name: 'fixed_asset_bookings_manual_entry_fk', columns: [t.administrationId, t.manualEntryId], foreignColumns: [manualEntries.administrationId, manualEntries.id] }).onDelete('cascade'),
  ],
);

/** The register of loans (Belgium, BE94): the schedules live in `loanSchedules`, never changed once made. */
export const loans = pgTable(
  'loans',
  {
    id: id(),
    administrationId: administrationId(),
    name: text('name').notNull(),
    lender: text('lender').notNull(),
    /** From here the register follows the loan: its start, or later with what was left then. */
    startOn: date('start_on').notNull(),
    principalCents: money('principal_cents').notNull(),
    openingShortCents: money('opening_short_cents').notNull().default(0),
    longAccountId: uuid('long_account_id').notNull(),
    shortAccountId: uuid('short_account_id').notNull(),
    interestAccountId: uuid('interest_account_id').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdVia: text('created_via').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('loans_administration_id_id_key').on(t.administrationId, t.id),
    foreignKey({ name: 'loans_long_account_fk', columns: [t.administrationId, t.longAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    foreignKey({ name: 'loans_short_account_fk', columns: [t.administrationId, t.shortAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    foreignKey({ name: 'loans_interest_account_fk', columns: [t.administrationId, t.interestAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
  ],
);

export const loanSchedules = pgTable(
  'loan_schedules',
  {
    id: id(),
    administrationId: administrationId(),
    loanId: uuid('loan_id').notNull(),
    fromOn: date('from_on').notNull(),
    principalCents: money('principal_cents').notNull(),
    method: text('method').$type<LoanMethod>().notNull(),
    /** In thousandths of a percent; null for a schedule of the lender. */
    rateMilli: integer('rate_milli'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('loan_schedules_administration_id_id_key').on(t.administrationId, t.id),
    unique('loan_schedules_from_key').on(t.administrationId, t.loanId, t.fromOn),
    foreignKey({ name: 'loan_schedules_loan_fk', columns: [t.administrationId, t.loanId], foreignColumns: [loans.administrationId, loans.id] }).onDelete('cascade'),
  ],
);

export const loanInstalments = pgTable(
  'loan_instalments',
  {
    id: id(),
    administrationId: administrationId(),
    scheduleId: uuid('schedule_id').notNull(),
    dueOn: date('due_on').notNull(),
    principalCents: money('principal_cents').notNull(),
    interestCents: money('interest_cents').notNull(),
  },
  (t) => [
    unique('loan_instalments_administration_id_id_key').on(t.administrationId, t.id),
    unique('loan_instalments_due_key').on(t.administrationId, t.scheduleId, t.dueOn),
    foreignKey({ name: 'loan_instalments_schedule_fk', columns: [t.administrationId, t.scheduleId], foreignColumns: [loanSchedules.administrationId, loanSchedules.id] }).onDelete('cascade'),
  ],
);

/** Which bank booking repays which instalment; null is an extra repayment (BE94). */
export const loanPayments = pgTable(
  'loan_payments',
  {
    id: id(),
    administrationId: administrationId(),
    loanId: uuid('loan_id').notNull(),
    instalmentId: uuid('instalment_id'),
    journalEntryId: uuid('journal_entry_id').notNull(),
    principalCents: money('principal_cents').notNull(),
    shortCents: money('short_cents').notNull(),
    interestCents: money('interest_cents').notNull(),
  },
  (t) => [
    unique('loan_payments_administration_id_id_key').on(t.administrationId, t.id),
    unique('loan_payments_entry_key').on(t.administrationId, t.journalEntryId),
    foreignKey({ name: 'loan_payments_loan_fk', columns: [t.administrationId, t.loanId], foreignColumns: [loans.administrationId, loans.id] }),
    foreignKey({ name: 'loan_payments_instalment_fk', columns: [t.administrationId, t.instalmentId], foreignColumns: [loanInstalments.administrationId, loanInstalments.id] }),
    foreignKey({ name: 'loan_payments_entry_fk', columns: [t.administrationId, t.journalEntryId], foreignColumns: [journalEntries.administrationId, journalEntries.id] }),
  ],
);

/** What the memoriaal entries at the end of a year do for a loan (BE94). */
export const loanBookings = pgTable(
  'loan_bookings',
  {
    id: id(),
    administrationId: administrationId(),
    loanId: uuid('loan_id').notNull(),
    manualEntryId: uuid('manual_entry_id').notNull(),
    kind: text('kind').$type<'reclass' | 'interest' | 'interest_reversal'>().notNull(),
    year: integer('year').notNull(),
    amountCents: money('amount_cents').notNull(),
  },
  (t) => [
    unique('loan_bookings_administration_id_id_key').on(t.administrationId, t.id),
    unique('loan_bookings_entry_key').on(t.administrationId, t.loanId, t.manualEntryId, t.kind),
    foreignKey({ name: 'loan_bookings_loan_fk', columns: [t.administrationId, t.loanId], foreignColumns: [loans.administrationId, loans.id] }),
    foreignKey({ name: 'loan_bookings_manual_entry_fk', columns: [t.administrationId, t.manualEntryId], foreignColumns: [manualEntries.administrationId, manualEntries.id] }).onDelete('cascade'),
  ],
);

/** A part of a booking that belongs to another year, with its pair of memoriaal entries (Belgium, BE31). */
export const accruals = pgTable(
  'accruals',
  {
    id: id(),
    administrationId: administrationId(),
    sourceEntryId: uuid('source_entry_id').notNull(),
    ledgerAccountId: uuid('ledger_account_id').notNull(),
    direction: text('direction').$type<AccrualDirection>().notNull(),
    /** The year of the first entry, on 31 December; the second is on 1 January after it. */
    year: integer('year').notNull(),
    amountCents: money('amount_cents').notNull(),
    firstManualEntryId: uuid('first_manual_entry_id').notNull(),
    secondManualEntryId: uuid('second_manual_entry_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('accruals_administration_id_id_key').on(t.administrationId, t.id),
    unique('accruals_first_entry_key').on(t.administrationId, t.firstManualEntryId),
    unique('accruals_second_entry_key').on(t.administrationId, t.secondManualEntryId),
    foreignKey({ name: 'accruals_source_entry_fk', columns: [t.administrationId, t.sourceEntryId], foreignColumns: [journalEntries.administrationId, journalEntries.id] }),
    foreignKey({ name: 'accruals_ledger_account_fk', columns: [t.administrationId, t.ledgerAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
    foreignKey({ name: 'accruals_first_entry_fk', columns: [t.administrationId, t.firstManualEntryId], foreignColumns: [manualEntries.administrationId, manualEntries.id] }),
    foreignKey({ name: 'accruals_second_entry_fk', columns: [t.administrationId, t.secondManualEntryId], foreignColumns: [manualEntries.administrationId, manualEntries.id] }),
  ],
);

/** Why a finding of the yearly check is right as it is, for both countries (BE32). */
export const yearCheckExplanations = pgTable(
  'year_check_explanations',
  {
    id: id(),
    administrationId: administrationId(),
    year: integer('year').notNull(),
    findingKey: text('finding_key').notNull(),
    /** The facts of the finding at that moment: when they change, the explanation no longer counts. */
    fingerprint: text('fingerprint').notNull(),
    reason: text('reason').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('year_check_explanations_administration_id_id_key').on(t.administrationId, t.id), unique('year_check_explanations_finding_key').on(t.administrationId, t.year, t.findingKey)],
);

/** Annual accounts filed with the National Bank, kept as comparatives and as the source of the opening balance (Belgium, BE33). */
export const filedAccounts = pgTable(
  'filed_accounts',
  {
    id: id(),
    administrationId: administrationId(),
    fiscalYear: integer('fiscal_year').notNull(),
    documentId: uuid('document_id').notNull(),
    modelSize: text('model_size').$type<'micro' | 'abridged' | 'full'>().notNull(),
    capital: text('capital').$type<CapitalModel>().notNull(),
    companyName: text('company_name'),
    /** The headings of its year and of the year before it: { current, prior }. */
    figures: jsonb('figures').notNull(),
    openingEntryId: uuid('opening_entry_id'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('filed_accounts_administration_id_id_key').on(t.administrationId, t.id),
    unique('filed_accounts_fiscal_year_key').on(t.administrationId, t.fiscalYear),
    unique('filed_accounts_opening_entry_key').on(t.administrationId, t.openingEntryId),
    foreignKey({ name: 'filed_accounts_document_fk', columns: [t.administrationId, t.documentId], foreignColumns: [documents.administrationId, documents.id] }),
    foreignKey({ name: 'filed_accounts_opening_entry_fk', columns: [t.administrationId, t.openingEntryId], foreignColumns: [manualEntries.administrationId, manualEntries.id] }),
  ],
);

/** What the user fills in per year for a filing, one row per kind (Belgium, BE34). Booked amounts are never in here. */
export const yearInputs = pgTable(
  'year_inputs',
  {
    id: id(),
    administrationId: administrationId(),
    fiscalYear: integer('fiscal_year').notNull(),
    kind: text('kind').notNull(),
    data: jsonb('data').notNull(),
    updatedByUserId: text('updated_by_user_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [unique('year_inputs_administration_id_id_key').on(t.administrationId, t.id), unique('year_inputs_year_kind_key').on(t.administrationId, t.fiscalYear, t.kind)],
);

/** The cars of a company, for the deductible part of their costs (Belgium, BE35). */
export const cars = pgTable(
  'cars',
  {
    id: id(),
    administrationId: administrationId(),
    name: text('name').notNull(),
    van: boolean('van').notNull().default(false),
    fuel: text('fuel').$type<CarFuel>().notNull(),
    co2: integer('co2'),
    orderedOn: date('ordered_on').notNull(),
    inUseFrom: date('in_use_from').notNull(),
    inUseUntil: date('in_use_until'),
    fixedAssetId: uuid('fixed_asset_id'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('cars_administration_id_id_key').on(t.administrationId, t.id),
    unique('cars_fixed_asset_key').on(t.administrationId, t.fixedAssetId),
    foreignKey({ name: 'cars_fixed_asset_fk', columns: [t.administrationId, t.fixedAssetId], foreignColumns: [fixedAssets.administrationId, fixedAssets.id] }),
  ],
);

/** The car the user chose for a booked cost. */
export const carCosts = pgTable(
  'car_costs',
  {
    id: id(),
    administrationId: administrationId(),
    journalLineId: uuid('journal_line_id').notNull(),
    carId: uuid('car_id').notNull(),
    fuel: boolean('fuel').notNull().default(false),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('car_costs_administration_id_id_key').on(t.administrationId, t.id),
    unique('car_costs_line_key').on(t.administrationId, t.journalLineId),
    foreignKey({ name: 'car_costs_line_fk', columns: [t.administrationId, t.journalLineId], foreignColumns: [journalLines.administrationId, journalLines.id] }),
    foreignKey({ name: 'car_costs_car_fk', columns: [t.administrationId, t.carId], foreignColumns: [cars.administrationId, cars.id] }),
  ],
);

/** Who gets a slip 281.50: personal data that can be deleted (Belgium, BE37). */
export const feeBeneficiaries = pgTable(
  'fee_beneficiaries',
  {
    id: id(),
    administrationId: administrationId(),
    contactId: uuid('contact_id').notNull(),
    kind: text('kind').$type<'individual' | 'company'>().notNull(),
    name: text('name').notNull(),
    firstName: text('first_name').notNull().default(''),
    street: text('street').notNull().default(''),
    number: text('number').notNull().default(''),
    box: text('box').notNull().default(''),
    postalCode: text('postal_code').notNull().default(''),
    city: text('city').notNull().default(''),
    country: text('country').notNull().default('BE'),
    nationalNumber: text('national_number'),
    enterpriseNumber: text('enterprise_number'),
    updatedByUserId: text('updated_by_user_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('fee_beneficiaries_administration_id_id_key').on(t.administrationId, t.id),
    unique('fee_beneficiaries_contact_key').on(t.administrationId, t.contactId),
    foreignKey({ name: 'fee_beneficiaries_contact_fk', columns: [t.administrationId, t.contactId], foreignColumns: [contacts.administrationId, contacts.id] }),
  ],
);

/** Bank accounts and loans in a foreign currency (Belgium, BE39). */
export const currencyAccounts = pgTable(
  'currency_accounts',
  {
    id: id(),
    administrationId: administrationId(),
    name: text('name').notNull(),
    kind: text('kind').$type<'bank' | 'loan'>().notNull(),
    currency: text('currency').notNull(),
    ledgerAccountId: uuid('ledger_account_id').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('currency_accounts_administration_id_id_key').on(t.administrationId, t.id),
    unique('currency_accounts_ledger_account_key').on(t.administrationId, t.ledgerAccountId),
    foreignKey({ name: 'currency_accounts_ledger_account_fk', columns: [t.administrationId, t.ledgerAccountId], foreignColumns: [ledgerAccounts.administrationId, ledgerAccounts.id] }),
  ],
);

export const currencyMovements = pgTable(
  'currency_movements',
  {
    id: id(),
    administrationId: administrationId(),
    currencyAccountId: uuid('currency_account_id').notNull(),
    kind: text('kind').$type<'opening' | 'movement' | 'valuation'>().notNull(),
    date: date('date').notNull(),
    description: text('description').notNull(),
    foreignCents: money('foreign_cents').notNull(),
    euroCents: money('euro_cents').notNull(),
    realisedCents: money('realised_cents').notNull().default(0),
    /** Foreign units per euro times 10^6. */
    rateE6: bigint('rate_e6', { mode: 'number' }),
    rateSource: text('rate_source'),
    manualEntryId: uuid('manual_entry_id'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('currency_movements_administration_id_id_key').on(t.administrationId, t.id),
    foreignKey({ name: 'currency_movements_account_fk', columns: [t.administrationId, t.currencyAccountId], foreignColumns: [currencyAccounts.administrationId, currencyAccounts.id] }),
  ],
);

/** Payouts of Stripe that became memoriaal entries (Belgium, BE40). */
export const stripePayoutEntries = pgTable(
  'stripe_payout_entries',
  {
    id: id(),
    administrationId: administrationId(),
    payoutId: text('payout_id').notNull(),
    payoutDate: date('payout_date').notNull(),
    payoutNetCents: money('payout_net_cents').notNull(),
    month: text('month').notNull(),
    salesCents: money('sales_cents').notNull(),
    refundsCents: money('refunds_cents').notNull(),
    feesCents: money('fees_cents').notNull(),
    manualEntryId: uuid('manual_entry_id').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('stripe_payout_entries_administration_id_id_key').on(t.administrationId, t.id),
    unique('stripe_payout_entries_payout_key').on(t.administrationId, t.payoutId, t.month),
    foreignKey({ name: 'stripe_payout_entries_manual_entry_fk', columns: [t.administrationId, t.manualEntryId], foreignColumns: [manualEntries.administrationId, manualEntries.id] }).onDelete('cascade'),
  ],
);

/** The receipt of a payment with Pleo (Belgium, BE41). */
export const pleoReceipts = pgTable(
  'pleo_receipts',
  {
    id: id(),
    administrationId: administrationId(),
    bankTransactionId: uuid('bank_transaction_id').notNull(),
    purchaseDocumentId: uuid('purchase_document_id').notNull(),
    receiptNumber: text('receipt_number').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('pleo_receipts_administration_id_id_key').on(t.administrationId, t.id),
    unique('pleo_receipts_transaction_key').on(t.administrationId, t.bankTransactionId),
    unique('pleo_receipts_document_key').on(t.administrationId, t.purchaseDocumentId),
    foreignKey({ name: 'pleo_receipts_transaction_fk', columns: [t.administrationId, t.bankTransactionId], foreignColumns: [bankTransactions.administrationId, bankTransactions.id] }),
    foreignKey({ name: 'pleo_receipts_document_fk', columns: [t.administrationId, t.purchaseDocumentId], foreignColumns: [purchaseDocuments.administrationId, purchaseDocuments.id] }).onDelete('cascade'),
  ],
);

/** A random sample of booked purchase documents that was read again (Belgium, BE43). */
export const documentReviews = pgTable(
  'document_reviews',
  {
    id: id(),
    administrationId: administrationId(),
    fiscalYear: integer('fiscal_year').notNull(),
    model: text('model').notNull(),
    promptVersion: text('prompt_version').notNull(),
    seed: bigint('seed', { mode: 'number' }).notNull(),
    universeSize: integer('universe_size').notNull(),
    sampleSize: integer('sample_size').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('document_reviews_administration_id_id_key').on(t.administrationId, t.id)],
);

export const documentReviewItems = pgTable(
  'document_review_items',
  {
    id: id(),
    administrationId: administrationId(),
    documentReviewId: uuid('document_review_id').notNull(),
    purchaseDocumentId: uuid('purchase_document_id').notNull(),
    status: text('status').$type<'pending' | 'ok' | 'doubt' | 'unreadable'>().notNull().default('pending'),
    findings: jsonb('findings').notNull().default([]),
    error: text('error'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
  },
  (t) => [
    unique('document_review_items_administration_id_id_key').on(t.administrationId, t.id),
    unique('document_review_items_document_key').on(t.administrationId, t.documentReviewId, t.purchaseDocumentId),
    foreignKey({ name: 'document_review_items_review_fk', columns: [t.administrationId, t.documentReviewId], foreignColumns: [documentReviews.administrationId, documentReviews.id] }),
    foreignKey({ name: 'document_review_items_purchase_fk', columns: [t.administrationId, t.purchaseDocumentId], foreignColumns: [purchaseDocuments.administrationId, purchaseDocuments.id] }),
  ],
);

/** Tax advice about a year; every version is a row of its own (Belgium, BE44). */
export const taxAdvices = pgTable(
  'tax_advices',
  {
    id: id(),
    administrationId: administrationId(),
    fiscalYear: integer('fiscal_year').notNull(),
    summary: text('summary').notNull(),
    assumptions: text('assumptions').notNull().default(''),
    recommendations: jsonb('recommendations').notNull(),
    figures: jsonb('figures').notNull(),
    provisional: boolean('provisional').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('tax_advices_administration_id_id_key').on(t.administrationId, t.id)],
);

/** Which AI reads the purchase documents; no row: the settings of the server (BE52). The key is encrypted (src/lib/secret-box.ts). */
export const aiSettings = pgTable(
  'ai_settings',
  {
    id: id(),
    administrationId: administrationId(),
    provider: text('provider').$type<'anthropic' | 'openai' | 'local'>().notNull(),
    model: text('model'),
    apiKeyEncrypted: text('api_key_encrypted'),
    apiKeyLast4: text('api_key_last4'),
    chatGptSessionEncrypted: text('chatgpt_session_encrypted'),
    updatedByUserId: text('updated_by_user_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('ai_settings_administration_id_id_key').on(t.administrationId, t.id), unique('ai_settings_administration_id_key').on(t.administrationId)],
);

/** The Peppol provider of an administration, with its encrypted key (Belgium, BE67). */
export const peppolSettings = pgTable(
  'peppol_settings',
  {
    id: id(),
    administrationId: administrationId(),
    provider: text('provider').$type<'peppyrus'>().notNull(),
    environment: text('environment').$type<PeppolEnvironment>().notNull(),
    apiKeyEncrypted: text('api_key_encrypted').notNull(),
    apiKeyLast4: text('api_key_last4').notNull(),
    /** The address of this company on Peppol, as the provider gave it. */
    participantId: text('participant_id').notNull(),
    /** Fetch what comes in, every hour and on request. */
    receive: boolean('receive').notNull().default(false),
    /** The last time the inbox was looked at, and what went wrong then. */
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    problem: text('problem'),
    updatedByUserId: text('updated_by_user_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('peppol_settings_administration_id_id_key').on(t.administrationId, t.id), unique('peppol_settings_administration_id_key').on(t.administrationId)],
);

/** A sales invoice that was sent through Peppol; the index allows a second one only after a failure (Belgium, BE67). */
export const peppolDeliveries = pgTable(
  'peppol_deliveries',
  {
    id: id(),
    administrationId: administrationId(),
    salesInvoiceId: uuid('sales_invoice_id').notNull(),
    provider: text('provider').$type<'peppyrus'>().notNull(),
    environment: text('environment').$type<PeppolEnvironment>().notNull(),
    sender: text('sender').notNull(),
    recipient: text('recipient').notNull(),
    /** The file exactly as it was sent. */
    documentId: uuid('document_id').notNull(),
    status: text('status').$type<PeppolStatus>().notNull().default('sending'),
    providerMessageId: text('provider_message_id'),
    problem: text('problem'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('peppol_deliveries_administration_id_id_key').on(t.administrationId, t.id),
    uniqueIndex('peppol_deliveries_once_key').on(t.administrationId, t.salesInvoiceId, t.environment).where(sql`${t.status} <> 'failed'`),
  ],
);

/** A message that came in through Peppol, stored before it is confirmed to the provider (Belgium, BE67). */
export const peppolReceipts = pgTable(
  'peppol_receipts',
  {
    id: id(),
    administrationId: administrationId(),
    provider: text('provider').$type<'peppyrus'>().notNull(),
    environment: text('environment').$type<PeppolEnvironment>().notNull(),
    providerMessageId: text('provider_message_id').notNull(),
    sender: text('sender').notNull(),
    documentType: text('document_type').notNull(),
    /** The original. */
    documentId: uuid('document_id').notNull(),
    /** Null when it could not become a draft, or when that draft was deleted. */
    purchaseDocumentId: uuid('purchase_document_id'),
    /** Why there is no draft. */
    problem: text('problem'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [unique('peppol_receipts_administration_id_id_key').on(t.administrationId, t.id), unique('peppol_receipts_message_key').on(t.administrationId, t.provider, t.environment, t.providerMessageId)],
);

/** A mail account that an owner connected (BE68). The tokens or the password are encrypted (src/lib/secret-box.ts). */
export const mailAccounts = pgTable(
  'mail_accounts',
  {
    id: id(),
    administrationId: administrationId(),
    provider: text('provider').$type<'microsoft' | 'gmail'>().notNull(),
    email: text('email').notNull(),
    mayRead: boolean('may_read').notNull(),
    secretEncrypted: text('secret_encrypted').notNull(),
    ended: boolean('ended').notNull().default(false),
    updatedByUserId: text('updated_by_user_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('mail_accounts_administration_id_id_key').on(t.administrationId, t.id), unique('mail_accounts_administration_id_provider_email_key').on(t.administrationId, t.provider, t.email)],
);

/** Which account mails the invoices and which mailbox has the purchase invoices; nothing chosen: the settings of the server, and no mailbox (BE68). */
export const mailSettings = pgTable(
  'mail_settings',
  {
    id: id(),
    administrationId: administrationId(),
    sendAccountId: uuid('send_account_id'),
    fromAddress: text('from_address'),
    fromName: text('from_name'),
    replyTo: text('reply_to'),
    readAccountId: uuid('read_account_id'),
    readMailbox: text('read_mailbox'),
    readFolderId: text('read_folder_id'),
    readFolderName: text('read_folder_name'),
    processedFolderId: text('processed_folder_id'),
    processedFolderName: text('processed_folder_name'),
    /** Take the purchase invoices out of the folder, every hour and on request (BE72). */
    collect: boolean('collect').notNull().default(false),
    /** The last time the folder was looked at, and what went wrong then. */
    collectedAt: timestamp('collected_at', { withTimezone: true }),
    collectProblem: text('collect_problem'),
    updatedByUserId: text('updated_by_user_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('mail_settings_administration_id_id_key').on(t.administrationId, t.id),
    unique('mail_settings_administration_id_key').on(t.administrationId),
    foreignKey({ name: 'mail_settings_send_account_fk', columns: [t.administrationId, t.sendAccountId], foreignColumns: [mailAccounts.administrationId, mailAccounts.id] }),
    foreignKey({ name: 'mail_settings_read_account_fk', columns: [t.administrationId, t.readAccountId], foreignColumns: [mailAccounts.administrationId, mailAccounts.id] }),
  ],
);

/** A mail from the folder with purchase invoices that was looked at, so that it is never looked at twice (BE72). */
export const mailReceipts = pgTable(
  'mail_receipts',
  {
    id: id(),
    administrationId: administrationId(),
    /** Which mail in which mailbox, hashed. */
    mailRef: text('mail_ref').notNull(),
    /** What is in the mail, hashed: the same mail in another folder or under another number is the same. */
    mailKey: text('mail_key').notNull(),
    /** Without an invoice nothing about the mail is kept, and it stays where it is. */
    outcome: text('outcome').$type<'collected' | 'unreadable' | 'no_invoice'>().notNull(),
    sender: text('sender'),
    subject: text('subject'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    /** What was not taken, and why. */
    note: text('note'),
    movedAt: timestamp('moved_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [unique('mail_receipts_administration_id_id_key').on(t.administrationId, t.id), unique('mail_receipts_ref_key').on(t.administrationId, t.mailRef), unique('mail_receipts_key_key').on(t.administrationId, t.mailKey)],
);

/** A purchase draft that came out of a mail (BE72). */
export const mailReceiptDocuments = pgTable(
  'mail_receipt_documents',
  {
    id: id(),
    administrationId: administrationId(),
    mailReceiptId: uuid('mail_receipt_id').notNull(),
    filename: text('filename').notNull(),
    /** Null when that draft was deleted. */
    purchaseDocumentId: uuid('purchase_document_id'),
    /** The same file was there already. */
    known: boolean('known').notNull(),
  },
  (t) => [unique('mail_receipt_documents_administration_id_id_key').on(t.administrationId, t.id), index('mail_receipt_documents_receipt_idx').on(t.administrationId, t.mailReceiptId)],
);

/** A receipt with a payment that was booked straight on costs: only proof, never booked (BE73). */
export const paymentDocuments = pgTable(
  'payment_documents',
  {
    id: id(),
    administrationId: administrationId(),
    bankTransactionId: uuid('bank_transaction_id').notNull(),
    documentId: uuid('document_id').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('payment_documents_administration_id_id_key').on(t.administrationId, t.id), unique('payment_documents_file_key').on(t.administrationId, t.bankTransactionId, t.documentId), index('payment_documents_document_idx').on(t.administrationId, t.documentId)],
);

/** A sales invoice that comes back every so many months; the app prepares a draft (BE74). */
export const recurringInvoices = pgTable(
  'recurring_invoices',
  {
    id: id(),
    administrationId: administrationId(),
    contactId: uuid('contact_id').notNull(),
    status: text('status').$type<'active' | 'paused' | 'stopped'>().notNull().default('active'),
    intervalMonths: integer('interval_months').notNull(),
    /** The chosen day of the month; a shorter month uses its last day. */
    day: integer('day').notNull(),
    /** The first period without a draft. */
    nextDate: date('next_date').notNull(),
    endDate: date('end_date'),
    reference: text('reference'),
    notes: text('notes'),
    language: text('language').$type<InvoiceLanguage>().notNull(),
    /** Why the last draft could not be made. */
    problem: text('problem'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('recurring_invoices_administration_id_id_key').on(t.administrationId, t.id)],
);

export const recurringInvoiceLines = pgTable(
  'recurring_invoice_lines',
  {
    id: id(),
    administrationId: administrationId(),
    recurringInvoiceId: uuid('recurring_invoice_id').notNull(),
    position: integer('position').notNull(),
    productId: uuid('product_id'),
    description: text('description').notNull(),
    quantityMilli: bigint('quantity_milli', { mode: 'number' }).notNull(),
    unitPriceCents: money('unit_price_cents').notNull(),
    vatCodeId: uuid('vat_code_id').notNull(),
    revenueAccountId: uuid('revenue_account_id').notNull(),
  },
  (t) => [unique('recurring_invoice_lines_administration_id_id_key').on(t.administrationId, t.id), unique('recurring_invoice_lines_position_key').on(t.recurringInvoiceId, t.position)],
);

/** A period that got its draft. The row stays when that draft is deleted, so that the period never comes back (BE74). */
export const recurringInvoicePeriods = pgTable(
  'recurring_invoice_periods',
  {
    id: id(),
    administrationId: administrationId(),
    recurringInvoiceId: uuid('recurring_invoice_id').notNull(),
    periodDate: date('period_date').notNull(),
    preparedOn: date('prepared_on').notNull(),
    salesInvoiceId: uuid('sales_invoice_id'),
  },
  (t) => [
    unique('recurring_invoice_periods_administration_id_id_key').on(t.administrationId, t.id),
    unique('recurring_invoice_periods_period_key').on(t.administrationId, t.recurringInvoiceId, t.periodDate),
    index('recurring_invoice_periods_invoice_idx').on(t.administrationId, t.salesInvoiceId),
  ],
);

/** What VIES said about the VAT number of a contact; never changed (BE75). */
export const vatIdChecks = pgTable(
  'vat_id_checks',
  {
    id: id(),
    administrationId: administrationId(),
    contactId: uuid('contact_id').notNull(),
    vatId: text('vat_id').notNull(),
    valid: boolean('valid').notNull(),
    name: text('name'),
    address: text('address'),
    createdByUserId: text('created_by_user_id').notNull(),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('vat_id_checks_administration_id_id_key').on(t.administrationId, t.id), index('vat_id_checks_contact_idx').on(t.administrationId, t.contactId, t.checkedAt)],
);

/** A suggested booking rule that the user did not want (BE76). */
export const dismissedRuleSuggestions = pgTable(
  'dismissed_rule_suggestions',
  {
    id: id(),
    administrationId: administrationId(),
    matchField: text('match_field').notNull(),
    matchValue: text('match_value').notNull(),
    direction: text('direction').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('dismissed_rule_suggestions_administration_id_id_key').on(t.administrationId, t.id), unique('dismissed_rule_suggestions_value_key').on(t.administrationId, t.matchField, t.matchValue, t.direction)],
);

/** After how many days a reminder is due (BE78); without a row the standard of src/core/payment-reminder.ts applies. */
export const reminderSettings = pgTable(
  'reminder_settings',
  {
    id: id(),
    administrationId: administrationId(),
    firstDays: integer('first_days').notNull(),
    nextDays: integer('next_days').notNull(),
    updatedByUserId: text('updated_by_user_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('reminder_settings_administration_id_id_key').on(t.administrationId, t.id), unique('reminder_settings_administration_key').on(t.administrationId)],
);

/** The own texts of the reminders (BE78). */
export const reminderTexts = pgTable(
  'reminder_texts',
  {
    id: id(),
    administrationId: administrationId(),
    kind: text('kind').$type<ReminderKind>().notNull(),
    language: text('language').$type<InvoiceLanguage>().notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('reminder_texts_administration_id_id_key').on(t.administrationId, t.id), unique('reminder_texts_kind_key').on(t.administrationId, t.kind, t.language)],
);

/** One import of sales invoices from an earlier program; its invoices are only made in the same transaction (Belgium, BE55). */
export const salesInvoiceImports = pgTable(
  'sales_invoice_imports',
  {
    id: id(),
    administrationId: administrationId(),
    invoiceCount: integer('invoice_count').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdVia: text('created_via').notNull(),
    createdAt: createdAt(),
    createdXact: bigint('created_xact', { mode: 'number' })
      .notNull()
      .default(sql`(pg_current_xact_id()::text)::bigint`),
  },
  (t) => [unique('sales_invoice_imports_administration_id_id_key').on(t.administrationId, t.id)],
);

export const ledgerImports = pgTable(
  'ledger_imports',
  {
    id: id(),
    administrationId: administrationId(),
    /** The auditfile; null for a start with an opening balance (0031_opening_balance.sql). */
    documentId: uuid('document_id'),
    format: text('format').notNull(),
    fiscalYear: integer('fiscal_year').notNull(),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    accountMapping: jsonb('account_mapping').notNull(),
    vatCodeMapping: jsonb('vat_code_mapping').notNull(),
    entryCount: integer('entry_count').notNull(),
    createdByUserId: text('created_by_user_id'),
    createdVia: text('created_via').notNull(),
    createdAt: createdAt(),
    // Transaction that created the import: its entries and documents can only be added in it (0007).
    createdXact: bigint('created_xact', { mode: 'number' })
      .notNull()
      .default(sql`(pg_current_xact_id()::text)::bigint`),
  },
  (t) => [
    unique('ledger_imports_administration_id_id_key').on(t.administrationId, t.id),
    unique('ledger_imports_fiscal_year_key').on(t.administrationId, t.fiscalYear),
    foreignKey({ name: 'ledger_imports_document_fk', columns: [t.administrationId, t.documentId], foreignColumns: [documents.administrationId, documents.id] }),
  ],
);

/** A SEPA payment file for purchase invoices, for both countries (BE92). Books nothing; it can only be withdrawn. */
export const paymentFiles = pgTable(
  'payment_files',
  {
    id: id(),
    administrationId: administrationId(),
    bankAccountId: uuid('bank_account_id').notNull(),
    messageId: text('message_id').notNull(),
    executionDate: date('execution_date').notNull(),
    totalCents: money('total_cents').notNull(),
    xml: text('xml').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnByUserId: text('withdrawn_by_user_id'),
  },
  (t) => [unique('payment_files_administration_id_id_key').on(t.administrationId, t.id), unique('payment_files_message_key').on(t.administrationId, t.messageId)],
);

export const paymentFilePayments = pgTable(
  'payment_file_payments',
  {
    id: id(),
    administrationId: administrationId(),
    paymentFileId: uuid('payment_file_id').notNull(),
    position: integer('position').notNull(),
    contactId: uuid('contact_id'),
    name: text('name').notNull(),
    iban: text('iban').notNull(),
    amountCents: money('amount_cents').notNull(),
    referenceKind: text('reference_kind').$type<'ogm' | 'rf' | 'text'>().notNull(),
    reference: text('reference').notNull(),
  },
  (t) => [unique('payment_file_payments_administration_id_id_key').on(t.administrationId, t.id), unique('payment_file_payments_position_key').on(t.administrationId, t.paymentFileId, t.position)],
);

/** What a payment settles; a credit note is negative. `openCents` is what the books said when the file was made. */
export const paymentFileDocuments = pgTable(
  'payment_file_documents',
  {
    id: id(),
    administrationId: administrationId(),
    paymentId: uuid('payment_id').notNull(),
    purchaseDocumentId: uuid('purchase_document_id').notNull(),
    amountCents: money('amount_cents').notNull(),
    openCents: money('open_cents').notNull(),
  },
  (t) => [unique('payment_file_documents_administration_id_id_key').on(t.administrationId, t.id), unique('payment_file_documents_document_key').on(t.administrationId, t.paymentId, t.purchaseDocumentId), index('payment_file_documents_purchase_idx').on(t.administrationId, t.purchaseDocumentId)],
);

/** A budget per account per year, spread over the months (BE97, for both countries). A plan, never a booking. */
export const budgetMonths = pgTable(
  'budget_months',
  {
    id: id(),
    administrationId: administrationId(),
    year: integer('year').notNull(),
    ledgerAccountId: uuid('ledger_account_id').notNull(),
    month: integer('month').notNull(),
    amountCents: money('amount_cents').notNull(),
  },
  (t) => [unique('budget_months_administration_id_id_key').on(t.administrationId, t.id), unique('budget_months_month_key').on(t.administrationId, t.year, t.ledgerAccountId, t.month), index('budget_months_account_idx').on(t.administrationId, t.ledgerAccountId)],
);

/** An amount the user expects on the bank account, for the cash forecast (BE98, for both countries). Never a booking. */
export const expectedPayments = pgTable(
  'expected_payments',
  {
    id: id(),
    administrationId: administrationId(),
    description: text('description').notNull(),
    /** Positive comes in, negative goes out. */
    amountCents: money('amount_cents').notNull(),
    firstOn: date('first_on').notNull(),
    /** Null for once. */
    intervalMonths: integer('interval_months'),
    endOn: date('end_on'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('expected_payments_administration_id_id_key').on(t.administrationId, t.id)],
);
