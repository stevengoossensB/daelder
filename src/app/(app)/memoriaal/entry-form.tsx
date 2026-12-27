'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { READY_FOR_BOOKKEEPER, RoleNotice } from '@/components/role-notice';
import { CloseIcon, PlusIcon } from '@/components/icons';
import { Money } from '@/components/money';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatEuro, parseEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { today } from '@/core/today';
import type { ErrorDetail } from '@/lib/action';
import type { ManualEntry } from '@/services/manual-entries';
import Link from 'next/link';
import { deleteEntryDraft, postEntry, reverseEntry, saveEntryDraft } from './actions';
import type { FormOptions } from './form-data';

interface LineState {
  key: number;
  accountId: string;
  debit: string;
  credit: string;
  description: string;
  /** The id of a VAT code, or "G:61" or "G:62" for a Belgian VAT correction (BE28). */
  vatCodeId: string;
  /** "S:<id>" for a sales invoice, "P:<id>" for a purchase document, "" for none. */
  ref: string;
  /** The person on the account for advances, "" for none. */
  contactId: string;
}

const plain = (cents: number) => formatEuro(cents).replace('EUR ', '');

function toState(e: ManualEntry | null): LineState[] {
  if (!e || e.lines.length === 0) {
    return [0, 1].map((key) => ({ key, accountId: '', debit: '', credit: '', description: '', vatCodeId: '', ref: '', contactId: '' }));
  }
  return e.lines.map((l, key) => ({
    key,
    accountId: l.ledgerAccountId,
    debit: l.amountCents > 0 ? plain(l.amountCents) : '',
    credit: l.amountCents < 0 ? plain(-l.amountCents) : '',
    description: l.description ?? '',
    vatCodeId: l.vatGrid ? `G:${l.vatGrid}` : (l.vatCodeId ?? ''),
    ref: l.salesInvoiceId ? `S:${l.salesInvoiceId}` : l.purchaseDocumentId ? `P:${l.purchaseDocumentId}` : '',
    contactId: l.contactId ?? '',
  }));
}

// Inputs in the lines only carry a bottom hairline.
const CELL_FIELD = 'border-transparent border-b-border px-1 disabled:bg-transparent disabled:opacity-100';
// Below @3xl every line becomes a small grid with its own labels; above it, a table.
const LINE_CELL = 'min-w-0 px-0 py-1 align-top whitespace-normal @3xl/main:table-cell @3xl/main:py-2 @3xl/main:pr-2';
const AMOUNT_CELL = `${LINE_CELL} @3xl/main:border-l @3xl/main:pl-2`;

function LineLabel({ children }: { children: React.ReactNode }) {
  return (
    <span aria-hidden className="block text-xs text-muted-foreground @3xl/main:hidden">
      {children}
    </span>
  );
}

/** Signed cents of a line, or null when an amount is not a valid number. */
function lineCents(l: LineState): number | null {
  try {
    const d = l.debit.trim() ? parseEuro(l.debit) : 0;
    const c = l.credit.trim() ? parseEuro(l.credit) : 0;
    return d - c;
  } catch {
    return null;
  }
}

const isGrid = (choice: string) => choice.startsWith('G:');

/** Nothing was filled in; such a line is left out when saving. */
const isEmpty = (l: LineState) => !l.accountId && !l.debit.trim() && !l.credit.trim() && !l.description.trim() && !l.vatCodeId && !l.ref && !l.contactId;

/** A refused posting of a new entry, kept while the page changes to the draft that was saved. */
let refusal: { id: string; error: string; details?: ErrorDetail[] } | null = null;

