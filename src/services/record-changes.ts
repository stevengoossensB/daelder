import { type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CAR_FUEL_LABELS } from '@/core/belgium/cars';
import { type InvoiceLanguage, LANGUAGE_NAMES } from '@/core/invoice-language';
import { MAIL_KIND_NAMES } from '@/core/invoice-mail';
import { BELGIAN_LEGAL_FORMS, LEGAL_FORMS } from '@/core/legal-forms';
import { formatEuro } from '@/core/money';
import { formatSharePercentage } from '@/core/partners';
import { REMINDER_KIND_NAMES } from '@/core/payment-reminder';
import { formatDateNl } from '@/core/sales-invoice';
import { RECORD_HISTORY } from '@/db/record-history';
import { type Tx } from '@/db/types';
import { ROLE_NAMES } from './permissions';
import { userNames } from './user-names';

/** The earlier values of master data (B237), kept by the database in record_changes, in words for "Wie deed wat". */

export const recordChangeSchema = z.object({
  table: z.string(),
  recordId: z.string(),
  record: z.string().describe('Welk gegeven, bijvoorbeeld: Contact Bakkerij Jansen.'),
  operation: z.enum(['update', 'delete']).describe('update: gewijzigd, met alleen de gewijzigde velden. delete: verwijderd, met de velden die waren ingevuld.'),
  fields: z.array(
    z.object({
      column: z.string(),
      name: z.string(),
      oldValue: z.string().nullable().describe('De waarde ervoor, leesbaar. "leeg" als er niets stond; null als alleen bekend is dat het veld is gewijzigd.'),
      newValue: z.string().nullable().describe('De waarde erna, op dezelfde manier. Bij delete altijd null.'),
    }),
  ),
});
export type RecordChange = z.infer<typeof recordChangeSchema>;

/** Numbering all customers changes each of them; the export has every change. */
export const MAX_CHANGES = 50;

const TABLE_NAMES: Record<string, string> = {
  administrations: 'Administratie',
  memberships: 'Toegang van',
  ledger_accounts: 'Grootboekrekening',
  vat_codes: 'Btw-code',
  partners: 'Vennoot',
  contacts: 'Contact',
  contact_ibans: 'IBAN van een contact',
  products: 'Product',
  bank_accounts: 'Bankrekening',
  booking_rules: 'Boekingsregel',
  invoice_email_texts: 'Mailtekst',
  cars: 'Wagen',
  reminder_settings: 'Betalingsherinneringen',
  reminder_texts: 'Tekst van een herinnering',
};

