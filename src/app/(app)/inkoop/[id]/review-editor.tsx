'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { READY_FOR_BOOKKEEPER, ReadOnly, RoleNotice } from '@/components/role-notice';
import { CloseIcon, PlusIcon } from '@/components/icons';
import { Money } from '@/components/money';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { type BookkeepingCountry } from '@/core/countries';
import { formatEuro, parseEuro, sumCents } from '@/core/money';
import { purchaseTotals, toEuroCents } from '@/core/purchase';
import { vatCodeMap } from '@/core/vat';
import type { ErrorDetail } from '@/lib/action';
import { formatFxRateE6, parseFxRateE6 } from '@/lib/fx-rate';
import type { LedgerAccount } from '@/services/ledger-accounts';
import type { PurchaseDocument } from '@/services/purchases';
import type { VatCode } from '@/services/vat-codes';
import { TitleRow } from '../../verkoop/title-row';
import { TotalRow, Totals } from '../../verkoop/totals';
import { LOCAL_MODEL } from '@/core/document-reader';
import { type PurchaseDraftValues, type PurchaseLineValues, type SaveResult, chooseSupplier, deleteDraft, retryExtraction, saveAndBook, saveDraft } from '../actions';
import { ExtractionBadge, PurchaseStatusBadge } from '../status-badge';
import { WarningList, WarningText } from '../warning-list';

const plainEuro = (cents: number) => formatEuro(cents).replace('EUR ', '');

