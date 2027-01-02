'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { Field, FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { vatQuarterLabel } from '@/components/vat-correction';
import { CorrectionEntries, TermNotice, bookings, netVatText } from '@/components/vat-correction-list';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import type { VatQuarter } from '@/services/closing';
import type { CorrectionChoice, QuarterRef } from '@/services/vat-corrections';
import { closeQuarterAction, previewQuarterAction } from './actions';
import { ClosingWarnings } from './close-buttons';
import { type QuarterFigures, ReturnFigures, ReturnParts } from './return-figures';

type Waiting = VatQuarter['waitingCorrections'][number];

const nothingToDeclareText = (g: Waiting) => `De correcties op ${vatQuarterLabel(g)} (${bookings(g.entries.length)}) veranderen geen bedrag in een aangifte. Ze tellen na het afsluiten als verwerkt.`;
const supplementText = (g: Waiting) =>
  `Dat is meer dan EUR 1.000, dus er gaat niets van mee in deze aangifte. Je kunt dit kwartaal gewoon afsluiten. Er is een suppletie over ${vatQuarterLabel(g)} nodig, uiterlijk ${formatDateNl(g.supplementDueDate!)}, of eerder als je de fout eerder zag.`;

/** While the quarter cannot be closed there is nothing to choose yet: one line per corrected quarter. */
function WaitingLine({ group: g }: { group: Waiting }) {
  if (g.verdict === 'nothing_to_declare') return <li>{nothingToDeclareText(g)}</li>;
  return (
    <li>
      Correcties op {vatQuarterLabel(g)} ({bookings(g.entries.length)}): per saldo {netVatText(g.netVatCents)}. {g.verdict === 'may_join' ? 'Bij het afsluiten vraagt Daelder of ze meegaan in deze aangifte.' : supplementText(g)}
      <TermNotice text={g.termNotice} />
    </li>
  );
}

/** The corrections on one earlier quarter, with the choice when there is one (B251). No choice is made beforehand. */
function WaitingGroup({ group: g, closing, answer, missing, onAnswer }: { group: Waiting; closing: number; answer: boolean | undefined; missing: boolean; onAnswer: (include: boolean) => void }) {
  const id = `${closing}-${g.year}-${g.quarter}`;
  const testId = `waiting-${g.year}-${g.quarter}`;
  if (g.verdict === 'nothing_to_declare') return <p data-testid={testId}>{nothingToDeclareText(g)}</p>;
  const options = [
    { include: true, label: 'Meenemen in deze aangifte', text: 'Ze gaan allemaal mee, in de rubrieken waar ze normaal staan.' },
    { include: false, label: 'Niet meenemen', text: 'Ze blijven open staan. Je maakt er een suppletie van, of je neemt ze mee bij het volgende kwartaal.' },
  ];
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <h3 className="font-semibold">Correcties op {vatQuarterLabel(g)}</h3>
      <CorrectionEntries entries={g.entries} along />
      <p className="font-semibold">Per saldo {netVatText(g.netVatCents)}.</p>
      <TermNotice text={g.termNotice} />
      {g.verdict === 'supplement' ? (
        <p>
          {supplementText(g)}{' '}
          <Link className="underline underline-offset-4" href={`/rapporten/periodes?jaar=${g.year}#kwartaal-${g.quarter}`}>
            Naar {vatQuarterLabel(g)}
          </Link>
        </p>
      ) : (
        <fieldset className="flex flex-col gap-1" aria-describedby={missing ? `missing-${id}` : undefined}>
          <legend className="mb-1 font-medium">Gaan de correcties op {vatQuarterLabel(g)} mee in de aangifte over kwartaal {closing}?</legend>
          {options.map((o) => (
            <label key={o.label} className="flex min-h-11 items-start gap-3 py-1.5">
              <Choice
                type="radio"
                name={`corrections-${id}`}
                value={o.include ? 'yes' : 'no'}
                checked={answer === o.include}
                onChange={() => onAnswer(o.include)}
                className="mt-1 size-4 shrink-0 accent-primary"
                aria-label={o.label}
                aria-describedby={`corrections-${id}-${o.include}`}
              />
              <span className="flex flex-col">
                <span className="font-semibold">{o.label}</span>
                <span id={`corrections-${id}-${o.include}`} className="text-muted-foreground">{o.text}</span>
              </span>
            </label>
          ))}
          {missing && (
            <p id={`missing-${id}`} className="font-semibold text-destructive">
              Kies hier nog of de correcties op {vatQuarterLabel(g)} meegaan.
            </p>
          )}
        </fieldset>
      )}
    </div>
  );
}

interface Props {
  year: number;
  quarter: number;
  /** The return without the corrections that need a choice. */
  figures: QuarterFigures;
  waiting: readonly Waiting[];
  /** Nothing holds up closing, apart from the choices. */
  canClose: boolean;
  /** Whether this user may close it. */
  mayClose: boolean;
  warnings: readonly string[];
  /** What to look at before closing. */
  children: React.ReactNode;
}

