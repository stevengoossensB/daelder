'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { READY_FOR_BOOKKEEPER, ReadOnly, RoleNotice } from '@/components/role-notice';
import { CloseIcon, RemoveIcon } from '@/components/icons';
import { AddLineButton, LineSheet, LineSheetFooter } from '@/components/line-sheet';
import { Money } from '@/components/money';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonGroup } from '@/components/ui/button';
import { LINE_CONTROL } from '@/components/ui/control';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { CorrectionNotice, CorrectionQuestion } from '@/components/vat-correction';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { type BookkeepingCountry } from '@/core/countries';
import { formatEuro, parseEuro, sumCents } from '@/core/money';
import { type PurchaseLine, StatedVatError } from '@/core/postings';
import { purchaseTotals, statedVatText, toEuroCents } from '@/core/purchase';
import { vatCodeMap } from '@/core/vat';
import type { ErrorDetail } from '@/lib/action';
import { formatFxRateE6, parseFxRateE6 } from '@/lib/fx-rate';
import { codeLabel, selectableCodes } from '@/lib/vat-code-form';
import type { LedgerAccount } from '@/services/ledger-accounts';
import type { PurchaseDocument } from '@/services/purchases';
import type { VatCode } from '@/services/vat-codes';
import type { QuarterRef } from '@/services/vat-corrections';
import { TitleRow } from '../../verkoop/title-row';
import { TotalRow, Totals } from '../../verkoop/totals';
import { LOCAL_MODEL } from '@/core/document-reader';
import { type PurchaseDraftValues, type PurchaseLineValues, type SaveResult, chooseSupplier, deleteDraft, retryExtraction, saveAndBook, saveDraft } from '../actions';
import { ExtractionBadge, PurchaseStatusBadge } from '../status-badge';
import { WarningList, WarningText } from '../warning-list';

const plainEuro = (cents: number) => formatEuro(cents).replace('EUR ', '');

// Next to the preview each line is stacked with visible labels; when the column is wide the same elements form a table.
const cell = 'block bg-field p-0 whitespace-normal @3xl/form:table-cell @3xl/form:border-l @3xl/form:bg-transparent @3xl/form:align-top @3xl/form:first:border-l-0';
const lineLabel = 'px-3 pt-2 text-xs @3xl/form:sr-only';
const control = `${LINE_CONTROL} @3xl/form:h-11 @3xl/form:pb-0`;
const head = 'h-10 px-3 first:pl-3';

/** What the user confirmed, each with what it was asked about: a change of that makes the answer void. */
interface Confirmed {
  duplicate?: string;
  correction?: string;
}

/** A question before booking. `confirmed`: the other question, when that was answered first. */
type Question = { about: string; confirmed: Confirmed } & ({ kind: 'duplicate'; warnings: PurchaseDocument['warnings'] } | { kind: 'correction'; quarter: QuarterRef });

/** Another number or supplier makes the question about a duplicate void. */
const aboutDuplicate = (invoiceNumber: string, contactId: string | null) => JSON.stringify([invoiceNumber, contactId]);

/** Which quarter the VAT belongs in follows from the dates, the codes and whether it is a credit note. */
const aboutCorrection = (invoiceDate: string, deliveryDate: string, vatCodeIds: string[], totalCents: number | null) => JSON.stringify([invoiceDate, deliveryDate, vatCodeIds, totalCents === null ? null : totalCents < 0]);

interface ContactOption {
  id: string;
  companyName: string;
}

