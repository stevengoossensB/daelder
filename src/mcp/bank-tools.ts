import { type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type LegalFormProfile, hasPrivateBooking } from '@/core/legal-form-profiles';
import {
  bankAccountSchema,
  bankImportResultSchema,
  bankTransactionSchema,
  bankTransactionSummarySchema,
  bookBankTransaction,
  bookingRuleSchema,
  confirmProposalsResultSchema,
  confirmRuleProposals,
  createBookingRule,
  getBankTransaction,
  importBankFile,
  listBankAccounts,
  listBankTransactions,
  listBookingRules,
  reverseBankBooking,
  updateBookingRule,
} from '@/services/bank';
import { dismissRuleSuggestion, listRuleSuggestions, ruleSuggestionSchema } from '@/services/rule-suggestions';
import { bankRoundSchema, confirmBankUpToDate, confirmBankUpToDateSchema, getBankRound } from '@/services/bank-round';
import { type Ctx, ServiceError } from '@/services/context';
import { page, readOnly, run } from './server';

/**
 * Phase 5 and 23 tools (PLAN.md 8): bank accounts, importing statements, processing transactions and
 * booking rules. Suggestions and rule proposals are proposals; only book_bank_transaction and
 * confirm_booking_proposals book. Deleting a rule and bank account settings are UI only.
 */

const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const idempotencyKey = z.string().min(1).max(200).describe('Unieke sleutel per bedoelde wijziging; dezelfde sleutel met dezelfde invoer geeft hetzelfde antwoord.');
const uuid = z.uuid();

/** 5 MB of bytes is at most this much base64. */
const MAX_INLINE_BASE64 = Math.ceil((5 * 1024 * 1024) / 3) * 4;

function requireWrite(ctx: Ctx) {
  if (!ctx.scopes?.includes('write')) throw new ServiceError('forbidden', 'insufficient_scope: deze tool vereist de scope write.');
}

/** A stichting or vereniging has no private, and pays people back instead (B146, B147). */
const personBooking = (profile: LegalFormProfile) =>
  hasPrivateBooking(profile)
    ? z.object({ type: z.literal('private'), ...(profile.hasPartners ? { partner_id: uuid.describe('De vennoot (list_partners).') } : {}) }).strict().describe(profile.words.mcp.privateBooking)
    : z.object({ type: z.literal('repay_advance'), contact_id: uuid.describe('Aan wie (advances in list_open_items).') }).strict().describe('Terugbetaling van wat een bestuurslid of vrijwilliger voorschoot; niet meer dan er nog open staat.');

/** Only in the schema of a Belgian administration. */
const LOAN_PAYMENT = z
  .object({
    type: z.literal('loan_payment'),
    loan_id: uuid.describe('De lening (list_loans).'),
    instalment_id: uuid.nullable().describe('De termijn die ermee betaald is; null voor een extra aflossing buiten het aflossingsplan.'),
    interest_cents: z.number().int().min(0).optional().describe('De rente in het bedrag; weglaten neemt de rente van de termijn, of 0 bij een extra aflossing.'),
  })
  .strict()
  .describe('Aflossing van een lening uit het leningenregister: het bedrag wordt gesplitst in kapitaal en rente.');

const bookingInput = (profile: LegalFormProfile, belgian: boolean) => z
  .discriminatedUnion('type', [
    z
      .object({
        type: z.literal('match'),
        items: z
          .array(z.object({ kind: z.enum(['sales_invoice', 'purchase_document']), id: uuid }).strict())
          .min(1)
          .max(50)
          .describe('Open verkoopfacturen of inkoopstukken (zie suggestions in get_bank_transaction). Volgorde bepaalt de verdeling bij een deelbetaling.'),
        difference: z
          .enum(['leave_open', 'payment_difference', 'fx_difference'])
          .default('leave_open')
          .describe('leave_open: een deelbetaling laat het restant openstaan. payment_difference: het verschil naar Betalingsverschillen, zonder btw-effect. fx_difference: naar Koersverschillen (stuk in vreemde valuta).'),
        difference_cents: z
          .number()
          .int()
          .optional()
          .describe('Verplicht bij payment_difference en fx_difference: het af te boeken verschil in eurocent (bedrag van de transactie min het openstaande bedrag, in de richting van de bank). Moet kloppen, als controle.'),
      })
      .strict(),
    z
      .object({
        type: z.literal('direct'),
        ledger_account_id: uuid.describe('Kosten-, omzet- of balansrekening (list_ledger_accounts); niet debiteuren, crediteuren of btw.'),
        vat_code_id: uuid.nullable().default(null).describe('Btw-code (list_vat_codes); de btw wordt uit het bedrag gehaald. Zonder factuur geeft btw een waarschuwing. Weglaten in een administratie zonder btw-aangifte.'),
      })
      .strict(),
    personBooking(profile),
    z.object({ type: z.literal('transfer') }).strict().describe('Overboeking tussen eigen rekeningen, via Kruisposten.'),
    z.object({ type: z.literal('vat_payment') }).strict().describe('Betaling of teruggaaf van btw, op Btw-afdracht. Niet in een administratie zonder btw-aangifte.'),
    ...(belgian ? [LOAN_PAYMENT] : []),
  ])
  .describe('Hoe de transactie wordt geboekt.');

