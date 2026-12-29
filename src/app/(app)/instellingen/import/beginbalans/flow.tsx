'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { type NumberingSuggestion, continueNumbering } from '@/core/opening-balance';
import { formatDateNl } from '@/core/sales-invoice';
import type { OpeningBalanceResult, OpeningBalanceSetup } from '@/services/opening-balance';
import { checkOpeningBalance } from './actions';
import { BalanceStep } from './balance-step';
import { type CheckState, CheckStep, UNREACHABLE } from './check-step';
import { InvoiceStep } from './invoice-step';
import { type FlowState, type Problem, type Step, emptyState, filledRows, loadState, saveState, startOf, toInput, toProblem } from './state';

const STEPS: Record<Step, string> = { 1: 'Beginbalans', 2: 'Openstaande verkoopfacturen', 3: 'Openstaande inkoopfacturen', 4: 'Controleren en boeken' };
const noSubscription = () => () => {};

/** What was typed earlier is in the browser, so the form starts there and not on the server. */
export function OpeningBalanceFlow(props: { administrationId: string; setup: OpeningBalanceSetup }) {
  const ready = useSyncExternalStore(noSubscription, () => true, () => false);
  if (!ready) return <p className="text-sm text-muted-foreground" role="status">Laden...</p>;
  return <Flow key={props.administrationId} {...props} />;
}

