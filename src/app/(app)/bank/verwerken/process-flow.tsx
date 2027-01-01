'use client';

import { cn } from 'cn';
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useCan } from '@/components/access-provider';
import { FormError, PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { CheckIcon, ChevronRightIcon, CloseIcon } from '@/components/icons';
import { Money } from '@/components/money';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonGroup } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CORRECTION_LIMIT_TEXT, CorrectionNote, CorrectionQuestionBody, ReversedAsCorrection, vatQuarterLabel } from '@/components/vat-correction';
import { formatEuro } from '@/core/money';
import type { LegalFormWords } from '@/core/legal-form-profiles';
import { formatDateNl } from '@/core/sales-invoice';
import type { LoanPaymentOption } from '@/services/belgium/loans';
import { quarterOf } from '@/core/vat-closing';
import type { BankBookingInput, BankTransaction, BankTransactionSummary } from '@/services/bank';
import type { QuarterRef } from '@/services/vat-corrections';
import { EntryDocuments } from '../../stukken/entry-documents';
import { bookTransaction, listTransactions, loadTransaction, reverseTransaction, setDuplicateOf } from '../actions';
import { Combobox } from './combobox';
import { LoanPayment } from './loan-payment';

type Tab = 'unprocessed' | 'processed';
type Difference = 'leave_open' | 'payment_difference' | 'fx_difference';
type Suggestion = BankTransaction['suggestions'][number];

interface ListState {
  items: BankTransactionSummary[];
  nextCursor: string | null;
}

export interface FlowProps {
  initial: Record<Tab, ListState>;
  /** The transaction that a link opened this page for. */
  linked: { id: string; tab: Tab } | null;
  ledgerAccounts: { id: string; code: string; name: string; defaultVatCodeId: string | null }[];
  vatCodes: { id: string; code: string; name: string; direction: 'sales' | 'purchase'; /** It puts VAT or an amount in a return. */ inReturn: boolean }[];
  /** The quarters with a closed VAT return that can be corrected: a booking with VAT in one is a correction (B250). */
  closedQuarters: { from: string; to: string }[];
  words: LegalFormWords;
  canBookPrivate: boolean;
  /** The partners of a vof or maatschap, where a private booking names one; empty elsewhere. */
  partners: { id: string; position: number; name: string }[];
  /** In a stichting or vereniging: the people and what is still owed to each. Null elsewhere. */
  people: { id: string; name: string; openCents: number }[] | null;
  /** Belgium: the loans that are not repaid yet (BE94). */
  loans: LoanPaymentOption[];
  /** False without VAT returns: no VAT codes and no VAT payment. */
  withVat: boolean;
}

const REASONS: Record<Suggestion['reasons'][number], string> = {
  number: 'het factuurnummer staat in de omschrijving',
  amount: 'het bedrag komt overeen',
  iban: 'het IBAN is van dit contact',
  name: 'de naam komt overeen',
  date: 'de datum ligt dichtbij de vervaldatum',
};

const DIFFERENCE_LABELS: Record<Difference, string> = {
  leave_open: 'Restant open laten',
  payment_difference: 'Verschil als betalingsverschil',
  fx_difference: 'Verschil als koersverschil',
};

interface UiState {
  id: string | null;
  chosen: number | null;
  difference: Difference;
  directOpen: boolean;
  reversing: boolean;
  /** Asking of which transaction it is a duplicate, and whether it really is. */
  marking: boolean;
  /** The transaction that was chosen for that, when the app has no hint. */
  duplicateOf: string | null;
  /** Asking which partner a private booking is for, or which person is paid back. */
  choosing: boolean;
  /** Asking whether it may become a correction on a closed VAT return: of this booking, or of the reversal. */
  correction: { quarter: QuarterRef; booking: { input: BankBookingInput; label: string } | null } | null;
  error: string | null;
}

const blank = (id: string | null): UiState => ({ id, chosen: null, difference: 'leave_open', directOpen: false, reversing: false, marking: false, duplicateOf: null, choosing: false, correction: null, error: null });

