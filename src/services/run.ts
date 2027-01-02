import { createHash } from 'node:crypto';
import { DrizzleQueryError, and, eq } from 'drizzle-orm';
import { EntryDateError, FIRST_ENTRY_YEAR } from '@/core/journal';
import { auditLog, idempotencyKeys } from '@/db/schema/public';
import { NoMembershipError, withAdministration } from '@/db/tenant';
import { BusyError } from '@/db/turns';
import { type Tx } from '@/db/types';
import { BEFORE_IMPORTED_PERIOD, type Ctx, IMPORTED_HISTORY, NOT_SET_UP, RECENT_SIGN_IN_NEEDED, type ResolvedCtx, ServiceError, beforeImportDetails } from './context';
import { type Action, READ_ONLY_ACTIONS, READ_ONLY_REFUSAL, can, refusal } from './permissions';

const TRIGGER_MESSAGES: [RegExp, string][] = [
  // Corrections on a closed VAT quarter (0042_vat_corrections.sql); before the generic patterns below.
  [/cannot take corrections of more than/, 'De correcties op een kwartaal zijn per saldo meer dan EUR 1.000. Die gaan niet mee in een aangifte: daarvoor is een suppletie nodig.'],
  [/must take every open correction/, 'De correcties op een kwartaal gaan samen in een aangifte of suppletie: allemaal, of geen.'],
  [/cannot take a correction with a VAT date after its period/, 'Een correctie gaat niet mee in een aangifte over een kwartaal van voor haar btw-datum. Ze wacht op de aangifte over haar eigen kwartaal.'],
  [/can only take corrections on an earlier closed quarter/, 'In een aangifte gaan alleen correcties mee op een eerder kwartaal dat is afgesloten.'],
  [/A VAT correction is declared once/, 'Deze correctie staat al in een aangifte of suppletie.'],
  [/A VAT correction needs a line with a VAT rubric/, 'Een correctie op een btw-kwartaal heeft btw-codes nodig, ook op elke regel op Te betalen of Te vorderen btw.'],
  [/VAT correction needs a closed quarter/, 'Van dit kwartaal is geen btw-aangifte afgesloten, dus een boeking kan het niet verbeteren.'],
  [/VAT date .* of a VAT correction must lie in/, 'De btw van een correctie hoort in het eerste kwartaal waarvan nog geen aangifte is afgesloten.'],
  [/cannot be reopened while a (supplementary|later) one/, 'Over dit kwartaal is een suppletie gemaakt. Die gaat voor: heropen eerst de laatste suppletie.'],
  [/[Ss]upplementary VAT return \S+ needs the return of its quarter/, 'Van dit kwartaal is geen btw-aangifte afgesloten, dus er is geen suppletie over te maken.'],
  [/[Ss]upplementary VAT return \S+ needs corrections/, 'Er staan geen correcties op dit kwartaal open, dus er is niets voor een suppletie.'],
  [/closing entry of supplementary VAT return .* in an open period/, 'De boeking van een suppletie krijgt de datum van vandaag, en die ligt in een afgesloten periode.'],
  [/supplementary VAT return needs the filing date/, 'Vul eerst de indieningsdatum in van de vorige aangifte of suppletie over dit kwartaal.'],
  [/[Ss]upplementary VAT return/, 'De suppletie past niet bij de eerdere aangifte of bij de correcties op dit kwartaal.'],
  [/reversal of entry .* must be a VAT correction/, 'De tegenboeking hoort een correctie te zijn op het kwartaal waarin de btw is aangegeven, en dat klopt niet.'],
  [/VAT correction/, 'De correctie past niet bij de boeking of bij de aangifte.'],
  // Start with an opening balance (0031_opening_balance.sql); before the generic patterns below.
  [/VAT date .* lies before the opening balance/, 'Bij deze btw-code telt de leverdatum, en die ligt voor de beginbalans. De factuur hoort dus in een btw-aangifte van voor de start: verwerk hem in je vorige pakket. Klopt de leverdatum niet, pas hem dan aan.'],
  [/Opening balance refused: .* is not over/, 'Beginnen kan vanaf 1 januari na het jaar van de balans.'],
  [/lies before the opening balance/, 'Deze datum ligt voor de beginbalans. Wat daarvoor is gebeurd, zit al in de beginsaldi.'],
  [/Opening balance .* has .* (entries|line|document)/, 'De beginbalans is niet volledig of past niet bij de openstaande facturen.'],
  // Before an auditfile (0047_imported_periods.sql); before the generic patterns below.
  [/VAT date .* lies before the imported ledger history/, 'Bij deze btw-code telt de leverdatum, en die ligt voor de geïmporteerde periode. De factuur hoort dus in een btw-aangifte van daarvoor: verwerk hem in je vorige pakket. Klopt de leverdatum niet, pas hem dan aan.'],
  [/lies before the imported ledger history/, BEFORE_IMPORTED_PERIOD],
  // Phase 27 (0037_bank_duplicates.sql).
  [/cannot be marked as a duplicate|bank_transactions_duplicate_check/, 'Als dubbel markeren kan alleen bij een transactie die niet is geboekt, naast een andere van dezelfde rekening, dag en bedrag die zelf wel telt.'],
  // Phase 27 (0040_entry_documents.sql).
  [/Document of (posted manual entry|booked bank transaction) .* stays/, 'Er is al geboekt met dit stuk erbij, dus het blijft bewaard.'],
  // Phase 15 (0021_foundation_or_association.sql); before the generic patterns below.
  [/foundation or association has no private booking/, 'Een stichting of vereniging heeft geen privé.'],
  [/account for advances needs a person/, 'Geef op wie dit heeft voorgeschoten.'],
  // Phase 14 (0019_partnerships.sql); before the generic patterns below.
  [/profit shares of the partners add up to/, 'De winstpercentages van de vennoten zijn samen niet precies 100%.'],
  [/partnership has two to nine partners/, 'Een vof of maatschap heeft 2 tot 9 vennoten.'],
  [/Only a partnership has partners/, 'Alleen een vof of maatschap heeft vennoten.'],
  [/A partner cannot be deleted|identity and position of a partner|A partner misses a ledger account/, 'Een vennoot en de rekeningen van een vennoot blijven bestaan.'],
  [/belongs to a partner and cannot be deleted|The partner of account .* is fixed|ledger_accounts_partner_check/, 'Deze rekening hoort bij een vennoot en kan niet zo worden gewijzigd. Pas de vennoot aan bij Instellingen.'],
  [/division of the result|part of the result for every partner/, 'De verdeling over de vennoten is niet precies het resultaat van het jaar.'],
  // Phase 12 (0018_access.sql); before the generic patterns below.
  [/last owner of an administration must stay/, 'Een administratie heeft altijd minstens één eigenaar. Maak eerst iemand anders eigenaar.'],
  [/user already has access/, 'Deze persoon heeft al toegang tot de administratie.'],
  [/user already has an account/, 'Er is al een account met dit e-mailadres. Log in om de uitnodiging te accepteren.'],
  [/Too many invitation mails/, 'Je kunt per dag 3 uitnodigingen mailen, en opnieuw versturen telt mee. Probeer het morgen weer.'],
  [/invitation is not valid any more/, 'Deze uitnodiging is ongeldig, verlopen of al gebruikt.'],
  // Phase 10 (0016_no_vat_return.sql); before the generic patterns below.
  [/files no VAT returns/, 'Deze administratie doet geen btw-aangifte: een boeking kan geen btw-rubriek hebben en niet op een btw-rekening staan, en er zijn geen btw-kwartalen. Btw hoort bij de kosten.'],
  [/choice for VAT returns of administration .* is fixed/, 'Er is al geboekt of een btw-kwartaal afgesloten, dus de keuze voor wel of geen btw-aangifte ligt vast.'],
  // Phase 9 (0015_legal_form_profiles.sql); before the generic patterns below.
  [/is not set up: it has no equity accounts/, NOT_SET_UP],
  [/legal form of administration .* is fixed|setup of administration .* is done/, 'De rechtsvorm ligt vast. Voor een andere rechtsvorm maak je een nieuwe administratie.'],
  [/closes at year end cannot change/, 'Of deze rekening bij de jaarafsluiting naar 0 gaat kan niet meer veranderen.'],
  // Phase 6 XAF import (0007_ledger_import.sql) and review fixes (0008); before the generic patterns.
  [/holds imported ledger history|Imported entries cannot be reversed/, IMPORTED_HISTORY],
  [/Sales invoice import .* is incomplete|created_xact of a sales invoice import|only created by their sales invoice import/, 'De import van de verkoopfacturen is onvolledig. Er is niets ingelezen.'],
  [/only created by (that|their ledger) import|Ledger import .* has .* entries|imported (sales invoice|purchase document) of ledger import/, 'Geïmporteerde boekingen en stukken worden alleen door de import zelf gemaakt.'],
  [/Ledger import of .* refused/, 'Importeren kan alleen in een administratie zonder boekingen tot en met het einde van het geïmporteerde jaar.'],
  [/A ledger import needs a document|created_xact of a ledger import/, 'De import van de auditfile is onvolledig.'],
  [/filing date of a VAT return is already set/, 'De indieningsdatum van deze aangifte staat al vast.'],
  [/A VAT return cannot be changed|DELETE on vat_returns/, 'Een btw-aangifte kan niet worden gewijzigd; alleen de indieningsdatum kan eenmalig worden ingevuld.'],
  [/vat_returns_filed_on_check/, 'De aangifte kan pas na afloop van het kwartaal zijn ingediend.'],
  // Phase 6 (0006_closing.sql); before the generic patterns below.
  [/Posted manual entry .* cannot be (changed|deleted)/, 'Een definitieve memoriaalboeking kan niet meer worden gewijzigd of verwijderd.'],
  [/A manual entry starts as draft|Identity of a manual entry/, 'Een memoriaalboeking begint als concept.'],
  [/manual entry .*(journal entry|does not match)/, 'De journaalpost past niet bij de memoriaalboeking.'],
  [/can only be reversed by reopening/, 'Een afsluitboeking kan niet worden tegengeboekt; de periode is afgesloten.'],
  [/can only be made in the transaction of its/, 'Een afsluitboeking of -slot kan alleen bij het afsluiten zelf worden gemaakt.'],
  [/VAT return .*|VAT accounts are not 0/, 'De btw-afsluiting is niet volledig of past niet bij de aangifte.'],
  [/year closing|Fiscal year closing/, 'De jaarafsluiting is niet volledig of brengt niet precies de rekeningen naar 0 die bij het afsluiten naar 0 gaan.'],
  [/There already is a VAT return that overlaps/, 'Er is al een btw-aangifte voor (een deel van) deze periode.'],
  [/VAT period of .* is closed/, 'De btw-periode van deze boeking is afgesloten.'],
  [/lies before a closed fiscal year/, 'Deze datum ligt voor een afgesloten boekjaar. Boek in een open periode na dat jaar.'],
  [/Period of .* is closed/, 'De periode van deze boeking is afgesloten.'],
  [/not balanced|at least two lines/, 'De journaalpost is niet in balans.'],
  [/does not belong to the VAT code/, 'De rubriek hoort niet bij de btw-code van de regel.'],
  [/is in use: a new rate/, 'Deze btw-code staat al in een boeking, dus het tarief en de rubrieken liggen vast. Maak een nieuwe btw-code met het andere tarief en archiveer deze.'],
  [/country and legal form cannot change/, 'Land en rechtsvorm kunnen niet meer veranderen zodra er boekingen zijn.'],
  [/has a rubric of another country/, 'De rubrieken van deze btw-code horen bij een ander land.'],
  [/cannot change/, 'Type en systeemrol van deze rekening kunnen niet meer veranderen.'],
  [/system role and cannot be deleted/, 'Een rekening met een systeemrol kan niet worden verwijderd.'],
  [/period_locks_no_overlap/, 'Deze periode overlapt met een al afgesloten periode.'],
  [/Final sales invoice .* cannot be (changed|deleted)|Lines of a final sales invoice/, 'Een definitieve factuur kan niet meer worden gewijzigd of verwijderd.'],
  [/only booked through its bank transactions|can only use the ledger account of its own bank account/, 'De grootboekrekening van een bankrekening wordt alleen via de banktransacties geboekt.'],
  [/booked more than once|does not point to its current booking|does not match its amount on the bank account/, 'De boeking past niet bij de banktransactie.'],
  [/An imported bank transaction cannot be changed/, 'Een geïmporteerde banktransactie kan niet worden gewijzigd.'],
  [/ledger account of a bank account must be|IBAN and ledger account of a bank account/, 'De grootboekrekening of het IBAN van deze bankrekening kan zo niet worden ingesteld.'],
];

