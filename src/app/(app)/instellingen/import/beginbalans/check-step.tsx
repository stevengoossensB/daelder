'use client';

import { useRef, useState } from 'react';
import { FormError } from '@/components/form-bits';
import { Money } from '@/components/money';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import type { ErrorDetail } from '@/lib/action';
import type { OpeningBalancePreview, OpeningBalanceResult, OpeningBalanceSetup } from '@/services/opening-balance';
import { bookOpeningBalance } from './actions';
import { type FlowState, type Problem, type Step, toInput } from './state';

export interface CheckState {
  busy: boolean;
  preview: OpeningBalancePreview | null;
  failure: { error: string; details?: ErrorDetail[] } | null;
}
interface Props {
  state: FlowState;
  setup: OpeningBalanceSetup;
  problems: Problem[];
  check: CheckState;
  onRetry: () => void;
  goTo: (step: Step) => void;
  onDone: (r: OpeningBalanceResult) => void;
}
const STEP_NAMES: Record<Step, string> = { 1: 'Beginbalans', 2: 'Verkoopfacturen', 3: 'Inkoopfacturen', 4: 'Controle' };
export const UNREACHABLE = 'De server is niet bereikbaar. Wat je hebt ingevuld staat er nog; probeer het opnieuw.';

export function CheckStep({ state, setup, problems, check, onRetry, goTo, onDone }: Props) {
  const { preview } = check;
  const [refusal, setRefusal] = useState<{ error: string; details?: ErrorDetail[] } | null>(null);
  const [accepted, setAccepted] = useState({ debtors: false, creditors: false });
  const [asking, setAsking] = useState(false);
  const [booking, setBooking] = useState(false);
  // The same booking sent twice, after a lost answer, gives the first result again.
  const attempt = useRef<{ json: string; key: string } | null>(null);

  async function book() {
    if (!preview) return;
    setBooking(true);
    setRefusal(null);
    const input = { ...toInput(state, setup.accounts).input, acceptedRest: { debtorsCents: preview.check.debtors.restCents, creditorsCents: preview.check.creditors.restCents } };
    const json = JSON.stringify(input);
    if (attempt.current?.json !== json) attempt.current = { json, key: `beginbalans-${Date.now()}-${Math.random().toString(36).slice(2)}` };
    try {
      const r = await bookOpeningBalance({ ...input, idempotencyKey: attempt.current.key });
      if (r.ok) return onDone(r.data);
      setRefusal({ error: r.error, details: r.details });
    } catch {
      setRefusal({ error: UNREACHABLE });
    }
    setAsking(false);
    setBooking(false);
  }

  const rests = preview ? (['debtors', 'creditors'] as const).filter((s) => preview.check[s].restCents !== 0) : [];
  const ready = preview !== null && problems.length === 0 && rests.every((s) => accepted[s]);
  const documents = preview ? [...preview.sales.map((i) => ({ ...i, side: 'Verkoop' })), ...preview.purchases.map((i) => ({ ...i, side: 'Inkoop' }))] : [];

  return (
    <div className="flex flex-col gap-6">
      {check.busy && <p className="text-sm text-muted-foreground" role="status">Alles wordt gecontroleerd...</p>}
      {check.failure && <FormError error={check.failure.error} details={check.failure.details} />}
      {check.failure && <div><Button type="button" variant="outline" onClick={onRetry}>Opnieuw controleren</Button></div>}

      {!check.busy && problems.length > 0 && (
        <Alert variant="destructive" data-testid="opening-problems">
          <AlertTitle>Dit moet nog worden aangepast</AlertTitle>
          <AlertDescription>
            {([1, 2, 3] as const).map((step) => {
              const list = problems.filter((p) => p.step === step);
              return list.length === 0 ? null : (
                <div key={step} className="mt-2">
                  <ul className="list-disc pl-5">{list.map((p, i) => <li key={`${p.key ?? ''}-${i}`}>{p.message}</li>)}</ul>
                  <Button type="button" variant="outline" size="sm" className="mt-1" onClick={() => goTo(step)}>Naar stap {step}: {STEP_NAMES[step]}</Button>
                </div>
              );
            })}
          </AlertDescription>
        </Alert>
      )}

      {preview && (
        <>
          <section className="flex flex-col gap-3" aria-labelledby="check-balance">
            <h3 id="check-balance" className="text-lg">Beginbalans per {formatDateNl(preview.startDate)}</h3>
            <Table data-testid="opening-check">
              <TableHeader>
                <TableRow>
                  <TableHead><span className="sr-only">Rekening</span></TableHead>
                  <TableHead className="text-right">Beginbalans (EUR)</TableHead>
                  <TableHead className="text-right">Facturen (EUR)</TableHead>
                  <TableHead className="text-right">Zonder factuur (EUR)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {([['debtors', 'Debiteuren', 1], ['creditors', 'Crediteuren', -1]] as const).map(([side, name, sign]) => {
                  const c = preview.check[side];
                  const shown = (cents: number) => (cents === 0 ? 0 : sign * cents);
                  return (
                    <TableRow key={side} data-testid={`check-${side}`}>
                      <TableCell>{name}</TableCell>
                      <TableCell className="text-right"><Money cents={shown(c.balanceCents)} bare /></TableCell>
                      <TableCell className="text-right"><Money cents={shown(c.documentsCents)} bare /></TableCell>
                      <TableCell className="text-right font-semibold"><Money cents={shown(c.restCents)} bare /></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <p className="text-sm" data-testid="check-balance-total">Balanstotaal: debet {formatEuro(preview.check.debitCents)}, credit {formatEuro(preview.check.creditCents)}.</p>
          </section>

          {problems.length === 0 && rests.length > 0 && (
            <fieldset className="flex flex-col gap-3 border-t border-rule pt-4 text-sm" data-testid="opening-rest">
              <legend className="sr-only">Bedragen zonder factuur</legend>
              <p>Niet alles op {rests.length === 2 ? 'Debiteuren en Crediteuren' : rests[0] === 'debtors' ? 'Debiteuren' : 'Crediteuren'} hoort bij een factuur. Mist er een factuur of klopt een openstaand bedrag niet, pas dat dan eerst aan. Je kunt dit na het boeken niet meer aanvullen.</p>
              {rests.map((s) => {
                const cents = preview.check[s].restCents;
                return (
                  <label key={s} className="flex cursor-pointer items-start gap-3">
                    <Choice type="checkbox" className="mt-0.5 size-4 shrink-0 accent-foreground" checked={accepted[s]} onChange={(e) => setAccepted((a) => ({ ...a, [s]: e.target.checked }))} />
                    <span>{formatEuro(Math.abs(cents))} {cents > 0 ? 'debet' : 'credit'} op {s === 'debtors' ? 'Debiteuren' : 'Crediteuren'} heeft geen factuur. Dat klopt, laat het zo staan.</span>
                  </label>
                );
              })}
            </fieldset>
          )}

          <section className="flex flex-col gap-3 border-t border-rule pt-4" aria-labelledby="check-documents">
            <h3 id="check-documents" className="text-lg">Openstaande facturen</h3>
            <Table data-testid="opening-documents">
              <TableHeader>
                <TableRow>
                  <TableHead className="@max-xl/main:hidden">Soort</TableHead>
                  <TableHead>Nummer</TableHead>
                  <TableHead>Contact</TableHead>
                  <TableHead className="@max-2xl/main:hidden">Datum</TableHead>
                  <TableHead className="@max-2xl/main:hidden">Vervalt</TableHead>
                  <TableHead className="text-right">Nog open (EUR)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {documents.length === 0 && <TableRow><TableCell colSpan={6} className="text-muted-foreground">Geen openstaande facturen.</TableCell></TableRow>}
                {documents.map((d) => (
                  <TableRow key={d.key}>
                    <TableCell className="@max-xl/main:hidden">{d.side}</TableCell>
                    <TableCell className="whitespace-normal">{d.number}</TableCell>
                    <TableCell className="whitespace-normal">
                      {d.contactName}
                      <span className="block text-xs text-muted-foreground">{d.existingContactName ? `Bestaand contact: ${d.existingContactName}` : 'Nieuw contact'}</span>
                    </TableCell>
                    <TableCell className="@max-2xl/main:hidden">{formatDateNl(d.date)}</TableCell>
                    <TableCell className="@max-2xl/main:hidden">{d.dueDate ? formatDateNl(d.dueDate) : '-'}</TableCell>
                    <TableCell className="text-right"><Money cents={d.openCents} bare /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>

          {preview.warnings.length > 0 && (
            <Alert data-testid="opening-warnings">
              <AlertTitle>Let op</AlertTitle>
              <AlertDescription><ul className="list-disc pl-5">{preview.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription>
            </Alert>
          )}

          <section className="flex flex-col gap-3 border-t border-rule pt-5">
            <Alert data-testid="opening-final">
              <AlertTitle>Dit kan niet ongedaan worden gemaakt</AlertTitle>
              <AlertDescription>
                De beginbalans en de openstaande facturen zijn daarna alleen-lezen. Vóór {formatDateNl(preview.startDate)} kun je niets meer boeken, en een auditfile importeren kan niet meer. Een fout in een saldo verbeter je met een memoriaalboeking, behalve bij een bankrekening: dat saldo kan niet meer worden verbeterd, ook niet als je de bankrekening pas later toevoegt. Vergelijk het dus eerst met je bankafschrift.
              </AlertDescription>
            </Alert>
            {refusal && <FormError error={refusal.error} details={refusal.details} />}
            {!asking && <div><Button type="button" disabled={!ready || booking} onClick={() => setAsking(true)} data-testid="opening-confirm">Beginbalans boeken</Button></div>}
            {asking && (
              <div role="alertdialog" aria-label="Beginbalans bevestigen" className="flex flex-wrap items-center gap-2.5 border-y border-rule py-4">
                <span className="text-sm">De beginbalans per {formatDateNl(preview.startDate)} met {documents.length} {documents.length === 1 ? 'factuur' : 'facturen'} nu boeken?</span>
                <Button type="button" disabled={booking} onClick={() => void book()}>{booking ? 'Bezig...' : 'Ja, boeken'}</Button>
                <Button type="button" variant="outline" disabled={booking} onClick={() => setAsking(false)}>Annuleren</Button>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
