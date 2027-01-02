import { INVOICE_LANGUAGES } from '@/core/invoice-language';
import { PLACEHOLDER_NAMES } from '@/core/invoice-text';
import { PAYMENT_LINK_FIELDS } from '@/core/payment-link';
import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type Ctx, ServiceError } from '@/services/context';
import { checkContactVatId, getVatIdStatus, vatIdStatusSchema } from '@/services/vat-id-checks';
import { contactSchema, createContact, getContact, listContacts, updateContact } from '@/services/contacts';
import { documentWithUrlSchema, getDocument } from '@/services/documents';
import { createProduct, listProducts, productSchema, updateProduct } from '@/services/products';
import {
  createCreditNoteDraft,
  createSalesInvoiceDraft,
  getSalesInvoice,
  listSalesInvoices,
  salesInvoiceSchema,
  salesInvoiceSummarySchema,
  updateSalesInvoiceDraft,
} from '@/services/sales-invoices';
import { listPaymentReminders, paymentRemindersSchema } from '@/services/payment-reminders';
import { createRecurringInvoice, listRecurringInvoices, prepareRecurringInvoices, preparedInvoicesSchema, recurringInvoiceSchema, updateRecurringInvoice } from '@/services/recurring-invoices';
import { page, readOnly, run } from './server';

/**
 * Phase 3 tools (PLAN.md 8). Input in snake_case, amounts in integer cents, quantities in
 * thousandths. Finalizing an invoice and deleting are not available via MCP.
 */

export { WRITE_TOOLS } from './tool-manifest';

const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const idempotencyKey = z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.');
const uuid = z.uuid();

function requireWrite(ctx: Ctx) {
  if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
}

const contactFields = {
  is_customer: z.boolean().optional(),
  is_supplier: z.boolean().optional(),
  company_name: z.string().max(200).optional(),
  attention: z.string().max(200).nullable().optional(),
  address_line1: z.string().max(200).nullable().optional(),
  address_line2: z.string().max(200).nullable().optional(),
  postal_code: z.string().max(20).nullable().optional(),
  city: z.string().max(100).nullable().optional(),
  country_code: z.string().regex(/^[A-Z]{2}$/).optional().describe('ISO 3166-1 alpha-2, bijvoorbeeld NL, BE of DE.'),
  email: z.string().max(200).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  kvk_number: z.string().max(8).nullable().optional(),
  enterprise_number: z.string().max(20).nullable().optional().describe('Belgisch ondernemingsnummer, tien cijfers.'),
  vat_id: z.string().max(20).nullable().optional().describe('Btw-id, bijvoorbeeld NL123456789B01, BE0123456749 of DE123456789.'),
  payment_term_days: z.number().int().min(0).max(365).nullable().optional(),
  default_sales_vat_code_id: uuid.nullable().optional(),
  default_purchase_vat_code_id: uuid.nullable().optional(),
  default_expense_account_id: uuid.nullable().optional(),
  external_ref: z.string().max(100).nullable().optional(),
  customer_number: z.string().max(30).nullable().optional().describe('Klantnummer, uniek binnen de administratie. Weglaten bij een nieuwe klant: die krijgt het volgende nummer als de nummering aan staat.'),
  language: z.enum(INVOICE_LANGUAGES).optional().describe('Taal van nieuwe facturen aan deze klant: nl (standaard), en, de of fr. Een andere taal dan nl moet de eigenaar eerst aanzetten bij Instellingen.'),
};

type ContactArgs = { [K in keyof typeof contactFields]?: z.infer<(typeof contactFields)[K]> };