const UNIQUE_MESSAGES: [RegExp, string][] = [
  [/contacts_customer_number_key/, 'Dit klantnummer is al in gebruik.'],
  [/products_product_number_key/, 'Dit productnummer is al in gebruik.'],
  [/vat_codes_administration_id_code_key/, 'Er is al een btw-code met deze code, misschien een gearchiveerde. Kies een andere code.'],
  // Our own numbering came to a number that was imported (B204).
  [/sales_invoices_administration_id_number_key/, 'Dit factuurnummer bestaat al. Kies bij Instellingen een hoger volgend nummer of een ander nummerformaat.'],
];

/** Refusals of the functions of 0018_access.sql and of 0023_read_only.sql. Other missing privileges are a fault of the app, not of the user. */
const REFUSED: [RegExp, string][] = [
  [/Only an owner who is signed in can change access/, 'Alleen een eigenaar mag dit wijzigen.'],
  [/needs a recent sign-in/, RECENT_SIGN_IN_NEEDED],
  [/invitation is for somebody else/, 'Deze uitnodiging is voor iemand anders.'],
  [/^Administration \S+ is read-only$/, READ_ONLY_REFUSAL],
];

/** Maps Postgres constraint errors to service errors with a Dutch message; other errors pass through. */
export function mapDbError(e: unknown): unknown {
  if (e instanceof EntryDateError) {
    const [y, m, d] = e.date.split('-');
    return new ServiceError('validation', `De datum ${d}-${m}-${y} ligt ${e.date < String(FIRST_ENTRY_YEAR) ? `voor ${FIRST_ENTRY_YEAR}` : 'meer dan een jaar in de toekomst'}. Controleer het jaartal.`);
  }
  const err = (e as { cause?: unknown })?.cause ?? e;
  const code = (err as { code?: string })?.code;
  const detail = (err as { message?: string })?.message ?? 'Databasefout';
  if (code === '23503') {
    const inUse = /still referenced|update or delete/.test(detail);
    return new ServiceError('validation', inUse ? 'Dit item is nog in gebruik en kan niet worden verwijderd.' : 'Een verwijzing bestaat niet in deze administratie.', detail);
  }
  if (code === '42501') {
    const known = REFUSED.find(([re]) => re.test(detail));
    if (known) return new ServiceError('forbidden', known[1], known[1] === RECENT_SIGN_IN_NEEDED ? [{ code: 'recent_sign_in', message: known[1] }] : undefined);
  }
  if (code === '40P01' || code === '40001') return new ServiceError('conflict', 'Er liep tegelijk een andere wijziging. Probeer het opnieuw.', detail);
  if (code === '23505') return new ServiceError('conflict', UNIQUE_MESSAGES.find(([re]) => re.test(detail))?.[1] ?? 'Bestaat al.', detail);
  if (code === '23514' || code === '23P01' || code === '23001' || code === '23502') {
    const message = TRIGGER_MESSAGES.find(([re]) => re.test(detail))?.[1] ?? 'Ongeldige waarde.';
    return new ServiceError('validation', message, /lies before the imported ledger history/.test(detail) ? beforeImportDetails(message) : detail);
  }
  // Drizzle puts the values of the query in its message, among them the token of a session (members.ts).
  if (e instanceof DrizzleQueryError) return new Error(`Database query failed: ${detail}`, { cause: err });
  return e;
}