export function ReviewEditor({
  country,
  doc,
  contacts: initialContacts,
  accounts,
  vatCodes,
  withVat,
  preview,
}: {
  country: BookkeepingCountry;
  doc: PurchaseDocument;
  contacts: ContactOption[];
  accounts: LedgerAccount[];
  vatCodes: VatCode[];
  /** False without VAT returns: no VAT codes, and the line amounts include VAT. */
  withVat: boolean;
  preview: React.ReactNode;
}) {
  const router = useRouter();
  const may = useCan();
  const canEdit = may('purchase_document.update');
  const canBook = may('purchase_document.book');
  const canDelete = may('purchase_document.delete');
  const extracted = doc.extraction?.supplier ?? null;
  const [contacts, setContacts] = useState(initialContacts);
  const [contactId, setContactId] = useState(doc.contactId ?? '');
  const [creating, setCreating] = useState(!doc.contactId && !!extracted?.name);
  const [newName, setNewName] = useState(extracted?.name ?? '');
  const [newVatId, setNewVatId] = useState(extracted?.vatId ?? '');
  const [newKvk, setNewKvk] = useState(extracted?.kvkNumber ?? '');
  const [newNumber, setNewNumber] = useState(extracted?.enterpriseNumber ?? '');
  const [newCountry, setNewCountry] = useState(extracted?.countryCode ?? country);
  const [invoiceNumber, setInvoiceNumber] = useState(doc.invoiceNumber ?? '');
  const [invoiceDate, setInvoiceDate] = useState(doc.invoiceDate ?? '');
  const [deliveryDate, setDeliveryDate] = useState(doc.deliveryDate ?? '');
  const [dueDate, setDueDate] = useState(doc.dueDate ?? '');
  const [description, setDescription] = useState(doc.description ?? '');
  const [currency, setCurrency] = useState(doc.currency);
  const [fxRate, setFxRate] = useState(doc.fxRateE6 ? formatFxRateE6(doc.fxRateE6) : '');
  const [lines, setLines] = useState<PurchaseLineValues[]>(
    doc.lines.map((l) => ({
      description: l.description,
      ledgerAccountId: l.ledgerAccountId,
      vatCodeId: l.vatCodeId,
      amount: (() => {
        const v = doc.currency === 'EUR' ? l.amountCents : (l.foreignAmountCents ?? l.amountCents);
        // Nothing was read for this line: an empty field asks for an amount, 0,00 looks like one.
        return v === null || (v === 0 && doc.extraction?.totalCents === null) ? '' : plainEuro(v);
      })(),
      vat: l.vatCents === null ? '' : plainEuro(l.vatCents),
      documentLineCount: String(l.documentLineCount),
    })),
  );
  /** Lines changed on this screen are never replaced by a new proposal. A ref, because an answer from the server can arrive after the change. */
  const linesEdited = useRef(false);
  const editLines = (change: (p: PurchaseLineValues[]) => PurchaseLineValues[]) => {
    linesEdited.current = true;
    setLines(change);
  };
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  /** Set when booking was refused until the user confirms something. */
  const [question, setQuestion] = useState<Question | null>(null);
  const [pending, start] = useTransition();

  const foreign = currency !== 'EUR';
  const defs = useMemo(() => vatCodeMap(vatCodes), [vatCodes]);
  const codeById = useMemo(() => new Map(vatCodes.map((c) => [c.id, c])), [vatCodes]);
  const selectable = selectableCodes(vatCodes, null);
  const fxRateE6 = foreign ? parseFxRateE6(fxRate) : null;

  // Live totals in euro; a foreign amount needs a rate first.
  const { totals, lineAmounts, vatOff } = useMemo((): { totals: ReturnType<typeof purchaseTotals> | null; lineAmounts: (number | null)[]; vatOff: StatedVatError | null } => {
    const priced: PurchaseLine[] = [];
    let complete = lines.length > 0;
    const amounts = lines.map((l) => {
      try {
        const code = codeById.get(l.vatCodeId);
        const entered = parseEuro(l.amount);
        const euro = foreign ? (fxRateE6 ? toEuroCents(entered, fxRateE6) : null) : entered;
        if (!withVat) {
          if (euro === null) complete = false;
          return euro;
        }
        if (!code || euro === null) {
          complete = false;
          return null;
        }
        const vatCents = l.vat.trim() === '' || code.mechanism !== 'charged' ? undefined : parseEuro(l.vat);
        priced.push({ accountId: l.ledgerAccountId, amountCents: euro, vatCode: code.code, documentLineCount: Number(l.documentLineCount), ...(vatCents !== undefined ? { vatCents } : {}) });
        return euro;
      } catch {
        complete = false;
        return null;
      }
    });
    if (!complete) return { totals: null, lineAmounts: amounts, vatOff: null };
    if (!withVat) {
      const total = sumCents(amounts.filter((a) => a !== null));
      return { totals: { subtotalCents: total, vatCents: 0, totalCents: total }, lineAmounts: amounts, vatOff: null };
    }
    try {
      return { totals: purchaseTotals(priced, defs), lineAmounts: amounts, vatOff: null };
    } catch (e) {
      return { totals: null, lineAmounts: amounts, vatOff: e instanceof StatedVatError ? e : null };
    }
  }, [lines, defs, codeById, foreign, fxRateE6, withVat]);

  const values = (): PurchaseDraftValues => ({
    contactId,
    newSupplier: creating ? { companyName: newName, vatId: newVatId, kvkNumber: newKvk, enterpriseNumber: newNumber, countryCode: newCountry } : null,
    invoiceNumber,
    invoiceDate,
    deliveryDate,
    dueDate,
    description,
    currency: currency.trim().toUpperCase(),
    fxRate,
    lines,
  });
  const duplicateKey = creating ? null : aboutDuplicate(invoiceNumber, contactId);
  const correctionKey = aboutCorrection(invoiceDate, deliveryDate, lines.map((l) => l.vatCodeId), totals?.totalCents ?? null);
  /** The question about a correction that is on screen: a change of what it was asked about makes it void, and booking then checks again. */
  const askedCorrection = question?.kind === 'correction' && question.about === correctionKey ? question : null;
  /** The closed return that booking corrects, as the saved draft says it (B250). A change on the screen makes that void too; booking then asks. */
  const announced = doc.correctsQuarter && !askedCorrection && correctionKey === aboutCorrection(doc.invoiceDate ?? '', doc.deliveryDate ?? '', doc.lines.map((l) => l.vatCodeId), doc.totalCents) ? doc.correctsQuarter : null;
  /** Only a difference that rounding per line can explain asks for the number of lines on the document (B243). */
  const askCountFor = vatOff?.difference?.countExplains ? vatOff.difference.vatCode : null;
  const counted = withVat ? lines.flatMap((l, i) => (l.documentLineCount !== '1' || (askCountFor && codeById.get(l.vatCodeId)?.code === askCountFor) ? [i] : [])) : [];
  const setLine = (i: number, patch: Partial<PurchaseLineValues>) => editLines((p) => p.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  /** A code without VAT on the document disables the VAT field, so what was in it goes too. */
  function pickVatCode(i: number, id: string) {
    const code = codeById.get(id);
    setLine(i, code && code.mechanism !== 'charged' ? { vatCodeId: id, vat: '', documentLineCount: '1' } : { vatCodeId: id });
  }

  function addLine() {
    const last = lines.at(-1);
    editLines((p) => [
      ...p,
      {
        description: '',
        ledgerAccountId: last?.ledgerAccountId ?? accounts[0]?.id ?? '',
        vatCodeId: (selectable.find((c) => c.id === last?.vatCodeId) ?? selectable.find((c) => c.code === 'I21') ?? selectable[0])?.id ?? last?.vatCodeId ?? '',
        amount: '',
        vat: '',
        documentLineCount: '1',
      },
    ]);
  }

  /** A chosen supplier brings its remembered category: the server proposes the lines again, unless they were changed. */
  function pickSupplier(id: string) {
    setContactId(id);
    if (!id) return;
    reset();
    start(async () => {
      const r = await chooseSupplier(doc.id, id);
      if (!r.ok) {
        setError(r.error);
        setDetails(r.details);
        return;
      }
      if (!r.data.lines) return;
      if (linesEdited.current) setSaved(`Leverancier gekozen. Je eigen regels zijn behouden; controleer de kostenrekening${withVat ? ' en de btw-code' : ''}.`);
      else setLines(r.data.lines);
    });
  }

  function reset() {
    setError(null);
    setDetails(undefined);
    setSaved(null);
    setQuestion(null);
  }

  /** The supplier that was just created becomes a normal choice, so a second save does not create it again. */
  function adopt(info: { contactId: string | null; contactName: string | null } | undefined) {
    if (!info?.contactId) return;
    const { contactId: id, contactName: name } = info;
    setContacts((p) => (p.some((c) => c.id === id) ? p : [...p, { id, companyName: name ?? newName }]));
    setContactId(id);
    setCreating(false);
  }

  function done(r: SaveResult, message: string | null, confirmed: Confirmed = {}) {
    if (r.ok) {
      adopt(r.data);
      setSaved(message);
      router.refresh();
    } else {
      adopt(r.saved);
      if (r.duplicates && r.saved) {
        setQuestion({ kind: 'duplicate', warnings: r.duplicates, about: aboutDuplicate(invoiceNumber, r.saved.contactId), confirmed });
      } else if (r.vatCorrection) {
        setQuestion({ kind: 'correction', quarter: r.vatCorrection, about: correctionKey, confirmed });
      } else {
        setError(r.error);
        setDetails(r.details);
      }
      if (r.saved) router.refresh();
    }
  }

  function save() {
    reset();
    start(async () => done(await saveDraft(doc.id, values()), 'Concept opgeslagen.'));
  }

  function book(answered: Confirmed = {}) {
    if (pending || !canBook) return;
    reset();
    // What the screen already says is confirmed with the button.
    const confirmed: Confirmed = announced ? { ...answered, correction: correctionKey } : answered;
    const answers = { confirmDuplicate: duplicateKey !== null && confirmed.duplicate === duplicateKey, vatCorrection: confirmed.correction === correctionKey };
    start(async () => done(await saveAndBook(doc.id, values(), answers), null, confirmed));
  }

  function remove() {
    reset();
    setConfirmingDelete(false);
    start(async () => {
      const r = await deleteDraft(doc.id);
      if (r && !r.ok) {
        setError(r.error);
        setDetails(r.details);
      }
    });
  }

  function retry() {
    reset();
    start(async () => {
      const r = await retryExtraction(doc.id);
      if (r.ok) router.refresh();
      else setError(r.error);
    });
  }

  // Ctrl/Cmd+Enter books. The listener is renewed with the form state, so it always books what is on screen.
  useEffect(() => {
    if (!canBook) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        book();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const ext = doc.extraction;
  /** Read, but without an amount that is certain. */
  const partlyRead = ext?.status === 'succeeded' && ext.totalCents === null;
  const byHand = !ext && !doc.replacesId;
  const amountOf = (cents: number) => <Money cents={cents} bare />;
  const amountLabel = withVat ? 'Bedrag excl. btw' : 'Bedrag incl. btw';

  return (
    <div className="flex max-w-7xl flex-col gap-5">
      <TitleRow title="Inkoopstuk controleren" description={!canEdit ? 'Dit stuk is nog niet geboekt.' : `${byHand ? 'Neem de gegevens over van het stuk.' : 'Controleer het voorstel uit het stuk.'}${canBook ? ' Er wordt niets geboekt voordat je op Boeken klikt.' : ''}`}>
        <PurchaseStatusBadge status="draft" paid={false} />
        <ExtractionBadge status={ext?.status ?? null} />
      </TitleRow>
      {doc.replacesId && (
        <Alert>
          <AlertDescription>Dit concept vervangt een tegengeboekt stuk: <Link className="underline" href={`/inkoop/${doc.replacesId}`}>bekijk het origineel</Link>.</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-8 @4xl/main:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div>{preview}</div>
        <div className="@container/form flex min-w-0 flex-col gap-5">
          {ext?.status === 'pending' && (
            <Alert data-testid="extraction-pending">
              <AlertDescription className="flex flex-wrap items-center gap-3">
                <span>Het stuk is nog niet uitgelezen.</span>
                {may('purchase_document.extract') && <Button type="button" variant="outline" size="sm" onClick={retry} disabled={pending}>Opnieuw uitlezen</Button>}
              </AlertDescription>
            </Alert>
          )}
          {ext?.status === 'failed' && (
            <Alert variant="destructive" data-testid="extraction-failed">
              <AlertDescription>Uitlezen is mislukt: {ext.error ?? 'onbekende fout'}.{canEdit && ' Vul het stuk zelf in, of verwijder het concept en upload het opnieuw.'}</AlertDescription>
            </Alert>
          )}
          {ext?.status === 'succeeded' && !partlyRead && <p className="text-sm text-muted-foreground" data-testid="extraction-succeeded">Voorstel uit het stuk ingevuld{ext.model === LOCAL_MODEL && ', gelezen op deze computer zonder AI'}.{canEdit && ' Controleer alle velden.'}</p>}
          {partlyRead && (
            <Alert data-testid="extraction-partial">
              <AlertDescription>Het totaalbedrag was niet met zekerheid te lezen.{canEdit && ' Vul de bedragen zelf in en controleer de andere velden.'}</AlertDescription>
            </Alert>
          )}

          <WarningList warnings={doc.warnings} />

          <ReadOnly when={!canEdit}>
          <div className="flex flex-col gap-3">
            <div className="flex w-full flex-col gap-2" data-testid="supplier-block">
              {!creating ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <Field label="Leverancier" htmlFor="contactId" className="flex-[1_1_14rem] @lg/form:max-w-sm">
                    <NativeSelect id="contactId" value={contactId} onChange={(e) => pickSupplier(e.target.value)}>
                      <option value="">Kies een leverancier</option>
                      {contacts.map((c) => <option key={c.id} value={c.id}>{c.companyName}</option>)}
                    </NativeSelect>
                  </Field>
                  {canEdit && <Button type="button" variant="outline" onClick={() => setCreating(true)}>Leverancier aanmaken</Button>}
                </div>
              ) : (
                <fieldset className="flex min-w-0 flex-col items-start gap-3">
                  <legend className="mb-3 text-lg">Nieuwe leverancier</legend>
                  <FieldSheet className="w-full">
                    <Field label="Naam leverancier" htmlFor="newName" className="w-full"><Input id="newName" value={newName} onChange={(e) => setNewName(e.target.value)} /></Field>
                    <Field label={country === 'BE' ? 'Btw-nummer leverancier' : 'Btw-id leverancier'} htmlFor="newVatId" className="flex-[1_1_11rem]"><Input id="newVatId" value={newVatId} onChange={(e) => setNewVatId(e.target.value)} /></Field>
                    {country === 'BE' ? (
                      <Field label="Ondernemingsnummer leverancier" htmlFor="newNumber" className="flex-[1_1_11rem]"><Input id="newNumber" value={newNumber} onChange={(e) => setNewNumber(e.target.value)} /></Field>
                    ) : (
                      <Field label="KVK-nummer leverancier" htmlFor="newKvk" className="flex-[1_1_11rem]"><Input id="newKvk" value={newKvk} onChange={(e) => setNewKvk(e.target.value)} /></Field>
                    )}
                    <Field label="Land leverancier" htmlFor="newCountry" hint={`Landcode van twee letters, bijvoorbeeld ${country}.`} className="flex-[1_1_9rem]"><Input id="newCountry" value={newCountry} maxLength={2} onChange={(e) => setNewCountry(e.target.value.toUpperCase())} /></Field>
                  </FieldSheet>
                  {canEdit && <Button type="button" variant="outline" onClick={() => setCreating(false)}>Bestaande leverancier kiezen</Button>}
                </fieldset>
              )}
            </div>
            <FieldSheet>
              <Field label="Factuurnummer" htmlFor="invoiceNumber" className="flex-[1_1_9rem]"><Input id="invoiceNumber" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} /></Field>
              <Field label="Factuurdatum" htmlFor="invoiceDate" className="flex-[1_1_9rem]"><Input id="invoiceDate" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></Field>
              <Field label="Leverdatum" htmlFor="deliveryDate" className="flex-[1_1_9rem]" hint={withVat && lines.some((l) => ['4a', '4b'].includes(codeById.get(l.vatCodeId)?.vatRubric ?? '')) ? 'Bij een dienst uit het buitenland bepaalt deze datum in welk kwartaal de btw valt. Bij een periode: de laatste dag, of de betaaldatum als je vooruit betaalt.' : undefined}><Input id="deliveryDate" type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} /></Field>
              <Field label="Vervaldatum" htmlFor="dueDate" className="flex-[1_1_9rem]"><Input id="dueDate" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
              <Field label="Omschrijving" htmlFor="description" className="flex-[4_1_14rem]"><Input id="description" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
              <Field label="Valuta" htmlFor="currency" className="flex-[1_1_6rem]"><Input id="currency" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></Field>
              {foreign && (
                <Field label="Koers" htmlFor="fxRate" className="flex-[1_1_14rem]" hint={`${currency} per euro: de ECB-koers of de laatst bekende verkoopkoers op de btw-datum. Bijvoorbeeld 1,0850.`}>
                  <Input id="fxRate" value={fxRate} onChange={(e) => setFxRate(e.target.value)} inputMode="decimal" />
                </Field>
              )}
            </FieldSheet>
          </div>

          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">Regels</h2>
            <LineSheet>
            <Table data-testid="purchase-lines" className="block @3xl/form:table @3xl/form:table-fixed">
              <TableHeader className="hidden bg-field-off @3xl/form:table-header-group [&_tr]:border-border">
                <TableRow>
                  <TableHead className={`${head} ${withVat ? 'w-[27%]' : 'w-[42%]'}`}>Omschrijving</TableHead>
                  <TableHead className={`${head} ${withVat ? 'w-[22%]' : 'w-[34%]'}`}>Kostenrekening</TableHead>
                  {withVat && <TableHead className={`${head} w-[18%]`}>Btw-code</TableHead>}
                  <TableHead className={`${head} text-end whitespace-normal ${withVat ? 'w-[14%]' : 'w-[18%]'}`}>{amountLabel}{foreign ? ` (${currency})` : ' (EUR)'}</TableHead>
                  {withVat && <TableHead className={`${head} w-[13%] text-end`}>Btw (EUR)</TableHead>}
                  <TableHead className="w-[6%] px-0"><span className="sr-only">Verwijderen</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="block @3xl/form:table-row-group">
                {lines.length === 0 && <TableRow className="block @3xl/form:table-row"><TableCell colSpan={withVat ? 6 : 4} className={`${cell} px-3 py-3 text-muted-foreground first:pl-3`}>Nog geen regels.</TableCell></TableRow>}
                {lines.map((l, i) => {
                  const n = i + 1;
                  const code = codeById.get(l.vatCodeId);
                  return (
                    <TableRow key={i} data-testid="purchase-line" className="grid grid-cols-6 gap-px border-b-2 border-input bg-border hover:bg-border @3xl/form:table-row @3xl/form:border-b @3xl/form:border-border @3xl/form:bg-transparent @3xl/form:hover:bg-transparent">
                      <TableCell className={`${cell} col-span-6`}>
                        <Label htmlFor={`line-${i}-description`} className={lineLabel}>Omschrijving<span className="sr-only"> regel {n}</span></Label>
                        <Input id={`line-${i}-description`} className={control} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                      </TableCell>
                      <TableCell className={`${cell} col-span-6 ${withVat ? '@md/form:col-span-3' : ''}`}>
                        <Label htmlFor={`line-${i}-account`} className={lineLabel}>Kostenrekening<span className="sr-only"> regel {n}</span></Label>
                        <NativeSelect id={`line-${i}-account`} className={control} value={l.ledgerAccountId} onChange={(e) => setLine(i, { ledgerAccountId: e.target.value })}>
                          {!accounts.some((a) => a.id === l.ledgerAccountId) && <option value={l.ledgerAccountId}>Kies een rekening</option>}
                          {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                        </NativeSelect>
                      </TableCell>
                      {withVat && (
                        <TableCell className={`${cell} col-span-6 @md/form:col-span-3`}>
                          <Label htmlFor={`line-${i}-vat`} className={lineLabel}>Btw-code<span className="sr-only"> regel {n}</span></Label>
                          <NativeSelect id={`line-${i}-vat`} className={control} value={l.vatCodeId} onChange={(e) => pickVatCode(i, e.target.value)}>
                            {!vatCodes.some((c) => c.id === l.vatCodeId) && <option value={l.vatCodeId}>Kies een btw-code</option>}
                            {selectableCodes(vatCodes, l.vatCodeId).map((c) => <option key={c.id} value={c.id}>{codeLabel(c)}</option>)}
                          </NativeSelect>
                        </TableCell>
                      )}
                      <TableCell className={`${cell} ${withVat ? 'col-span-3' : 'col-span-5'}`}>
                        <Label htmlFor={`line-${i}-amount`} className={lineLabel}>{amountLabel}<span className="sr-only"> regel {n}</span></Label>
                        <Input id={`line-${i}-amount`} value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} inputMode="decimal" placeholder="0,00" className={`${control} text-right tabular-nums`} />
                        {foreign && lineAmounts[i] != null && <p className="px-3 pb-2 text-right text-xs text-muted-foreground tabular-nums">{formatEuro(lineAmounts[i])}</p>}
                      </TableCell>
                      {withVat && (
                        <TableCell className={`${cell} col-span-2`}>
                          <Label htmlFor={`line-${i}-vatamount`} className={lineLabel}>Btw-bedrag<span className="sr-only"> regel {n}</span></Label>
                          <Input
                            id={`line-${i}-vatamount`}
                            value={l.vat}
                            onChange={(e) => setLine(i, { vat: e.target.value })}
                            inputMode="decimal"
                            placeholder="berekend"
                            disabled={!!code && code.mechanism !== 'charged'}
                            className={`${control} text-right tabular-nums`}
                          />
                        </TableCell>
                      )}
                      <TableCell className={`${cell} col-span-1 self-stretch @3xl/form:border-l-0`}>
                        {canEdit && <Button type="button" variant="ghost" size="icon" className="h-full min-h-11 w-full text-muted-foreground hover:bg-transparent hover:text-destructive focus-visible:-outline-offset-2 @3xl/form:h-11" aria-label={`Regel ${n} verwijderen`} onClick={() => editLines((p) => p.filter((_, j) => j !== i))}><CloseIcon className="size-4" /></Button>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {canEdit && <AddLineButton onClick={addLine}>Regel toevoegen</AddLineButton>}
            <LineSheetFooter>
              <Totals data-testid="purchase-totals">
                {withVat && <TotalRow label="Subtotaal" testId="total-subtotal">{totals ? amountOf(totals.subtotalCents) : ''}</TotalRow>}
                {withVat && <TotalRow label="Btw" testId="total-vat">{totals ? amountOf(totals.vatCents) : ''}</TotalRow>}
                <TotalRow label="Totaal" total testId="total-total">{totals ? amountOf(totals.totalCents) : ''}</TotalRow>
              </Totals>
            </LineSheetFooter>
            </LineSheet>
            {(vatOff || counted.length > 0) && (
              <div className="flex flex-col gap-2" data-testid="document-line-counts">
                {/* After a refusal the same text is in the error below. */}
                {vatOff && error !== statedVatText(vatOff) && <p className="text-sm">{statedVatText(vatOff)}</p>}
                {counted.length > 0 && (
                  <FieldSheet>
                    {counted.map((i) => (
                      <Field key={i} label={`Aantal regels op het stuk bij regel ${i + 1}`} htmlFor={`line-${i}-count`} className="flex-[1_1_14rem]" hint="Alleen nodig als de leverancier de btw per regel afrondt. Per regel van het stuk mag de btw ruim een halve cent afwijken.">
                        <Input id={`line-${i}-count`} value={lines[i]!.documentLineCount} onChange={(e) => setLine(i, { documentLineCount: e.target.value.trim() })} inputMode="numeric" />
                      </Field>
                    ))}
                  </FieldSheet>
                )}
              </div>
            )}
          </section>
          </ReadOnly>

          <FormError error={error} details={details} />
          <FormSuccess message={saved} />

          {askedCorrection && (
            <CorrectionQuestion quarter={askedCorrection.quarter} kind="booking" pending={pending} onConfirm={() => book({ ...askedCorrection.confirmed, correction: askedCorrection.about })} onCancel={() => setQuestion(null)} />
          )}
          {announced && <CorrectionNotice quarter={announced} />}
          {question?.kind === 'duplicate' && question.about === duplicateKey && (
            <Alert data-testid="confirm-duplicate" role="alert">
              <AlertDescription className="flex flex-col gap-3">
                <p className="font-semibold">Deze factuur lijkt al geboekt. Er is nu niets geboekt.</p>
                {question.warnings.map((w) => <WarningText key={w.purchaseDocumentId ?? w.bankTransactionId} warning={w} />)}
                <p>Boek hem alleen als het echt iets anders is, of als hierboven staat dat je hem toch moet boeken; anders tellen de kosten{withVat ? ' en de btw' : ''} dubbel.</p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <ButtonGroup>
                    <Button type="button" variant="outline" onClick={() => book({ ...question.confirmed, duplicate: question.about })} disabled={pending}>Toch boeken</Button>
                    <Button type="button" variant="outline" onClick={() => setQuestion(null)}>Annuleren</Button>
                  </ButtonGroup>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {confirmingDelete && (
            <Alert data-testid="confirm-delete">
              <AlertDescription className="flex flex-col gap-3">
                <p>Dit concept wordt verwijderd en kan niet worden teruggehaald.</p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <Button type="button" variant="destructive" onClick={remove} disabled={pending}>Ja, concept verwijderen</Button>
                  <Button type="button" variant="outline" onClick={() => setConfirmingDelete(false)}>Annuleren</Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {canEdit && !canBook && totals && <RoleNotice>{READY_FOR_BOOKKEEPER}</RoleNotice>}

          {(canEdit || canBook || canDelete) && (
            <div className="flex flex-wrap items-center gap-2.5">
              {canBook && <Button type="button" className="px-5.5" onClick={() => book()} disabled={pending}>Boeken</Button>}
              {canEdit && <Button type="button" variant="outline" onClick={save} disabled={pending}>Opslaan</Button>}
              {canBook && <span className="text-xs text-muted-foreground max-md:hidden">Ctrl/Cmd+Enter boekt</span>}
              {canDelete && <Button type="button" variant="remove" className="ml-auto" onClick={() => setConfirmingDelete(true)} disabled={pending}><RemoveIcon className="size-4.5" /> Verwijderen</Button>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