function contactToService(a: ContactArgs) {
  const out = {
    isCustomer: a.is_customer,
    isSupplier: a.is_supplier,
    companyName: a.company_name,
    attention: a.attention,
    addressLine1: a.address_line1,
    addressLine2: a.address_line2,
    postalCode: a.postal_code,
    city: a.city,
    countryCode: a.country_code,
    email: a.email,
    phone: a.phone,
    kvkNumber: a.kvk_number,
    enterpriseNumber: a.enterprise_number,
    vatId: a.vat_id,
    paymentTermDays: a.payment_term_days,
    defaultSalesVatCodeId: a.default_sales_vat_code_id,
    defaultPurchaseVatCodeId: a.default_purchase_vat_code_id,
    defaultExpenseAccountId: a.default_expense_account_id,
    externalRef: a.external_ref,
    customerNumber: a.customer_number,
    language: a.language,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

const PLACEHOLDERS = `Invulvelden worden bij definitief maken ingevuld op basis van de factuurdatum: ${PLACEHOLDER_NAMES.join(' ')}. {maand} en {kwartaal} hebben het jaar er al bij.`;

const PAYMENT_LINK = `Link waarmee de klant online betaalt, bijvoorbeeld een betaalverzoek van de bank over het totaal van deze factuur. Komt met een QR-code op de factuur, in plaats van de vaste link uit de instellingen. Alleen https. Mag ${PAYMENT_LINK_FIELDS.join(', ')} bevatten. null haalt hem weg.`;

const lineInput = z
  .object({
    product_id: uuid.nullable().optional().describe('Product: vult omschrijving, prijs, btw-code en omzetrekening aan.'),
    description: z.string().max(2000).optional().describe(`Standaard de omschrijving van het product. ${PLACEHOLDERS}`),
    quantity_milli: z.number().int().optional().describe('Aantal in duizendsten: 1 stuk = 1000, 1,5 uur = 1500. Standaard 1000.'),
    unit_price_cents: z.number().int().optional().describe('Prijs per eenheid excl. btw in centen.'),
    vat_code_id: uuid.optional().describe('Btw-code voor verkoop (list_vat_codes). Weglaten in een administratie zonder btw-aangifte.'),
    revenue_account_id: uuid.optional().describe('Omzetrekening (list_ledger_accounts, type revenue).'),
  })
  .strict();

function linesToService(lines: z.infer<typeof lineInput>[] | undefined) {
  return lines?.map((l) => ({
    productId: l.product_id,
    description: l.description,
    quantityMilli: l.quantity_milli,
    unitPriceCents: l.unit_price_cents,
    vatCodeId: l.vat_code_id,
    revenueAccountId: l.revenue_account_id,
  }));
}

const listBase = {
  limit: z.number().int().min(1).max(100).default(100).describe('Maximaal aantal resultaten (1-100).'),
  cursor: z.string().max(200).optional().describe('nextCursor van de vorige pagina.'),
};

export function registerSalesTools(server: McpServer, ctx: Ctx): void {
  // ===== Read =====
  server.registerTool(
    'list_contacts',
    {
      title: 'Contacten',
      description: 'Klanten en leveranciers. Zoek op naam, klantnummer, plaats, e-mail of btw-id.',
      inputSchema: z.object({ ...listBase, search: z.string().max(100).optional(), role: z.enum(['customer', 'supplier']).optional(), include_archived: z.boolean().default(false) }).strict(),
      outputSchema: page(contactSchema),
      annotations: readOnly,
    },
    (a) => run(() => listContacts(ctx, { limit: a.limit, cursor: a.cursor, search: a.search, role: a.role, includeArchived: a.include_archived })),
  );

  server.registerTool(
    'get_contact',
    { title: 'Contact', description: 'Een contact op id.', inputSchema: z.object({ id: uuid }).strict(), outputSchema: contactSchema, annotations: readOnly },
    (a) => run(() => getContact(ctx, a.id)),
  );

  server.registerTool(
    'list_products',
    {
      title: 'Producten',
      description: 'Producten en diensten met prijs (centen excl. btw), btw-code en omzetrekening. Zoek op naam of productnummer.',
      inputSchema: z.object({ ...listBase, search: z.string().max(100).optional(), include_archived: z.boolean().default(false) }).strict(),
      outputSchema: page(productSchema),
      annotations: readOnly,
    },
    (a) => run(() => listProducts(ctx, { limit: a.limit, cursor: a.cursor, search: a.search, includeArchived: a.include_archived })),
  );

  server.registerTool(
    'list_sales_invoices',
    {
      title: 'Verkoopfacturen',
      description: 'Verkoopfacturen en creditfacturen, nieuwste eerst. Bedragen in centen, altijd positief; een creditfactuur trekt ze af. openCents is het openstaande bedrag van een definitief stuk.',
      inputSchema: z.object({ ...listBase, status: z.enum(['draft', 'final']).optional(), kind: z.enum(['invoice', 'credit_note']).optional(), contact_id: uuid.optional() }).strict(),
      outputSchema: page(salesInvoiceSummarySchema),
      annotations: readOnly,
    },
    (a) => run(() => listSalesInvoices(ctx, { limit: Math.min(a.limit, 100), cursor: a.cursor, status: a.status, kind: a.kind, contactId: a.contact_id })),
  );

  server.registerTool(
    'get_sales_invoice',
    {
      title: 'Verkoopfactuur',
      description: 'Een verkoopfactuur met regels, journaalpost-id en pdf-document-id (zodra de pdf is gemaakt, kort na het definitief maken; een geïmporteerde factuur krijgt er geen). vatDate is de btw-datum. Is lateInvoice gevuld, dan is de factuur te laat voor het kwartaal van de levering. Geef elke tekst in notices door aan de gebruiker, bij een concept voordat die hem in de app definitief maakt.',
      inputSchema: z.object({ id: uuid }).strict(),
      outputSchema: salesInvoiceSchema,
      annotations: readOnly,
    },
    (a) => run(() => getSalesInvoice(ctx, a.id)),
  );

  server.registerTool(
    'get_document',
    {
      title: 'Document',
      description: 'Gegevens van een document en een download-URL die vijf minuten geldig is.',
      inputSchema: z.object({ id: uuid }).strict(),
      outputSchema: documentWithUrlSchema,
      annotations: readOnly,
    },
    (a) => run(() => getDocument(ctx, a.id)),
  );

  server.registerTool(
    'get_vat_number_status',
    {
      title: 'Controles van een btw-nummer',
      description: 'Of het btw-nummer van een contact is nagekeken in VIES, met de uitslag en de datum van de laatste controles. Kijkt zelf niets na; dat doet check_vat_number.',
      inputSchema: z.object({ contact_id: uuid }).strict(),
      outputSchema: vatIdStatusSchema,
      annotations: readOnly,
    },
    (a) => run(() => getVatIdStatus(ctx, { contactId: a.contact_id })),
  );

  // ===== Write =====
  server.registerTool(
    'create_contact',
    {
      title: 'Contact aanmaken',
      description: 'Maakt een klant of leverancier aan.',
      inputSchema: z.object({ ...contactFields, company_name: z.string().min(1).max(200), idempotency_key: idempotencyKey }).strict(),
      outputSchema: contactSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        const { idempotency_key, ...rest } = a;
        return createContact(ctx, { ...(contactToService(rest) as Parameters<typeof createContact>[1]), idempotencyKey: idempotency_key });
      }),
  );

  server.registerTool(
    'update_contact',
    {
      title: 'Contact wijzigen',
      description: 'Wijzigt de opgegeven velden van een contact. archived: true archiveert.',
      inputSchema: z.object({ id: uuid, ...contactFields, archived: z.boolean().optional(), idempotency_key: idempotencyKey }).strict(),
      outputSchema: contactSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        const { idempotency_key, id, archived, ...rest } = a;
        return updateContact(ctx, { id, archived, ...contactToService(rest), idempotencyKey: idempotency_key });
      }),
  );

  server.registerTool(
    'check_vat_number',
    {
      title: 'Btw-nummer nakijken in VIES',
      description: 'Kijkt het btw-nummer van een contact na in VIES, de databank van de Europese Commissie, en bewaart de uitslag met de datum. Alleen het btw-nummer gaat naar buiten. Antwoordt VIES niet, dan volgt een fout en wordt er niets bewaard; dat zegt niets over het nummer. De gevonden naam en het adres worden niet in het contact gezet.',
      inputSchema: z.object({ contact_id: uuid, idempotency_key: idempotencyKey }).strict(),
      outputSchema: vatIdStatusSchema,
      annotations: { ...write, openWorldHint: true },
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return checkContactVatId(ctx, { contactId: a.contact_id, idempotencyKey: a.idempotency_key });
      }),
  );

  const productFields = {
    name: z.string().min(1).max(200),
    product_number: z.string().max(30).nullable().optional().describe('Productnummer, uniek binnen de administratie. Weglaten bij een nieuw product: dat krijgt het volgende nummer als de nummering aan staat.'),
    description: z.string().max(2000).nullable().optional().describe(`Komt op de factuurregel; zonder omschrijving is dat de naam. ${PLACEHOLDERS}`),
    unit: z.string().max(20).nullable().optional(),
    unit_price_cents: z.number().int().describe('Prijs per eenheid excl. btw in centen.'),
    vat_code_id: uuid.optional().describe('Btw-code voor verkoop. Verplicht, behalve in een administratie zonder btw-aangifte: laat hem daar weg.'),
    revenue_account_id: uuid.describe('Omzetrekening.'),
  };

  server.registerTool(
    'create_product',
    {
      title: 'Product aanmaken',
      description: 'Maakt een product of dienst aan.',
      inputSchema: z.object({ ...productFields, idempotency_key: idempotencyKey }).strict(),
      outputSchema: productSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return createProduct(ctx, { name: a.name, productNumber: a.product_number, description: a.description, unit: a.unit, unitPriceCents: a.unit_price_cents, vatCodeId: a.vat_code_id, revenueAccountId: a.revenue_account_id, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'update_product',
    {
      title: 'Product wijzigen',
      description: 'Wijzigt de opgegeven velden van een product. Bestaande facturen veranderen niet.',
      inputSchema: z
        .object({
          id: uuid,
          name: productFields.name.optional(),
          product_number: productFields.product_number,
          description: productFields.description,
          unit: productFields.unit,
          unit_price_cents: productFields.unit_price_cents.optional(),
          vat_code_id: productFields.vat_code_id,
          revenue_account_id: productFields.revenue_account_id.optional(),
          archived: z.boolean().optional(),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: productSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return updateProduct(ctx, {
          id: a.id,
          name: a.name,
          productNumber: a.product_number,
          description: a.description,
          unit: a.unit,
          unitPriceCents: a.unit_price_cents,
          vatCodeId: a.vat_code_id,
          revenueAccountId: a.revenue_account_id,
          archived: a.archived,
          idempotencyKey: a.idempotency_key,
        });
      }),
  );

  server.registerTool(
    'create_sales_invoice_draft',
    {
      title: 'Factuurconcept maken',
      description: 'Maakt een conceptfactuur. Een concept heeft geen nummer en boekt niets; definitief maken kan alleen in de app. Geef elke tekst in notices in het antwoord door aan de gebruiker.',
      inputSchema: z
        .object({
          contact_id: uuid,
          invoice_date: z.iso.date().optional().describe('Factuurdatum (jjjj-mm-dd), standaard vandaag.'),
          delivery_date: z.iso.date().nullable().optional(),
          reference: z.string().max(200).nullable().optional().describe('Invulvelden mogen, zie description van een regel.'),
          notes: z.string().max(2000).nullable().optional().describe('Invulvelden mogen, zie description van een regel.'),
          language: z.enum(INVOICE_LANGUAGES).optional().describe('Taal van de pdf: nl, en, de of fr. Een andere taal dan nl moet de eigenaar eerst aanzetten bij Instellingen. Standaard de taal van de klant, of Nederlands als die taal uitstaat. Eigen teksten worden niet vertaald.'),
          payment_link: z.string().max(1000).nullable().optional().describe(PAYMENT_LINK),
          lines: z.array(lineInput).max(200).default([]),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: salesInvoiceSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return createSalesInvoiceDraft(ctx, {
          contactId: a.contact_id,
          invoiceDate: a.invoice_date,
          deliveryDate: a.delivery_date,
          reference: a.reference,
          notes: a.notes,
          language: a.language,
          paymentLink: a.payment_link,
          lines: linesToService(a.lines),
          idempotencyKey: a.idempotency_key,
        });
      }),
  );

  // ===== Reminders (BE78) =====
  server.registerTool(
    'list_payment_reminders',
    {
      title: 'Herinneringen',
      description: 'Verkoopfacturen waarvan de vervaldatum voorbij is en waarop nog iets openstaat, de oudste eerst, voor een Nederlandse en een Belgische administratie. openCents is wat er na betalingen en creditfacturen nog open is. Per factuur hoeveel herinneringen er zijn verstuurd en of de volgende aan de beurt is (due), volgens de dagen in de instellingen. bank.until is de laatste dag waarvan betalingen bekend zijn. Een herinnering versturen kan alleen in de app, na controle door de gebruiker.',
      inputSchema: z.object({ due_only: z.boolean().default(false).describe('Alleen facturen waarvan de herinnering nu aan de beurt is.'), limit: z.number().int().min(1).max(200).default(100) }).strict(),
      outputSchema: paymentRemindersSchema,
      annotations: readOnly,
    },
    (a) => run(() => listPaymentReminders(ctx, { dueOnly: a.due_only, limit: a.limit })),
  );

  // ===== Recurring invoices (BE74) =====
  const RECURRING = 'Op de datum maakt de app zelf een concept; het nummer komt pas als de gebruiker dat in de app definitief maakt, en er wordt niets verstuurd.';
  const recurringLines = z.array(lineInput).min(1).max(200).optional();

  server.registerTool(
    'list_recurring_invoices',
    {
      title: 'Terugkerende facturen',
      description: `De terugkerende facturen met hun regels, de volgende datum en de laatste periodes met het concept of de factuur die eruit kwam. ${RECURRING}`,
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ items: z.array(recurringInvoiceSchema) }),
      annotations: readOnly,
    },
    () => run(() => listRecurringInvoices(ctx)),
  );

  server.registerTool(
    'create_recurring_invoice',
    {
      title: 'Factuur laten terugkeren',
      description: `Laat een bestaande factuur of een concept elke zoveel maanden terugkeren. Klant, teksten en regels komen van die factuur. In een definitieve factuur zijn invulvelden al ingevuld: geef dan lines met bijvoorbeeld {maand} in de omschrijving. ${RECURRING}`,
      inputSchema: z
        .object({
          invoice_id: uuid.describe('Een verkoopfactuur of concept (list_sales_invoices).'),
          interval_months: z.number().int().min(1).max(60).describe('Om de hoeveel maanden: 1 is maandelijks, 3 per kwartaal, 12 jaarlijks.'),
          next_date: z.iso.date().describe('De eerste keer, vandaag of later. De 31e wordt in een kortere maand de laatste dag.'),
          end_date: z.iso.date().nullable().optional().describe('De laatste dag waarop nog een concept mag komen.'),
          reference: z.string().max(200).nullable().optional(),
          notes: z.string().max(2000).nullable().optional(),
          lines: recurringLines.describe('Vervangt de regels van de factuur.'),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: recurringInvoiceSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return createRecurringInvoice(ctx, { invoiceId: a.invoice_id, intervalMonths: a.interval_months, nextDate: a.next_date, endDate: a.end_date, reference: a.reference, notes: a.notes, lines: linesToService(a.lines), idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'update_recurring_invoice',
    {
      title: 'Terugkerende factuur wijzigen',
      description: 'Wijzigt, pauzeert of stopt een terugkerende factuur. Wat er al als concept of factuur staat, verandert niet. Na een pauze gaat het verder met de eerste periode vanaf vandaag; de periodes ertussen worden niet meer gefactureerd. Stoppen is definitief. Velden die je weglaat, blijven staan.',
      inputSchema: z
        .object({
          id: uuid,
          status: z.enum(['active', 'paused', 'stopped']).optional(),
          interval_months: z.number().int().min(1).max(60).optional(),
          next_date: z.iso.date().optional(),
          end_date: z.iso.date().nullable().optional(),
          reference: z.string().max(200).nullable().optional(),
          notes: z.string().max(2000).nullable().optional(),
          lines: recurringLines.describe('Vervangt alle regels.'),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: recurringInvoiceSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return updateRecurringInvoice(ctx, { id: a.id, status: a.status, intervalMonths: a.interval_months, nextDate: a.next_date, endDate: a.end_date, reference: a.reference, notes: a.notes, lines: linesToService(a.lines), idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'prepare_recurring_invoices',
    {
      title: 'Terugkerende facturen klaarzetten',
      description: 'Maakt nu de concepten van alle terugkerende facturen waarvan de datum bereikt is. De app doet dit zelf ook elk uur. Een periode krijgt nooit een tweede concept, dus nog een keer oproepen kan geen kwaad.',
      inputSchema: z.object({ idempotency_key: z.string().min(1).max(200).describe('Eigen sleutel voor deze oproep. Los daarvan krijgt elke periode maar één concept.') }).strict(),
      outputSchema: preparedInvoicesSchema,
      annotations: write,
    },
    () =>
      run(() => {
        requireWrite(ctx);
        return prepareRecurringInvoices(ctx);
      }),
  );

  server.registerTool(
    'update_sales_invoice_draft',
    {
      title: 'Factuurconcept wijzigen',
      description: 'Wijzigt een conceptfactuur; lines vervangt alle regels. Velden die je weglaat, blijven staan. Een definitieve factuur kan niet worden gewijzigd. Geef elke tekst in notices in het antwoord door aan de gebruiker.',
      inputSchema: z
        .object({
          id: uuid,
          contact_id: uuid.optional(),
          invoice_date: z.iso.date().optional(),
          delivery_date: z.iso.date().nullable().optional(),
          reference: z.string().max(200).nullable().optional().describe('Invulvelden mogen, zie description van een regel.'),
          notes: z.string().max(2000).nullable().optional().describe('Invulvelden mogen, zie description van een regel.'),
          language: z.enum(INVOICE_LANGUAGES).optional().describe('Taal van de pdf: nl, en, de of fr. Een andere taal dan nl moet de eigenaar eerst aanzetten bij Instellingen. Standaard de taal van de klant, of Nederlands als die taal uitstaat. Eigen teksten worden niet vertaald.'),
          payment_link: z.string().max(1000).nullable().optional().describe(PAYMENT_LINK),
          lines: z.array(lineInput).max(200).optional(),
          expected_version: z.string().max(50).optional().describe('version uit get_sales_invoice: weigert als het concept daarna is gewijzigd.'),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: salesInvoiceSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return updateSalesInvoiceDraft(ctx, {
          id: a.id,
          expectedVersion: a.expected_version,
          contactId: a.contact_id,
          invoiceDate: a.invoice_date,
          deliveryDate: a.delivery_date,
          reference: a.reference,
          notes: a.notes,
          language: a.language,
          paymentLink: a.payment_link,
          lines: linesToService(a.lines),
          idempotencyKey: a.idempotency_key,
        });
      }),
  );

  server.registerTool(
    'create_credit_note_draft',
    {
      title: 'Creditfactuurconcept maken',
      description: 'Maakt een concept-creditfactuur met de regels van een definitieve factuur. Pas de regels aan voor een gedeeltelijke creditering.',
      inputSchema: z.object({ invoice_id: uuid, invoice_date: z.iso.date().optional(), idempotency_key: idempotencyKey }).strict(),
      outputSchema: salesInvoiceSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return createCreditNoteDraft(ctx, { invoiceId: a.invoice_id, invoiceDate: a.invoice_date, idempotencyKey: a.idempotency_key });
      }),
  );
}
