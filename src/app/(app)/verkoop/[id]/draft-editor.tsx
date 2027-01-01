'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, useSyncExternalStore, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { READY_FOR_BOOKKEEPER, RoleNotice } from '@/components/role-notice';
import { CloseIcon, DocumentIcon, RemoveIcon } from '@/components/icons';
import { AddLineButton, LineSheet, LineSheetFooter } from '@/components/line-sheet';
import { Money } from '@/components/money';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonGroup } from '@/components/ui/button';
import { LINE_CONTROL } from '@/components/ui/control';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { CORRECTION_LIMIT_TEXT, CorrectionQuestion } from '@/components/vat-correction';
import { type InvoiceLanguage, LANGUAGE_NAMES } from '@/core/invoice-language';
import { draftNumber, fillInvoiceText, PLACEHOLDER_NAMES, unknownPlaceholders } from '@/core/invoice-text';
import { formatEuro, parseEuro, sumCents } from '@/core/money';
import { hasPaymentAmount, normalizePaymentLink, paymentLinkErrors, paymentLinkHost } from '@/core/payment-link';
import { addDays, formatQuantity, icpVatIdNotice, invoiceTotals, invoiceVatTiming, isIsoDate, lineTotalCents, parseQuantityMilli, signedAmount, vatTimingText } from '@/core/sales-invoice';
import { vatCodeMap } from '@/core/vat';
import { vatCalendar } from '@/core/vat-correction';
import { type ClosedVatRange } from '@/core/vat-period';
import type { ErrorDetail } from '@/lib/action';
import { codeLabel, selectableCodes } from '@/lib/vat-code-form';
import type { LedgerAccount } from '@/services/ledger-accounts';
import type { Product } from '@/services/products';
import type { SalesInvoice } from '@/services/sales-invoices';
import type { VatCode } from '@/services/vat-codes';
import type { QuarterRef } from '@/services/vat-corrections';
import { type DraftValues, type LineValues, deleteDraft, saveAndFinalize, saveDraft } from '../actions';
import { StatusBadge } from '../status-badge';
import { TitleRow } from '../title-row';
import { TotalRow, Totals } from '../totals';
import { SellerDetails, type SellerDetailsProps } from './seller-details';

const noSubscription = () => () => {};

const plainEuro = (cents: number) => formatEuro(cents).replace('EUR ', '');

// Narrow screens stack each line with visible labels; from @4xl the same elements form a table.
const cell = 'block bg-field p-0 whitespace-normal @4xl/main:table-cell @4xl/main:border-l @4xl/main:bg-transparent @4xl/main:first:border-l-0';
const lineLabel = 'px-3 pt-2 text-xs @4xl/main:sr-only';
const control = `${LINE_CONTROL} @4xl/main:h-11 @4xl/main:pb-0`;
const head = 'h-10 px-3 first:pl-3';

/** The invoice has no IBAN; the value says where this user can do something about it. */
export type MissingIban = keyof typeof ADD_IBAN;
const ADD_IBAN = {
  here: 'Vul het dan hierboven in bij Jouw gegevens op de factuur.',
  settings: 'Sla dan het concept op en vul het IBAN in bij Instellingen.',
  owner: 'Sla dan het concept op en vraag de eigenaar om het IBAN in te vullen bij Instellingen.',
};

/** What the user confirmed, each with the values it was asked about: a change makes the answer void. */
interface Confirmed {
  directReceipt?: string;
  correction?: string;
  /** The VAT number of the customer, which VIES did not confirm (BE75). */
  vatId?: string;
}

/** A question before the invoice is final. `confirmed`: the other questions that were answered first. */
type Question = { about: string; confirmed: Confirmed } & ({ kind: 'directReceipt' | 'vatId'; message: string } | { kind: 'correction'; quarter: QuarterRef });

/** What the texts of this invoice can refer to, besides its date. */
export interface TextSource {
  customer: string;
  attention: string | null;
  paymentTermDays: number;
  /** Per language, because that can change here. */
  footer: Record<InvoiceLanguage, string | null>;
}

