import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { ACCRUAL_DIRECTIONS } from '@/core/belgium/accruals';
import { CAR_FUELS } from '@/core/belgium/cars';
import { FEE_BOXES, FEE_CHOICES, FEE_KINDS } from '@/core/belgium/fee-slips';
import { COMPANY_FORM_CODES, type CompanyForm } from '@/core/belgium/annual-accounts';
import { DIVIDEND_KINDS } from '@/core/belgium/dividend';
import { LOAN_METHODS } from '@/core/belgium/loans';
import { PAYROLL_KEYS } from '@/core/belgium/payroll';
import { accrualSchema, accrualsSchema, createAccrualDraft, listAccruals } from '@/services/belgium/accruals';
import { annualAccountsPatchSchema, annualAccountsViewSchema, getAnnualAccounts, saveAnnualAccounts } from '@/services/belgium/annual-accounts';
import { assignCarCosts, carYearSchema, getCarYear, saveCar, setCarBenefit } from '@/services/belgium/cars';
import { getCorporateTax, saveCorporateTax, taxInputSchema, taxViewSchema } from '@/services/belgium/corporate-tax';
import { feeYearSchema, listFeeSlips, saveFeeDecision, saveFeeIdentity, setFeeAccounts } from '@/services/belgium/fee-slips';
import { createInterestDraft, currentAccountInterestSchema, getCurrentAccountInterest } from '@/services/belgium/current-account-interest';
import { createDividendDraft, createDividendGrantDraft, dividendItemSchema, dividendSchema, getDividend, saveDividendDocuments } from '@/services/belgium/dividend';
import { createLoan, createLoanYearEndDrafts, listLoans, loanSchema, loansSchema, rescheduleLoan } from '@/services/belgium/loans';
import { explainPayrollDifference, getPayroll, payrollYearSchema, savePayrollStatement, setNoWages } from '@/services/belgium/payroll';
import { createCurrencyAccount, createCurrencyMovement, createCurrencyValuation, currencyYearSchema, listCurrencyAccounts, setCurrencyStatement } from '@/services/belgium/currency';
import { attachPleoReceipts, createStripeDrafts, getPaymentServices, paymentServicesSchema, receiptsResultSchema, stripeResultSchema } from '@/services/belgium/payment-services';
import { MAX_REVIEW_SAMPLE, documentReviewsSchema, listDocumentReviews, startDocumentReview } from '@/services/belgium/document-review';
import { addListedState, addListedStateInput, confirmPayeeCountry, confirmPayeeInput, getListedStates, listedStatesSchema } from '@/services/belgium/listed-states';
import { MAX_PER_CALL, batchResultSchema, getReadingBatch, readPurchaseBatch, readPurchaseBatchInput, readingBatchSchema } from '@/services/belgium/purchase-batch';
import { getTaxAdvice, recommendationSchema, saveTaxAdvice, saveTaxAdviceInput, taxAdviceSchema } from '@/services/belgium/tax-advice';
import { createAssetDisposalDraft, createDepreciationDraft, createFixedAsset, fixedAssetSchema, fixedAssetsSchema, listFixedAssets } from '@/services/belgium/fixed-assets';
import { filingContactSchema, filingContactViewSchema, getFilingContact, saveFilingContact } from '@/services/belgium/filing-contact';
import { filedAccountsListSchema, filedAccountsViewSchema, importFiledAccounts, listFiledAccounts } from '@/services/belgium/filed-accounts';
import { type Ctx, ServiceError } from '@/services/context';
import { manualEntrySchema } from '@/services/manual-entries';
import { getVatCheck, vatCheckSchema } from '@/services/vat-check';
import { getYearCheck, yearCheckSchema } from '@/services/year-check';
import { readOnly, run } from './server';

/**
 * The tools for the end of the year (PLAN.md 8, row 0): the yearly check for both countries, the rest for a Belgian
 * administration. They read, keep registers and
 * prepare memoriaal drafts; making a draft final and closing a year happen in the app.
 */

const year = z.number().int().min(2000).max(2999).describe('Boekjaar.');
const date = z.iso.date();
const cents = (text: string) => z.number().int().min(0).describe(`${text}, in eurocent.`);
const idempotency_key = z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.');
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DRAFT = 'Er wordt niets geboekt: de gebruiker controleert het concept en maakt het definitief in de app.';

const advised = recommendationSchema.shape;