/** A quarter without a return: what closing would file, the question about corrections on earlier quarters (B251), and closing it. */
export function OpenQuarter({ year, quarter, figures, waiting, canClose, mayClose, warnings, children }: Props) {
  const router = useRouter();
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const [preview, setPreview] = useState<{ of: string; figures: QuarterFigures } | null>(null);
  const [undecided, setUndecided] = useState<QuarterRef[]>([]);
  const [asking, setAsking] = useState(false);
  const [filedOn, setFiledOn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const [computing, compute] = useTransition();

  const answerFor = (g: Waiting) => answers[vatQuarterLabel(g)];
  const toChoose = waiting.filter((g) => g.choiceNeeded);
  const choices: CorrectionChoice[] = toChoose.flatMap((g) => {
    const include = answerFor(g);
    return include === undefined ? [] : [{ year: g.year, quarter: g.quarter, include }];
  });
  const complete = choices.length === toChoose.length;
  const included = choices.some((c) => c.include) ? JSON.stringify(choices) : null;
  // A preview holds for these choices and these bookings: both can change while the page is open.
  const wanted = included && included + JSON.stringify([figures, waiting]);
  const shown = wanted === null ? figures : preview?.of === wanted ? preview.figures : null;
  const ready = canClose && complete && shown !== null;

  useEffect(() => {
    if (included === null || wanted === null) return;
    let outdated = false;
    compute(async () => {
      const r = await previewQuarterAction(year, quarter, JSON.parse(included) as CorrectionChoice[]);
      if (outdated) return;
      if (r.ok) setPreview({ of: wanted, figures: r.data });
      else {
        setError(r.error);
        // What is open has changed since the page was shown.
        router.refresh();
      }
    });
    return () => {
      outdated = true;
    };
  }, [included, wanted, year, quarter, router]);

  function answer(g: Waiting, include: boolean) {
    setError(null);
    setAsking(false);
    setAnswers((a) => ({ ...a, [vatQuarterLabel(g)]: include }));
  }

  function close() {
    setError(null);
    setUndecided([]);
    run(async () => {
      const r = await closeQuarterAction(year, quarter, filedOn || null, choices);
      if (r.ok) {
        setAsking(false);
        router.refresh();
        return;
      }
      setError(r.error);
      if (r.undecided) {
        setUndecided(r.undecided);
        setAsking(false);
        router.refresh();
      }
    });
  }

  const payableCents = shown?.payableCents ?? 0;
  const names = (groups: readonly Waiting[]) => new Intl.ListFormat('nl').format(groups.map(vatQuarterLabel));
  const along = toChoose.filter((g) => answerFor(g));
  const left = waiting.filter((g) => g.verdict === 'supplement' || (g.choiceNeeded && answerFor(g) === false));
  const choosing = canClose && mayClose;

  return (
    <>
      <div className={shown === null ? 'opacity-50' : undefined} aria-busy={shown === null}>
        <ReturnFigures quarter={quarter} figures={shown ?? figures} />
      </div>
      {children}
      {waiting.length > 0 && (
        <div className="mt-3 flex flex-col gap-4 text-sm" data-testid={`waiting-corrections-${quarter}`}>
          {choosing ? (
            waiting.map((g) => (
              <WaitingGroup
                key={vatQuarterLabel(g)}
                group={g}
                closing={quarter}
                answer={answerFor(g)}
                missing={answerFor(g) === undefined && undecided.some((u) => u.year === g.year && u.quarter === g.quarter)}
                onAnswer={(include) => answer(g, include)}
              />
            ))
          ) : (
            <ul className="list-disc pl-5 text-muted-foreground">
              {waiting.map((g) => <WaitingLine key={vatQuarterLabel(g)} group={g} />)}
            </ul>
          )}
          {choosing && along.length > 0 && shown && <ReturnParts quarter={quarter} figures={shown} />}
          <p role="status" className="text-muted-foreground empty:hidden">{computing ? 'De aangifte wordt opnieuw berekend...' : ''}</p>
        </div>
      )}
      {mayClose && (
        <div className="flex flex-col gap-2">
          {!asking && (
            <div>
              {/* Solid only when it can be done: one main action on the screen. */}
              <Button
                type="button"
                variant={ready ? 'default' : 'outline'}
                disabled={!ready || pending}
                onClick={() => setAsking(true)}
                aria-describedby={canClose && !complete ? `choose-first-${quarter}` : undefined}
                data-testid={`close-quarter-${quarter}`}
              >
                Kwartaal afsluiten
              </Button>
            </div>
          )}
          {canClose && !complete && (
            <p id={`choose-first-${quarter}`} className="text-sm text-muted-foreground" data-testid={`choose-first-${quarter}`}>
              Kies eerst of de correcties op {names(toChoose.filter((g) => answerFor(g) === undefined))} meegaan.
            </p>
          )}
          {asking && shown && (
            <div role="alertdialog" aria-label={`Kwartaal ${quarter} afsluiten`} className="flex flex-col gap-3 border-y border-rule py-4" data-testid={`close-quarter-confirm-${quarter}`}>
              <p className="text-sm">
                Kwartaal {quarter} {year} afsluiten? De aangifte ({payableCents < 0 ? 'terug te vragen' : 'te betalen'}: {formatEuro(Math.abs(payableCents))}) wordt vastgelegd, de afsluitpost wordt geboekt en het kwartaal gaat op slot voor boekingen met btw. Dit kan in de app niet ongedaan worden gemaakt.
              </p>
              {(along.length > 0 || left.length > 0) && (
                <p className="text-sm">
                  {along.length > 0 && `De correcties op ${names(along)} gaan mee. `}
                  {left.length > 0 && `De correcties op ${names(left)} gaan niet mee en blijven open staan.`}
                </p>
              )}
              <ClosingWarnings items={warnings} testId={`close-quarter-warning-${quarter}`} />
              <Field label="Aangifte gedaan op (optioneel)" htmlFor={`filed-${quarter}`} className="w-full max-w-64">
                <Input id={`filed-${quarter}`} type="date" value={filedOn} onChange={(e) => setFiledOn(e.target.value)} />
              </Field>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button type="button" disabled={pending || !ready} onClick={close}>
                  Ja, kwartaal afsluiten
                </Button>
                <Button type="button" variant="outline" onClick={() => setAsking(false)}>
                  Annuleren
                </Button>
              </div>
            </div>
          )}
          <FormError error={error} />
        </div>
      )}
    </>
  );
}
