'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { formatEuro, parseEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import type { ActionResult } from '@/lib/action';
import type { Payables } from '@/services/payment-files';
import { makePaymentFile } from './actions';

type Item = Payables['items'][number];
interface Row {
  chosen: boolean;
  amount: string;
  iban: string;
  reference: string;
}

const plain = (cents: number) => formatEuro(Math.abs(cents)).replace(/^EUR\s*/, '');
const spaced = (iban: string) => iban.replace(/(.{4})(?=.)/g, '$1 ');
/** What is left after the files that are on their way, or everything when that is nothing. */
const proposed = (i: Item) => plain(i.openCents - i.inFilesCents || i.openCents);
const start = (i: Item): Row => ({ chosen: false, amount: proposed(i), iban: spaced(i.iban ?? ''), reference: i.reference });

function cents(amount: string): number {
  try {
    return parseEuro(amount);
  } catch {
    return 0;
  }
}

/** Which invoices go in the file, with what is paid, to which account and with what reference. */
export function PaymentForm({ items, accounts, firstDate, mayPay }: { items: Item[]; accounts: Payables['accounts']; firstDate: string; mayPay: boolean }) {
  const router = useRouter();
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(items.map((i) => [i.documentId, start(i)])));
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [date, setDate] = useState(firstDate);
  const [failed, setFailed] = useState<Extract<ActionResult, { ok: false }> | null>(null);
  const [pending, run] = useTransition();
  const rowOf = (i: Item) => rows[i.documentId] ?? start(i);
  const change = (i: Item, over: Partial<Row>) => {
    // Another choice needs another look at the warnings.
    setFailed(null);
    setRows((all) => ({ ...all, [i.documentId]: { ...(all[i.documentId] ?? start(i)), ...over } }));
  };
  const chosen = items.filter((i) => rowOf(i).chosen);
  const total = chosen.reduce((n, i) => n + cents(rowOf(i).amount) * (i.openCents < 0 ? -1 : 1), 0);
  const toConfirm = failed?.code === 'conflict' && !!failed.details;

  const submit = (confirmed: boolean) =>
    run(async () => {
      setFailed(null);
      const r = await makePaymentFile({ bankAccountId: accountId, executionDate: date, confirmed, items: chosen.map((i) => ({ documentId: i.documentId, supplier: i.supplier, credit: i.openCents < 0, ...rowOf(i) })) });
      if (!r.ok) return setFailed(r);
      router.push(`/inkoop/betalen/${r.data.id}`);
    });

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      data-testid="payment-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit(false);
      }}
    >
      <ul className="border-t border-rule">
        {items.map((i) => {
          const r = rowOf(i);
          const credit = i.openCents < 0;
          const id = `pay-${i.documentId}`;
          return (
            <li key={i.documentId} className="flex flex-col gap-3 border-b py-3 wrap-anywhere" data-testid="payable">
              <div className="flex items-start gap-3">
                {mayPay && <Choice type="checkbox" id={id} className="mt-1 size-4 shrink-0 accent-foreground" checked={r.chosen} disabled={!!i.problem} onChange={(e) => change(i, { chosen: e.target.checked })} />}
                <div className="flex min-w-0 grow items-start justify-between gap-x-6">
                  <span className="flex min-w-0 flex-col">
                    <label htmlFor={id} className="flex flex-wrap items-center gap-2 font-semibold">
                      {i.supplier} {i.invoiceNumber}
                      {credit && <Badge variant="outline">Creditnota</Badge>}
                      {i.inFilesCents !== 0 && <Badge variant="outline">In een betaalbestand</Badge>}
                    </label>
                    <span className="text-sm text-muted-foreground">
                      {credit ? 'Tegoed bij de leverancier. ' : !i.dueDate ? 'Zonder vervaldatum. ' : i.daysLate > 0 ? `Vervallen op ${formatDateNl(i.dueDate)}, ${i.daysLate} ${i.daysLate === 1 ? 'dag' : 'dagen'} te laat. ` : `Te betalen voor ${formatDateNl(i.dueDate)}. `}
                      <Link className="underline underline-offset-4" href={`/inkoop/${i.documentId}`}>Bekijk het stuk</Link>
                    </span>
                    {i.problem && <span className="text-sm">{i.problem}</span>}
                    {i.warnings.map((w) => <span key={w.message} className="text-sm font-medium" data-testid="payable-warning">{w.message}</span>)}
                  </span>
                  <span className="shrink-0 tabular-nums">{formatEuro(i.openCents)}</span>
                </div>
              </div>
              {r.chosen && (
                <FieldSheet className="md:ml-7">
                  <Field label={credit ? 'Te verrekenen (EUR)' : 'Te betalen (EUR)'} htmlFor={`${id}-amount`} className="flex-[1_1_9rem]">
                    <Input id={`${id}-amount`} className="text-right" inputMode="decimal" value={r.amount} onChange={(e) => change(i, { amount: e.target.value })} />
                  </Field>
                  {!credit && (
                    <>
                      <Field label="IBAN van de leverancier" htmlFor={`${id}-iban`} className="flex-[2_1_16rem]">
                        <Input id={`${id}-iban`} autoComplete="off" spellCheck={false} value={r.iban} onChange={(e) => change(i, { iban: e.target.value })} />
                      </Field>
                      <Field label="Mededeling" htmlFor={`${id}-reference`} className="flex-[2_1_14rem]">
                        <Input id={`${id}-reference`} value={r.reference} onChange={(e) => change(i, { reference: e.target.value })} />
                      </Field>
                    </>
                  )}
                </FieldSheet>
              )}
            </li>
          );
        })}
      </ul>
      {mayPay && (
        <>
          <FieldSheet className="max-w-2xl">
            <Field label="Betalen vanaf" htmlFor="pay-account" className="flex-[2_1_16rem]">
              <NativeSelect id="pay-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({spaced(a.iban)})</option>)}
              </NativeSelect>
            </Field>
            <Field label="Betaaldatum" htmlFor="pay-date" className="flex-[1_1_10rem]">
              <Input id="pay-date" type="date" value={date} min={firstDate} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </FieldSheet>
          <p data-testid="payment-total">{chosen.length === 0 ? 'Kies wat je wilt betalen.' : `${chosen.length === 1 ? '1 stuk' : `${chosen.length} stukken`} gekozen, samen ${formatEuro(total)}.`}</p>
          <FormError error={failed?.error ?? null} details={failed?.details} />
          <div className="flex flex-wrap gap-3">
            {toConfirm ? (
              <Button type="button" variant="outline" disabled={pending} onClick={() => submit(true)}>Nagekeken, maak het bestand toch</Button>
            ) : (
              <Button type="submit" disabled={pending || chosen.length === 0}>{pending ? 'Bezig...' : 'Betaalbestand maken'}</Button>
            )}
          </div>
        </>
      )}
    </form>
  );
}