export function EntryForm({ entry, options }: { entry: ManualEntry | null; options: FormOptions }) {
  const router = useRouter();
  const posted = entry?.status === 'posted';
  const may = useCan();
  const canEdit = may(entry ? 'manual_entry.update_draft' : 'manual_entry.create_draft');
  const canPost = may('manual_entry.post');
  const canDelete = may('manual_entry.delete_draft');
  // A posted entry and a draft that may not be changed look the same: fields off, no line buttons.
  const locked = posted || !canEdit;
  const { withVat } = options;
  const [date, setDate] = useState(entry?.date ?? today());
  const [description, setDescription] = useState(entry?.description ?? '');
  const [lines, setLines] = useState<LineState[]>(() => toState(entry));
  const [nextKey, setNextKey] = useState(100);
  const [error, setError] = useState<string | null>(() => (refusal && refusal.id === entry?.id ? refusal.error : null));
  const [details, setDetails] = useState<ErrorDetail[] | undefined>(() => (refusal && refusal.id === entry?.id ? refusal.details : undefined));
  useEffect(() => {
    if (entry) refusal = null;
  }, [entry]);
  // The version this form was filled from; our own saves move it along.
  const [version, setVersion] = useState(entry?.version ?? '');
  const [outdated, setOutdated] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<{ code: string; message: string }[]>([]);
  // The page also has the warnings that still hold: the state is lost when a new entry gets its own page.
  const shownWarnings = [...warnings, ...(entry?.warnings ?? []).filter((w) => !warnings.some((x) => x.code === w.code))];
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reverseDate, setReverseDate] = useState(today());
  const [reversing, setReversing] = useState(false);
  const [pending, run] = useTransition();

  const totals = useMemo(() => {
    let debit = 0;
    let credit = 0;
    let invalid = false;
    for (const l of lines) {
      const c = lineCents(l);
      if (c === null) invalid = true;
      else if (c > 0) debit += c;
      else credit += -c;
    }
    return { debit, credit, diff: debit - credit, invalid };
  }, [lines]);

  const roleOf = (accountId: string) => options.accounts.find((a) => a.id === accountId)?.role ?? null;

  function patch(key: number, p: Partial<LineState>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  }

  function values() {
    return {
      date,
      description,
      lines: lines
        .filter((l) => l.accountId)
        .map((l) => ({
          ledgerAccountId: l.accountId,
          amountCents: lineCents(l) ?? 0,
          description: l.description.trim() || null,
          ...(isGrid(l.vatCodeId) ? { vatCodeId: null, vatGrid: l.vatCodeId === 'G:61' ? ('61' as const) : ('62' as const) } : { vatCodeId: l.vatCodeId || null }),
          salesInvoiceId: l.ref.startsWith('S:') ? l.ref.slice(2) : null,
          purchaseDocumentId: l.ref.startsWith('P:') ? l.ref.slice(2) : null,
          ...(l.contactId ? { contactId: l.contactId } : {}),
        })),
    };
  }

  function fail(r: { error: string; code?: string; details?: ErrorDetail[] }) {
    setError(r.error);
    setOutdated(r.code === 'conflict');
    setDetails(r.details);
    setSuccess(null);
  }

  function save(thenPost: boolean) {
    setError(null);
    setDetails(undefined);
    setSuccess(null);
    setWarnings([]);
    setOutdated(false);
    if (totals.invalid) {
      setError('Een bedrag is niet geldig. Gebruik bijvoorbeeld 1.234,56.');
      return;
    }
    const noAccount = lines.findIndex((l) => !l.accountId && !isEmpty(l));
    if (noAccount >= 0) {
      setError(`Regel ${noAccount + 1}: kies een rekening, of verwijder de regel.`);
      return;
    }
    run(async () => {
      const saved = await saveEntryDraft(entry ? { id: entry.id, version } : null, values());
      if (!saved.ok) return fail(saved);
      setVersion(saved.data.version);
      if (!thenPost) {
        setSuccess('Concept opgeslagen.');
        if (!entry) router.replace(`/memoriaal/${saved.data.id}`);
        else router.refresh();
        return;
      }
      const posted = await postEntry(saved.data.id, saved.data.version);
      if (!posted.ok) {
        // The draft is saved; stay on its page so the user can fix what the post refused.
        fail(posted);
        if (!entry) {
          refusal = { id: saved.data.id, error: posted.error, details: posted.details };
          router.replace(`/memoriaal/${saved.data.id}`);
        }
        return;
      }
      if (posted.data.warnings.length > 0) {
        setWarnings(posted.data.warnings);
        setSuccess('Memoriaalboeking definitief gemaakt.');
        router.replace(`/memoriaal/${saved.data.id}`);
      } else {
        router.push(`/memoriaal/${saved.data.id}`);
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-5" data-testid="entry-form">
      {posted && (
        <Alert data-testid="entry-posted">
          <AlertDescription>
            Deze memoriaalboeking is definitief als post {entry?.entryNo} in het journaal en kan niet meer worden gewijzigd. Corrigeer met een nieuwe memoriaalboeking.
          </AlertDescription>
        </Alert>
      )}
      {posted && entry?.reversalEntryId && (
        <Alert data-testid="entry-reversed">
          <AlertDescription>
            Tegengeboekt op {entry.reversedOn ? formatDateNl(entry.reversedOn) : ''}.{' '}
            <Link className="underline underline-offset-4" href={`/rapporten/journaal${entry.reversedOn ? `?van=${entry.reversedOn}&tot=${entry.reversedOn}` : ''}`}>
              Bekijk in het journaal
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {entry?.documentId && (
        <p className="text-sm">
          <a className="underline underline-offset-4" href={`/memoriaal/${entry.id}/bestand`} target="_blank" rel="noreferrer" data-testid="entry-document">
            Bewijsstuk bekijken
          </a>
        </p>
      )}
      {withVat && !locked && (
        <p className="text-sm text-muted-foreground" data-testid="vat-transfer-hint">
          {options.country === 'BE'
            ? 'Tip: een memoriaalboeking met alleen regels zonder btw-code op 411000, 451000 en 451200 is een btw-overboeking. Daarmee boek je een meegenomen btw-saldo over naar de Btw-rekening.'
            : 'Tip: een memoriaalboeking met alleen regels zonder btw-code op 1400, 1500 en 1550 is een btw-overboeking. Daarmee boek je een meegenomen btw-saldo over naar Btw-afdracht.'}
        </p>
      )}
      <div className="grid gap-4 border-t border-rule pt-5 @xl/main:grid-cols-[10rem_1fr]">
        <Field label="Datum" htmlFor="m-date">
          <Input id="m-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={locked} />
        </Field>
        <Field label="Omschrijving" htmlFor="m-desc">
          <Input id="m-desc" value={description} onChange={(e) => setDescription(e.target.value)} disabled={locked} maxLength={500} />
        </Field>
      </div>

      <h2 className="mt-2 text-lg">Regels</h2>
      <Table data-testid="entry-lines" className="block @3xl/main:table @3xl/main:table-fixed">
        <TableHeader className="hidden @3xl/main:table-header-group">
          <TableRow>
            <TableHead className="w-[22%] px-0">Rekening</TableHead>
            <TableHead className="w-[12%] px-2 text-right">Debet (EUR)</TableHead>
            <TableHead className="w-[12%] px-2 text-right">Credit (EUR)</TableHead>
            <TableHead className="px-2">Omschrijving</TableHead>
            {withVat && <TableHead className="w-[14%] px-0">Btw-code</TableHead>}
            <TableHead className="w-[17%] px-0">{options.people ? 'Verwijzing of persoon' : 'Verwijzing'}</TableHead>
            {!locked && <TableHead className="w-10 px-0"><span className="sr-only">Verwijderen</span></TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody className="block @3xl/main:table-row-group">
          {lines.map((l, i) => {
            const n = i + 1;
            const role = roleOf(l.accountId);
            const needsSales = role === 'debtors';
            const needsPurchase = role === 'creditors';
            const people = role === 'advances_payable' ? options.people : null;
            return (
              <TableRow key={l.key} data-testid="entry-line" className="grid grid-cols-2 gap-x-3 py-3 hover:bg-transparent @xl/main:grid-cols-4 @3xl/main:table-row @3xl/main:py-0">
                <TableCell className={`${LINE_CELL} col-span-2`}>
                  <LineLabel>Rekening</LineLabel>
                  <NativeSelect className={CELL_FIELD} aria-label={`Rekening regel ${n}`} value={l.accountId} onChange={(e) => patch(l.key, { accountId: e.target.value, ref: '', contactId: '' })} disabled={locked}>
                    <option value="">Kies een rekening</option>
                    {options.accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </NativeSelect>
                </TableCell>
                <TableCell className={AMOUNT_CELL}>
                  <LineLabel>Debet (EUR)</LineLabel>
                  <Input aria-label={`Debet regel ${n}`} inputMode="decimal" className={`${CELL_FIELD} text-right`} value={l.debit} onChange={(e) => patch(l.key, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} disabled={locked} />
                </TableCell>
                <TableCell className={AMOUNT_CELL}>
                  <LineLabel>Credit (EUR)</LineLabel>
                  <Input aria-label={`Credit regel ${n}`} inputMode="decimal" className={`${CELL_FIELD} text-right`} value={l.credit} onChange={(e) => patch(l.key, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} disabled={locked} />
                </TableCell>
                <TableCell className={`${AMOUNT_CELL} col-span-2`}>
                  <LineLabel>Omschrijving</LineLabel>
                  <Input className={CELL_FIELD} aria-label={`Omschrijving regel ${n}`} value={l.description} onChange={(e) => patch(l.key, { description: e.target.value })} disabled={locked} />
                </TableCell>
                {withVat && (
                  <TableCell className={LINE_CELL}>
                    <LineLabel>Btw-code</LineLabel>
                    <NativeSelect className={CELL_FIELD} aria-label={`Btw-code regel ${n}`} value={l.vatCodeId} onChange={(e) => patch(l.key, { vatCodeId: e.target.value })} disabled={locked}>
                      <option value="">Geen</option>
                      {options.vatCodes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                      {options.country === 'BE' && (
                        <optgroup label="Btw-regularisatie">
                          <option value="G:61">Rooster 61 - in het voordeel van de Staat</option>
                          <option value="G:62">Rooster 62 - in je eigen voordeel</option>
                        </optgroup>
                      )}
                    </NativeSelect>
                  </TableCell>
                )}
                <TableCell className={withVat ? LINE_CELL : `${LINE_CELL} col-span-2`}>
                  {people ? (
                    <>
                      <LineLabel>Persoon</LineLabel>
                      <NativeSelect className={CELL_FIELD} aria-label={`Persoon regel ${n}`} value={l.contactId} onChange={(e) => patch(l.key, { contactId: e.target.value })} disabled={locked}>
                        <option value="">{locked ? 'Zonder persoon' : 'Kies een persoon'}</option>
                        {people.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </NativeSelect>
                      {!locked && !l.contactId && <p className="mt-1 text-xs text-muted-foreground">Leeg kan alleen om een bedrag zonder persoon te verdelen.</p>}
                    </>
                  ) : (
                    <>
                    <LineLabel>Verwijzing</LineLabel>
                    <NativeSelect className={CELL_FIELD} aria-label={`Verwijzing regel ${n}`} value={l.ref} onChange={(e) => patch(l.key, { ref: e.target.value })} disabled={locked}>
                      <option value="">{needsSales ? 'Kies een factuur (verplicht)' : needsPurchase ? 'Kies een bon (verplicht)' : 'Geen'}</option>
                      {(!role || needsSales || (!needsPurchase && !needsSales)) &&
                        (needsPurchase ? [] : options.salesInvoices).map((s) => (
                          <option key={s.id} value={`S:${s.id}`}>
                            Factuur {s.label}
                          </option>
                        ))}
                      {(!role || needsPurchase || (!needsPurchase && !needsSales)) &&
                        (needsSales ? [] : options.purchaseDocuments).map((p) => (
                          <option key={p.id} value={`P:${p.id}`}>
                            Bon {p.label}
                          </option>
                        ))}
                    </NativeSelect>
                    {(needsSales || needsPurchase) && !l.ref && <p className="mt-1 text-xs text-destructive">Verwijzing verplicht op {needsSales ? 'Debiteuren' : 'Crediteuren'}.</p>}
                    </>
                  )}
                </TableCell>
                {!locked && (
                  <TableCell className={`${LINE_CELL} col-span-full justify-self-end`}>
                    <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" aria-label={`Regel ${n} verwijderen`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} disabled={lines.length <= 1}>
                      <CloseIcon />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4">
        {!locked && (
          <Button
            type="button"
            variant="link"
            className="px-0 font-semibold no-underline"
            onClick={() => {
              setLines((ls) => [...ls, { key: nextKey, accountId: '', debit: '', credit: '', description: '', vatCodeId: '', ref: '', contactId: '' }]);
              setNextKey((k) => k + 1);
            }}
          >
            <PlusIcon /> Regel toevoegen
          </Button>
        )}

        <dl className="ml-auto w-full max-w-sm text-sm" data-testid="entry-totals" aria-live="polite">
          <div className="flex justify-between gap-4 border-b py-2">
            <dt>Totaal debet</dt>
            <dd data-testid="total-debit"><Money cents={posted && entry ? entry.debitCents : totals.debit} /></dd>
          </div>
          <div className="flex justify-between gap-4 border-b py-2">
            <dt>Totaal credit</dt>
            <dd data-testid="total-credit"><Money cents={posted && entry ? entry.debitCents - entry.differenceCents : totals.credit} /></dd>
          </div>
          <div className="flex justify-between gap-4 border-b-3 border-double border-rule py-2 font-semibold">
            <dt>Verschil</dt>
            <dd className={(posted && entry ? entry.differenceCents : totals.diff) === 0 ? 'text-success' : 'text-destructive'} data-testid="total-difference">
              {formatEuro(posted && entry ? entry.differenceCents : totals.diff)}
            </dd>
          </div>
        </dl>
      </div>

      {shownWarnings.length > 0 && (
        <Alert data-testid="entry-warnings">
          <AlertDescription>
            <ul className="list-disc pl-5">
              {shownWarnings.map((w) => (
                <li key={w.code + w.message}>{w.message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <FormError error={error} details={details} />
      {outdated && (
        <div>
          <Button type="button" variant="outline" onClick={() => window.location.reload()}>
            Nieuwste versie laden
          </Button>
        </div>
      )}
      <FormSuccess message={success} />

      {posted && entry && !entry.reversalEntryId && may('manual_entry.reverse') && (
        <div className="flex flex-col gap-2" data-testid="reverse-section">
          {!reversing && (
            <div>
              <Button type="button" variant="outline" onClick={() => setReversing(true)}>
                Tegenboeken
              </Button>
            </div>
          )}
          {reversing && (
            <div role="alertdialog" aria-label="Tegenboeken" className="flex flex-col gap-3 border-y border-rule py-4" data-testid="reverse-box">
              <p className="text-sm">Kies de datum van de tegenboeking. Die moet in een open periode liggen. De oorspronkelijke boeking blijft staan.</p>
              <Field label="Datum tegenboeking" htmlFor="reverse-date">
                <Input id="reverse-date" type="date" value={reverseDate} onChange={(e) => setReverseDate(e.target.value)} className="w-44" />
              </Field>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                <Button
                  type="button"
                  disabled={pending || !reverseDate}
                  onClick={() => {
                    setError(null);
                    setDetails(undefined);
                    run(async () => {
                      const r = await reverseEntry(entry.id, reverseDate);
                      if (r.ok) {
                        setWarnings([]);
                        setReversing(false);
                        router.refresh();
                      } else fail(r);
                    });
                  }}
                >
                  Ja, tegenboeken
                </Button>
                <Button type="button" variant="link" className="px-0" onClick={() => setReversing(false)}>
                  Annuleren
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {!posted && canEdit && !canPost && entry && totals.diff === 0 && !totals.invalid && <RoleNotice>{READY_FOR_BOOKKEEPER}</RoleNotice>}

      {!posted && (canEdit || canPost || (entry && canDelete)) && (
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-rule pt-5">
          {canPost && (
            <Button type="button" size="lg" disabled={pending || description.trim() === '' || totals.diff !== 0 || totals.invalid} onClick={() => save(true)}>
              Definitief maken
            </Button>
          )}
          {canEdit && (
            <Button type="button" variant="link" className="px-0" disabled={pending || description.trim() === ''} onClick={() => save(false)}>
              Concept opslaan
            </Button>
          )}
          {entry && canDelete && !confirmDelete && (
            <Button type="button" variant="link" className="ml-auto px-0 text-destructive" disabled={pending} onClick={() => setConfirmDelete(true)}>
              Concept verwijderen
            </Button>
          )}
          {entry && confirmDelete && (
            <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              Dit concept verwijderen?
              <Button
                type="button"
                variant="destructive"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    const r = await deleteEntryDraft(entry.id);
                    if (r.ok) router.push('/memoriaal');
                    else fail(r);
                  })
                }
              >
                Ja, verwijderen
              </Button>
              <Button type="button" variant="link" className="px-0" onClick={() => setConfirmDelete(false)}>
                Annuleren
              </Button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