// Next to the preview each line is stacked with visible labels; when the column is wide the same elements form a table.
const cell = 'block p-0 whitespace-normal @3xl/form:table-cell @3xl/form:py-1.5 @3xl/form:pr-2 @3xl/form:align-top';
const hairline = 'border-x-transparent border-t-transparent px-1';
const lineLabel = 'mb-1 @3xl/form:sr-only';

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
        return v === null ? '' : plainEuro(v);
      })(),
      vat: l.vatCents === null ? '' : plainEuro(l.vatCents),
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
  /** Set when booking was refused because this number of this supplier is already booked. */
  const [duplicate, setDuplicate] = useState<{ warnings: PurchaseDocument['warnings']; invoiceNumber: string; contactId: string | null } | null>(null);
  const [pending, start] = useTransition();

  const foreign = currency !== 'EUR';
  const defs = useMemo(() => vatCodeMap(vatCodes), [vatCodes]);
  const codeById = useMemo(() => new Map(vatCodes.map((c) => [c.id, c])), [vatCodes]);
  const fxRateE6 = foreign ? parseFxRateE6(fxRate) : null;

  // Live totals in euro; a foreign amount needs a rate first.
  const { totals, lineAmounts } = useMemo(() => {
    const priced: { accountId: string; amountCents: number; vatCode: string; vatCents?: number }[] = [];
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
        priced.push({ accountId: l.ledgerAccountId, amountCents: euro, vatCode: code.code, ...(vatCents !== undefined ? { vatCents } : {}) });
        return euro;
      } catch {
        complete = false;
        return null;
      }
    });
    if (!complete) return { totals: null, lineAmounts: amounts };
    if (!withVat) {
      const total = sumCents(amounts.filter((a) => a !== null));
      return { totals: { subtotalCents: total, vatCents: 0, totalCents: total }, lineAmounts: amounts };
    }
    try {
      return { totals: purchaseTotals(priced, defs), lineAmounts: amounts };
    } catch {
      return { totals: null, lineAmounts: amounts };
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
  const setLine = (i: number, patch: Partial<PurchaseLineValues>) => editLines((p) => p.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  /** A code without VAT on the document disables the VAT field, so what was in it goes too. */
  function pickVatCode(i: number, id: string) {
    const code = codeById.get(id);
    setLine(i, code && code.mechanism !== 'charged' ? { vatCodeId: id, vat: '' } : { vatCodeId: id });
  }

  function addLine() {
    const last = lines.at(-1);
    editLines((p) => [
      ...p,
      {
        description: '',
        ledgerAccountId: last?.ledgerAccountId ?? accounts[0]?.id ?? '',
        vatCodeId: last?.vatCodeId ?? vatCodes.find((c) => c.code === 'I21')?.id ?? vatCodes[0]?.id ?? '',
        amount: '',
        vat: '',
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
    setDuplicate(null);
  }

  /** The supplier that was just created becomes a normal choice, so a second save does not create it again. */
  function adopt(info: { contactId: string | null; contactName: string | null } | undefined) {
    if (!info?.contactId) return;
    const { contactId: id, contactName: name } = info;
    setContacts((p) => (p.some((c) => c.id === id) ? p : [...p, { id, companyName: name ?? newName }]));
    setContactId(id);
    setCreating(false);
  }

  function done(r: SaveResult, message: string | null) {
    if (r.ok) {
      adopt(r.data);
      setSaved(message);
      router.refresh();
    } else {
      adopt(r.saved);
      if (r.duplicates && r.saved) {
        setDuplicate({ warnings: r.duplicates, invoiceNumber, contactId: r.saved.contactId });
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

  function book(confirmDuplicate = false) {
    if (pending || !canBook) return;
    reset();
    start(async () => done(await saveAndBook(doc.id, values(), confirmDuplicate), null));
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
  const amountOf = (cents: number) => <Money cents={cents} bare />;
  const amountLabel = withVat ? 'Bedrag excl. btw' : 'Bedrag incl. btw';

  return (
    <div className="flex max-w-7xl flex-col gap-5">
      <TitleRow title="Inkoopstuk controleren" description={canBook ? 'Controleer het voorstel uit het stuk. Er wordt niets geboekt voordat je op Boeken klikt.' : canEdit ? 'Controleer het voorstel uit het stuk.' : 'Dit stuk is nog niet geboekt.'}>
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
          {ext?.status === 'succeeded' && <p className="text-sm text-muted-foreground" data-testid="extraction-succeeded">Voorstel uit het stuk ingevuld{ext.model === LOCAL_MODEL && ', gelezen op deze computer zonder AI'}.{canEdit && ' Controleer alle velden.'}</p>}

          <WarningList warnings={doc.warnings} />

          <ReadOnly when={!canEdit}>
          <div className="flex flex-wrap items-start gap-x-5 gap-y-4 border-t border-rule pt-5">
            <div className="flex w-full flex-col gap-2" data-testid="supplier-block">
              {!creating ? (
                <div className="flex flex-wrap items-end gap-x-5 gap-y-1">
                  <Field label="Leverancier" htmlFor="contactId" className="flex-[1_1_14rem] @lg/form:max-w-sm">
                    <NativeSelect id="contactId" value={contactId} onChange={(e) => pickSupplier(e.target.value)}>
                      <option value="">Kies een leverancier</option>
                      {contacts.map((c) => <option key={c.id} value={c.id}>{c.companyName}</option>)}
                    </NativeSelect>
                  </Field>
                  {canEdit && <Button type="button" variant="link" className="px-0" onClick={() => setCreating(true)}>Leverancier aanmaken</Button>}
                </div>
              ) : (
                <fieldset className="flex min-w-0 flex-wrap items-start gap-x-5 gap-y-4">
                  <legend className="mb-3 text-lg">Nieuwe leverancier</legend>
                  <Field label="Naam leverancier" htmlFor="newName" className="w-full @lg/form:max-w-sm"><Input id="newName" value={newName} onChange={(e) => setNewName(e.target.value)} /></Field>
                  <Field label={country === 'BE' ? 'Btw-nummer leverancier' : 'Btw-id leverancier'} htmlFor="newVatId" className="flex-[1_1_11rem] @lg/form:max-w-56"><Input id="newVatId" value={newVatId} onChange={(e) => setNewVatId(e.target.value)} /></Field>
                  {country === 'BE' ? (
                    <Field label="Ondernemingsnummer leverancier" htmlFor="newNumber" className="flex-[1_1_11rem] @lg/form:max-w-48"><Input id="newNumber" value={newNumber} onChange={(e) => setNewNumber(e.target.value)} /></Field>
                  ) : (
                    <Field label="KVK-nummer leverancier" htmlFor="newKvk" className="flex-[1_1_11rem] @lg/form:max-w-48"><Input id="newKvk" value={newKvk} onChange={(e) => setNewKvk(e.target.value)} /></Field>
                  )}
                  <Field label="Land leverancier" htmlFor="newCountry" hint={`Landcode van twee letters, bijvoorbeeld ${country}.`} className="w-full @lg/form:max-w-72"><Input id="newCountry" className="w-20" value={newCountry} maxLength={2} onChange={(e) => setNewCountry(e.target.value.toUpperCase())} /></Field>
                  {canEdit && (
                    <div>
                      <Button type="button" variant="link" className="px-0" onClick={() => setCreating(false)}>Bestaande leverancier kiezen</Button>
                    </div>
                  )}
                </fieldset>
              )}
            </div>
            <div className="grid w-full grid-cols-2 gap-x-5 gap-y-4 @2xl/form:grid-cols-4">
              <Field label="Factuurnummer" htmlFor="invoiceNumber"><Input id="invoiceNumber" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} /></Field>
              <Field label="Factuurdatum" htmlFor="invoiceDate"><Input id="invoiceDate" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></Field>
              <Field label="Leverdatum" htmlFor="deliveryDate" hint={withVat && lines.some((l) => ['4a', '4b'].includes(codeById.get(l.vatCodeId)?.vatRubric ?? '')) ? 'Bij een dienst uit het buitenland bepaalt deze datum in welk kwartaal de btw valt. Bij een periode: de laatste dag, of de betaaldatum als je vooruit betaalt.' : undefined}><Input id="deliveryDate" type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} /></Field>
              <Field label="Vervaldatum" htmlFor="dueDate"><Input id="dueDate" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
            </div>
            <Field label="Omschrijving" htmlFor="description" className="w-full"><Input id="description" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
            <Field label="Valuta" htmlFor="currency" className="w-24"><Input id="currency" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></Field>
            {foreign && (
              <Field label="Koers" htmlFor="fxRate" className="flex-[1_1_14rem]" hint={`${currency} per euro: de ECB-koers of de laatst bekende verkoopkoers op de btw-datum. Bijvoorbeeld 1,0850.`}>
                <Input id="fxRate" className="max-w-32" value={fxRate} onChange={(e) => setFxRate(e.target.value)} inputMode="decimal" />
              </Field>
            )}
          </div>

          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">Regels</h2>
            <Table data-testid="purchase-lines" className="block @3xl/form:table @3xl/form:table-fixed">
              <TableHeader className="hidden @3xl/form:table-header-group">
                <TableRow>
                  <TableHead className={`px-1 ${withVat ? 'w-[27%]' : 'w-[42%]'}`}>Omschrijving</TableHead>
                  <TableHead className={`px-1 ${withVat ? 'w-[22%]' : 'w-[34%]'}`}>Kostenrekening</TableHead>
                  {withVat && <TableHead className="w-[18%] px-1">Btw-code</TableHead>}
                  <TableHead className={`px-1 text-end whitespace-normal ${withVat ? 'w-[14%]' : 'w-[18%]'}`}>{amountLabel}{foreign ? ` (${currency})` : ' (EUR)'}</TableHead>
                  {withVat && <TableHead className="w-[13%] px-1 text-end">Btw (EUR)</TableHead>}
                  <TableHead className="w-[6%] px-0"><span className="sr-only">Verwijderen</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="block @3xl/form:table-row-group">
                {lines.length === 0 && <TableRow className="block @3xl/form:table-row"><TableCell colSpan={withVat ? 6 : 4} className={`${cell} py-3 text-muted-foreground`}>Nog geen regels.</TableCell></TableRow>}
                {lines.map((l, i) => {
                  const n = i + 1;
                  const code = codeById.get(l.vatCodeId);
                  return (
                    <TableRow key={i} data-testid="purchase-line" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.5rem] items-start gap-x-3 gap-y-3 py-4 @3xl/form:table-row">
                      <TableCell className={`${cell} col-span-3`}>
                        <Label htmlFor={`line-${i}-description`} className={lineLabel}>Omschrijving<span className="sr-only"> regel {n}</span></Label>
                        <Input id={`line-${i}-description`} className={hairline} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                      </TableCell>
                      <TableCell className={`${cell} col-span-3 @md/form:col-span-1`}>
                        <Label htmlFor={`line-${i}-account`} className={lineLabel}>Kostenrekening<span className="sr-only"> regel {n}</span></Label>
                        <NativeSelect id={`line-${i}-account`} className={hairline} value={l.ledgerAccountId} onChange={(e) => setLine(i, { ledgerAccountId: e.target.value })}>
                          {!accounts.some((a) => a.id === l.ledgerAccountId) && <option value={l.ledgerAccountId}>Kies een rekening</option>}
                          {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                        </NativeSelect>
                      </TableCell>
                      {withVat && (
                        <TableCell className={`${cell} col-span-3 @md/form:col-span-2`}>
                          <Label htmlFor={`line-${i}-vat`} className={lineLabel}>Btw-code<span className="sr-only"> regel {n}</span></Label>
                          <NativeSelect id={`line-${i}-vat`} className={hairline} value={l.vatCodeId} onChange={(e) => pickVatCode(i, e.target.value)}>
                            {!vatCodes.some((c) => c.id === l.vatCodeId) && <option value={l.vatCodeId}>Kies een btw-code</option>}
                            {vatCodes.map((c) => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
                          </NativeSelect>
                        </TableCell>
                      )}
                      <TableCell className={withVat ? cell : `${cell} col-span-2`}>
                        <Label htmlFor={`line-${i}-amount`} className={lineLabel}>{amountLabel}<span className="sr-only"> regel {n}</span></Label>
                        <Input id={`line-${i}-amount`} value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} inputMode="decimal" placeholder="0,00" className={`${hairline} text-right tabular-nums`} />
                        {foreign && lineAmounts[i] != null && <p className="mt-1 text-right text-xs text-muted-foreground tabular-nums">{formatEuro(lineAmounts[i])}</p>}
                      </TableCell>
                      {withVat && (
                        <TableCell className={cell}>
                          <Label htmlFor={`line-${i}-vatamount`} className={lineLabel}>Btw-bedrag<span className="sr-only"> regel {n}</span></Label>
                          <Input
                            id={`line-${i}-vatamount`}
                            value={l.vat}
                            onChange={(e) => setLine(i, { vat: e.target.value })}
                            inputMode="decimal"
                            placeholder="berekend"
                            disabled={!!code && code.mechanism !== 'charged'}
                            className={`${hairline} text-right tabular-nums`}
                          />
                        </TableCell>
                      )}
                      <TableCell className={`${cell} self-end @3xl/form:pr-0`}>
                        {canEdit && <Button type="button" variant="ghost" size="icon" className="text-muted-foreground @3xl/form:w-full" aria-label={`Regel ${n} verwijderen`} onClick={() => editLines((p) => p.filter((_, j) => j !== i))}><CloseIcon className="size-4" /></Button>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4">
              {canEdit && <Button type="button" variant="link" className="px-0 no-underline hover:underline" onClick={addLine}><PlusIcon /> Regel toevoegen</Button>}
              <Totals data-testid="purchase-totals">
                {withVat && <TotalRow label="Subtotaal" testId="total-subtotal">{totals ? amountOf(totals.subtotalCents) : ''}</TotalRow>}
                {withVat && <TotalRow label="Btw" testId="total-vat">{totals ? amountOf(totals.vatCents) : ''}</TotalRow>}
                <TotalRow label="Totaal" total testId="total-total">{totals ? amountOf(totals.totalCents) : ''}</TotalRow>
              </Totals>
            </div>
          </section>
          </ReadOnly>

          <FormError error={error} details={details} />
          <FormSuccess message={saved} />

          {/* Another number or supplier makes the question void; booking then checks again. */}
          {duplicate && duplicate.invoiceNumber === invoiceNumber && duplicate.contactId === contactId && !creating && (
            <Alert data-testid="confirm-duplicate" role="alert">
              <AlertDescription className="flex flex-col gap-3">
                <p className="font-semibold">Deze factuur lijkt al geboekt. Er is nu niets geboekt.</p>
                {duplicate.warnings.map((w) => <WarningText key={w.purchaseDocumentId ?? w.bankTransactionId} warning={w} />)}
                <p>Boek hem alleen als het echt iets anders is, of als hierboven staat dat je hem toch moet boeken; anders tellen de kosten{withVat ? ' en de btw' : ''} dubbel.</p>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  <Button type="button" variant="outline" onClick={() => book(true)} disabled={pending}>Toch boeken</Button>
                  <Button type="button" variant="link" onClick={() => setDuplicate(null)}>Annuleren</Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {confirmingDelete && (
            <Alert data-testid="confirm-delete">
              <AlertDescription className="flex flex-col gap-3">
                <p>Dit concept wordt verwijderd en kan niet worden teruggehaald.</p>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  <Button type="button" variant="destructive" onClick={remove} disabled={pending}>Ja, concept verwijderen</Button>
                  <Button type="button" variant="link" onClick={() => setConfirmingDelete(false)}>Annuleren</Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {canEdit && !canBook && totals && <RoleNotice>{READY_FOR_BOOKKEEPER}</RoleNotice>}

          {(canEdit || canBook || canDelete) && (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-rule pt-5">
              {canBook && <Button type="button" size="lg" onClick={() => book()} disabled={pending}>Boeken</Button>}
              {canEdit && <Button type="button" variant="link" className="px-0" onClick={save} disabled={pending}>Opslaan</Button>}
              {canBook && <span className="text-xs text-muted-foreground max-md:hidden">Ctrl/Cmd+Enter boekt</span>}
              {canDelete && <Button type="button" variant="link" className="ml-auto px-0 text-destructive" onClick={() => setConfirmingDelete(true)} disabled={pending}>Verwijderen</Button>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