/** Also the order in which the fields are shown. */
const COLUMN_NAMES: Record<string, string> = {
  code: 'Code',
  customer_number: 'Klantnummer',
  product_number: 'Productnummer',
  name: 'Naam',
  company_name: 'Bedrijfsnaam',
  legal_name: 'Juridische naam',
  legal_form: 'Rechtsvorm',
  role: 'Rol',
  contact_id: 'Contact',
  attention: 'T.a.v.',
  address_line1: 'Adres',
  address_line2: 'Adres (regel 2)',
  postal_code: 'Postcode',
  city: 'Plaats',
  country_code: 'Land',
  bookkeeping_country: 'Boekhouding van',
  email: 'E-mailadres',
  phone: 'Telefoon',
  kvk_number: 'KVK-nummer',
  enterprise_number: 'Ondernemingsnummer',
  vat_id: 'Btw-id',
  iban: 'IBAN',
  bic: 'BIC',
  bank_name: 'Naam van de bank',
  is_customer: 'Klant',
  is_supplier: 'Leverancier',
  language: 'Taal',
  external_ref: 'Eigen referentie',
  description: 'Omschrijving',
  unit: 'Eenheid',
  unit_price_cents: 'Prijs',
  type: 'Type',
  system_role: 'Systeemrol',
  closes_at_year_end: 'Gaat bij de jaarafsluiting naar 0',
  partner_id: 'Vennoot',
  partner_role: 'Rol bij de vennoot',
  position: 'Volgorde',
  profit_share_ppm: 'Winstpercentage',
  priority: 'Volgorde',
  match_field: 'Veld',
  match_operator: 'Voorwaarde',
  match_value: 'Waarde',
  direction: 'Richting',
  action: 'Actie',
  ledger_account_id: 'Grootboekrekening',
  revenue_account_id: 'Omzetrekening',
  default_expense_account_id: 'Standaard kostenrekening',
  vat_code_id: 'Btw-code',
  default_vat_code_id: 'Standaard btw-code',
  default_purchase_vat_code_id: 'Standaard btw-code inkoop',
  default_sales_vat_code_id: 'Standaard btw-code verkoop',
  rate_bps: 'Tarief',
  deductible_bps: 'Aftrekbaar deel van de btw',
  mechanism: 'Btw-berekening',
  base_rubric: 'Rubriek omzet',
  vat_rubric: 'Rubriek btw',
  deduction_rubric: 'Rubriek voorbelasting',
  period_basis: 'Datum voor de aangifte',
  requires_customer_vat_id: 'Btw-id van de klant verplicht',
  invoice_note: 'Tekst op de factuur',
  payment_term_days: 'Betaaltermijn (dagen)',
  default_payment_term_days: 'Betaaltermijn (dagen)',
  bookkeeping_start_date: 'Start van de boekhouding',
  import_start_date: 'Importstartdatum',
  update_reminder: 'Herinnering',
  vat_period: 'Btw-aangifte',
  kor_enabled: 'Kleineondernemersregeling',
  logo_document_id: 'Logo',
  invoice_number_format: 'Nummerformaat',
  customer_number_prefix: 'Klantnummers: voorvoegsel',
  customer_number_start: 'Klantnummers: eerste nummer',
  customer_number_on_invoice: 'Klantnummer op de factuur',
  product_number_prefix: 'Productnummers: voorvoegsel',
  product_number_start: 'Productnummers: eerste nummer',
  payment_qr: 'QR-code op de factuur',
  payment_link: 'Betaallink',
  invoice_languages: 'Extra factuurtalen',
  invoice_footer: 'Factuurvoettekst',
  invoice_footers: 'Factuurvoettekst per taal',
  kind: 'Soort',
  subject: 'Onderwerp',
  body: 'Tekst',
  van: 'Lichte vrachtwagen',
  fuel: 'Brandstof',
  co2: 'CO2 (g/km)',
  ordered_on: 'Besteld op',
  in_use_from: 'In gebruik vanaf',
  in_use_until: 'In gebruik tot en met',
  fixed_asset_id: 'Vast actief',
  first_days: 'Dagen tot de eerste herinnering',
  next_days: 'Dagen tussen de volgende herinneringen',
  is_active: 'Actief',
  archived_at: 'Gearchiveerd',
};
const ORDER = Object.keys(COLUMN_NAMES);
const orderOf = (column: string) => (column in COLUMN_NAMES ? ORDER.indexOf(column) : ORDER.length);

const VALUE_NAMES: Record<string, Record<string, string>> = {
  role: ROLE_NAMES,
  language: LANGUAGE_NAMES,
  kind: { ...MAIL_KIND_NAMES, ...REMINDER_KIND_NAMES },
  legal_form: Object.fromEntries([...BELGIAN_LEGAL_FORMS, ...LEGAL_FORMS].map((f) => [f.id, f.name])),
  bookkeeping_country: { NL: 'Nederland', BE: 'België' },
  fuel: CAR_FUEL_LABELS,
  vat_period: { quarter: 'per kwartaal', month: 'per maand', none: 'geen' },
  update_reminder: { monthly: 'elke maand', quarterly: 'elk kwartaal', off: 'uit' },
  type: { asset: 'Activa', liability: 'Passiva', equity: 'Eigen vermogen', revenue: 'Opbrengsten', expense: 'Kosten' },
  direction: { sales: 'Verkoop', purchase: 'Inkoop', in: 'Ontvangst', out: 'Betaling', any: 'Beide' },
  mechanism: { charged: 'berekend', reverse_charge: 'verlegd', none: 'geen' },
  period_basis: { invoice_date: 'factuurdatum', delivery_date: 'leverdatum' },
  match_field: { counterparty_name: 'Naam tegenpartij', counterparty_iban: 'IBAN tegenpartij', description: 'Omschrijving' },
  match_operator: { contains: 'bevat', equals: 'is gelijk aan' },
  action: { book: 'Boeken op rekening', private: 'Privé' },
};