async function inTenant<T>(ctx: Ctx, fn: (tx: Tx, rctx: ResolvedCtx) => Promise<T>): Promise<T> {
  try {
    return await withAdministration(ctx, (tx, m) => fn(tx, { ...ctx, ...m }));
  } catch (e) {
    if (e instanceof NoMembershipError) throw new ServiceError('forbidden', e.message);
    if (e instanceof BusyError) throw new ServiceError('rate_limited', e.message);
    throw mapDbError(e);
  }
}

/** Whether the role allows the action and the administration still takes it. The database refuses the second by itself too. */
function assertAllowed(rctx: ResolvedCtx, action: Action): void {
  if (!can(rctx.role, action)) throw new ServiceError('forbidden', refusal(action));
  if (rctx.readOnlySince && !READ_ONLY_ACTIONS.includes(action)) throw new ServiceError('forbidden', READ_ONLY_REFUSAL);
}

/** A read-only use-case inside the tenant transaction. */
export function read<T>(ctx: Ctx, fn: (tx: Tx, rctx: ResolvedCtx) => Promise<T>): Promise<T> {
  return inTenant(ctx, fn);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export interface MutationResult<T> {
  result: T;
  entityId?: string | null;
  summary?: Record<string, unknown>;
}

/**
 * A mutating use-case: the role and the state of the administration must allow the action (permissions.ts), idempotency key honoured, and an audit row written in
 * the same transaction.
 */
export function mutate<T>(
  ctx: Ctx,
  opts: {
    action: Action;
    entityType: string;
    input: unknown;
    idempotencyKey?: string;
    /** Whether the stored result of an earlier call with this key still holds; false refuses the key. */
    stillHolds?: (tx: Tx, result: T) => Promise<boolean>;
  },
  fn: (tx: Tx, rctx: ResolvedCtx) => Promise<MutationResult<T>>,
): Promise<T> {
  return inTenant(ctx, async (tx, rctx) => {
    assertAllowed(rctx, opts.action);
    const requestHash = createHash('sha256').update(stableStringify(opts.input)).digest('hex');
    if (opts.idempotencyKey) {
      const [prev] = await tx
        .select()
        .from(idempotencyKeys)
        .where(and(eq(idempotencyKeys.administrationId, ctx.administrationId), eq(idempotencyKeys.action, opts.action), eq(idempotencyKeys.key, opts.idempotencyKey)));
      if (prev) {
        if (prev.requestHash !== requestHash) {
          throw new ServiceError('conflict', 'Deze idempotency key is al gebruikt met andere invoer.');
        }
        if (opts.stillHolds && !(await opts.stillHolds(tx, prev.response as T))) {
          throw new ServiceError('conflict', 'Het resultaat van deze idempotency key geldt niet meer. Gebruik een nieuwe sleutel.');
        }
        return prev.response as T;
      }
    }
    const out = await fn(tx, rctx);
    await tx.insert(auditLog).values({
      administrationId: ctx.administrationId,
      actorUserId: ctx.userId,
      source: ctx.source,
      oauthClientId: ctx.clientId ?? null,
      action: opts.action,
      entityType: opts.entityType,
      entityId: out.entityId ?? null,
      idempotencyKey: opts.idempotencyKey ?? null,
      summary: out.summary ?? {},
      requestId: ctx.requestId,
    });
    if (opts.idempotencyKey) {
      await tx.insert(idempotencyKeys).values({
        administrationId: ctx.administrationId,
        action: opts.action,
        key: opts.idempotencyKey,
        requestHash,
        response: (out.result ?? null) as object,
      });
    }
    return out.result;
  });
}

/** For work that costs time or money before `mutate` starts: refuses somebody who may not do this action, or not any more. */
export function requirePermission(ctx: Ctx, action: Action): Promise<void> {
  return inTenant(ctx, async (_tx, rctx) => {
    assertAllowed(rctx, action);
  });
}

/** Parses input with a Zod-like schema and turns failures into a validation error. */
export function parseInput<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: unknown } } }, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new ServiceError('validation', 'Ongeldige invoer.', r.error.issues);
  return r.data;
}