export function registerYearEndTools(server: McpServer, ctx: Ctx): void {
  /** Runs a change only for a token that may write. */
  const change = <T extends object>(fn: () => Promise<T>) =>
    run(() => {
      if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
      return fn();
    });

  // ===== The yearly check (BE32), for both countries =====

  server.registerTool(
    'get_year_check',
    {
      title: 'Jaarcontrole',
      description:
        'Of de boekhouding van een jaar volledig is, voor een Nederlandse en een Belgische administratie. Per stap (bank, bonnen en facturen, tussenrekeningen, jaareinde, btw, afsluiten) de status en de punten: todo moet nog gebeuren, check kan kloppen en wordt opgelost of in de app uitgelegd. next is de eerste stap die nog iets vraagt. href is het scherm in de app dat het punt oplost. Alleen lezen.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: yearCheckSchema,
      annotations: readOnly,
    },
    (a) => run(() => getYearCheck(ctx, a)),
  );

  // ===== The check before a VAT return (BE77), for both countries =====

  server.registerTool(
    'get_vat_check',
    {
      title: 'Controle voor de btw-aangifte',
      description:
        'Punten om na te kijken voor de btw-aangifte van een kwartaal, een maand of een heel jaar, voor een Nederlandse en een Belgische administratie: double_payment (mogelijk dubbel betaald), foreign_supplier_vat (binnenlandse btw van een buitenlandse leverancier), reverse_charge_country (verlegde btw die niet bij het land van de leverancier past), unusual_deduction (btw op kosten waar dat ongewoon is) en deduction_without_document (btw afgetrokken zonder bon of factuur). Elk punt kan ook kloppen: het houdt de afsluiting niet tegen en verandert geen boeking. Uitleggen doet de gebruiker in de app. Alleen lezen.',
      inputSchema: z
        .object({ year, quarter: z.number().int().min(1).max(4).optional().describe('Kwartaal 1-4. Geef quarter of month, niet allebei; zonder allebei het hele jaar.'), month: z.number().int().min(1).max(12).optional().describe('Maand 1-12, voor wie maandelijks aangeeft.') })
        .strict(),
      outputSchema: vatCheckSchema,
      annotations: readOnly,
    },
    (a) => run(() => getVatCheck(ctx, a)),
  );

  // ===== Fixed assets (BE30) =====

  server.registerTool(
    'list_fixed_assets',
    {
      title: 'Activaregister (België)',
      description:
        'Alleen voor een Belgische administratie. De vaste activa met hun afschrijvingsschema, wat er voor het jaar nog definitief te boeken is (dueCents, waarvan draftCents als concept klaarstaat), eerdere jaren zonder afschrijving, en per rekening het register tegenover het grootboek op 31 december.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: fixedAssetsSchema,
      annotations: readOnly,
    },
    (a) => run(() => listFixedAssets(ctx, a)),
  );

  server.registerTool(
    'create_fixed_asset',
    {
      title: 'Activum toevoegen (België)',
      description:
        'Alleen voor een Belgische administratie: zet een investering in het activaregister, meestal uit een geboekt inkoopstuk op een rekening van klasse 2. Zonder cost_cents telt het hele bedrag van dat stuk dat nog niet in het register staat, met de niet-aftrekbare btw. Geef life_months of rate_bps, niet allebei. Boekt niets.',
      inputSchema: z
        .object({
          name: z.string().min(2).max(200),
          purchase_document_id: z.uuid().optional().describe('Het geboekte inkoopstuk (list_purchase_documents). Weglaten voor een activum uit een vorige boekhouding.'),
          asset_account_id: z.uuid().describe('Rekening van de aanschafwaarde (20 tot 27), niet die van de afschrijvingen.'),
          depreciation_account_id: z.uuid().optional().describe('Standaard de rekening die erbij hoort, zoals 240109 bij 240100.'),
          expense_account_id: z.uuid().optional().describe('Standaard 630200.'),
          cost_cents: cents('Aanschafwaarde met de niet-aftrekbare btw').optional(),
          residual_cents: cents('Restwaarde die niet wordt afgeschreven').optional(),
          in_use_on: date.describe('Datum van ingebruikname (JJJJ-MM-DD).'),
          life_months: z.number().int().min(12).max(1200).optional().describe('Gebruiksduur in maanden.'),
          rate_bps: z.number().int().min(100).max(10000).optional().describe('Percentage per jaar in basispunten: 20% is 2000.'),
          first_year: z.enum(['pro_rata', 'full']).optional().describe('Standaard per dag vanaf de ingebruikname. full mag alleen bij een eenmanszaak.'),
          opening_depreciated_cents: cents('Al afgeschreven in een vorige boekhouding').optional(),
          opening_year: year.optional().describe('Tot en met welk jaar dat is.'),
          idempotency_key,
        })
        .strict(),
      outputSchema: fixedAssetSchema,
      annotations: write,
    },
    (a) =>
      change(() =>
        createFixedAsset(ctx, {
          name: a.name,
          purchaseDocumentId: a.purchase_document_id ?? null,
          assetAccountId: a.asset_account_id,
          depreciationAccountId: a.depreciation_account_id,
          expenseAccountId: a.expense_account_id,
          costCents: a.cost_cents,
          residualCents: a.residual_cents,
          inUseOn: a.in_use_on,
          lifeMonths: a.life_months ?? null,
          rateBps: a.rate_bps ?? null,
          firstYear: a.first_year,
          openingDepreciatedCents: a.opening_depreciated_cents,
          openingYear: a.opening_year ?? null,
          idempotencyKey: a.idempotency_key,
        }),
      ),
  );

  server.registerTool(
    'create_depreciation_draft',
    {
      title: 'Afschrijvingen (concept, België)',
      description: `Alleen voor een Belgische administratie: maakt één concept-memoriaalboeking op 31 december met de afschrijving van alle activa die voor dat jaar nog geen boeking hebben. ${DRAFT}`,
      inputSchema: z.object({ year, idempotency_key }).strict(),
      outputSchema: manualEntrySchema,
      annotations: write,
    },
    (a) => change(() => createDepreciationDraft(ctx, { year: a.year, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'create_asset_disposal_draft',
    {
      title: 'Activum verkocht of buiten gebruik (concept, België)',
      description: `Alleen voor een Belgische administratie: maakt een concept-memoriaalboeking die een activum uit de boeken haalt, met de meerwaarde of minderwaarde. De verkoop zelf boek je met een verkoopfactuur; proceeds_cents is die opbrengst zonder btw. In het jaar van de verkoop komt er geen afschrijving meer bij. ${DRAFT}`,
      inputSchema: z
        .object({
          id: z.uuid().describe('Het activum (list_fixed_assets).'),
          kind: z.enum(['sale', 'scrapping']),
          date,
          proceeds_cents: cents('Opbrengst zonder btw; 0 bij buitengebruikstelling').optional(),
          proceeds_account_id: z.uuid().optional().describe('Rekening waarop de verkoopfactuur is geboekt; standaard 743000.'),
          idempotency_key,
        })
        .strict(),
      outputSchema: manualEntrySchema,
      annotations: write,
    },
    (a) => change(() => createAssetDisposalDraft(ctx, { id: a.id, kind: a.kind, date: a.date, proceedsCents: a.proceeds_cents, proceedsAccountId: a.proceeds_account_id, idempotencyKey: a.idempotency_key })),
  );

  // ===== Last year's filed accounts (BE33) =====

  server.registerTool(
    'list_filed_accounts',
    {
      title: 'Neergelegde jaarrekeningen (België)',
      description:
        'Alleen voor een Belgische vennootschap. De ingelezen jaarrekeningen van de Nationale Bank met hun rubrieken, en de beginbalans die eruit is gemaakt: haar status, wat er nog na te kijken is (notes) en welke rubrieken na het verplaatsen van bedragen niet meer overeenkomen (differences).',
      inputSchema: z.object({}).strict(),
      outputSchema: filedAccountsListSchema,
      annotations: readOnly,
    },
    () => run(() => listFiledAccounts(ctx)),
  );

  server.registerTool(
    'create_opening_balance_draft',
    {
      title: 'Beginbalans uit de neergelegde jaarrekening (concept, België)',
      description: `Alleen voor een Belgische vennootschap: leest het XBRL-bestand van de jaarrekening van vorig jaar (Balanscentrale, indeling sinds 2022) en zet een beginbalans op 1 januari klaar als concept-memoriaalboeking. Een bestand van een andere onderneming wordt geweigerd. De cijfers blijven bewaard ter vergelijking. ${DRAFT}`,
      inputSchema: z
        .object({
          filename: z.string().min(1).max(255),
          content_base64: z.string().min(16).max(7_000_000).describe('Het XBRL-bestand als base64, tot 5 MB.'),
          idempotency_key,
        })
        .strict(),
      outputSchema: filedAccountsViewSchema,
      annotations: write,
    },
    (a) =>
      change(() => {
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(a.content_base64)) throw new ServiceError('validation', 'content_base64 is geen geldige base64.');
        return importFiledAccounts(ctx, { filename: a.filename, bytes: new Uint8Array(Buffer.from(a.content_base64, 'base64')), idempotencyKey: a.idempotency_key });
      }),
  );

  // ===== The annual accounts for the National Bank (BE34) =====

  server.registerTool(
    'get_annual_accounts',
    {
      title: 'Jaarrekening voor de Nationale Bank (België)',
      description:
        'Alleen voor een Belgische vennootschap. De jaarrekening van een boekjaar in het micro-, verkort of volledig model: de rubrieken met de cijfers van dit jaar en vorig jaar, de toelichting van de vaste activa (bij het volledig model de hele toelichting in full), wat de gebruiker heeft ingevuld (input), en in missing wat er nog ontbreekt voor het bestand gemaakt kan worden. Het bestand zelf komt van request_export met annual_accounts_zip; de gebruiker legt het neer.',
      inputSchema: z.object({ year, form: z.boolean().default(false).describe('Volledig model: geef alle codes van de toelichting met de tabellen en teksten, ook zonder bedrag. Zet dit aan om te weten wat je kunt invullen.') }).strict(),
      outputSchema: annualAccountsViewSchema,
      annotations: readOnly,
    },
    (a) => run(() => getAnnualAccounts(ctx, a)),
  );

  server.registerTool(
    'set_annual_accounts_details',
    {
      title: 'Gegevens voor de jaarrekening (België)',
      description:
        'Alleen voor een Belgische vennootschap: bewaart wat de boekhouding niet weet, zoals bestuurders, rechtbank, datums en waarderingsregels. Een veld dat je weglaat, blijft zoals het was; directors vervangt de hele lijst. Voor het volledig model staat de toelichting in full: values en priorValues per code van het formulier (bedragen in centen, een getal met één decimaal zoals 9087 in tienden, andere getallen in eenheden; null wist een waarde), lines per tabel, texts per tekst, participations vervangt de hele lijst. Wat uit de boekingen volgt, is al ingevuld. Verzin niets: vraag het aan de gebruiker. Wijzigt geen boeking en dient niets in.',
      inputSchema: z.object({ year, details: annualAccountsPatchSchema, idempotency_key }).strict(),
      outputSchema: annualAccountsViewSchema,
      annotations: write,
    },
    (a) => change(() => saveAnnualAccounts(ctx, { year: a.year, details: a.details, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'get_filing_contact',
    {
      title: 'Contactpersoon voor aangiften (België)',
      description: 'Alleen voor een Belgische administratie: wie de Nationale Bank en de FOD Financiën kunnen bereiken over de jaarrekening en de btw, meestal de boekhouder. contact is null als er niemand is ingevuld.',
      inputSchema: z.object({}).strict(),
      outputSchema: filingContactViewSchema,
      annotations: readOnly,
    },
    () => run(() => getFilingContact(ctx)),
  );

  server.registerTool(
    'set_filing_contact',
    {
      title: 'Contactpersoon voor aangiften bewaren (België)',
      description:
        'Alleen voor een Belgische administratie: bewaart de contactpersoon die bij de jaarrekening (annual_accounts_zip) gaat. Met filesVat komt het kantoor ook als gevolmachtigde in de bestanden voor Intervat; zet dat alleen aan als het kantoor een mandaat heeft en zelf indient. Vervangt alle gegevens; null haalt de contactpersoon weg. Verzin niets: vraag het aan de gebruiker. Dient niets in.',
      inputSchema: z.object({ contact: filingContactSchema.nullable(), idempotency_key }).strict(),
      outputSchema: filingContactViewSchema,
      annotations: write,
    },
    (a) => change(() => saveFilingContact(ctx, { contact: a.contact, idempotencyKey: a.idempotency_key })),
  );

  // ===== Cars (BE35) =====

  server.registerTool(
    'list_cars',
    {
      title: 'Wagenregister (België)',
      description:
        'Alleen voor een Belgische vennootschap. De auto’s met hun aftrekpercentage voor het jaar (volgens besteldatum, brandstof en CO2), hun kosten, het deel dat verworpen wordt (rejectedCents, code 1205) en het deel van het voordeel van alle aard (benefitRejectedCents, code 1206). lines zijn de geboekte autokosten; zonder carId moet er nog een auto gekozen worden. De btw-aftrek staat hier los van.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: carYearSchema,
      annotations: readOnly,
    },
    (a) => run(() => getCarYear(ctx, a)),
  );

  server.registerTool(
    'save_car',
    {
      title: 'Auto toevoegen of wijzigen (België)',
      description:
        'Alleen voor een Belgische vennootschap: zet een auto in het wagenregister, of wijzigt een auto als je id geeft (dan vervangen alle velden de oude). ordered_on beslist over de aftrek: de datum van de bestelbon of van het leasecontract. Vraag die en de CO2-uitstoot aan de gebruiker. Boekt niets.',
      inputSchema: z
        .object({
          id: z.uuid().optional().describe('Een bestaande auto (list_cars).'),
          name: z.string().min(2).max(200),
          van: z.boolean().optional().describe('Bestelwagen of lichte vracht volgens de fiscale regels: volledig aftrekbaar.'),
          fuel: z.enum(CAR_FUELS).describe('petrol is ook lpg; cng is aardgas onder 12 fiscale pk; hybrid heeft geen stekker.'),
          co2: z.number().int().min(0).max(1000).nullable().optional().describe('Gram per km volgens het gelijkvormigheidsattest. Bij een valse hybride die van het gewone model.'),
          ordered_on: date,
          in_use_from: date,
          in_use_until: date.nullable().optional(),
          fixed_asset_id: z.uuid().nullable().optional().describe('Het activum van een gekochte auto, zodat de afschrijving meetelt (list_fixed_assets).'),
          idempotency_key,
        })
        .strict(),
      outputSchema: z.object({ id: z.uuid() }),
      annotations: write,
    },
    (a) => change(() => saveCar(ctx, { id: a.id, name: a.name, van: a.van, fuel: a.fuel, co2: a.co2, orderedOn: a.ordered_on, inUseFrom: a.in_use_from, inUseUntil: a.in_use_until, fixedAssetId: a.fixed_asset_id, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'assign_car_costs',
    {
      title: 'Kosten bij een auto zetten (België)',
      description: 'Alleen voor een Belgische vennootschap: zegt bij welke auto geboekte autokosten horen (lines van list_cars), en of het brandstof is. Zonder car_id vervalt de keuze. De boeking zelf verandert niet.',
      inputSchema: z.object({ line_ids: z.array(z.uuid()).min(1).max(200), car_id: z.uuid().nullable(), fuel: z.boolean().optional().describe('Benzine of diesel. Elektriciteit is geen brandstof.'), idempotency_key }).strict(),
      outputSchema: z.object({ count: z.number().int() }),
      annotations: write,
    },
    (a) => change(() => assignCarCosts(ctx, { journalLineIds: a.line_ids, carId: a.car_id, fuel: a.fuel, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'set_car_benefit',
    {
      title: 'Voordeel van alle aard van een auto (België)',
      description: 'Alleen voor een Belgische vennootschap: het voordeel van alle aard van een auto voor een jaar, zoals het op de loonfiches staat. private_fuel: de vennootschap betaalt ook de brandstof voor privéritten (40% verworpen in plaats van 17%). Boekt niets.',
      inputSchema: z.object({ year, car_id: z.uuid(), benefit_cents: cents('Voordeel voor het hele jaar'), private_fuel: z.boolean(), idempotency_key }).strict(),
      outputSchema: z.object({ carId: z.uuid() }),
      annotations: write,
    },
    (a) => change(() => setCarBenefit(ctx, { year: a.year, carId: a.car_id, benefitCents: a.benefit_cents, privateFuel: a.private_fuel, idempotencyKey: a.idempotency_key })),
  );

  // ===== Corporate tax (BE36) =====

  server.registerTool(
    'get_corporate_tax',
    {
      title: 'Vennootschapsbelasting (België)',
      description:
        'Alleen voor een Belgische vennootschap, boekjaren 2025 en 2026. Van het resultaat naar de belasting: lines met de bedragen per code van de aangifte en van 275U, de belasting, de vermeerdering en wat er te betalen is. provisional zegt welke cijfers voorlopig zijn en waarom; noem dat altijd erbij. De gebruiker typt de codes zelf over in BizTax.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: taxViewSchema,
      annotations: readOnly,
    },
    (a) => run(() => getCorporateTax(ctx, a)),
  );

  server.registerTool(
    'set_corporate_tax_details',
    {
      title: 'Keuzes voor de vennootschapsbelasting (België)',
      description:
        'Alleen voor een Belgische vennootschap: bewaart wat de boekhouding niet weet, met de reden erbij: klein of niet, verlaagd tarief, voorafbetalingen, oude verliezen, aftrek per investering, correcties. Een veld dat je weglaat, blijft zoals het was; adjustments en investments vervangen de hele lijst. Verzin niets: vraag het aan de gebruiker. Boekt niets en dient niets in.',
      inputSchema: z.object({ year, details: taxInputSchema.partial(), idempotency_key }).strict(),
      outputSchema: taxViewSchema,
      annotations: write,
    },
    (a) => change(() => saveCorporateTax(ctx, { year: a.year, details: a.details, idempotencyKey: a.idempotency_key })),
  );

  // ===== Fee slips (BE37) =====

  server.registerTool(
    'list_fee_slips',
    {
      title: 'Fiches 281.50 (België)',
      description:
        'Alleen voor een Belgische administratie: de erelonen en commissies die in een kalenderjaar betaald zijn, per begunstigde en zonder btw, en wie een fiche 281.50 nodig heeft (slip.needed). slip.missing zegt wat er nog ontbreekt. unlinked zijn betalingen zonder relatie. Rijksregisternummers staan er niet in, alleen of ze ingevuld zijn.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: feeYearSchema,
      annotations: readOnly,
    },
    (a) => run(() => listFeeSlips(ctx, a)),
  );

  server.registerTool(
    'confirm_fee_slip',
    {
      title: 'Fiche 281.50 bevestigen (België)',
      description:
        'Alleen voor een Belgische administratie: bewaart de keuze voor een begunstigde. slip auto: alleen wat zonder factuur betaald is; all: alles; none: geen fiche. Bij all en none is een reden nodig. Vraag het aan de gebruiker.',
      inputSchema: z
        .object({ year, contact_id: z.uuid(), slip: z.enum(FEE_CHOICES), box: z.enum(FEE_BOXES).optional().describe('fee: erelonen (2.061); commission: commissies (2.060).'), benefit_cents: cents('Voordelen van alle aard').optional(), expense_cents: cents('Kosten voor rekening van de begunstigde').optional(), reason: z.string().max(1000).optional(), idempotency_key })
        .strict(),
      outputSchema: feeYearSchema,
      annotations: write,
    },
    (a) => change(() => saveFeeDecision(ctx, { year: a.year, contactId: a.contact_id, slip: a.slip, box: a.box, benefitCents: a.benefit_cents, expenseCents: a.expense_cents, reason: a.reason, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'set_fee_beneficiary',
    {
      title: 'Begunstigde van een fiche (België)',
      description: 'Alleen voor een Belgische administratie: naam, adres en ondernemingsnummer voor de fiche 281.50. Vraag nooit naar een rijksregisternummer: dat vult de gebruiker zelf in de app in.',
      inputSchema: z
        .object({ contact_id: z.uuid(), kind: z.enum(FEE_KINDS), name: z.string().min(1).max(200), first_name: z.string().max(200).optional(), street: z.string().max(200).optional(), number: z.string().max(50).optional(), box: z.string().max(50).optional(), postal_code: z.string().max(20).optional(), city: z.string().max(100).optional(), country: z.string().regex(/^[A-Z]{2}$/).optional(), enterprise_number: z.string().max(20).nullable().optional(), idempotency_key })
        .strict(),
      outputSchema: z.object({ contactId: z.uuid() }),
      annotations: write,
    },
    (a) => change(() => saveFeeIdentity(ctx, { contactId: a.contact_id, kind: a.kind, name: a.name, firstName: a.first_name, street: a.street, number: a.number, box: a.box, postalCode: a.postal_code, city: a.city, country: a.country, enterpriseNumber: a.enterprise_number, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'set_fee_accounts',
    {
      title: 'Rekeningen met erelonen (België)',
      description: 'Alleen voor een Belgische administratie: op welke kostenrekeningen de erelonen en commissies voor de fiches 281.50 staan. Standaard 602000 en 613000. Vervangt de hele lijst.',
      inputSchema: z.object({ year, accounts: z.array(z.string()).min(1).max(20), idempotency_key }).strict(),
      outputSchema: feeYearSchema,
      annotations: write,
    },
    (a) => change(() => setFeeAccounts(ctx, { year: a.year, accounts: a.accounts, idempotencyKey: a.idempotency_key })),
  );

  // ===== Dividend (BE95) =====

  const dividendChoices = {
    legal_form: z.enum(COMPANY_FORM_CODES as [CompanyForm, ...CompanyForm[]]).optional().describe('Standaard de vorm uit de gegevens van de jaarrekening, anders bv.'),
    unavailable_cents: cents('Eigen vermogen dat na de verdeling niet uitgekeerd mag worden, volgens de wet of de statuten; weglaten neemt het uit de boeken').nullable().optional(),
  };
  server.registerTool(
    'get_dividend',
    {
      title: 'Dividend (België)',
      description:
        'Alleen voor een Belgische vennootschap: wat er te verdelen is, de nettoactieftest, cijfers voor de liquiditeitstest en de uitkeringen die al zijn voorbereid, met de roerende voorheffing, de gegevens voor de aangifte 273A en de ontwerpteksten. Het bestuursorgaan oordeelt zelf over de liquiditeit. Boekt niets.',
      inputSchema: z.object({ year, date: date.optional().describe('31 december voor het resultaat van een jaar, of de dag van de beslissing voor een uitkering tijdens het jaar.'), ...dividendChoices }).strict(),
      outputSchema: dividendSchema,
      annotations: readOnly,
    },
    (a) => run(() => getDividend(ctx, { year: a.year, date: a.date, legalForm: a.legal_form, unavailableCents: a.unavailable_cents })),
  );

  server.registerTool(
    'create_dividend_draft',
    {
      title: 'Resultaat verdelen (concept, België)',
      description: `Alleen voor een Belgische vennootschap: maakt een memoriaalconcept dat het resultaat verdeelt over reserves en dividend, en ontwerpen van het verslag en de notulen. Weigert een dividend dat niet door de nettoactieftest komt. Doe dit voor 31 december na alle andere boekingen en voor het afsluiten. ${DRAFT}`,
      inputSchema: z
        .object({
          year,
          date: date.describe('31 december van het jaar, of de dag van de beslissing voor een uitkering tijdens het jaar.'),
          ...dividendChoices,
          dividend_cents: cents('Bruto dividend').optional(),
          reserves: z.array(z.object({ ledger_account_id: z.uuid().describe('Een reserverekening (13), zie reserves in get_dividend.'), amount_cents: z.number().int().min(-1e13).max(1e13).describe('Positief: naar de reserve. Negatief: uit de reserve.') }).strict()).max(20).optional(),
          idempotency_key,
        })
        .strict(),
      outputSchema: dividendSchema,
      annotations: write,
    },
    (a) => change(() => createDividendDraft(ctx, { year: a.year, date: a.date, legalForm: a.legal_form, unavailableCents: a.unavailable_cents, dividendCents: a.dividend_cents, reserves: a.reserves?.map((r) => ({ ledgerAccountId: r.ledger_account_id, amountCents: r.amount_cents })), idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'create_dividend_grant_draft',
    {
      title: 'Dividend toekennen (concept, België)',
      description: `Alleen voor een Belgische vennootschap: berekent de roerende voorheffing op de dag van toekenning en maakt er een memoriaalconcept van. De boeking van de verdeling moet al definitief zijn. Vraag de gebruiker welk deel onder welk tarief valt; de app controleert de voorwaarden niet. Bij een bv of cv is statement verplicht: neem letterlijk over wat het bestuursorgaan vaststelde, en verzin het niet. ${DRAFT}`,
      inputSchema: z
        .object({
          year: year.describe('Het jaar van de uitkering in get_dividend.'),
          id: z.uuid().describe('De uitkering (items in get_dividend).'),
          granted_on: date.describe('De dag waarop het dividend is toegekend of betaalbaar gesteld.'),
          parts: z
            .array(z.object({ kind: z.enum(DIVIDEND_KINDS).describe('ordinary: gewoon. reduced: VVPRbis vanaf het derde boekjaar. reduced_second_year: VVPRbis in het tweede boekjaar. liquidation_reserve: uit de liquidatiereserve. exempt: vrijgesteld, aan een moedervennootschap.'), cents: z.number().int().min(1).max(1e13), reserve_year: z.number().int().min(2012).max(2999).optional().describe('Bij liquidation_reserve: het boekjaar waarover ze is aangelegd.') }).strict())
            .min(1)
            .max(20)
            .describe('Samen het hele bruto dividend.'),
          statement: z.object({ name: z.string().min(2).max(200), on: date, text: z.string().min(10).max(5000) }).strict().optional().describe('De vaststelling van het bestuursorgaan over de liquiditeitstest.'),
          idempotency_key,
        })
        .strict(),
      outputSchema: dividendItemSchema,
      annotations: write,
    },
    (a) => change(() => createDividendGrantDraft(ctx, { year: a.year, id: a.id, grantedOn: a.granted_on, parts: a.parts.map((p) => ({ kind: p.kind, cents: p.cents, reserveYear: p.reserve_year ?? null })), statement: a.statement ?? null, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'save_dividend_documents',
    {
      title: 'Teksten bij een dividend (België)',
      description: 'Alleen voor een Belgische vennootschap: bewaart het verslag of de notulen zoals de gebruiker ze wil. Het blijven ontwerpen; een accountant of advocaat kijkt ze na. Laat die melding staan.',
      inputSchema: z.object({ year, id: z.uuid(), report: z.string().max(50_000).optional(), minutes: z.string().max(50_000).optional(), idempotency_key }).strict(),
      outputSchema: dividendItemSchema,
      annotations: write,
    },
    (a) => change(() => saveDividendDocuments(ctx, { year: a.year, id: a.id, report: a.report, minutes: a.minutes, idempotencyKey: a.idempotency_key })),
  );

  // ===== Loans (BE94) =====

  const loanTerms = {
    method: z.enum(LOAN_METHODS).describe('equal_instalments: elke termijn hetzelfde bedrag. equal_capital: elke termijn hetzelfde kapitaal. at_end: enkel rente, het kapitaal op het einde. own: het aflossingsplan van de bank in instalments.'),
    rate_milli: z.number().int().min(0).max(100_000).optional().describe('Rente per jaar in duizendsten van een procent: 3,125% is 3125. Niet bij own.'),
    count: z.number().int().min(1).max(600).optional().describe('Aantal termijnen. Niet bij own.'),
    months_per: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]).optional().describe('Maanden tussen twee termijnen; standaard 1.'),
    first_due_on: date.optional().describe('Vervaldag van de eerste termijn. Niet bij own.'),
    instalments: z.array(z.object({ due_on: date, principal_cents: cents('Kapitaal'), interest_cents: cents('Rente') }).strict()).max(600).optional().describe('Alleen bij own: elke termijn zoals de bank ze geeft.'),
  };
  const termsOf = (a: { method: (typeof LOAN_METHODS)[number]; rate_milli?: number; count?: number; months_per?: 1 | 3 | 6 | 12; first_due_on?: string; instalments?: { due_on: string; principal_cents: number; interest_cents: number }[] }) => ({
    method: a.method,
    rateMilli: a.rate_milli,
    count: a.count,
    monthsPer: a.months_per,
    firstDueOn: a.first_due_on,
    instalments: a.instalments?.map((i) => ({ dueOn: i.due_on, principalCents: i.principal_cents, interestCents: i.interest_cents })),
  });

  server.registerTool(
    'list_loans',
    {
      title: 'Leningen (België)',
      description:
        'Alleen voor een Belgische administratie: het leningenregister met per lening het aflossingsplan, de betaalde termijnen, wat er nog open staat en wat er op 31 december binnen het jaar en na meer dan vijf jaar vervalt. comparison zet het register naast het grootboek.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: loansSchema,
      annotations: readOnly,
    },
    (a) => run(() => listLoans(ctx, a)),
  );

  server.registerTool(
    'create_loan',
    {
      title: 'Lening toevoegen (België)',
      description:
        'Alleen voor een Belgische administratie: zet een lening in het register. Boekt niets. Voor een lening van voor de boekhouding neem je de begindatum van de boekhouding en wat er toen nog af te lossen was. Heeft de gebruiker een aflossingsplan van de bank, neem dat dan over (own).',
      inputSchema: z
        .object({
          name: z.string().min(2).max(200),
          lender: z.string().min(2).max(200).describe('Wie het geld leende.'),
          start_on: date.describe('Vanaf wanneer het register de lening volgt.'),
          principal_cents: z.number().int().min(1).max(1e13).describe('Wat er op die dag af te lossen was, in eurocent.'),
          opening_short_cents: cents('Deel dat al op de rekening voor schulden binnen het jaar staat').optional(),
          long_account_id: z.uuid().optional().describe('Standaard 173000.'),
          short_account_id: z.uuid().optional().describe('Standaard 423000.'),
          ...loanTerms,
          idempotency_key,
        })
        .strict(),
      outputSchema: loanSchema,
      annotations: write,
    },
    (a) => change(() => createLoan(ctx, { name: a.name, lender: a.lender, startOn: a.start_on, principalCents: a.principal_cents, openingShortCents: a.opening_short_cents, longAccountId: a.long_account_id, shortAccountId: a.short_account_id, ...termsOf(a), idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'reschedule_loan',
    {
      title: 'Nieuw aflossingsplan (België)',
      description: 'Alleen voor een Belgische administratie: een nieuw aflossingsplan vanaf een datum, na een vervroegde aflossing of een andere rentevoet. Wat geboekt is en de termijnen van voor die datum blijven staan.',
      inputSchema: z.object({ id: z.uuid(), from_on: date, principal_cents: z.number().int().min(1).max(1e13).optional().describe('Weglaten: wat er volgens de boekingen nog af te lossen is.'), ...loanTerms, idempotency_key }).strict(),
      outputSchema: loanSchema,
      annotations: write,
    },
    (a) => change(() => rescheduleLoan(ctx, { id: a.id, fromOn: a.from_on, principalCents: a.principal_cents, ...termsOf(a), idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'create_loan_year_end_drafts',
    {
      title: 'Leningen op het einde van het jaar (concept, België)',
      description: `Alleen voor een Belgische administratie: maakt voor alle leningen samen een concept op 31 december met wat binnen het jaar vervalt en de rente die bij het jaar hoort, en een op 1 januari dat die rente terugneemt. ${DRAFT}`,
      inputSchema: z.object({ year, idempotency_key }).strict(),
      outputSchema: z.object({ manualEntryIds: z.array(z.uuid()) }),
      annotations: write,
    },
    (a) => change(() => createLoanYearEndDrafts(ctx, { year: a.year, idempotencyKey: a.idempotency_key })),
  );

  // ===== Interest on the current account of the director (BE93) =====

  const rates = {
    debit_rate_bps: z.number().int().min(0).max(5000).describe('Rentevoet voor de debetstand in honderdsten van een procent: 557 is 5,57%.'),
    credit_rate_bps: z.number().int().min(0).max(5000).describe('Rentevoet voor de creditstand in honderdsten van een procent.'),
    limit_cents: z.number().int().min(0).max(1e13).describe('Belaste reserves bij het begin plus gestort kapitaal aan het einde van het jaar, als dat afwijkt van de boeken.'),
  };
  const interestRates = z.object({ year, debit_rate_bps: rates.debit_rate_bps.optional(), credit_rate_bps: rates.credit_rate_bps.optional(), limit_cents: rates.limit_cents.optional() }).strict();

  server.registerTool(
    'get_current_account_interest',
    {
      title: 'Rente op de rekening-courant van de bestuurder (België)',
      description:
        'Alleen voor een Belgische vennootschap: de debet- en creditrente over een jaar uit het saldo van elke dag, met de roerende voorheffing, het voordeel van alle aard en het deel dat als dividend kan gelden. Zonder rentevoet geldt die van de boeking, en anders voor de debetstand de officiële. Is die niet bekend, vraag de rentevoet dan aan de gebruiker; verzin er geen.',
      inputSchema: interestRates,
      outputSchema: currentAccountInterestSchema,
      annotations: readOnly,
    },
    (a) => run(() => getCurrentAccountInterest(ctx, { year: a.year, debitRateBps: a.debit_rate_bps, creditRateBps: a.credit_rate_bps, limitCents: a.limit_cents })),
  );

  server.registerTool(
    'create_current_account_interest_draft',
    {
      title: 'Rente op de rekening-courant boeken (concept, België)',
      description: `Alleen voor een Belgische vennootschap: maakt een concept-memoriaalboeking op 31 december met de rente uit get_current_account_interest. De gebruiker kiest de rentevoeten; laat credit_rate_bps weg als er geen creditrente wordt toegekend. ${DRAFT}`,
      inputSchema: interestRates.extend({ idempotency_key }),
      outputSchema: currentAccountInterestSchema,
      annotations: write,
    },
    (a) => change(() => createInterestDraft(ctx, { year: a.year, debitRateBps: a.debit_rate_bps, creditRateBps: a.credit_rate_bps, limitCents: a.limit_cents, idempotencyKey: a.idempotency_key })),
  );

  // ===== Payroll (BE38) =====

  server.registerTool(
    'get_payroll',
    {
      title: 'Lonen van een jaar (België)',
      description:
        'Alleen voor een Belgische administratie: de loontotalen van het sociaal secretariaat naast wat er op de loonrekeningen staat en betaald is. rows geeft per rekening het verschil en de uitleg; todo zegt wat er nog moet gebeuren. Alleen totalen, geen gegevens per persoon.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: payrollYearSchema,
      annotations: readOnly,
    },
    (a) => run(() => getPayroll(ctx, a)),
  );

  server.registerTool(
    'create_payroll_draft',
    {
      title: 'Loonboeking (concept, België)',
      description: `Alleen voor een Belgische administratie: maakt van de totalen op een document van het sociaal secretariaat een concept-memoriaalboeking. Neem de bedragen over van het document, nooit van de bank. Bruto min de inhoudingen moet het netto zijn. ${DRAFT}`,
      inputSchema: z
        .object({
          period: z.string().regex(/^\d{4}(-\d{2})?$/).describe('2026 voor een heel jaar, 2026-03 voor een maand.'),
          staff_gross_cents: cents('Brutoloon personeel, in geld').optional(),
          director_gross_cents: cents('Bruto bestuurders').optional(),
          employer_cents: cents('Werkgeversbijdragen').optional(),
          employee_cents: cents('Werknemersbijdragen').optional(),
          withholding_cents: cents('Bedrijfsvoorheffing').optional(),
          other_cents: cents('Andere inhoudingen').optional(),
          net_cents: cents('Nettoloon').optional(),
          idempotency_key,
        })
        .strict(),
      outputSchema: payrollYearSchema,
      annotations: write,
    },
    (a) => change(() => savePayrollStatement(ctx, { period: a.period, staffGrossCents: a.staff_gross_cents, directorGrossCents: a.director_gross_cents, employerCents: a.employer_cents, employeeCents: a.employee_cents, withholdingCents: a.withholding_cents, otherCents: a.other_cents, netCents: a.net_cents, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'set_no_wages',
    {
      title: 'Jaar zonder lonen (België)',
      description: 'Alleen voor een Belgische administratie: duidt een jaar aan als een jaar zonder lonen, of haalt dat weer weg.',
      inputSchema: z.object({ year, no_wages: z.boolean(), idempotency_key }).strict(),
      outputSchema: payrollYearSchema,
      annotations: write,
    },
    (a) => change(() => setNoWages(ctx, { year: a.year, noWages: a.no_wages, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'explain_payroll_difference',
    {
      title: 'Verschil bij de lonen uitleggen (België)',
      description: 'Alleen voor een Belgische administratie: bewaart wie een verschil uit get_payroll uitlegt en hoe. De uitleg komt van de gebruiker; verzin er geen. difference_cents moet het huidige verschil zijn.',
      inputSchema: z.object({ year, key: z.enum(PAYROLL_KEYS), difference_cents: z.number().int(), name: z.string().min(2).max(200), text: z.string().min(3).max(1000), idempotency_key }).strict(),
      outputSchema: payrollYearSchema,
      annotations: write,
    },
    (a) => change(() => explainPayrollDifference(ctx, { year: a.year, key: a.key, differenceCents: a.difference_cents, name: a.name, text: a.text, idempotencyKey: a.idempotency_key })),
  );

  // ===== Foreign currency (BE39) =====

  server.registerTool(
    'list_currency_accounts',
    {
      title: 'Rekeningen in vreemde valuta (België)',
      description:
        'Alleen voor een Belgische administratie: bankrekeningen en leningen in een andere munt, met saldo in die munt, de kostprijs in euro, de bewegingen van het jaar en de waardering op 31 december. Een schuld is negatief. realisedCents positief is een koersverlies. warnings zegt wat niet klopt.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: currencyYearSchema,
      annotations: readOnly,
    },
    (a) => run(() => listCurrencyAccounts(ctx, a)),
  );

  server.registerTool(
    'create_currency_account',
    {
      title: 'Rekening in vreemde valuta toevoegen (België)',
      description: 'Alleen voor een Belgische administratie. Een beginsaldo geef je alleen als het al in de boeken staat; kies dan ook de grootboekrekening. Zonder ledger_account_id komt er een nieuwe rekening. Boekt niets.',
      inputSchema: z
        .object({ name: z.string().min(2).max(80), kind: z.enum(['bank', 'loan']).describe('loan: geld dat je geleend hebt.'), currency: z.string().regex(/^[A-Z]{3}$/), ledger_account_id: z.uuid().optional(), opening: z.object({ date, foreign_cents: z.number().int().min(1), euro_cents: z.number().int().min(1) }).strict().optional(), idempotency_key })
        .strict(),
      outputSchema: z.object({ id: z.uuid() }),
      annotations: write,
    },
    (a) => change(() => createCurrencyAccount(ctx, { name: a.name, kind: a.kind, currency: a.currency, ledgerAccountId: a.ledger_account_id, opening: a.opening && { date: a.opening.date, foreignCents: a.opening.foreign_cents, euroCents: a.opening.euro_cents }, idempotencyKey: a.idempotency_key })),
  );

  const rate = z.object({ rate_e6: z.number().int().min(1).describe('Vreemde eenheden per euro, maal een miljoen: 1,0850 is 1085000.'), source: z.string().min(2).max(100).describe('Wie de koers publiceerde, bijvoorbeeld ECB.') }).strict();

  server.registerTool(
    'create_currency_movement_draft',
    {
      title: 'Beweging in vreemde valuta (concept, België)',
      description: `Alleen voor een Belgische administratie: maakt de boeking in euro van een beweging, met het gerealiseerde koersverschil. Geef euro_cents als de bank dat bedrag gaf (omwisseling), anders de koers met haar bron. Betaalt de beweging een inkoopstuk in deze munt, dan geef je alleen purchase_document_id. Verzin geen koers. Vul de bewegingen in volgorde van datum in. ${DRAFT}`,
      inputSchema: z
        .object({
          account_id: z.uuid(),
          date,
          description: z.string().min(2).max(400),
          direction: z.enum(['in', 'out']).describe('in: ontvangen, of een lening terugbetaald. out: betaald, of geleend.'),
          foreign_cents: z.number().int().min(1),
          transfer: z.boolean().optional().describe('Van of naar een eigen rekening, via 580000.'),
          ledger_account_id: z.uuid().optional(),
          purchase_document_id: z.uuid().optional(),
          euro_cents: z.number().int().min(1).optional(),
          rate: rate.optional(),
          idempotency_key,
        })
        .strict()
        .refine((a) => [a.transfer === true, a.ledger_account_id !== undefined, a.purchase_document_id !== undefined].filter(Boolean).length === 1, 'Geef precies een van transfer, ledger_account_id en purchase_document_id.'),
      outputSchema: currencyYearSchema,
      annotations: write,
    },
    (a) =>
      change(() =>
        createCurrencyMovement(ctx, {
          accountId: a.account_id,
          date: a.date,
          description: a.description,
          direction: a.direction,
          foreignCents: a.foreign_cents,
          counterpart: a.purchase_document_id ? { type: 'purchase', purchaseDocumentId: a.purchase_document_id } : a.ledger_account_id ? { type: 'account', ledgerAccountId: a.ledger_account_id } : { type: 'transfer' },
          euroCents: a.euro_cents,
          rate: a.rate && { rateE6: a.rate.rate_e6, source: a.rate.source },
          idempotencyKey: a.idempotency_key,
        }),
      ),
  );

  server.registerTool(
    'set_currency_statement',
    {
      title: 'Saldo op het afschrift in vreemde valuta (België)',
      description: 'Alleen voor een Belgische administratie: bewaart het saldo van een afschrift, zodat de app het met het register vergelijkt. Een schuld geef je als positief bedrag. Boekt niets.',
      inputSchema: z.object({ account_id: z.uuid(), date, foreign_cents: z.number().int().min(0), idempotency_key }).strict(),
      outputSchema: currencyYearSchema,
      annotations: write,
    },
    (a) => change(() => setCurrencyStatement(ctx, { accountId: a.account_id, date: a.date, foreignCents: a.foreign_cents, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'create_currency_valuation_draft',
    {
      title: 'Waardering van vreemde valuta (concept, België)',
      description: `Alleen voor een Belgische administratie: maakt voor alle rekeningen in een munt samen de waardering op 31 december en de terugname op 1 januari. Een verlies gaat naar 655000, een winst naar 493000. Vraag de slotkoers en haar bron. ${DRAFT}`,
      inputSchema: z.object({ year, currency: z.string().regex(/^[A-Z]{3}$/), rate, idempotency_key }).strict(),
      outputSchema: currencyYearSchema,
      annotations: write,
    },
    (a) => change(() => createCurrencyValuation(ctx, { year: a.year, currency: a.currency, rate: { rateE6: a.rate.rate_e6, source: a.rate.source }, idempotencyKey: a.idempotency_key })),
  );

  // ===== Stripe and Pleo (BE40, BE41) =====

  const base64 = z.string().min(4).max(7_000_000);
  const decode = (content: string) => {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(content)) throw new ServiceError('validation', 'content_base64 is geen geldige base64.');
    return new Uint8Array(Buffer.from(content, 'base64'));
  };

  server.registerTool(
    'get_payment_services',
    {
      title: 'Stripe en Pleo (België)',
      description:
        'Alleen voor een Belgische administratie: de ingelezen uitbetalingen van Stripe met verkopen, terugbetalingen en kosten, of het bedrag op de bank staat, het saldo van de tussenrekening, en de betalingen van Pleo met hun bon.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: paymentServicesSchema,
      annotations: readOnly,
    },
    (a) => run(() => getPaymentServices(ctx, a)),
  );

  server.registerTool(
    'create_stripe_payout_drafts',
    {
      title: 'Uitbetalingen van Stripe (concepten, België)',
      description: `Alleen voor een Belgische administratie: leest het rapport "Itemized payout reconciliation" van Stripe (csv als base64) en maakt per uitbetaling een boeking over 580100. Een uitbetaling die er al staat of niet zeker is, wordt overgeslagen met de reden. Vraag de gebruiker welke btw-code voor de verkopen geldt, en laat hem of haar de btw op de kosten bevestigen; het voorstel is IEUD (Stripe levert vanuit Ierland). Niet gebruiken als de verkopen al als factuur in de administratie staan. ${DRAFT}`,
      inputSchema: z.object({ content_base64: base64, sales_account_id: z.uuid(), sales_vat_code_id: z.uuid(), fees_account_id: z.uuid(), fees_vat_code_id: z.uuid(), idempotency_key }).strict(),
      outputSchema: stripeResultSchema,
      annotations: write,
    },
    (a) => change(() => createStripeDrafts(ctx, { bytes: decode(a.content_base64), salesAccountId: a.sales_account_id, salesVatCodeId: a.sales_vat_code_id, feesAccountId: a.fees_account_id, feesVatCodeId: a.fees_vat_code_id, idempotencyKey: a.idempotency_key })),
  );

  server.registerTool(
    'attach_pleo_receipts',
    {
      title: 'Bonnen van Pleo toevoegen (België)',
      description:
        'Alleen voor een Belgische administratie: koppelt bonnen aan de betalingen van Pleo op het bonnummer waarmee de bestandsnaam begint, en maakt er inkoopconcepten van. Importeer eerst de export met import_bank_file. Wat niet zeker is, komt terug in skipped. Dezelfde bon nog eens geeft niets nieuws. Boekt niets.',
      inputSchema: z.object({ files: z.array(z.object({ filename: z.string().min(1).max(255), content_base64: base64 }).strict()).min(1).max(20), idempotency_key }).strict(),
      outputSchema: receiptsResultSchema,
      annotations: write,
    },
    (a) => change(() => attachPleoReceipts(ctx, { files: a.files.map((f) => ({ filename: f.filename, bytes: decode(f.content_base64) })), idempotencyKey: a.idempotency_key })),
  );

  // ===== Sample of purchase documents (BE43) =====

  server.registerTool(
    'list_document_reviews',
    {
      title: 'Steekproeven van inkoopstukken (België)',
      description:
        'Alleen voor een Belgische administratie: de steekproeven van dit jaar waarin AI geboekte inkoopstukken opnieuw las, met wat afwijkt van de boeking, en een schatting van de kosten van een nieuwe steekproef. Een verschil is een twijfel, geen fout: laat de gebruiker het stuk bekijken.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: documentReviewsSchema,
      annotations: readOnly,
    },
    (a) => run(() => listDocumentReviews(ctx, a)),
  );

  server.registerTool(
    'start_document_review',
    {
      title: 'Steekproef van inkoopstukken starten (België)',
      description:
        'Alleen voor een Belgische administratie: trekt willekeurig geboekte inkoopstukken en laat de ingestelde AI-aanbieder ze opnieuw lezen. Dat kost geld: haal eerst de schatting op met list_document_reviews en vraag de gebruiker om akkoord. Verandert geen boeking.',
      inputSchema: z.object({ year, sample_size: z.number().int().min(1).max(MAX_REVIEW_SAMPLE), idempotency_key }).strict(),
      outputSchema: documentReviewsSchema,
      annotations: { ...write, openWorldHint: true },
    },
    (a) => change(() => startDocumentReview(ctx, { year: a.year, sampleSize: a.sample_size, idempotencyKey: a.idempotency_key })),
  );

  // ===== Reading many documents with a limit (BE83) =====

  server.registerTool(
    'get_purchase_reading_batch',
    {
      title: 'Stukken die wachten om gelezen te worden (België)',
      description: 'Alleen voor een Belgische administratie: hoeveel geüploade inkoopstukken nog gelezen moeten worden, wat dat met AI ongeveer kost, en of het maximum in geld of in aantal stukken gaat. Noem dit aan de gebruiker voor je read_purchase_batch gebruikt.',
      inputSchema: z.object({}).strict(),
      outputSchema: readingBatchSchema,
      annotations: readOnly,
    },
    () => run(() => getReadingBatch(ctx)),
  );

  server.registerTool(
    'read_purchase_batch',
    {
      title: 'Wachtende stukken lezen met een maximum (België)',
      description: `Alleen voor een Belgische administratie: leest tot ${MAX_PER_CALL} wachtende inkoopstukken. De app leest eerst zelf; AI alleen voor wat dan ontbreekt, en nooit voorbij het maximum. Vraag de gebruiker om dat maximum. Voor de rest roep je de tool opnieuw aan met het maximum min spentUsdCents, en in skip de stukken die bleven wachten. Meld elk stuk met outcome failed of waiting, met de reden. Er wordt niets geboekt.`,
      inputSchema: z.object({ max_usd_cents: readPurchaseBatchInput.shape.maxUsdCents, max_documents: readPurchaseBatchInput.shape.maxDocuments, skip: z.array(z.uuid()).max(1000).optional().describe('Stukken die nu niet geprobeerd worden.'), idempotency_key }).strict(),
      outputSchema: batchResultSchema,
      annotations: { ...write, openWorldHint: true },
    },
    (a) => change(() => readPurchaseBatch(ctx, { maxUsdCents: a.max_usd_cents, maxDocuments: a.max_documents, skip: a.skip, idempotencyKey: a.idempotency_key })),
  );

  // ===== Tax advice (BE44) =====

  server.registerTool(
    'get_tax_advice',
    {
      title: 'Cijfers en advies voor de vennootschapsbelasting (België)',
      description:
        'Alleen voor een Belgische vennootschap, boekjaren 2025 en 2026. Alle cijfers voor een fiscaal advies in een keer (belasting, jaarrekening, bezoldiging, wagens, fiches, open punten van de jaarcontrole), en de bewaarde adviezen. Gebruik alleen deze cijfers. provisional zegt waarom ze voorlopig zijn; noem dat altijd erbij, en ook dat een boekhouder of belastingadviseur het advies moet bevestigen.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: taxAdviceSchema,
      annotations: readOnly,
    },
    (a) => run(() => getTaxAdvice(ctx, a)),
  );

  server.registerTool(
    'save_tax_advice',
    {
      title: 'Fiscaal advies bewaren (België)',
      description:
        'Alleen voor een Belgische vennootschap: bewaart een nieuwe versie van het advies voor een jaar; oudere versies blijven staan. Haal eerst de cijfers op met get_tax_advice. Elke aanbeveling heeft een wettelijke basis (zoek het artikel op, verzin niets), een bedrag en een uiterste datum. Zet wat je niet weet, zoals de personenbelasting van de bestuurder, in assumptions. Gewone tekst: opmaak en HTML worden letterlijk getoond.',
      inputSchema: z
        .object({
          year,
          summary: saveTaxAdviceInput.shape.summary,
          assumptions: saveTaxAdviceInput.shape.assumptions,
          recommendations: z.array(z.object({ title: advised.title, text: advised.text, legal_basis: advised.legalBasis, amount_cents: advised.amountCents, deadline: advised.deadline }).strict()).min(1).max(20),
          idempotency_key,
        })
        .strict(),
      outputSchema: taxAdviceSchema,
      annotations: write,
    },
    (a) =>
      change(() =>
        saveTaxAdvice(ctx, {
          year: a.year,
          summary: a.summary,
          assumptions: a.assumptions,
          recommendations: a.recommendations.map(({ legal_basis, amount_cents, ...r }) => ({ ...r, legalBasis: legal_basis, amountCents: amount_cents })),
          idempotencyKey: a.idempotency_key,
        }),
      ),
  );

  // ===== Payments to listed States (BE81) =====

  server.registerTool(
    'get_listed_state_payments',
    {
      title: 'Betalingen naar belastingparadijzen, formulier 275F (België)',
      description:
        'Alleen voor een Belgische vennootschap, vanaf 2025. Betalingen en gegroeide schulden aan begunstigden in een land op de Belgische of Europese lijst, per begunstigde, en of het formulier 275F nodig is (vanaf 100.000 euro samen). state check: eerst de landen laten bevestigen. De lijst van het Mondiaal Forum zit er niet in: noem de warnings altijd. Er wordt niets ingediend.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: listedStatesSchema,
      annotations: readOnly,
    },
    (a) => run(() => getListedStates(ctx, a)),
  );

  server.registerTool(
    'confirm_payee_country',
    {
      title: 'Land van een begunstigde bevestigen (België)',
      description: 'Legt voor een jaar vast in welk land een begunstigde uit get_listed_state_payments gevestigd is of zijn rekening heeft, met de aard van de betalingen en het adres voor het formulier 275F. Vraag het de gebruiker; leid het land niet zelf af.',
      inputSchema: z.object({ year, key: confirmPayeeInput.shape.key, country: confirmPayeeInput.shape.country, nature: confirmPayeeInput.shape.nature, address: confirmPayeeInput.shape.address, idempotency_key }).strict(),
      outputSchema: listedStatesSchema,
      annotations: write,
    },
    ({ idempotency_key: idempotencyKey, ...a }) => change(() => confirmPayeeCountry(ctx, { ...a, idempotencyKey })),
  );

  server.registerTool(
    'add_listed_state',
    {
      title: 'Land toevoegen voor formulier 275F (België)',
      description: 'Laat een land voor een jaar meetellen dat niet op de lijsten in de app staat, zoals een land dat volgens het Mondiaal Forum niet of maar gedeeltelijk aan de standaard voldoet. Geef de officiële bron; verzin niets. Weghalen kan alleen in de app.',
      inputSchema: z.object({ year, country: addListedStateInput.shape.country, from: addListedStateInput.shape.from, until: addListedStateInput.shape.until, source: addListedStateInput.shape.source, idempotency_key }).strict(),
      outputSchema: listedStatesSchema,
      annotations: write,
    },
    ({ idempotency_key: idempotencyKey, ...a }) => change(() => addListedState(ctx, { ...a, idempotencyKey })),
  );

  // ===== Over two years (BE31) =====

  server.registerTool(
    'list_accruals',
    {
      title: 'Over twee jaren verdeeld (België)',
      description:
        'Alleen voor een Belgische administratie. Kosten en opbrengsten waarvan een deel over de jaarwissel van year naar het volgende jaar is verdeeld (rekening 490 tot 493), met hun bron en status. sourceReversed: de oorspronkelijke boeking is intussen tegengeboekt of gecrediteerd, dus de verdeling klopt niet meer.',
      inputSchema: z.object({ year }).strict(),
      outputSchema: accrualsSchema,
      annotations: readOnly,
    },
    (a) => run(() => listAccruals(ctx, a)),
  );

  server.registerTool(
    'create_accrual_draft',
    {
      title: 'Over twee jaren verdelen (concept, België)',
      description: `Alleen voor een Belgische administratie: zet twee concept-memoriaalboekingen klaar die een deel van een geboekt inkoopstuk, verkoopfactuur of banktransactie naar het andere jaar verplaatsen: op 31 december en de terugname op 1 januari. next: het deel hoort bij het jaar na de boeking (vooraf betaald). previous: bij het jaar ervoor (achteraf gefactureerd). Geef amount_cents, of period_from en period_to om per dag te rekenen. De btw verandert niet. ${DRAFT}`,
      inputSchema: z
        .object({
          journal_entry_id: z.uuid().describe('De journaalpost van de bron (list_journal_entries, of journalEntryId van het stuk).'),
          direction: z.enum(ACCRUAL_DIRECTIONS),
          ledger_account_id: z.uuid().optional().describe('De kosten- of opbrengstenrekening; alleen nodig als de boeking er meer heeft.'),
          amount_cents: z.number().int().min(1).optional().describe('Het deel voor het andere jaar in eurocent, zonder aftrekbare btw, altijd positief.'),
          period_from: date.optional().describe('Eerste dag van de periode waarover het bedrag gaat.'),
          period_to: date.optional().describe('Laatste dag, inclusief.'),
          idempotency_key,
        })
        .strict(),
      outputSchema: accrualSchema,
      annotations: write,
    },
    (a) =>
      change(() => {
        if ((a.period_from === undefined) !== (a.period_to === undefined)) throw new ServiceError('validation', 'Geef period_from en period_to samen.');
        return createAccrualDraft(ctx, {
          journalEntryId: a.journal_entry_id,
          direction: a.direction,
          ledgerAccountId: a.ledger_account_id,
          amountCents: a.amount_cents,
          period: a.period_from && a.period_to ? { from: a.period_from, to: a.period_to } : undefined,
          idempotencyKey: a.idempotency_key,
        });
      }),
  );
}