/** Columns that refer to another record, which is shown by its name. */
const REFERENCES: Record<string, string> = {
  contact_id: 'contacts',
  partner_id: 'partners',
  ledger_account_id: 'ledger_accounts',
  revenue_account_id: 'ledger_accounts',
  default_expense_account_id: 'ledger_accounts',
  vat_code_id: 'vat_codes',
  default_vat_code_id: 'vat_codes',
  default_purchase_vat_code_id: 'vat_codes',
  default_sales_vat_code_id: 'vat_codes',
  fixed_asset_id: 'fixed_assets',
};

type Row = Record<string, unknown>;

/** What a record is called: its name, with the code in front if it has one. Null for a row without a name. */
function nameOf(row: Row): string | null {
  const name = row.name ?? row.company_name ?? row.iban;
  return typeof name === 'string' ? [row.code, name].filter(Boolean).join(' ') : null;
}

/** Null when only a change can be shown, not to what: a reference to something without a name. */
function valueText(column: string, value: unknown, names: ReadonlyMap<string, string>): string | null {
  if (column === 'archived_at') return value === null ? 'nee' : 'ja';
  if (value === null || value === '') return 'leeg';
  if (typeof value === 'boolean') return value ? 'ja' : 'nee';
  if (typeof value === 'number') {
    if (column.endsWith('_cents')) return formatEuro(value);
    // One basis point is a hundred parts per million.
    if (column.endsWith('_bps')) return `${formatSharePercentage(value * 100)}%`;
    if (column === 'profit_share_ppm') return `${formatSharePercentage(value)}%`;
    return String(value);
  }
  if (Array.isArray(value)) return value.map((v) => LANGUAGE_NAMES[v as InvoiceLanguage] ?? String(v)).join(', ') || 'leeg';
  if (typeof value === 'object') return Object.entries(value).map(([k, v]) => `${LANGUAGE_NAMES[k as InvoiceLanguage] ?? k}: ${String(v)}`).join('\n') || 'leeg';
  const text = String(value);
  if (column.endsWith('_id') && column !== 'vat_id') return names.get(`${REFERENCES[column]}/${text}`) ?? null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) && (column.endsWith('_date') || column === 'ordered_on' || column.startsWith('in_use_'))) return formatDateNl(text);
  return VALUE_NAMES[column]?.[text] ?? text;
}

/** `table/id` to the name of the record as it is now, or as it was when it was deleted. */
async function namesOfRecords(tx: Tx, administrationId: string, wanted: ReadonlyMap<string, ReadonlySet<string>>): Promise<Map<string, string>> {
  if (wanted.size === 0) return new Map();
  const queries = [...wanted].flatMap(([table, set]): SQL[] => {
    const ids = sql.param([...set]);
    const owner = sql.identifier(table === 'administrations' ? 'id' : 'administration_id');
    return [
      sql`select ${table}::text as "table", t.id::text as id, to_jsonb(t) as "row" from ${sql.identifier(table)} t where t.${owner} = ${administrationId} and t.id = any(${ids}::uuid[])`,
      sql`select table_name, record_id, old_values from record_changes where administration_id = ${administrationId} and table_name = ${table} and operation = 'delete' and record_id = any(${ids}::text[])`,
    ];
  });
  const r = await tx.execute<{ table: string; id: string; row: Row }>(sql.join(queries, sql` union all `));
  return new Map(r.rows.map((x) => [`${x.table}/${x.id}`, nameOf(x.row) ?? '']));
}

