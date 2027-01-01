'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { BankMark } from '@/components/bank-mark';
import { Field, FormError } from '@/components/form-bits';
import { BellIcon, CheckIcon, ChevronDownIcon } from '@/components/icons';
import { ReadOnly } from '@/components/role-notice';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { bankOfIban, longDate } from '@/core/bank-guides';
import type { UpdateReminder } from '@/core/bank-round';
import { formatEuro } from '@/core/money';
import type { BankRoundAccount } from '@/services/bank-round';
import { confirmUpToDate, saveUpdateReminder } from '../actions';
import { GuideSteps } from './guide';

/** Until which day, and how far behind that is. With a balance that does not connect the files are only read, not complete. */
function Standing({ account: a }: { account: BankRoundAccount }) {
  if (a.updatedThrough === null || a.missingDays === null) return <p className="text-muted-foreground" data-testid="round-standing">Nog niets ingelezen</p>;
  const mismatch = a.balance.status === 'mismatch';
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 sm:justify-end" data-testid="round-standing">
      {!mismatch && a.missingDays === 0 && <CheckIcon className="size-4 text-success" />}
      <span>
        {mismatch ? 'Ingelezen' : 'Bij'} t/m {a.missingDays === 0 ? 'gisteren' : longDate(a.updatedThrough)}
      </span>
      {a.missingDays > 0 && <Badge variant="outline" className="border-mark bg-mark text-mark-foreground">{a.missingDays === 1 ? '1 dag' : `${a.missingDays} dagen`} achter</Badge>}
    </p>
  );
}

/** "tussen 31 oktober en 30 november 2026": the year once when both days are in it. */
function gap(from: string, to: string): string {
  if (from === to) return `op ${longDate(from)}`;
  const first = longDate(from);
  return `tussen ${from.slice(0, 4) === to.slice(0, 4) ? first.slice(0, -5) : first} en ${longDate(to)}`;
}

const REMINDER_LABELS: Record<UpdateReminder, string> = { monthly: 'elke maand', quarterly: 'elk kwartaal', off: 'uit' };

// Small text buttons under the row, high enough to touch.
const TEXT_BUTTON = 'h-auto min-h-10 gap-1 px-1.5 py-1 text-left text-xs font-medium whitespace-normal sm:gap-1.5 sm:px-2 sm:text-sm';

function Disclosure({ panel, open, onToggle, children }: { panel: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <Button type="button" variant="ghost" className={`${TEXT_BUTTON} text-muted-foreground aria-expanded:text-foreground`} aria-expanded={open} aria-controls={panel} onClick={onToggle}>
      {children}
      <ChevronDownIcon className={open ? 'rotate-180' : undefined} />
    </Button>
  );
}

function TransactionLink({ id, children }: { id: string; children: React.ReactNode }) {
  return <Link className="underline underline-offset-4 hover:decoration-2" href={`/bank/verwerken?transactie=${id}`}>{children}</Link>;
}