function isEditable(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

/** A key hint: a small plain letter behind the label. Hidden on a phone. */
function Key({ children, className }: { children: React.ReactNode; className?: string }) {
  return <kbd className={cn('min-w-5 rounded-md bg-muted px-1.5 text-center dark:bg-border font-sans text-xs leading-5 font-medium text-muted-foreground max-md:hidden', className)}>{children}</kbd>;
}

const counterpartyOf = (t: Pick<BankTransactionSummary, 'counterpartyName' | 'counterpartyIban'>) => t.counterpartyName ?? t.counterpartyIban ?? 'Onbekend';

/** Names another transaction: whose it is, what for, when and how much. */
function nameOf(t: Pick<BankTransactionSummary, 'counterpartyName' | 'counterpartyIban' | 'description' | 'bookingDate' | 'amountCents'>): string {
  return `${[counterpartyOf(t), t.description].filter(Boolean).join(', ')} van ${formatDateNl(t.bookingDate)}, ${formatEuro(t.amountCents)}`;
}

const isPhone = () => window.matchMedia('(max-width: 767px)').matches;

// On a phone the book button is at the bottom, so messages go to the top.
const toastPlace = () => (isPhone() ? { position: 'top-center' as const } : undefined);

/** The label of the solid button once a suggestion is chosen. */
function bookLabel(s: Suggestion | undefined): string {
  if (!s) return 'Boeken';
  if (s.items.length > 1) return `Boek op ${s.items.length} stukken`;
  return s.items[0]?.number ? `Boek op ${s.items[0].number}` : 'Boeken';
}

// Column that gives way when the content area is narrow (display: none would break the colSpan of the details row).
const DESCRIPTION_CELL = '@max-3xl/main:w-0 @max-3xl/main:overflow-hidden @max-3xl/main:px-0';
// A narrow column (a tablet with the menu open): the proposal moves under the counterparty, or the name has no room.
const PROPOSAL_CELL = '@max-2xl/main:w-0 @max-2xl/main:overflow-hidden @max-2xl/main:px-0';
const AMOUNT_HEAD = 'w-28 text-right @max-2xl/main:w-24 @max-2xl/main:px-2';
const CELL = 'px-3 py-2.5 align-top max-md:hidden first:pl-3';
const HEAD = 'h-auto px-3 pb-2 align-bottom first:pl-3';
const DUPLICATE_BOX = 'flex focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-foreground';
const ACTION = 'max-md:h-12 max-md:px-2 max-md:whitespace-normal';

export function ProcessFlow({ initial, linked, ledgerAccounts, vatCodes, words, canBookPrivate, partners, people, loans, withVat, closedQuarters }: FlowProps) {
  const may = useCan();
  // Without these the transactions can still be looked at, with nothing to click or press that books.
  const canBook = may('bank_transaction.book');
  const canReverse = may('bank_transaction.reverse');
  const canMark = may('bank_transaction.mark_duplicate');
  const [tab, setTab] = useState<Tab>(linked?.tab ?? 'unprocessed');
  const [lists, setLists] = useState<Record<Tab, ListState>>(initial);
  const [selected, setSelected] = useState<Record<Tab, string | null>>({ unprocessed: initial.unprocessed.items[0]?.id ?? null, processed: null, ...(linked ? { [linked.tab]: linked.id } : {}) });
  const [detailState, setDetail] = useState<BankTransaction | null>(null);
  const [uiState, setUiState] = useState<UiState>(blank(null));
  const [directAccount, setDirectAccount] = useState('');
  const [directVat, setDirectVat] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [search, setSearch] = useState('');
  const root = useRef<HTMLDivElement>(null);
  // Phone only: the list, or one transaction on its own.
  const [opened, setOpened] = useState(linked !== null);
  const userMoved = useRef(linked !== null);

  const list = lists[tab];
  const selectedId = selected[tab];
  const detail = detailState && detailState.id === selectedId ? detailState : null;
  const ui = uiState.id === selectedId ? uiState : blank(selectedId);
  const { chosen, difference, directOpen, reversing, marking, duplicateOf, choosing, correction, error } = ui;
  const patch = (p: Partial<UiState>) => setUiState((u) => ({ ...(u.id === selectedId ? u : blank(selectedId)), ...p }));
  const setChosen = (v: number | null) => patch({ chosen: v, correction: null });
  const setDifference = (v: Difference) => patch({ difference: v });
  const setDirectOpen = (v: boolean) => patch({ directOpen: v });
  const setReversing = (v: boolean) => patch({ reversing: v });
  const setError = (v: string | null) => patch({ error: v });
  const setChoosing = (v: boolean) => patch({ choosing: v });
  const choiceBox = useRef<HTMLDivElement>(null);
  const duplicateBox = useRef<HTMLDivElement>(null);
  const correctionBox = useRef<HTMLDivElement>(null);

  const focusRoot = useCallback(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  // Load the details of the selected transaction (and drop the state that belonged to the previous one).
  useEffect(() => {
    if (!selectedId) return;
    let stale = false;
    void loadTransaction(selectedId).then((r) => {
      if (stale) return;
      if (r.ok) {
        setDetail(r.data);
      } else patch({ error: r.error });
    });
    return () => {
      stale = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const phoneOpen = opened && selectedId !== null;

  // Keep the selected row and its details in view, without moving the page when they already are.
  useEffect(() => {
    if (!selectedId || !userMoved.current) return;
    if (phoneOpen && isPhone()) {
      window.scrollTo(0, 0);
      return;
    }
    const row = document.querySelector(`[data-tx-id="${selectedId}"]`);
    if (!isPhone()) row?.nextElementSibling?.scrollIntoView({ block: 'nearest' });
    row?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, detail?.id, phoneOpen]);

  const select = useCallback((id: string | null) => {
    userMoved.current = true;
    setSelected((s) => ({ ...s, [tab]: id }));
  }, [tab]);

  const move = useCallback(
    (delta: number) => {
      const items = lists[tab].items;
      if (items.length === 0) return;
      const i = items.findIndex((t) => t.id === selected[tab]);
      const next = items[Math.min(items.length - 1, Math.max(0, (i < 0 ? 0 : i) + delta))];
      if (next) select(next.id);
    },
    [lists, tab, selected, select],
  );

  async function switchTab(next: Tab, searchTerm = search) {
    if (busy) return;
    userMoved.current = false;
    setOpened(false);
    setTab(next);
    setLoadingList(true);
    const r = await listTransactions(next, undefined, next === 'processed' ? searchTerm : undefined);
    setLoadingList(false);
    if (!r.ok) return setError(r.error);
    setLists((l) => ({ ...l, [next]: r.data }));
    setSelected((s) => ({ ...s, [next]: r.data.items[0]?.id ?? null }));
    focusRoot();
  }

  /** Removes a transaction from the current list, selects the next one and tops the list up when it runs low. */
  async function afterRemoval(id: string) {
    const current = lists[tab];
    const idx = current.items.findIndex((t) => t.id === id);
    const items = current.items.filter((t) => t.id !== id);
    const nextSel = items[Math.min(idx, items.length - 1)]?.id ?? null;
    setLists((l) => ({ ...l, [tab]: { ...l[tab], items } }));
    setSelected((s) => ({ ...s, [tab]: nextSel }));
    focusRoot();
    if (items.length < 10 && current.nextCursor) {
      const r = await listTransactions(tab, current.nextCursor, tab === 'processed' ? search : undefined);
      if (r.ok) {
        const known = new Set(items.map((t) => t.id));
        setLists((l) => ({ ...l, [tab]: { items: [...l[tab].items, ...r.data.items.filter((t) => !known.has(t.id))], nextCursor: r.data.nextCursor } }));
      }
    }
  }

  /** `vatCorrection`: the user confirmed that it corrects a closed VAT return (B250). */
  async function book(booking: BankBookingInput, label: string, vatCorrection = false) {
    if (!detail || busy || !canBook) return;
    setBusy(true);
    patch({ error: null, correction: null });
    const r = await bookTransaction(detail.id, booking, vatCorrection);
    setBusy(false);
    if (!r.ok) {
      if (r.vatCorrection) return patch({ correction: { quarter: r.vatCorrection, booking: { input: booking, label } } });
      setError(r.error);
      toast.error(r.error, toastPlace());
      focusRoot();
      return;
    }
    const corrected = r.data.booking?.correctsQuarter;
    toast.success(`${label}: boeking ${r.data.booking?.entryNo ?? ''} aangemaakt${corrected ? `, als correctie op de btw-aangifte over ${vatQuarterLabel(corrected)}` : ''}.`, toastPlace());
    for (const w of r.data.warnings) toast.warning(w.message, toastPlace());
    await afterRemoval(detail.id);
  }

  /** `confirmed`: the closed VAT return that the user agreed to correct (B254). */
  async function reverse(confirmed: QuarterRef | null = null) {
    if (!detail || busy || !canReverse) return;
    setBusy(true);
    patch({ error: null, correction: null });
    const r = await reverseTransaction(detail.id, confirmed !== null);
    setBusy(false);
    if (!r.ok) {
      if (r.vatCorrection) return patch({ correction: { quarter: r.vatCorrection, booking: null } });
      setError(r.error);
      // A quarter can have been closed or reopened since the transaction was loaded.
      await reloadDetail(detail.id);
      return;
    }
    toast.success(`Boeking tegengeboekt${confirmed ? `, als correctie op de btw-aangifte over ${vatQuarterLabel(confirmed)}` : ''}; de transactie staat weer bij onverwerkt.`, toastPlace());
    await afterRemoval(detail.id);
    await refreshUnprocessed();
  }

  /** Keeps the count in the title right. */
  async function refreshUnprocessed() {
    const open = await listTransactions('unprocessed');
    if (open.ok) setLists((l) => ({ ...l, unprocessed: open.data }));
  }

  /** Marks the transaction as a duplicate, or takes that mark away with null. */
  async function markDuplicateOf(otherId: string | null) {
    if (!detail || busy || !canMark) return;
    setBusy(true);
    setError(null);
    const r = await setDuplicateOf(detail.id, otherId);
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    toast.success(otherId ? 'Als dubbel gemarkeerd; de transactie telt niet meer mee.' : 'De transactie telt weer mee en staat bij onverwerkt.', toastPlace());
    await afterRemoval(detail.id);
    if (!otherId) await refreshUnprocessed();
  }

  /** After a document was added or taken away. Meanwhile somebody may have gone to another transaction. */
  async function reloadDetail(id: string) {
    const r = await loadTransaction(id);
    if (r.ok) setDetail((d) => (d?.id === id ? r.data : d));
  }

  const documents = detail && (
    <EntryDocuments
      key={detail.id}
      target={{ bankTransactionId: detail.id }}
      documents={detail.documents}
      booked={detail.booking !== null || detail.reversedBookings > 0}
      onChanged={() => reloadDetail(detail.id)}
    />
  );

  const other = detail?.otherTransaction ?? null;
  const candidates = detail?.duplicateCandidates ?? [];
  const candidate = candidates.find((c) => c.id === duplicateOf);
  // What the question is about: the transaction of the hint, or the one that was chosen.
  const original = detail && (detail.possibleDuplicateOfId ? other : candidate ? { ...candidate, bookingDate: detail.bookingDate, amountCents: detail.amountCents } : null);
  const suggestions = detail?.suggestions.slice(0, 5) ?? [];
  const chosenSuggestion = chosen !== null ? suggestions[chosen] : undefined;
  const needsDifference = !!detail && !!chosenSuggestion && Math.abs(chosenSuggestion.totalCents) !== Math.abs(detail.amountCents);
  const proposal = detail?.ruleProposal ?? null;
  // A rule with a VAT code that needs an invoice still says what fits, but cannot be booked (B245).
  const canBookProposal = proposal !== null && !proposal.refusal;
  // The closed return that the booking of the rule corrects: said before it is asked (B250).
  const proposalVat = canBookProposal && proposal.action === 'book' && vatCodes.find((v) => v.id === proposal.vatCodeId)?.inReturn;
  const proposalCorrects = proposalVat && detail && closedQuarters.some((q) => q.from <= detail.bookingDate && detail.bookingDate <= q.to) ? quarterOf(detail.bookingDate) : null;

  /** An open amount as seen from this transaction: positive when it goes the same way. */
  const signed = (cents: number) => (detail && detail.amountCents < 0 ? -cents : cents);

  function bookChosen() {
    if (!chosenSuggestion) return;
    void book(
      {
        type: 'match',
        items: chosenSuggestion.items.map((i) => ({ kind: i.kind, id: i.id })),
        difference: needsDifference ? difference : 'leave_open',
        // The difference the user sees on screen, as the explicit amount to write off.
        ...(needsDifference && difference !== 'leave_open' ? { differenceCents: detail.amountCents - chosenSuggestion.totalCents } : {}),
      },
      'Gekoppeld',
    );
  }

  const partnerName = (id: string | undefined) => partners.find((p) => p.id === id)?.name;

  /** Books as private, or asks which partner first. */
  function bookPrivate() {
    if (partners.length === 0) return void book({ type: 'private' }, words.private);
    patch({ choosing: true, directOpen: false, marking: false, correction: null });
  }

  function bookForPartner(partner: FlowProps['partners'][number]) {
    setChoosing(false);
    void book({ type: 'private', partnerId: partner.id }, `${words.private} ${partner.name}`);
  }

  // Paying back an advance: only a payment, and only to a person who is still owed something.
  const canRepay = people !== null && !!detail && detail.amountCents < 0;
  const owed = people?.filter((p) => p.openCents > 0) ?? [];

  function repay(person: { id: string; name: string }) {
    setChoosing(false);
    void book({ type: 'repay_advance', contactId: person.id }, `Terugbetaald aan ${person.name}`);
  }

  /** What is asked before booking; the digit keys pick an option. */
  const choice = !choosing
    ? null
    : people
      ? {
          testId: 'advance-choice',
          title: 'Terugbetaling voorschot aan wie?',
          hint: owed.length > 0 ? 'Typ het cijfer van de persoon, Esc annuleert.' : 'Aan niemand staat nog een bedrag open. Leg eerst een voorgeschoten bon vast bij het inkoopstuk.',
          options: owed.map((p, i) => ({ id: p.id, digit: i < 9 ? String(i + 1) : undefined, name: p.name, note: `nog ${formatEuro(p.openCents)}`, pick: () => repay(p) })),
        }
      : {
          testId: 'partner-choice',
          title: `${words.private} van welke vennoot?`,
          hint: 'Typ het cijfer van de vennoot, Esc annuleert.',
          options: partners.map((p) => ({ id: p.id, digit: String(p.position), name: p.name, note: undefined, pick: () => bookForPartner(p) })),
        };

  function closeChoice() {
    setChoosing(false);
    focusRoot();
  }

  // Focus goes to the choice, not to a button in it: Enter right after P must not pick a partner.
  useEffect(() => {
    if (choosing) choiceBox.current?.focus();
  }, [choosing]);

  function openDuplicate() {
    patch({ marking: true, duplicateOf: null, choosing: false, directOpen: false, correction: null });
  }

  function closeDuplicate() {
    patch({ marking: false, duplicateOf: null });
    focusRoot();
  }

  // The button that was clicked is gone; the keys go on from the question.
  useEffect(() => {
    if (marking) duplicateBox.current?.focus();
  }, [marking, duplicateOf]);

  function closeCorrection() {
    patch({ correction: null });
    focusRoot();
  }

  // Focus goes to the question, not to a button in it: a second Enter must not confirm it.
  useEffect(() => {
    if (correction) correctionBox.current?.focus();
  }, [correction]);

  function bookProposal() {
    if (!proposal || !canBookProposal) return;
    if (proposal.action === 'private') void book({ type: 'private', partnerId: proposal.partnerId }, `Regel ${proposal.ruleName}`);
    else if (proposal.ledgerAccountId) void book({ type: 'direct', ledgerAccountId: proposal.ledgerAccountId, vatCodeId: proposal.vatCodeId }, `Regel ${proposal.ruleName}`);
  }

  function openDirect() {
    setDirectAccount(proposal?.action === 'book' && proposal.ledgerAccountId ? proposal.ledgerAccountId : '');
    setDirectVat(proposal?.action === 'book' && canBookProposal ? (proposal.vatCodeId ?? '') : '');
    patch({ directOpen: true, choosing: false, marking: false, correction: null });
  }

  const vatOptions = useMemo(() => {
    const direction = detail && detail.amountCents < 0 ? 'purchase' : 'sales';
    return [{ value: '', label: 'Geen btw' }, ...vatCodes.filter((v) => v.direction === direction).map((v) => ({ value: v.id, label: `${v.code} - ${v.name}` }))];
  }, [detail, vatCodes]);
  const accountOptions = useMemo(() => ledgerAccounts.map((a) => ({ value: a.id, label: `${a.code} - ${a.name}` })), [ledgerAccounts]);

  function submitDirect(accountId: string, vatId: string) {
    if (!accountId) {
      setError('Kies een grootboekrekening.');
      return;
    }
    setDirectOpen(false);
    void book({ type: 'direct', ledgerAccountId: accountId, vatCodeId: vatId || null }, 'Direct geboekt');
  }

  // Keyboard handling. Typing in fields is never intercepted. A layout effect, so that the keys act on what is
  // on screen: after a normal effect a key pressed right when a transaction appears would be lost.
  useLayoutEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape' && directOpen) {
        e.preventDefault();
        setDirectOpen(false);
        focusRoot();
        return;
      }
      if (e.key === 'Escape' && choosing) {
        e.preventDefault();
        closeChoice();
        return;
      }
      if (e.key === 'Escape' && marking) {
        e.preventDefault();
        closeDuplicate();
        return;
      }
      if (e.key === 'Escape' && correction) {
        e.preventDefault();
        closeCorrection();
        return;
      }
      if (isEditable(e.target) || directOpen || busy) return;
      const onButton = e.target instanceof HTMLElement && !!e.target.closest('button, a, [role="button"]');
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const handled = () => e.preventDefault();

      // While asking for the partner or person only their digits count; Tab, Enter and Space keep working on the buttons.
      if (choice) {
        const option = choice.options.find((o) => o.digit === key);
        // On a narrow screen the list hides the details; never book what is not on screen.
        if (option && root.current?.querySelector(`[data-testid="${choice.testId}"]`)?.checkVisibility()) {
          handled();
          option.pick();
        }
        return;
      }

      if (key === 'ArrowDown' || key === 'j') return handled(), move(1);
      if (key === 'ArrowUp' || key === 'k') return handled(), move(-1);
      // While asking whether it is a duplicate or may be a correction, no key books it.
      if (!canBook || tab !== 'unprocessed' || !detail || marking || correction) return;
      // On a narrow screen the list hides the details; never book what is not on screen.
      if (!root.current?.querySelector('[data-testid="tx-detail"]')?.checkVisibility()) return;
      if (/^[1-5]$/.test(key)) {
        const i = Number(key) - 1;
        if (suggestions[i]) {
          handled();
          setChosen(i);
          setDifference('leave_open');
        }
        return;
      }
      if (key === 'Enter' && !onButton) {
        handled();
        if (chosenSuggestion) bookChosen();
        else if (suggestions.length === 0 && canBookProposal) bookProposal();
        else if (suggestions.length === 0 && proposal?.refusal) toast.info(proposal.refusal);
        else if (suggestions.length > 0) toast.info('Kies eerst een suggestie met de toetsen 1 tot en met 5.');
        else toast.info(`Er is geen voorstel. Boek met ${canBookPrivate ? 'p, ' : ''}${canRepay ? 's, ' : ''}t${withVat ? ', b' : ''} of d.`);
        return;
      }
      if (canBookPrivate && key === 'p') return handled(), bookPrivate();
      if (canRepay && key === 's') return handled(), patch({ choosing: true, directOpen: false, marking: false, correction: null });
      if (key === 't') return handled(), void book({ type: 'transfer' }, 'Tussen eigen rekeningen');
      if (withVat && key === 'b') return handled(), void book({ type: 'vat_payment' }, 'Btw-betaling');
      if (key === 'd') return handled(), openDirect();
      if (needsDifference && key === 'r') return handled(), setDifference('leave_open');
      if (needsDifference && key === 'v') return handled(), setDifference('payment_difference');
      if (needsDifference && key === 'f') return handled(), setDifference('fx_difference');
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const unprocessedCount = lists.unprocessed.items.length;
  const title = unprocessedCount === 0 && !lists.unprocessed.nextCursor
    ? 'Bank, alles is verwerkt'
    : `Bank, nog ${unprocessedCount}${lists.unprocessed.nextCursor ? '+' : ''} te verwerken`;
  const columns = tab === 'unprocessed' ? 6 : 5;
  const position = list.items.findIndex((t) => t.id === selectedId) + 1;

  const tabButton = (value: Tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === value}
      className={cn('min-h-10.5 cursor-pointer border-b-2 focus-visible:outline-2 focus-visible:outline-foreground', tab === value ? 'border-foreground font-semibold' : 'border-transparent ' + 'text-muted-foreground hover:text-foreground')}
      onClick={() => void switchTab(value)}
    >
      {label}
    </button>
  );

  /** Asks of which transaction this one is a duplicate, and then whether that is right. */
  const duplicateQuestion = detail && marking && (
    original ? (
      <div ref={duplicateBox} key={original.id} role="group" tabIndex={-1} aria-labelledby="duplicate-question" className={cn(DUPLICATE_BOX, 'flex-wrap items-center gap-x-5 gap-y-2')} data-testid="duplicate-form">
        <p id="duplicate-question" className="w-full">
          Is dit dezelfde betaling als {nameOf(original)}? Dan telt deze transactie niet meer mee. Ze blijft bewaard bij Verwerkt. Zijn het twee betalingen, {detail.duplicateMarkIsFinal ? 'markeer haar dan niet' : 'boek deze dan gewoon'}.
        </p>
        {detail.duplicateMarkIsFinal && <p className="w-full font-semibold text-warning" data-testid="duplicate-final">Dit is definitief: de transactie valt in een afgesloten of geïmporteerde periode, dus de markering kan er niet meer af.</p>}
        <Button type="button" disabled={busy} onClick={() => void markDuplicateOf(original.id)}>Ja, het is een dubbele</Button>
        <Button type="button" variant="outline" onClick={closeDuplicate}>Annuleren</Button>
      </div>
    ) : (
      <div ref={duplicateBox} role="group" tabIndex={-1} aria-labelledby="duplicate-title" aria-describedby="duplicate-hint" className={cn(DUPLICATE_BOX, 'max-w-3xl flex-col gap-2')} data-testid="duplicate-candidates">
        <h2 id="duplicate-title" className="font-semibold [font-stretch:normal]">Van welke transactie is dit een dubbele?</h2>
        <p id="duplicate-hint" className="text-muted-foreground">
          Deze staan op dezelfde rekening, met dezelfde datum en hetzelfde bedrag. Het kunnen ook twee echte betalingen zijn: kies er alleen een als het dezelfde betaling is.
        </p>
        {candidates.map((c) => (
          <Button key={c.id} type="button" variant="outline" className="h-auto min-h-10 flex-col items-start gap-0.5 py-2 text-left whitespace-normal max-md:min-h-12" disabled={busy} data-testid="duplicate-candidate" onClick={() => patch({ duplicateOf: c.id })}>
            <span className="font-semibold wrap-anywhere">{[counterpartyOf(c), c.description].filter(Boolean).join(', ')}</span>
            <span className="font-normal text-muted-foreground wrap-anywhere">
              {[c.counterpartyIban, c.booked ? 'geboekt' : 'nog niet geboekt', c.sameFile ? 'uit hetzelfde bestand' : `uit een ander bestand${c.filename ? ` (${c.filename})` : ''}`].filter(Boolean).join(' · ')}
            </span>
          </Button>
        ))}
        <div><Button type="button" variant="outline" className="max-md:h-12" onClick={closeDuplicate}>Annuleren</Button></div>
      </div>
    )
  );

  /** Asks whether the booking, or the reversal, may become a correction on a closed VAT return. */
  const correctionQuestion = correction && (
    <div ref={correctionBox} role="group" tabIndex={-1} aria-labelledby="correction-question" className={cn(DUPLICATE_BOX, 'max-w-3xl flex-col gap-3 text-sm')} data-testid="confirm-vat-correction">
      <CorrectionQuestionBody
        titleId="correction-question"
        quarter={correction.quarter}
        kind={correction.booking ? 'booking' : 'reversal'}
        pending={busy}
        onConfirm={() => void (correction.booking ? book(correction.booking.input, correction.booking.label, true) : reverse(correction.quarter))}
        onCancel={closeCorrection}
      />
    </div>
  );

  const details = (
    <section
      aria-label="Details"
      data-testid="tx-detail"
      className={cn('flex flex-col gap-4 max-md:min-h-[calc(100dvh-10rem)] md:border-2 md:border-t-0 md:border-mark md:px-3 md:pt-3 md:pb-5 @3xl/main:pl-32', !detail && 'min-h-48')}
    >
      {!detail && !error && <p className="text-sm text-muted-foreground">Laden...</p>}
      {detail && (
        <>
          <header className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs text-muted-foreground max-md:flex-col max-md:items-start max-md:text-sm">
            <p className="md:hidden">{formatDateNl(detail.bookingDate)}, {detail.bankAccountName}</p>
            <h2 className="font-semibold text-foreground max-md:text-[1.625rem] max-md:leading-8 md:[font-stretch:normal]" data-testid="tx-counterparty">
              {detail.counterpartyName ?? detail.counterpartyIban ?? 'Onbekende tegenpartij'}
            </h2>
            <span className="whitespace-nowrap tabular-nums max-md:text-6xl max-md:leading-16 max-md:font-semibold max-md:tracking-tight max-md:text-foreground max-md:condensed" data-testid="tx-amount">
              <span className="max-md:sr-only">EUR </span>
              {formatEuro(detail.amountCents).slice(4)}
            </span>
            {detail.description && <p className="text-base text-foreground md:hidden">{detail.description}</p>}
            <span className="max-md:hidden">{detail.bankAccountName}</span>
            {detail.counterpartyIban && <span>{detail.counterpartyIban}</span>}
            {detail.paymentReference && <span className="break-all">Kenmerk: {detail.paymentReference}</span>}
          </header>

          {detail.booking ? (
            <section className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">Boeking {detail.booking.entryNo} van {formatDateNl(detail.booking.date)}: {detail.booking.description}</p>
              {detail.booking.correctsQuarter && <CorrectionNote quarter={detail.booking.correctsQuarter} />}
              <Table data-testid="journal-entry" className="max-w-2xl">
                <TableHeader>
                  <TableRow>
                    <TableHead>Rekening</TableHead>
                    <TableHead className="text-right">Debet (EUR)</TableHead>
                    <TableHead className="text-right">Credit (EUR)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.booking.lines.map((l, i) => (
                    <TableRow key={`${l.ledgerAccountId}-${i}`} data-testid="journal-line">
                      <TableCell className="whitespace-normal">{l.ledgerAccountCode} {l.ledgerAccountName}</TableCell>
                      <TableCell className="text-right">{l.amountCents > 0 ? <Money bare cents={l.amountCents} /> : ''}</TableCell>
                      <TableCell className="text-right">{l.amountCents < 0 ? <Money bare cents={-l.amountCents} /> : ''}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {detail.possibleDuplicateOfId && other && (
                <section aria-label="Mogelijk dubbel geboekt" className="flex flex-col gap-2 text-sm" data-testid="booked-twice">
                  <p>
                    <Badge variant="outline">Mogelijk dubbel geboekt</Badge> Deze betaling lijkt twee keer te zijn ingelezen en geboekt. Uit een ander bestand is ook geboekt:{' '}
                    <Link className="underline underline-offset-4 hover:decoration-2" href={`/bank/verwerken?transactie=${other.id}`}>{nameOf(other)}</Link>.
                  </p>
                  <p>
                    {detail.duplicateMarkIsFinal
                      ? 'Deze transactie valt in een afgesloten of geïmporteerde periode. Tegenboeken kan daar niet.'
                      : 'Is het dezelfde betaling? Boek deze boeking dan tegen. Daarna staat de transactie bij Onverwerkt en kun je haar als dubbel markeren. Zijn het twee betalingen, dan hoef je niets te doen.'}
                  </p>
                </section>
              )}
              {!canReverse ? null : !reversing ? (
                <div><Button type="button" variant="outline" className="max-md:h-12 max-md:w-full" disabled={busy} onClick={() => setReversing(true)}>Tegenboeken</Button></div>
              ) : correctionQuestion || (
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2" data-testid="reverse-form">
                  <p className="w-full text-sm">
                    De tegenboeking krijgt de datum van de transactie ({formatDateNl(detail.bookingDate)}). In een afgesloten boekjaar of een geïmporteerde periode kan dat niet.
                  </p>
                  {detail.booking.reversal.notice && (
                    <Alert className="max-w-3xl" role="note" data-testid="reverse-notice">
                      <AlertDescription>
                        <p>{detail.booking.reversal.notice}</p>
                        {detail.booking.reversal.correctsQuarter && <p>{CORRECTION_LIMIT_TEXT}</p>}
                      </AlertDescription>
                    </Alert>
                  )}
                  {/* What is said here about a correction is confirmed with the button; anything else is asked first. */}
                  <Button type="button" variant="destructive" disabled={busy} onClick={() => void reverse(detail.booking?.reversal.correctsQuarter)}>Tegenboeking bevestigen</Button>
                  <Button type="button" variant="outline" onClick={() => setReversing(false)}>Annuleren</Button>
                </div>
              )}
              {documents}
            </section>
          ) : detail.duplicateOfId ? (
            <section className="flex flex-col gap-3 text-sm" data-testid="tx-duplicate">
              <p>
                <Badge variant="outline">Dubbel</Badge> Deze transactie telt niet mee: ze is een dubbele{other && ` van ${nameOf(other)}`}.
              </p>
              {detail.duplicateMarkIsFinal ? (
                <p className="text-muted-foreground">De markering kan er niet meer af: de transactie valt in een afgesloten of geïmporteerde periode.</p>
              ) : (
                canMark && <div><Button type="button" variant="outline" className="max-md:h-12 max-md:w-full" disabled={busy} onClick={() => void markDuplicateOf(null)}>Toch niet dubbel</Button></div>
              )}
              {documents}
            </section>
          ) : (
            <>
              {detail.reversalCorrectsQuarter && <div className="text-sm"><ReversedAsCorrection quarter={detail.reversalCorrectsQuarter} /></div>}
              {detail.possibleDuplicateOfId && other && (
                <section aria-label="Mogelijk dubbel" className="flex flex-col gap-3 text-sm" data-testid="possible-duplicate">
                  <p>
                    <Badge variant="outline">Mogelijk dubbel</Badge> Uit een ander bestand staat er al: {nameOf(other)} ({other.booked ? 'geboekt' : 'nog niet geboekt'}).
                  </p>
                  {canMark && (duplicateQuestion || <div><Button type="button" variant="outline" className="max-md:h-12 max-md:w-full" disabled={busy} onClick={openDuplicate}>Markeer als dubbel</Button></div>)}
                </section>
              )}
              <section aria-label="Suggesties" className="flex flex-col">
                <h2 className="text-sm font-semibold [font-stretch:normal] mb-2">Hoort bij</h2>
                {suggestions.length === 0 && <p className="text-sm text-muted-foreground max-md:pt-2" data-testid="no-suggestions">Geen openstaande facturen of bonnen die passen.</p>}
                <ol className={cn(suggestions.length > 0 && 'overflow-clip rounded-lg border border-input bg-field')}>
                  {suggestions.map((s, i) => (
                    <li
                      key={s.items.map((x) => x.id).join('+')}
                      data-testid="suggestion"
                      aria-current={chosen === i}
                      className={cn('flex min-h-11 cursor-pointer items-start gap-3.5 border-b px-4 py-3.5 text-sm transition-colors last:border-b-0 hover:bg-field-hover max-md:gap-3 max-md:px-3', chosen === i && 'bg-field-focus shadow-[inset_4px_0_0_var(--foreground)] hover:bg-field-focus', !canBook && 'cursor-default hover:bg-transparent')}
                      onClick={() => {
                        if (!canBook) return;
                        setChosen(i);
                        setDifference('leave_open');
                      }}
                    >
                      {canBook && (
                        <span aria-hidden className={cn('flex size-5.5 shrink-0 items-center justify-center rounded-full border-[1.5px]', chosen === i ? 'border-primary bg-primary text-mark dark:text-primary-foreground' : 'border-input')}>
                          {chosen === i && <CheckIcon strokeWidth={2.4} className="size-3.5" />}
                        </span>
                      )}
                      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-0.5">
                        <div className="w-44 max-md:w-full">
                          {s.items.map((it) => (
                            <div key={it.id} className="font-semibold">{it.kind === 'sales_invoice' ? 'Verkoopfactuur' : 'Inkoopstuk'} {it.number ?? 'zonder nummer'}</div>
                          ))}
                        </div>
                        <div className={'min-w-56 flex-1 text-muted-foreground'}>
                          {s.items.map((it) => (
                            <div key={it.id}>
                              {it.contactName ? `${it.contactName} · ` : ''}{formatDateNl(it.date)}
                              {it.dueDate ? ` · vervalt ${formatDateNl(it.dueDate)}` : ''}
                              {s.items.length > 1 && <> · openstaand <Money bare cents={signed(it.openCents)} /></>}
                            </div>
                          ))}
                          <div>Waarom: {s.reasons.map((r) => REASONS[r]).join(', ')}.</div>
                        </div>
                      </div>
                      <span className="font-semibold">
                        <span className="sr-only">{s.items.length > 1 ? 'Totaal ' : 'openstaand '}</span>
                        <Money bare cents={signed(s.totalCents)} />
                      </span>
                      {canBook && <Key>{i + 1}</Key>}
                    </li>
                  ))}
                </ol>
              </section>

              {needsDifference && chosenSuggestion && (
                <fieldset className="flex flex-col text-sm" data-testid="difference">
                  <legend className="mb-1 font-semibold [font-stretch:normal]">
                    Het bedrag ({formatEuro(Math.abs(detail.amountCents))}) wijkt af van het openstaande bedrag ({formatEuro(Math.abs(chosenSuggestion.totalCents))})
                  </legend>
                  {(Object.keys(DIFFERENCE_LABELS) as Difference[]).map((d) => (
                    <label key={d} className="flex min-h-8 items-center gap-2 max-md:min-h-10">
                      <Choice type="radio" name="difference" className="size-4 accent-primary" checked={difference === d} onChange={() => setDifference(d)} />
                      {DIFFERENCE_LABELS[d]} <Key>{d === 'leave_open' ? 'R' : d === 'payment_difference' ? 'V' : 'F'}</Key>
                    </label>
                  ))}
                </fieldset>
              )}

              {proposal && (
                <section className="flex flex-wrap items-center gap-2 text-sm" data-testid="rule-proposal">
                  <Badge variant="outline">Regelvoorstel</Badge>
                  <span>
                    Regel &quot;{proposal.ruleName}&quot;:{' '}
                    {proposal.action === 'private' ? `${words.privateInline}${proposal.partnerId ? ` van ${partnerName(proposal.partnerId) ?? 'een vennoot'}` : ''}` : `boeken op ${ledgerAccounts.find((a) => a.id === proposal.ledgerAccountId)?.name ?? 'de gekozen rekening'}`}
                    {suggestions.length === 0 && canBook && canBookProposal && <span className="max-md:hidden"> ({proposalCorrects ? 'Enter vraagt eerst om een bevestiging' : 'Enter boekt dit voorstel'})</span>}
                  </span>
                  {proposal.refusal && (
                    <p className="w-full" data-testid="proposal-refusal">
                      <span className="font-semibold text-warning">Dit voorstel kan niet worden geboekt.</span> {proposal.refusal}
                    </p>
                  )}
                  {proposalCorrects && (
                    <p className="w-full" data-testid="proposal-correction">
                      De btw van {vatQuarterLabel(proposalCorrects)} is al afgesloten. Met dit voorstel wordt de boeking een correctie op die aangifte. Daarom boekt &quot;Bevestig alle voorstellen&quot; het niet; hier vraagt Daelder eerst een bevestiging.
                    </p>
                  )}
                </section>
              )}

              {canBook && detail.amountCents < 0 && loans.length > 0 && <LoanPayment key={detail.id} amountCents={0 - detail.amountCents} loans={loans} busy={busy} onBook={(b, label) => void book(b, label)} />}

              {directOpen && (
                <form
                  className="grid max-w-3xl gap-3 @2xl/main:grid-cols-2"
                  data-testid="direct-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitDirect(directAccount, directVat);
                  }}
                >
                  <div className="flex items-center justify-between gap-3 @2xl/main:col-span-2">
                    <h2 className="text-sm font-bold [font-stretch:normal]">
                      Direct boeken<span className="font-normal text-muted-foreground max-md:hidden">: typ om te filteren, Enter bevestigt, Esc sluit</span>
                    </h2>
                    {/* Above the fields: the open option list covers what is below them. */}
                    <Button type="button" variant="outline" className="md:hidden" onClick={() => setDirectOpen(false)}>Annuleren</Button>
                  </div>
                  {withVat && detail.amountCents > 0 && (
                    <p className="text-xs text-muted-foreground @2xl/main:col-span-2" data-testid="direct-invoice-codes">
                      Is de btw naar de klant verlegd, zoals bij een dienst aan een bedrijf in een ander EU-land? Maak dan een verkoopfactuur en koppel de ontvangst daaraan.
                    </p>
                  )}
                  <Combobox
                    id="direct-account"
                    label="Grootboekrekening"
                    options={accountOptions}
                    value={directAccount}
                    autoFocus
                    onChange={(v) => {
                      setDirectAccount(v);
                      const def = ledgerAccounts.find((a) => a.id === v)?.defaultVatCodeId;
                      setDirectVat(def && vatOptions.some((o) => o.value === def) ? def : '');
                    }}
                    onCommit={(v) => (withVat ? setTimeout(() => document.getElementById('direct-vat')?.focus(), 0) : submitDirect(v, ''))}
                  />
                  {withVat && <Combobox id="direct-vat" label="Btw-code" options={vatOptions} value={directVat} onChange={setDirectVat} onCommit={(v) => submitDirect(directAccount, v)} />}
                </form>
              )}

              {canBook && choice && (
                <div
                  ref={choiceBox}
                  role="group"
                  tabIndex={-1}
                  aria-labelledby="choice-title"
                  aria-describedby="choice-hint"
                  className="flex flex-col gap-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-foreground"
                  data-testid={choice.testId}
                >
                  <h2 id="choice-title" className="text-sm font-bold [font-stretch:normal]">{choice.title}</h2>
                  <p id="choice-hint" className={cn('text-muted-foreground', choice.options.length > 0 && 'max-md:sr-only')}>{choice.hint}</p>
                  <div className="flex flex-wrap gap-2 max-md:flex-col">
                    {choice.options.map((o) => (
                      <Button key={o.id} type="button" variant="outline" className="h-auto min-h-10 justify-start whitespace-normal max-md:min-h-12" disabled={busy} aria-keyshortcuts={o.digit} onClick={o.pick}>
                        {o.digit && <span className="font-bold">{o.digit}</span>} {o.name}
                        {o.note && <span className="text-muted-foreground tabular-nums">{o.note}</span>}
                      </Button>
                    ))}
                    <Button type="button" variant="outline" className="max-md:min-h-12" onClick={closeChoice}>Annuleren</Button>
                  </div>
                </div>
              )}

              {canBook && correctionQuestion}

              {canMark && !detail.possibleDuplicateOfId && candidates.length > 0 && (
                <div className="text-sm">
                  {duplicateQuestion || <Button type="button" variant="link" className="h-auto min-h-10 px-0 font-normal text-muted-foreground" disabled={busy} onClick={openDuplicate}>Dit is een dubbele</Button>}
                </div>
              )}

              {documents}

              {canBook && (
                <div className="flex flex-col items-start gap-6 max-md:mt-auto max-md:items-stretch max-md:gap-4">
                  {(suggestions.length > 0 || canBookProposal) && (
                    <Button
                      type="button"
                      className="px-5.5 max-md:h-14 max-md:text-base"
                      disabled={busy || (!chosenSuggestion && !(suggestions.length === 0 && canBookProposal))}
                      onClick={() => (chosenSuggestion ? bookChosen() : bookProposal())}
                    >
                      {!chosenSuggestion && suggestions.length > 0 ? 'Kies eerst waar dit bij hoort' : bookLabel(chosenSuggestion)} <Key className={cn((chosenSuggestion || suggestions.length === 0) && 'bg-primary-foreground/15 text-primary-foreground dark:bg-primary-foreground/15')}>Enter</Key>
                    </Button>
                  )}
                  <div className="flex flex-col gap-2">
                    <p id="book-as" className="text-sm text-muted-foreground">{suggestions.length > 0 || canBookProposal ? 'Of boek als' : 'Boek als'}</p>
                    <ButtonGroup role="group" aria-labelledby="book-as" className="max-md:flex">
                      {canBookPrivate && <Button type="button" variant="outline" className={ACTION} disabled={busy} aria-expanded={partners.length > 0 ? choosing : undefined} onClick={bookPrivate}>{words.private} <Key>P</Key></Button>}
                      {canRepay && <Button type="button" variant="outline" className={ACTION} disabled={busy} aria-expanded={choosing} onClick={() => patch({ choosing: true, directOpen: false, marking: false, correction: null })}>Terugbetaling voorschot <Key>S</Key></Button>}
                      <Button type="button" variant="outline" className={ACTION} disabled={busy} onClick={() => void book({ type: 'transfer' }, 'Tussen eigen rekeningen')}>Tussen eigen rekeningen <Key>T</Key></Button>
                      {withVat && <Button type="button" variant="outline" className={ACTION} disabled={busy} onClick={() => void book({ type: 'vat_payment' }, 'Btw-betaling')}>Btw-betaling <Key>B</Key></Button>}
                      <Button type="button" variant="outline" className={ACTION} disabled={busy} onClick={openDirect}>Direct boeken <Key>D</Key></Button>
                    </ButtonGroup>
                  </div>
                </div>
              )}
            </>
          )}

          {detail.warnings.length > 0 && (
            <ul className="list-disc pl-5 text-sm text-warning" data-testid="tx-warnings">
              {detail.warnings.map((w, i) => (
                <li key={`${w.code}-${i}`}>{w.message}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <FormError error={error} />
    </section>
  );

  return (
    <div ref={root} tabIndex={-1} className="flex flex-col outline-none" data-testid="process-flow">
      <div className={cn(phoneOpen && 'max-md:hidden')}>
        <PageHeader
          title={title}
          actions={
            <div className="flex gap-6" role="tablist" aria-label="Status">
              {tabButton('unprocessed', 'Onverwerkt')}
              {tabButton('processed', 'Verwerkt')}
            </div>
          }
        />
        {tab === 'processed' && (
          <form
            className="mb-4 flex items-center gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void switchTab('processed', search);
            }}
          >
            <Input aria-label="Zoeken in verwerkte transacties" placeholder="Zoek op naam, IBAN of omschrijving" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-80 max-md:h-10" />
            <Button type="submit" variant="outline">Zoeken</Button>
          </form>
        )}
      </div>

      {phoneOpen && (
        <div className="-mt-3 mb-2 flex items-center justify-between md:hidden">
          <span className="text-sm text-muted-foreground">{position} van {list.items.length}{list.nextCursor ? '+' : ''}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            className="-mr-2"
            aria-label="Terug naar de lijst"
            onClick={() => {
              userMoved.current = true;
              setOpened(false);
            }}
          >
            <CloseIcon />
          </Button>
        </div>
      )}

      {!canBook && (
        <div className={cn('mb-4', phoneOpen && 'max-md:hidden')}>
          <RoleNotice back={{ href: '/bank', label: 'Terug naar bank' }}>Je rol mag niet boeken; je kunt de transacties wel bekijken.</RoleNotice>
        </div>
      )}

      <table
        role="grid"
        aria-label="Transacties"
        data-testid="tx-list"
        className="w-full table-fixed text-sm max-md:block [&_:is(td,th).text-right]:border-l"
      >
        <TableHeader className="max-md:hidden">
          <TableRow>
            <TableHead className={cn(HEAD, 'w-29 @max-2xl/main:w-24')}>Datum</TableHead>
            <TableHead className={cn(HEAD, 'w-[24%] @max-3xl/main:w-auto')}>Tegenpartij</TableHead>
            <TableHead className={cn(HEAD, DESCRIPTION_CELL)}><span className="@max-3xl/main:sr-only">Omschrijving</span></TableHead>
            {tab === 'unprocessed' && (
              <TableHead className={cn(HEAD, 'w-[14%] @max-3xl/main:w-28', PROPOSAL_CELL)}>
                <span className="@max-2xl/main:sr-only">Voorstel</span>
              </TableHead>
            )}
            <TableHead className={cn(HEAD, AMOUNT_HEAD)}>Af</TableHead>
            <TableHead className={cn(HEAD, AMOUNT_HEAD)}>Bij</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className={cn('max-md:block', !phoneOpen && 'max-md:border-t max-md:border-rule')}>
          {loadingList && (
            <TableRow className="max-md:block">
              <TableCell colSpan={columns} className="text-muted-foreground max-md:block">Laden...</TableCell>
            </TableRow>
          )}
          {!loadingList && list.items.length === 0 && (
            <TableRow className="max-md:block">
              <TableCell colSpan={columns} className="py-4 text-muted-foreground first:pl-3 max-md:block max-md:first:pl-0" data-testid="tx-empty">
                {tab === 'unprocessed' ? 'Alles is verwerkt.' : 'Geen verwerkte transacties gevonden.'}
              </TableCell>
            </TableRow>
          )}
          {!loadingList && list.items.map((t) => {
            const isSelected = t.id === selectedId;
            const description = t.description ?? '';
            const duplicateLabel = t.duplicateOfId ? 'Dubbel, telt niet mee' : t.possibleDuplicateOfId ? (t.journalEntryId ? 'Mogelijk dubbel geboekt' : 'Mogelijk dubbel') : null;
            // The selected row shows the whole description; the others stay on one line.
            const clamp = isSelected ? 'break-words whitespace-normal' : 'truncate';
            return (
              <Fragment key={t.id}>
                <TableRow
                  aria-selected={isSelected}
                  data-testid="tx-row"
                  data-tx-id={t.id}
                  className={cn(
                    'scroll-mt-16 cursor-pointer max-md:block md:scroll-mt-2',
                    isSelected && 'md:border-mark md:bg-mark md:text-mark-foreground md:hover:bg-mark md:[&>td]:border-mark-foreground',
                    phoneOpen && 'max-md:hidden',
                  )}
                  onClick={() => {
                    select(t.id);
                    setOpened(true);
                  }}
                >
                  <TableCell className="block p-0 first:pl-0 md:hidden">
                    <button type="button" className="flex w-full items-center gap-3 py-3 text-left text-base focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{counterpartyOf(t)}</span>
                        <span className="block truncate text-sm text-muted-foreground">
                          {formatDateNl(t.bookingDate)}
                          {t.ruleProposal && tab === 'unprocessed' ? ` · voorstel ${t.ruleProposal.ruleName}` : ''}
                          {duplicateLabel && ` · ${duplicateLabel.toLowerCase()}`}
                        </span>
                      </span>
                      <Money bare cents={t.amountCents} className="font-semibold text-foreground" />
                      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  </TableCell>
                  <TableCell className={CELL}>{formatDateNl(t.bookingDate)}</TableCell>
                  <TableCell className={CELL}>
                    <div className={cn('font-semibold', clamp)}>{counterpartyOf(t)}</div>
                    {duplicateLabel && <div data-testid="duplicate-label">{duplicateLabel}</div>}
                    <div className={cn('@3xl/main:hidden', clamp, !isSelected && 'text-muted-foreground')}>{description}</div>
                    {tab === 'unprocessed' && t.ruleProposal && <div className={cn('@2xl/main:hidden', clamp, !isSelected && 'text-muted-foreground')}>Voorstel: {t.ruleProposal.ruleName}</div>}
                  </TableCell>
                  <TableCell className={cn(CELL, DESCRIPTION_CELL)}>
                    <div className={cn('@max-3xl/main:hidden', clamp)}>{description}</div>
                  </TableCell>
                  {tab === 'unprocessed' && (
                    <TableCell className={cn(CELL, PROPOSAL_CELL)}>
                      <div className={cn('@max-2xl/main:hidden', clamp)}>{t.ruleProposal?.ruleName}</div>
                    </TableCell>
                  )}
                  <TableCell className={cn(CELL, 'text-right @max-2xl/main:px-2')}>{t.amountCents < 0 && <Money bare cents={-t.amountCents} />}</TableCell>
                  <TableCell className={cn(CELL, 'text-right @max-2xl/main:px-2')}>{t.amountCents >= 0 && <Money bare cents={t.amountCents} />}</TableCell>
                </TableRow>
                {isSelected && (
                  <TableRow className={cn('border-0 hover:bg-transparent has-aria-expanded:bg-transparent max-md:block', !phoneOpen && 'max-md:hidden')}>
                    <TableCell colSpan={columns} className="p-0 whitespace-normal first:pl-0 max-md:block">{details}</TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </table>
      {!selectedId && <FormError error={error} />}

      <div className={cn('mt-3 flex flex-col gap-1 text-xs text-muted-foreground', phoneOpen && 'max-md:hidden')}>
        <p>Bedragen in EUR.{tab === 'unprocessed' ? ' De oudste transactie staat bovenaan.' : ''}</p>
        <p className="flex flex-wrap gap-x-4 max-md:hidden" data-testid="key-legend">
          <span>↑ ↓ of J K bladeren</span>
          {canBook && (
            <>
              <span>1 t/m 5 kies suggestie</span>
              {partners.length > 0 && <span>P en dan het cijfer: privé van die vennoot</span>}
              {people && <span>S en dan het cijfer: voorschot terugbetalen</span>}
              <span>Enter boek</span>
              <span>R V F bij een verschil</span>
              <span>Esc sluit formulier</span>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
