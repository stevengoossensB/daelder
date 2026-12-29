import { sql } from 'drizzle-orm';
import { type WorkbookLine, yearSheets } from '@/core/belgium/year-workbook';
import { workbookParts } from '@/core/belgium/xlsx-writer';
import { type Tx } from '@/db/types';
import { createZip } from '@/lib/zip';
import { type Ctx, ServiceError } from '../context';
import { requireCountry } from '../country';

/** Reads the books of a year and writes them as an Excel workbook, for requestExport (docs/beslissingen-belgie.md BE82). */

const SOURCES: Record<string, string> = {
  sales_invoice: 'Verkoop',
  purchase_document: 'Inkoop',
  bank_transaction: 'Bank',
  private_payment: 'Betaald door iemand anders',
  manual: 'Memoriaal',
  vat_return: 'Btw-afsluiting',
  year_close: 'Jaarafsluiting',
  opening_balance: 'Beginbalans',
  ledger_import: 'Import',
};

export async function yearWorkbook(tx: Tx, ctx: Ctx, year: number): Promise<{ filename: string; bytes: Uint8Array; notices: string[] }> {
  await requireCountry(tx, ctx, 'BE', 'Het Excel-werkboek van een jaar');
  const administration = ctx.administrationId;
  // One query for all lines, so a booking made in the meantime is in it completely or not at all.
  const lines = await tx.execute<{ entry_no: number; date: string; source: string; entry: string; account: string; line: string | null; amount: string; vat_code: string | null; rubric: string | null; component: string | null; contact: string | null; document: string | null }>(sql`
    select e.entry_no::int as entry_no, e.date::text as date, e.source_type as source, e.description as entry, l.ledger_account_id as account, l.description as line, l.amount_cents::text as amount,
           v.code as vat_code, l.vat_rubric as rubric, l.vat_component as component, coalesce(l.contact_id, i.contact_id, p.contact_id) as contact, coalesce(i.number, p.invoice_number) as document
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      left join vat_codes v on v.administration_id = l.administration_id and v.id = l.vat_code_id
      left join sales_invoices i on i.administration_id = l.administration_id and i.id = coalesce(l.sales_invoice_id, e.sales_invoice_id)
      left join purchase_documents p on p.administration_id = l.administration_id and p.id = coalesce(l.purchase_document_id, e.purchase_document_id)
     where l.administration_id = ${administration} and e.date <= ${`${year}-12-31`}::date
     order by e.date, e.entry_no, l.line_no`);
  if (!lines.rows.some((l) => l.date >= `${year}-01-01`)) throw new ServiceError('validation', `In ${year} is niets geboekt.`);
  const accounts = await tx.execute<{ id: string; code: string; name: string; systemRole: string | null }>(sql`select id, code, name, system_role as "systemRole" from ledger_accounts where administration_id = ${administration}`);
  const contacts = await tx.execute<{ id: string; name: string; line1: string | null; line2: string | null; postal: string | null; city: string | null; country: string; vat: string | null; enterprise: string | null }>(sql`
    select id, company_name as name, address_line1 as line1, address_line2 as line2, postal_code as postal, city, country_code as country, vat_id as vat, enterprise_number as enterprise from contacts where administration_id = ${administration}`);
  const [closed] = (await tx.execute<{ closed: boolean }>(sql`select exists (select 1 from fiscal_year_closings where administration_id = ${administration} and year = ${year} and reopened_at is null) as closed`)).rows;
  const sheets = yearSheets({
    year,
    accounts: accounts.rows,
    contacts: contacts.rows.map((c) => ({ id: c.id, name: c.name, address: [c.line1, c.line2, [c.postal, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', '), country: c.country, vatId: c.vat, enterpriseNumber: c.enterprise })),
    lines: lines.rows.map((l): WorkbookLine => ({ entryNo: l.entry_no, date: l.date, source: SOURCES[l.source] ?? l.source, entryDescription: l.entry, accountId: l.account, description: l.line, amountCents: Number(l.amount), vatCode: l.vat_code, vatRubric: l.rubric, vatComponent: l.component, contactId: l.contact, documentNumber: l.document })),
  });
  const bytes = createZip(workbookParts(sheets).map((p) => ({ name: p.name, data: Buffer.from(p.text, 'utf8') })));
  return { filename: `daelder-boekhouding-${year}.xlsx`, bytes, notices: closed!.closed ? [] : [`${year} is nog niet afgesloten. De cijfers in dit bestand kunnen dus nog veranderen.`] };
}