export function registerBankTools(server: McpServer, ctx: Ctx, profile: LegalFormProfile, belgian: boolean): void {
  const { words, hasPartners } = profile;
  const withPrivate = hasPrivateBooking(profile);
  // ===== Read =====
  server.registerTool(
    'list_bank_accounts',
    {
      title: 'Bankrekeningen',
      description: 'De bankrekeningen met IBAN, grootboekrekening, aantal transacties en aantal onverwerkte transacties.',
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ items: z.array(bankAccountSchema) }),
      annotations: readOnly,
    },
    () => run(() => listBankAccounts(ctx)),
  );

  server.registerTool(
    'list_bank_transactions',
    {
      title: 'Banktransacties',
      description:
        'Banktransacties. Bedragen in eurocent, positief is ontvangen. status unprocessed geeft de onverwerkte, oudste eerst (de volgorde van verwerken); anders nieuwste eerst. ruleProposal is het voorstel van een boekingsregel.',
      inputSchema: z
        .object({
          bank_account_id: uuid.optional(),
          status: z.enum(['unprocessed', 'processed', 'all']).default('all'),
          search: z.string().max(100).optional().describe('Zoekt in tegenpartij, IBAN en omschrijving.'),
          limit: z.number().int().min(1).max(100).default(50),
          cursor: z.string().max(100).optional().describe('nextCursor van de vorige pagina.'),
        })
        .strict(),
      outputSchema: page(bankTransactionSummarySchema),
      annotations: readOnly,
    },
    (a) => run(() => listBankTransactions(ctx, { bankAccountId: a.bank_account_id, status: a.status, search: a.search, limit: a.limit, cursor: a.cursor })),
  );

  server.registerTool(
    'get_bank_transaction',
    {
      title: 'Banktransactie',
      description:
        'Een banktransactie met match-suggesties (open facturen en bonnen, met redenen: number, amount, iban, name, date), het voorstel van een boekingsregel en, als ze geboekt is, de journaalpost.',
      inputSchema: z.object({ id: uuid }).strict(),
      outputSchema: bankTransactionSchema,
      annotations: readOnly,
    },
    (a) => run(() => getBankTransaction(ctx, a.id)),
  );

  server.registerTool(
    'list_booking_rules',
    {
      title: 'Boekingsregels',
      description: 'Boekingsregels in de volgorde waarin ze worden toegepast (laagste prioriteit eerst). Een regel stelt een boeking voor; hij boekt niet zelf.',
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ items: z.array(bookingRuleSchema) }),
      annotations: readOnly,
    },
    () => run(() => listBookingRules(ctx)),
  );

  server.registerTool(
    'list_booking_rule_suggestions',
    {
      title: 'Voorgestelde boekingsregels',
      description: 'Tegenpartijen die de laatste 24 maanden minstens drie keer en altijd op dezelfde manier zijn geboekt, terwijl geen boekingsregel ze dekt. Dit is tellen, zonder AI. Neem een voorstel over met create_booking_rule (match_operator equals), of wijs het af met dismiss_booking_rule_suggestion. Laat partner_id weg als partnerId null is.',
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ items: z.array(ruleSuggestionSchema) }),
      annotations: readOnly,
    },
    () => run(() => listRuleSuggestions(ctx)),
  );

  server.registerTool(
    'get_bank_round',
    {
      title: 'Bank bijwerken',
      description:
        'Per bankrekening: tot en met welke dag de bank is bijgewerkt, of het tijd is om bij te werken, of alles aansluit op de saldi van de bank, hoeveel onverwerkte transacties een voorstel hebben, en de stappen om het bestand bij die bank te downloaden. De gebruiker downloadt zelf; daarna lees je het bestand in met import_bank_file.',
      inputSchema: z.object({}).strict(),
      outputSchema: bankRoundSchema,
      annotations: readOnly,
    },
    () => run(() => getBankRound(ctx)),
  );

  // ===== Write =====
  server.registerTool(
    'confirm_bank_up_to_date',
    {
      title: 'Geen transacties meer na het laatste bestand',
      description:
        'Legt vast dat er na het laatste ingelezen bestand niets meer op de rekening is gebeurd, tot en met een dag (standaard en hooguit gisteren). Alleen gebruiken als de gebruiker dat zegt: uit het bestand blijkt het niet. Verandert niets in de boekhouding.',
      inputSchema: z.object({ bank_account_id: uuid, through: z.iso.date().optional(), idempotency_key: idempotencyKey }).strict(),
      outputSchema: confirmBankUpToDateSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return confirmBankUpToDate(ctx, { bankAccountId: a.bank_account_id, through: a.through, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'import_bank_file',
    {
      title: 'Bankbestand importeren',
      description:
        'Importeert een CAMT.053-afschrift (xml), een CSV-export van ING of bunq, of de zip met afschriften die een bank geeft (base64, tot 5 MB). Een zip hoef je niet uit te pakken. Van Belgische banken ook: CODA, de CSV-export van KBC/CBC of Belfius, de Excel-export van Argenta, de export van Pleo (csv of Excel) en de uitgavenstaat (pdf) van een kredietkaart van Belfius, elk los en niet in een zip. Dubbele transacties worden overgeslagen, ook uit een overlappend bestand of hetzelfde tijdvak in het andere formaat. Het IBAN moet een bestaande bankrekening zijn (toevoegen kan alleen in de app). Zitten er meer rekeningen in het bestand, roep de tool dan per rekening aan met bank_account_id. Saldoverschillen komen als warnings terug; in de CSV van bunq staat geen saldo. Er wordt niets geboekt.',
      inputSchema: z
        .object({
          filename: z.string().min(1).max(255),
          content_base64: z.string().min(4).max(MAX_INLINE_BASE64).describe('De bytes van het bestand als base64.'),
          bank_account_id: uuid.optional().describe('De rekening waar het bestand bij hoort; het IBAN in het bestand moet kloppen. Verplicht als er meer rekeningen in het bestand zitten.'),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: bankImportResultSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(a.content_base64)) throw new ServiceError('validation', 'content_base64 is geen geldige base64.');
        return importBankFile(ctx, { filename: a.filename, bytes: new Uint8Array(Buffer.from(a.content_base64, 'base64')), bankAccountId: a.bank_account_id, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'book_bank_transaction',
    {
      title: 'Banktransactie boeken',
      description:
        `Boekt een onverwerkte transactie: koppelen aan facturen of bonnen (match), direct op een rekening met btw-code (direct), ${withPrivate ? words.privateInline : 'terugbetaling van een voorgeschoten bedrag (repay_advance)'}, tussen eigen rekeningen (transfer) of als btw-betaling (vat_payment).${belgian ? ' Een aflossing van een lening uit het register boek je met loan_payment.' : ''} Geeft de transactie met journaalpost en eventuele waarschuwingen terug.`,
      inputSchema: z.object({ id: uuid, booking: bookingInput(profile, belgian), idempotency_key: idempotencyKey }).strict(),
      outputSchema: bankTransactionSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        const b = a.booking;
        const mapped =
          b.type === 'match'
            ? { type: 'match' as const, items: b.items, difference: b.difference, differenceCents: b.difference_cents }
            : b.type === 'direct'
              ? { type: 'direct' as const, ledgerAccountId: b.ledger_account_id, vatCodeId: b.vat_code_id }
              : b.type === 'private'
                ? { type: 'private' as const, partnerId: (b as { partner_id?: string }).partner_id }
                : b.type === 'repay_advance'
                  ? { type: 'repay_advance' as const, contactId: b.contact_id }
                  : b.type === 'loan_payment'
                    ? { type: 'loan_payment' as const, loanId: b.loan_id, instalmentId: b.instalment_id, interestCents: b.interest_cents }
                    : { type: b.type };
        return bookBankTransaction(ctx, { id: a.id, booking: mapped, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'reverse_bank_booking',
    {
      title: 'Bankboeking tegenboeken',
      description: 'Boekt de huidige boeking van een transactie tegen, altijd op de datum van de transactie (die periode moet open zijn). De transactie is daarna weer onverwerkt en gekoppelde facturen staan weer open.',
      inputSchema: z.object({ id: uuid, idempotency_key: idempotencyKey }).strict(),
      outputSchema: bankTransactionSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return reverseBankBooking(ctx, { id: a.id, idempotencyKey: a.idempotency_key });
      }),
  );

  const ruleInput = {
    name: z.string().min(1).max(100),
    priority: z.number().int().min(0).max(10000).describe('Laagste nummer gaat voor; standaard 100.'),
    match_field: z.enum(['counterparty_name', 'counterparty_iban', 'description']),
    match_operator: z.enum(['contains', 'equals']),
    match_value: z.string().min(1).max(200).describe('Hoofdletters en spaties tellen niet mee.'),
    direction: z.enum(['in', 'out', 'any']).describe('in: ontvangsten, out: betalingen.'),
    action: withPrivate ? z.enum(['book', 'private']) : z.enum(['book']),
    ledger_account_id: uuid.nullable().describe(withPrivate ? 'Verplicht bij book, leeg bij private.' : 'Verplicht.'),
    vat_code_id: uuid.nullable(),
    is_active: z.boolean(),
  };
  const partnerField = hasPartners ? { partner_id: uuid.nullable().optional().describe('De vennoot (list_partners): verplicht bij private, leeg bij book.') } : {};
  const toService = (a: Partial<Record<keyof typeof ruleInput | 'partner_id', unknown>>) => ({
    name: a.name,
    priority: a.priority,
    matchField: a.match_field,
    matchOperator: a.match_operator,
    matchValue: a.match_value,
    direction: a.direction,
    action: a.action,
    ledgerAccountId: a.ledger_account_id,
    vatCodeId: a.vat_code_id,
    partnerId: a.partner_id,
    isActive: a.is_active,
  });

  server.registerTool(
    'create_booking_rule',
    {
      title: 'Boekingsregel maken',
      description: 'Maakt een boekingsregel, bijvoorbeeld "tegenpartij bevat X: boek op rekening Y met btw-code Z". De regel vult een voorstel in; boeken gebeurt met book_bank_transaction of confirm_booking_proposals.',
      inputSchema: z
        .object({
          name: ruleInput.name,
          priority: ruleInput.priority.default(100),
          match_field: ruleInput.match_field,
          match_operator: ruleInput.match_operator.default('contains'),
          match_value: ruleInput.match_value,
          direction: ruleInput.direction.default('any'),
          action: ruleInput.action.default('book'),
          ledger_account_id: ruleInput.ledger_account_id.default(null),
          vat_code_id: ruleInput.vat_code_id.default(null),
          ...partnerField,
          is_active: ruleInput.is_active.default(true),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: bookingRuleSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return createBookingRule(ctx, { ...(toService(a) as Parameters<typeof createBookingRule>[1]), idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'dismiss_booking_rule_suggestion',
    {
      title: 'Voorstel voor een boekingsregel afwijzen',
      description: 'Stelt voor deze tegenpartij en richting nooit meer een boekingsregel voor. Neem de velden over uit list_booking_rule_suggestions. Zelf een regel maken kan daarna nog altijd.',
      inputSchema: z.object({ match_field: z.enum(['counterparty_iban', 'counterparty_name']), match_value: z.string().min(1).max(200), direction: z.enum(['in', 'out']), idempotency_key: idempotencyKey }).strict(),
      outputSchema: z.object({ matchField: z.string(), matchValue: z.string(), direction: z.string() }),
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return dismissRuleSuggestion(ctx, { matchField: a.match_field, matchValue: a.match_value, direction: a.direction, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'update_booking_rule',
    {
      title: 'Boekingsregel wijzigen',
      description: 'Wijzigt velden van een boekingsregel; is_active false zet hem uit. Verwijderen kan alleen in de app.',
      inputSchema: z
        .object({
          id: uuid,
          name: ruleInput.name.optional(),
          priority: ruleInput.priority.optional(),
          match_field: ruleInput.match_field.optional(),
          match_operator: ruleInput.match_operator.optional(),
          match_value: ruleInput.match_value.optional(),
          direction: ruleInput.direction.optional(),
          action: ruleInput.action.optional(),
          ledger_account_id: ruleInput.ledger_account_id.optional(),
          vat_code_id: ruleInput.vat_code_id.optional(),
          ...partnerField,
          is_active: ruleInput.is_active.optional(),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: bookingRuleSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        const fields = Object.fromEntries(Object.entries(toService(a)).filter(([, v]) => v !== undefined));
        return updateBookingRule(ctx, { id: a.id, ...fields, idempotencyKey: a.idempotency_key });
      }),
  );

  server.registerTool(
    'confirm_booking_proposals',
    {
      title: 'Voorstellen van boekingsregels bevestigen',
      description:
        'Boekt alle onverwerkte transacties waarvoor een boekingsregel een voorstel heeft (optioneel alleen ids of één rekening), elk als eigen boeking, met per boeking de waarschuwingen (bijvoorbeeld btw zonder factuur). Wat niet kan (bijvoorbeeld een afgesloten periode) komt terug in failed en blijft onverwerkt. Dat geldt ook voor een transactie die past bij een openstaande factuur of bon: koppel die met book_bank_transaction.',
      inputSchema: z
        .object({
          bank_account_id: uuid.optional(),
          ids: z.array(uuid).max(500).optional(),
          idempotency_key: idempotencyKey,
        })
        .strict(),
      outputSchema: confirmProposalsResultSchema,
      annotations: write,
    },
    (a) =>
      run(() => {
        requireWrite(ctx);
        return confirmRuleProposals(ctx, { bankAccountId: a.bank_account_id, ids: a.ids, idempotencyKey: a.idempotency_key });
      }),
  );
}