/** A text as it will be printed, shown only when that differs from what is typed. */
function Filled({ text, typed, id }: { text: string; typed: string; id: string }) {
  if (text === typed) return null;
  return <p id={id} className="px-3 pb-2 text-xs wrap-anywhere whitespace-pre-line text-muted-foreground"><span className="sr-only">Op de factuur: </span>{text}</p>;
}

export function DraftEditor({ textSource, buyer, languages, invoice, vatCodes, withVat, closedVatRanges, accounts, products, revenueWord, sellerDetails, missingIban, fixedPaymentLink }: { textSource: TextSource; /** To check the VAT id for the ICP return. */ buyer: { countryCode: string; vatId: string | null }; /** To choose from; with one there is nothing to choose. */ languages: InvoiceLanguage[]; invoice: SalesInvoice; vatCodes: VatCode[]; withVat: boolean; /** To say where the VAT of a late invoice goes. */ closedVatRanges: ClosedVatRange[]; accounts: LedgerAccount[]; products: Product[]; revenueWord: string; sellerDetails?: SellerDetailsProps; missingIban?: MissingIban; /** From the settings; used when nothing is pasted here. */ fixedPaymentLink: string | null }) {
  const router = useRouter();
  const may = useCan();
  const canEdit = may('sales_invoice.update_draft');
  const canFinalize = may('sales_invoice.finalize');
  const canDelete = may('sales_invoice.delete_draft');
  const salesCodes = vatCodes.filter((c) => c.direction === 'sales');
  const [invoiceDate, setInvoiceDate] = useState(invoice.invoiceDate);
  const [deliveryDate, setDeliveryDate] = useState(invoice.deliveryDate ?? '');
  const [reference, setReference] = useState(invoice.reference ?? '');
  const [language, setLanguage] = useState(invoice.language);
  const [notes, setNotes] = useState(invoice.notes ?? '');
  const [paymentLink, setPaymentLink] = useState(invoice.paymentLink ?? '');
  const [lines, setLines] = useState<LineValues[]>(
    invoice.lines.map((l) => ({
      productId: l.productId ?? '',
      description: l.description,
      quantity: formatQuantity(l.quantityMilli),
      price: plainEuro(l.unitPriceCents),
      vatCodeId: l.vatCodeId,
      revenueAccountId: l.revenueAccountId,
    })),
  );
  // The version this form was filled from; our own saves move it along.
  const [version, setVersion] = useState(invoice.version);
  const [outdated, setOutdated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'finalize' | 'delete' | null>(null);
  // Asked before a receipt counts twice, and before it corrects a closed VAT return when the screen did not say so.
  const [question, setQuestion] = useState<Question | null>(null);
  const [pending, start] = useTransition();
  // False in the server HTML: what is typed before React runs would show on screen but never be saved.
  const ready = useSyncExternalStore(noSubscription, () => true, () => false);

  const defs = useMemo(() => vatCodeMap(vatCodes), [vatCodes]);
  const codeById = useMemo(() => new Map(vatCodes.map((c) => [c.id, c])), [vatCodes]);

  const { totals, lineAmounts } = useMemo(() => {
    const priced: { quantityMilli: number; unitPriceCents: number; vatCode: string }[] = [];
    const amounts = lines.map((l) => {
      try {
        const code = codeById.get(l.vatCodeId);
        const quantityMilli = parseQuantityMilli(l.quantity);
        const unitPriceCents = parseEuro(l.price);
        if (withVat) {
          if (!code) return null;
          priced.push({ quantityMilli, unitPriceCents, vatCode: code.code });
        }
        return lineTotalCents(quantityMilli, unitPriceCents);
      } catch {
        return null;
      }
    });
    if (!withVat) {
      const total = sumCents(amounts.filter((a) => a !== null));
      return { totals: { subtotalCents: total, vatCents: 0, totalCents: total }, lineAmounts: amounts };
    }
    try {
      return { totals: invoiceTotals(priced, defs, invoice.creditedBefore), lineAmounts: amounts };
    } catch {
      return { totals: null, lineAmounts: amounts };
    }
  }, [lines, defs, codeById, invoice.creditedBefore, withVat]);

  const printed = (text: string) => {
    if (!isIsoDate(invoiceDate)) return text;
    const { customer, attention, paymentTermDays } = textSource;
    const dueDate = invoice.kind === 'credit_note' ? invoiceDate : addDays(invoiceDate, paymentTermDays);
    return fillInvoiceText(text, { language, invoiceDate, dueDate, number: draftNumber(language), customer, attention });
  };
  const unknown = unknownPlaceholders([reference, notes, textSource.footer[language], ...lines.map((l) => l.description)]);

  const pasted = invoice.kind === 'invoice' ? normalizePaymentLink(paymentLink) : '';
  const pastedError = pasted ? paymentLinkErrors(pasted)[0] : undefined;
  const fixedHost = fixedPaymentLink ? paymentLinkHost(fixedPaymentLink) : null;
  const total = totals && totals.totalCents > 0 ? formatEuro(totals.totalCents) : null;
  // What ends up on the invoice; a wrong address or amount cannot be repaired after that. A pasted link can come from
  // somebody who may only prepare drafts, or from an assistant (B226).
  const usedLink = pasted || fixedPaymentLink;
  const linkHost = invoice.kind === 'invoice' && total && usedLink && !pastedError ? paymentLinkHost(usedLink) : null;
  const checkAmount = pasted !== '' && !hasPaymentAmount(pasted);
  const linkHint = pasted
    ? (pastedError ?? `Gaat naar ${paymentLinkHost(pasted)}.`)
    : fixedHost
      ? `Leeg: de vaste link naar ${fixedHost}.`
      : `Plak bijvoorbeeld een betaalverzoek${total ? ` over ${total}` : ''}. Zo'n verzoek kan verlopen.`;

  const typedCodes = () => lines.map((l) => ({ vatCode: codeById.get(l.vatCodeId)?.code ?? '' }));
  // Where the VAT goes with the dates and codes as they are typed now (B232).
  const vatTiming = () => {
    if (!withVat || !isIsoDate(invoiceDate)) return null;
    try {
      return invoiceVatTiming({ kind: invoice.kind, invoiceDate, deliveryDate: deliveryDate || null, lines: typedCodes(), codes: defs }, vatCalendar(closedVatRanges));
    } catch {
      // Codes that cannot be on one invoice, or half a date: making it final says so.
      return null;
    }
  };
  // What to know before it is final. Via MCP a draft carries the same texts.
  const notices = () => {
    const timing = vatTiming();
    return [timing && vatTimingText(timing, 'draft'), withVat ? icpVatIdNotice({ kind: invoice.kind, lines: typedCodes(), codes: defs, buyer }) : null].filter((n) => n !== null);
  };

  const values = (): DraftValues => ({ invoiceDate, deliveryDate, reference, notes, language, paymentLink: invoice.kind === 'invoice' ? paymentLink : undefined, lines });
  const setLine = (i: number, patch: Partial<LineValues>) => setLines((p) => p.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  function pickProduct(i: number, productId: string) {
    const p = products.find((x) => x.id === productId);
    if (!p) return setLine(i, { productId: '' });
    setLine(i, { productId, description: p.description?.trim() || p.name, price: plainEuro(p.unitPriceCents), vatCodeId: p.vatCodeId, revenueAccountId: p.revenueAccountId });
  }

  function addLine() {
    const last = lines.at(-1);
    const active = selectableCodes(salesCodes, null);
    setLines((p) => [...p, { productId: '', description: '', quantity: '1', price: '', vatCodeId: (active.find((c) => c.id === last?.vatCodeId) ?? active[0])?.id ?? last?.vatCodeId ?? '', revenueAccountId: last?.revenueAccountId ?? accounts[0]?.id ?? '' }]);
  }

  function fail(r: { error: string; code?: string; details?: ErrorDetail[] }) {
    setError(r.error);
    setOutdated(r.code === 'conflict');
    setDetails(r.details);
  }

  function reset() {
    setError(null);
    setDetails(undefined);
    setOutdated(false);
    setSaved(null);
    setQuestion(null);
  }

  function save() {
    reset();
    start(async () => {
      const r = await saveDraft(invoice.id, values(), version);
      if (r.ok) {
        setVersion(r.data.version);
        setSaved('Concept opgeslagen.');
      } else fail(r);
    });
  }

  function finalize(confirmed: Confirmed) {
    reset();
    setConfirming(null);
    const confirmedVatDate = vatTiming()?.vatDate;
    start(async () => {
      const v = values();
      const about = JSON.stringify(v);
      const r = await saveAndFinalize(invoice.id, v, version, { confirmDirectReceipt: confirmed.directReceipt === about, vatCorrection: confirmed.correction === about, confirmedVatDate, confirmVatId: confirmed.vatId === about });
      // A refusal to finalize still leaves the draft saved.
      if (r.savedVersion) setVersion(r.savedVersion);
      if (r.ok) router.refresh();
      else if (r.vatIdQuestion) setQuestion({ kind: 'vatId', message: r.vatIdQuestion, about, confirmed });
      else if (r.directReceipt) setQuestion({ kind: 'directReceipt', message: r.error, about, confirmed });
      else if (r.vatCorrection) setQuestion({ kind: 'correction', quarter: r.vatCorrection, about, confirmed });
      else fail(r);
    });
  }

  function remove() {
    reset();
    setConfirming(null);
    start(async () => {
      const r = await deleteDraft(invoice.id);
      if (r && !r.ok) fail(r);
    });
  }

  const kind = invoice.kind;
  // The confirmation box says so, and its button confirms it (B250).
  const corrects = confirming === 'finalize' && vatTiming()?.corrects;
  const amountOf = (cents: number) => <Money cents={signedAmount(kind, cents)} bare />;

  // autoComplete off: otherwise the browser puts the old field values back when an outdated screen is reloaded.
  return (
    <form autoComplete="off" onSubmit={(e) => e.preventDefault()} className="max-w-6xl">
      <fieldset disabled={!ready || !canEdit} className="flex min-w-0 flex-col gap-6">
      <TitleRow title={`${kind === 'credit_note' ? 'Creditfactuur' : 'Factuur'} voor ${invoice.contactName}`}>
        <StatusBadge status="draft" paid={false} />
      </TitleRow>
      {kind === 'credit_note' && invoice.creditedInvoiceId && (
        <Alert>
          <AlertDescription data-testid="credited-invoice">
            Creditering van factuur <Link className="underline" href={`/verkoop/${invoice.creditedInvoiceId}`}>{invoice.creditedInvoiceNumber ?? ''}</Link>
          </AlertDescription>
        </Alert>
      )}
      <FieldSheet>
        <Field label="Factuurdatum" htmlFor="invoiceDate" className="flex-[1_1_9rem]"><Input id="invoiceDate" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></Field>
        <Field label="Leverdatum" htmlFor="deliveryDate" className="flex-[1_1_9rem]"><Input id="deliveryDate" type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} /></Field>
        <Field label="Referentie" htmlFor="reference" className="flex-[2_1_14rem]"><Input id="reference" value={reference} onChange={(e) => setReference(e.target.value)} /><Filled id="reference-filled" typed={reference} text={printed(reference)} /></Field>
        {languages.length > 1 && (
          <Field label="Taal van de factuur" htmlFor="language" className="flex-[1_1_9rem]">
            <NativeSelect id="language" value={language} onChange={(e) => setLanguage(e.target.value as InvoiceLanguage)}>
              {languages.map((l) => <option key={l} value={l}>{LANGUAGE_NAMES[l]}</option>)}
            </NativeSelect>
          </Field>
        )}
        <Field label="Notities" htmlFor="notes" className="flex-[3_1_18rem]"><Textarea id="notes" className="min-h-8.5" rows={1} value={notes} onChange={(e) => setNotes(e.target.value)} /><Filled id="notes-filled" typed={notes} text={printed(notes)} /></Field>
      </FieldSheet>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Regels</h2>
        <LineSheet>
        <Table data-testid="invoice-lines" className="block @4xl/main:table @4xl/main:table-fixed">
          <TableHeader className="hidden bg-field-off @4xl/main:table-header-group [&_tr]:border-border">
            <TableRow>
              <TableHead className={`${head} w-[14%]`}>Product</TableHead>
              <TableHead className={`${head} ${withVat ? 'w-[18%]' : 'w-[36%]'}`}>Omschrijving</TableHead>
              <TableHead className={`${head} w-[7%] text-end`}>Aantal</TableHead>
              <TableHead className={`${head} w-[11%] text-end`}>Prijs (EUR)</TableHead>
              {withVat && <TableHead className={`${head} w-[18%]`}>Btw-code</TableHead>}
              <TableHead className={`${head} w-[15%]`}>{revenueWord}rekening</TableHead>
              <TableHead className={`${head} w-[13%] text-end`}>Bedrag (EUR)</TableHead>
              <TableHead className="w-[4%] px-0"><span className="sr-only">Verwijderen</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="block @4xl/main:table-row-group">
            {lines.length === 0 && <TableRow className="block @4xl/main:table-row"><TableCell colSpan={withVat ? 8 : 7} className={`${cell} px-3 py-3 text-muted-foreground first:pl-3`}>Nog geen regels.</TableCell></TableRow>}
            {lines.map((l, i) => {
              const n = i + 1;
              const amount = lineAmounts[i];
              return (
                <TableRow key={i} data-testid="invoice-line" className="grid grid-cols-6 gap-px border-b-2 border-input bg-border hover:bg-border @4xl/main:table-row @4xl/main:border-b @4xl/main:border-border @4xl/main:bg-transparent @4xl/main:hover:bg-transparent">
                  <TableCell className={`${cell} col-span-6 @xl/main:col-span-2`}>
                    <Label htmlFor={`line-${i}-product`} className={lineLabel}>Product<span className="sr-only"> regel {n}</span></Label>
                    <NativeSelect id={`line-${i}-product`} className={control} value={l.productId} onChange={(e) => pickProduct(i, e.target.value)}>
                      <option value="">Geen product</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.productNumber ? `${p.name} (${p.productNumber})` : p.name}</option>)}
                    </NativeSelect>
                  </TableCell>
                  <TableCell className={`${cell} col-span-6 @xl/main:col-span-4`}>
                    <Label htmlFor={`line-${i}-description`} className={lineLabel}>Omschrijving<span className="sr-only"> regel {n}</span></Label>
                    <Input id={`line-${i}-description`} className={control} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                    <Filled id={`line-${i}-description-filled`} typed={l.description} text={printed(l.description)} />
                  </TableCell>
                  <TableCell className={`${cell} col-span-3`}>
                    <Label htmlFor={`line-${i}-quantity`} className={lineLabel}>Aantal<span className="sr-only"> regel {n}</span></Label>
                    <Input id={`line-${i}-quantity`} className={`${control} text-right`} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} inputMode="decimal" />
                  </TableCell>
                  <TableCell className={`${cell} col-span-3`}>
                    <Label htmlFor={`line-${i}-price`} className={lineLabel}>Prijs<span className="sr-only"> regel {n}</span></Label>
                    <Input id={`line-${i}-price`} className={`${control} text-right`} value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} inputMode="decimal" placeholder="0,00" />
                  </TableCell>
                  {withVat && (
                    <TableCell className={`${cell} col-span-6 @xl/main:col-span-3`}>
                      <Label htmlFor={`line-${i}-vat`} className={lineLabel}>Btw-code<span className="sr-only"> regel {n}</span></Label>
                      <NativeSelect id={`line-${i}-vat`} className={control} value={l.vatCodeId} onChange={(e) => setLine(i, { vatCodeId: e.target.value })}>
                        {!salesCodes.some((c) => c.id === l.vatCodeId) && <option value={l.vatCodeId}>{codeById.get(l.vatCodeId)?.code ?? 'Kies een btw-code'}</option>}
                        {selectableCodes(salesCodes, l.vatCodeId).map((c) => <option key={c.id} value={c.id}>{codeLabel(c)}</option>)}
                      </NativeSelect>
                    </TableCell>
                  )}
                  <TableCell className={`${cell} col-span-6 ${withVat ? '@xl/main:col-span-3' : ''}`}>
                    <Label htmlFor={`line-${i}-account`} className={lineLabel}>{revenueWord}rekening<span className="sr-only"> regel {n}</span></Label>
                    <NativeSelect id={`line-${i}-account`} className={control} value={l.revenueAccountId} onChange={(e) => setLine(i, { revenueAccountId: e.target.value })}>
                      {!accounts.some((a) => a.id === l.revenueAccountId) && <option value={l.revenueAccountId}>Kies een rekening</option>}
                      {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
                    </NativeSelect>
                  </TableCell>
                  <TableCell className={`${cell} col-span-5 px-3 py-3 font-semibold first:pl-3 @4xl/main:py-0 @4xl/main:text-end`}>
                    <span aria-hidden className="mr-2 font-normal text-muted-foreground @4xl/main:hidden">Bedrag (EUR)</span>
                    {amount == null ? '' : amountOf(amount)}
                  </TableCell>
                  <TableCell className={`${cell} col-span-1 @4xl/main:border-l-0`}>
                    {canEdit && <Button type="button" variant="ghost" size="icon" className="h-11 w-full text-muted-foreground hover:bg-transparent hover:text-destructive focus-visible:-outline-offset-2" aria-label={`Regel ${n} verwijderen`} onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><CloseIcon className="size-4" /></Button>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {canEdit && <AddLineButton onClick={addLine}>Regel toevoegen</AddLineButton>}
        <LineSheetFooter>
          <Totals data-testid="invoice-totals">
            {withVat && <TotalRow label="Subtotaal" testId="total-subtotal">{totals ? amountOf(totals.subtotalCents) : ''}</TotalRow>}
            {withVat && <TotalRow label="Btw" testId="total-vat">{totals ? amountOf(totals.vatCents) : ''}</TotalRow>}
            <TotalRow label="Totaal" total testId="total-total">{totals ? amountOf(totals.totalCents) : ''}</TotalRow>
          </Totals>
        </LineSheetFooter>
        </LineSheet>
        {canEdit && (
          <details className="text-sm text-muted-foreground">
            <summary className="w-fit cursor-pointer">Teksten die zichzelf invullen</summary>
            <p className="mt-1 max-w-3xl">
              Zet een van deze woorden in een omschrijving, de referentie of de notities, bijvoorbeeld &quot;Hosting {'{maand}'}&quot;. De factuurdatum bepaalt wat er komt te staan.
            </p>
            <p className="mt-1 max-w-3xl">{PLACEHOLDER_NAMES.join('  ')}</p>
          </details>
        )}
      </section>

      {kind === 'invoice' && (
        <Field label="Betaallink" htmlFor="paymentLink">
          <Input id="paymentLink" inputMode="url" placeholder="https://" value={paymentLink} onChange={(e) => setPaymentLink(e.target.value)} aria-invalid={pastedError ? true : undefined} aria-describedby="paymentLink-hint" />
          <p id="paymentLink-hint" data-testid="payment-link-hint" className={`px-3 pb-2 text-xs wrap-anywhere ${pastedError ? 'text-destructive' : 'text-muted-foreground'}`}>{linkHint}</p>
        </Field>
      )}

      {unknown.length > 0 && (
        <Alert data-testid="unknown-placeholders">
          <AlertDescription>Dit herkent Daelder niet, dus het komt letterlijk zo op de factuur: {unknown.join(', ')}</AlertDescription>
        </Alert>
      )}

      {sellerDetails && <SellerDetails {...sellerDetails} onSaved={reset} />}

      <FormError error={error} details={details} />
      {outdated && <div><Button type="button" variant="outline" onClick={() => window.location.reload()}>Nieuwste versie laden</Button></div>}
      <FormSuccess message={saved} />

      {confirming === 'finalize' && (
        <Alert data-testid="confirm-finalize">
          <AlertDescription className="flex flex-col gap-3">
            <p>Na definitief maken krijgt de factuur een nummer, wordt de journaalpost geboekt en kan de factuur niet meer worden gewijzigd. Wijzigingen worden eerst opgeslagen.</p>
            {notices().map((n) => <p key={n} data-testid="confirm-notice">{n}</p>)}
            {corrects && <p>{CORRECTION_LIMIT_TEXT}</p>}
            {linkHost && (
              <p className="wrap-anywhere" data-testid="confirm-payment-link">
                Online betalen gaat via <strong>{linkHost}</strong>{pasted && fixedHost && fixedHost !== linkHost && <>, niet via je vaste link naar {fixedHost}</>}.
                {pasted && ` Controleer of deze link van jou is${checkAmount ? ` en over ${total} gaat` : ''}.`}
              </p>
            )}
            {missingIban && <p className="font-semibold">Er staat geen IBAN op deze factuur, dus je klant ziet niet waar het geld heen moet. Wil je het erop? {ADD_IBAN[missingIban]}</p>}
            <div className="flex flex-wrap gap-2.5">
              <Button type="button" onClick={() => finalize({ correction: corrects ? JSON.stringify(values()) : undefined })} disabled={pending}>Ja, definitief maken</Button>
              <Button type="button" variant="outline" onClick={() => setConfirming(null)}>Annuleren</Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {question?.kind === 'vatId' && question.about === JSON.stringify(values()) && (
        <Alert data-testid="confirm-vat-id" role="alert">
          <AlertDescription className="flex flex-col gap-3">
            <p className="font-semibold">Het btw-nummer van je klant is niet bevestigd. Er is niets definitief gemaakt.</p>
            <p>{question.message}</p>
            <p><Link className="underline" href={`/contacten/${invoice.contactId}`}>Naar {invoice.contactName}</Link></p>
            <div className="flex flex-wrap gap-2.5">
              <Button type="button" onClick={() => finalize({ ...question.confirmed, vatId: question.about })} disabled={pending}>Toch definitief maken</Button>
              <Button type="button" variant="outline" onClick={() => setQuestion(null)}>Annuleren</Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {question?.kind === 'correction' && question.about === JSON.stringify(values()) && (
        <CorrectionQuestion quarter={question.quarter} kind="invoice" pending={pending} onConfirm={() => finalize({ ...question.confirmed, correction: question.about })} onCancel={() => setQuestion(null)} />
      )}
      {question?.kind === 'directReceipt' && question.about === JSON.stringify(values()) && (
        <Alert data-testid="confirm-direct-receipt" role="alert">
          <AlertDescription className="flex flex-col gap-3">
            <p className="font-semibold">Deze ontvangst lijkt al geboekt. Er is niets definitief gemaakt.</p>
            <p>{question.message}</p>
            <p><Link className="underline" href="/bank/verwerken">Naar de banktransacties</Link> (tabblad Verwerkt).</p>
            <div className="flex flex-wrap gap-2.5">
              <Button type="button" onClick={() => finalize({ ...question.confirmed, directReceipt: question.about })} disabled={pending}>Toch definitief maken</Button>
              <Button type="button" variant="outline" onClick={() => setQuestion(null)}>Annuleren</Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {confirming === 'delete' && (
        <Alert data-testid="confirm-delete">
          <AlertDescription className="flex flex-col gap-3">
            <p>Dit concept wordt verwijderd en kan niet worden teruggehaald.</p>
            <div className="flex flex-wrap gap-2.5">
              <Button type="button" variant="destructive" onClick={remove} disabled={pending}>Ja, concept verwijderen</Button>
              <Button type="button" variant="outline" onClick={() => setConfirming(null)}>Annuleren</Button>
            </div>
          </AlertDescription>
        </Alert>
      )}

      {canEdit && !canFinalize && totals && lines.length > 0 && <RoleNotice>{READY_FOR_BOOKKEEPER}</RoleNotice>}

      <div className="flex flex-wrap items-center gap-2.5">
        {canFinalize && <Button type="button" className="px-5.5" onClick={() => setConfirming('finalize')} disabled={pending}>Definitief maken</Button>}
        <ButtonGroup>
          {canEdit && <Button type="button" variant="outline" onClick={save} disabled={pending}>Opslaan</Button>}
          <Button variant="outline" nativeButton={false} render={<a href={`/verkoop/${invoice.id}/pdf`} target="_blank" rel="noreferrer" />}><DocumentIcon className="size-4.5 text-muted-foreground" /> Voorbeeld-pdf</Button>
        </ButtonGroup>
        {canDelete && <Button type="button" variant="remove" className="ml-auto" onClick={() => setConfirming('delete')} disabled={pending}><RemoveIcon className="size-4.5" /> Concept verwijderen</Button>}
      </div>
      </fieldset>
    </form>
  );
}