export function AccountRound({ account }: { account: BankRoundAccount }) {
  const router = useRouter();
  const may = useCan();
  const [reminder, setReminder] = useState(account.reminder);
  const [open, setOpen] = useState<'guide' | 'reminder' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const { id, balance, ledger } = account;
  const canConfirm = may('bank_account.confirm_through') && account.fileThrough !== null && (account.missingDays ?? 0) > 0;
  const canSave = may('bank_account.update');
  const toggle = (panel: 'guide' | 'reminder') => setOpen(open === panel ? null : panel);

  return (
    <section className="flex flex-col gap-2 py-4" data-testid="round-account" aria-labelledby={`round-${id}`}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
        <BankMark bank={bankOfIban(account.iban)} />
        <div className="min-w-0">
          <h2 id={`round-${id}`} className="text-lg wrap-anywhere">{account.name}</h2>
          <p className="text-xs text-muted-foreground tabular-nums wrap-anywhere">{account.iban}</p>
        </div>
        <div className="col-start-2 flex flex-col text-sm sm:col-start-3 sm:items-end">
          <Standing account={account} />
          {balance.status === 'ok' && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="round-balance">
              <CheckIcon className="size-4 text-success" />
              {/* Without the ledger only the files are known to connect. */}
              {ledger.status === 'ok' ? 'Saldo klopt' : 'Bestanden sluiten aan'}
            </p>
          )}
        </div>
      </div>
      {balance.status === 'mismatch' && (
        <Alert className="border-warning sm:ml-13 sm:w-auto" data-testid="round-mismatch">
          <AlertDescription>
            {account.firstPossibleDuplicateId || account.firstBookedTwiceId ? (
              <>
                <span className="font-semibold text-warning">Het saldo klopt niet {gap(balance.from, balance.to)}.</span>{' '}
                {account.firstPossibleDuplicateId && (
                  <>
                    <TransactionLink id={account.firstPossibleDuplicateId}>
                      {account.possibleDuplicateCount === 1 ? 'Er staat misschien 1 transactie dubbel in' : `Er staan misschien ${account.possibleDuplicateCount} transacties dubbel in`}
                    </TransactionLink>
                    .{' '}
                  </>
                )}
                {account.firstBookedTwiceId && (
                  <>
                    <TransactionLink id={account.firstBookedTwiceId}>
                      {account.bookedTwiceCount === 1 ? 'Er is misschien 1 betaling twee keer geboekt' : `Er zijn misschien ${account.bookedTwiceCount} betalingen twee keer geboekt`}
                    </TransactionLink>
                    .{' '}
                  </>
                )}
                Kijk daar eerst naar. Klopt het dan nog niet, download de periode opnieuw: in één bestand met hele dagen, of als zip van de bank.
              </>
            ) : (
              <>
                <span className="font-semibold text-warning">Er mist iets {gap(balance.from, balance.to)}. Download die periode opnieuw.</span> In één bestand met hele dagen, of als zip van de bank.
              </>
            )}{' '}
            <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">(verschil {formatEuro(Math.abs(balance.differenceCents))})</span>
          </AlertDescription>
        </Alert>
      )}
      {ledger.status === 'mismatch' && (
        <Alert className="border-warning sm:ml-13 sm:w-auto" data-testid="round-ledger-mismatch">
          <AlertDescription>
            <span className="font-semibold text-warning">Je boekhouding wijkt {formatEuro(Math.abs(ledger.differenceCents))} af van de bank.</span>{' '}
            Op {longDate(ledger.date)} staat er bij de bank {formatEuro(ledger.bankCents)} en in je boekhouding {formatEuro(ledger.ledgerCents)}
            {ledger.unbookedCents !== 0 && `, met nog ${formatEuro(ledger.unbookedCents)} te verwerken`}. {ledger.advice}
          </AlertDescription>
        </Alert>
      )}
      {/* The negative margin lines the text of the first button up with the name. */}
      <div className="-ml-1.5 flex flex-wrap items-center sm:ml-11 sm:gap-x-2">
        <Disclosure panel={`guide-${id}`} open={open === 'guide'} onToggle={() => toggle('guide')}>
          Hoe download ik dit?
        </Disclosure>
        <Disclosure panel={`reminder-panel-${id}`} open={open === 'reminder'} onToggle={() => toggle('reminder')}>
          <BellIcon className="size-4 max-sm:hidden" />
          Herinnering: {REMINDER_LABELS[reminder]}
        </Disclosure>
        {canConfirm && (
          <Button
            type="button"
            variant="link"
            className={TEXT_BUTTON}
            disabled={pending}
            onClick={() => {
              setError(null);
              run(async () => {
                const r = await confirmUpToDate(id);
                if (r.ok) router.refresh();
                else setError(r.error);
              });
            }}
          >
            Geen transacties meer na {longDate(account.fileThrough!)}
          </Button>
        )}
      </div>
      <div id={`guide-${id}`} className="sm:ml-13" hidden={open !== 'guide'}>
        <GuideSteps guide={account.guide} />
      </div>
      <div id={`reminder-panel-${id}`} className="sm:ml-13" hidden={open !== 'reminder'}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <ReadOnly when={!canSave}>
          <Field label="Herinnering" htmlFor={`reminder-${id}`} className="w-full max-w-56">
            <NativeSelect
              id={`reminder-${id}`}
              value={reminder}
              disabled={!canSave || pending}
              onChange={(e) => {
                const next = e.target.value as UpdateReminder;
                const previous = reminder;
                setReminder(next);
                setError(null);
                run(async () => {
                  const r = await saveUpdateReminder(id, next);
                  if (r.ok) router.refresh();
                  else {
                    setReminder(previous);
                    setError(r.error);
                  }
                });
              }}
            >
              <option value="monthly">Elke maand</option>
              <option value="quarterly">Elk kwartaal</option>
              <option value="off">Niet</option>
            </NativeSelect>
          </Field>
        </ReadOnly>
        {reminder !== 'off' && (
          <a className="inline-flex min-h-10 items-center text-sm underline underline-offset-4 hover:decoration-2" href={`/bank/bijwerken/agenda?herinnering=${reminder === 'monthly' ? 'maand' : 'kwartaal'}`} download>
            Zet in je agenda
          </a>
        )}
        </div>
      </div>
      <FormError error={error} />
    </section>
  );
}