/**
 * What changed in the transaction of each of these audit rows: at most MAX_CHANGES records, and how many there were. A
 * record that was updated more than once in it (partners that swap names) is one change, from the first to the last value.
 */
export async function changesOf(tx: Tx, administrationId: string, auditIds: readonly string[]): Promise<Map<string, { changes: RecordChange[]; changeCount: number }>> {
  if (auditIds.length === 0) return new Map();
  const { rows } = await tx.execute<{ auditId: string; table: string; recordId: string; operation: RecordChange['operation']; old: Row; new: Row | null; total: number }>(sql`
    with columns as (
      select a.id as audit_id, c.table_name, c.record_id, c.operation, o.key, min(c.id::text) as first,
             (array_agg(o.value order by c.id))[1] as old, (array_agg(c.new_values -> o.key order by c.id desc))[1] as new
        from audit_log a
        join record_changes c on c.administration_id = a.administration_id and c.created_xact = a.created_xact and c.changed_at = a.occurred_at
        cross join lateral jsonb_each(c.old_values) o
       where a.administration_id = ${administrationId} and a.id = any(${sql.param([...auditIds])}::uuid[])
       group by a.id, c.table_name, c.record_id, c.operation, o.key
    ), records as (
      select audit_id, table_name, record_id, operation, min(first) as first, jsonb_object_agg(key, old) as old,
             case operation when 'update' then jsonb_object_agg(key, new) end as new
        from columns where operation = 'delete' or old <> new
       group by audit_id, table_name, record_id, operation
    ), numbered as (
      select *, row_number() over (partition by audit_id order by first) as n, (count(*) over (partition by audit_id))::int as total from records
    )
    select audit_id as "auditId", table_name as "table", record_id as "recordId", operation, old, new, total from numbered where n <= ${MAX_CHANGES} order by audit_id, n`);

  const wanted = new Map<string, Set<string>>();
  const want = (table: string, id: unknown) => {
    if (typeof id === 'string') wanted.set(table, (wanted.get(table) ?? new Set()).add(id));
  };
  for (const r of rows) {
    if (r.table !== 'memberships' && r.table !== 'invoice_email_texts' && r.table !== 'reminder_texts') want(r.table, r.recordId);
    for (const values of [r.old, r.new ?? {}]) for (const [column, value] of Object.entries(values)) if (REFERENCES[column]) want(REFERENCES[column], value);
  }
  const names = await namesOfRecords(tx, administrationId, wanted);
  const people = await userNames(tx, rows.filter((r) => r.table === 'memberships').map((r) => r.recordId));

  const recordName = (table: string, id: string): string => {
    if (table === 'memberships') return people.get(id) ?? 'iemand zonder account';
    if (table === 'invoice_email_texts' || table === 'reminder_texts') return id.split('/').map((part) => VALUE_NAMES.kind![part] ?? VALUE_NAMES.language![part] ?? part).join(', ');
    return names.get(`${table}/${id}`) ?? '';
  };
  const out = new Map<string, { changes: RecordChange[]; changeCount: number }>();
  for (const r of rows) {
    const history = RECORD_HISTORY[r.table];
    const technical = ['id', 'administration_id', ...(history && 'key' in history ? [...history.key, ...history.leftOut] : [])];
    const columns = Object.keys(r.old).filter((c) => r.operation === 'update' || (!technical.includes(c) && r.old[c] !== null));
    const fields = columns
      .sort((a, b) => orderOf(a) - orderOf(b) || a.localeCompare(b))
      .map((column) => ({
        column,
        name: COLUMN_NAMES[column] ?? column,
        oldValue: valueText(column, r.old[column], names),
        newValue: r.new && valueText(column, r.new[column], names),
      }));
    const entry = out.get(r.auditId) ?? { changes: [], changeCount: r.total };
    entry.changes.push({ table: r.table, recordId: r.recordId, record: `${TABLE_NAMES[r.table] ?? r.table} ${recordName(r.table, r.recordId)}`.trim(), operation: r.operation, fields });
    out.set(r.auditId, entry);
  }
  return out;
}