function Flow({ administrationId, setup }: { administrationId: string; setup: OpeningBalanceSetup }) {
  const router = useRouter();
  const [state, setState] = useState<FlowState>(() => {
    const saved = loadState(administrationId);
    if (!saved || !setup.startYears.includes(saved.startYear)) return emptyState(setup.suggestedStartYear);
    // The check belongs to the step before it: it runs when the last step is opened.
    return saved.step === 4 ? { ...saved, step: 3 } : saved;
  });
  const [checked, setChecked] = useState<CheckState>({ busy: false, preview: null, failure: null });
  const [problems, setProblems] = useState<Problem[]>([]);
  const [done, setDone] = useState<{ result: OpeningBalanceResult; numbering: NumberingSuggestion | null } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const runs = useRef(0);

  useEffect(() => {
    if (!done && !setup.blocker) saveState(administrationId, state);
  }, [administrationId, state, done, setup.blocker]);

  async function check() {
    const run = ++runs.current;
    const { input, problems: typed } = toInput(state, setup.accounts);
    if (typed.length > 0) {
      setProblems(typed);
      setChecked({ busy: false, preview: null, failure: null });
      return;
    }
    setChecked({ busy: true, preview: null, failure: null });
    try {
      const r = await checkOpeningBalance(input);
      // Something was changed and checked again in the meantime.
      if (run !== runs.current) return;
      setProblems(r.ok ? r.data.problems.map((p) => toProblem(p, state)) : []);
      setChecked({ busy: false, preview: r.ok ? r.data : null, failure: r.ok ? null : { error: r.error, details: r.details } });
    } catch {
      if (run === runs.current) setChecked({ busy: false, preview: null, failure: { error: UNREACHABLE } });
    }
  }

  function goTo(step: Step) {
    setState((s) => ({ ...s, step }));
    if (step === 4) void check();
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'start' });
    });
  }

  function finish(result: OpeningBalanceResult) {
    saveState(administrationId, null);
    setDone({ result, numbering: continueNumbering(filledRows(state.sales).map((r) => ({ number: r.invoiceNumber.trim(), date: r.invoiceDate })), startOf(state)) });
    router.refresh();
  }

  if (done) return <Done {...done} />;
  if (setup.blocker) {
    return (
      <Alert data-testid="opening-blocker">
        <AlertTitle>Beginnen met een beginbalans kan niet meer</AlertTitle>
        <AlertDescription>{setup.blocker} Een fout in een saldo verbeter je met een memoriaalboeking. Alleen het saldo van een bankrekening kan niet meer worden verbeterd.</AlertDescription>
      </Alert>
    );
  }

  const { step } = state;
  const common = { state, setState, setup, problems: problems.filter((p) => p.step === step) };
  return (
    <div className="flex flex-col gap-6" data-testid="opening-flow">
      <nav aria-label="Stappen">
        <ol className="grid gap-x-4 gap-y-1 text-sm @2xl/main:grid-cols-4">
          {([1, 2, 3, 4] as const).map((n) => (
            <li key={n} className="border-t border-rule pt-2 has-aria-[current]:border-t-3 has-aria-[current]:pt-1.5">
              <button type="button" aria-current={n === step ? 'step' : undefined} onClick={() => goTo(n)} className="min-h-8 text-left text-muted-foreground underline-offset-4 hover:underline aria-[current]:font-semibold aria-[current]:text-foreground">
                {n}. {STEPS[n]}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <div className="flex flex-col gap-5">
        <div>
          <p className="text-sm text-muted-foreground">Stap {step} van 4</p>
          <h2 ref={heading} tabIndex={-1} className="scroll-mt-4 text-xl font-semibold outline-none">{STEPS[step]}</h2>
        </div>
        {step === 1 && <BalanceStep {...common} />}
        {(step === 2 || step === 3) && <InvoiceStep key={step} side={step === 2 ? 'sales' : 'purchases'} {...common} />}
        {step === 4 && <CheckStep state={state} setup={setup} problems={problems} check={checked} onRetry={() => void check()} goTo={goTo} onDone={finish} />}
      </div>
      <div className="flex flex-wrap items-center gap-2.5 border-t border-rule pt-5">
        {step < 4 && <Button type="button" onClick={() => goTo((step + 1) as Step)}>Verder</Button>}
        {step > 1 && <Button type="button" variant="outline" onClick={() => goTo((step - 1) as Step)}>Terug</Button>}
        <p className="text-sm text-muted-foreground">Wat je invult blijft bewaard zolang dit tabblad open is.</p>
      </div>
    </div>
  );
}

function Done({ result, numbering }: { result: OpeningBalanceResult; numbering: NumberingSuggestion | null }) {
  return (
    <div className="flex flex-col gap-6">
      <Alert data-testid="opening-result">
        <AlertTitle>De beginbalans per {formatDateNl(result.startDate)} is geboekt</AlertTitle>
        <AlertDescription>
          <ul className="list-disc pl-5">
            <li>{result.salesInvoices} openstaande verkoopfacturen en {result.purchaseDocuments} openstaande inkoopfacturen</li>
            <li>{result.contactsCreated} nieuwe contacten, {result.contactsMatched} bestaande contacten herkend</li>
            <li>Start van de boekhouding: {formatDateNl(result.startDate)}</li>
          </ul>
          {result.warnings.length > 0 && <ul className="mt-2 list-disc pl-5">{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </AlertDescription>
      </Alert>
      <section className="flex flex-col gap-3 text-sm">
        <h2 className="text-lg">Hierna</h2>
        <ul className="flex list-disc flex-col gap-2 pl-5">
          {numbering && (
            <li data-testid="numbering-suggestion">
              Laatste factuurnummer uit je vorige pakket, van de facturen die je hebt ingevuld: <strong>{numbering.last}</strong>.{' '}
              {numbering.format ? (
                <>
                  Wil je zo doornummeren, zet dan bij <Link className="underline underline-offset-4" href="/instellingen">Instellingen</Link> het nummerformaat op <code>{numbering.format}</code> en het eerstvolgende nummer op {numbering.nextValue}. Je eerste factuur krijgt dan nummer {numbering.nextNumber}. Heb je vanaf {formatDateNl(result.startDate)} al facturen verstuurd, begin dan na het laatste nummer daarvan.
                </>
              ) : (
                <>Zo&apos;n nummer kan Daelder niet voortzetten. Kies bij <Link className="underline underline-offset-4" href="/instellingen">Instellingen</Link> een nieuwe reeks met nummers die je nog niet hebt gebruikt.</>
              )}
            </li>
          )}
          <li>Voeg bij <Link className="underline underline-offset-4" href="/bank">Bank</Link> je bankafschriften toe vanaf {formatDateNl(result.startDate)}. Betalingen koppel je daar aan de openstaande facturen.</li>
          <li>Facturen en bonnen vanaf {formatDateNl(result.startDate)} die nog in je vorige pakket staan, boek je in Daelder opnieuw.</li>
          <li><Link className="underline underline-offset-4" href={`/rapporten/balans?datum=${result.startDate}`}>Bekijk de balans per {formatDateNl(result.startDate)}</Link></li>
        </ul>
      </section>
    </div>
  );
}
