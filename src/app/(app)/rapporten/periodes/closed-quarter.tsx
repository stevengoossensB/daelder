import Link from 'next/link';
import { Money } from '@/components/money';
import { vatQuarterLabel } from '@/components/vat-correction';
import { CorrectionEntries, TermNotice, bookings, netVatText } from '@/components/vat-correction-list';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { today } from '@/core/today';
import type { VatQuarter } from '@/services/closing';
import { SetFiledOnButton } from './close-buttons';
import { MakeSupplement } from './make-supplement';
import { ReturnParts } from './return-figures';
import { PAY_LATER, SupplementFigures, differenceLabel } from './supplement-figures';

type Supplement = VatQuarter['supplements'][number];

/** What happens to the corrections that are open on a quarter (B251, B252). */
function OpenStatus({ open, supplement }: { open: NonNullable<VatQuarter['openCorrections']>; supplement: VatQuarter['supplement'] }) {
  const joins = open.joinsQuarter ? vatQuarterLabel(open.joinsQuarter) : 'het volgende kwartaal';
  if (open.verdict === 'nothing_to_declare') return <p>Er verandert geen bedrag in een aangifte. Ze tellen als verwerkt zodra je {joins} afsluit.</p>;
  if (open.verdict === 'supplement') {
    return (
      <p>
        <span className="font-semibold text-warning">Suppletie nodig, uiterlijk {formatDateNl(open.supplementDueDate!)}.</span> De termijn is acht weken en loopt vanaf de dag dat je de fout zag. Was dat voordat je de eerste correctie boekte, dan is de uiterste dag ook eerder.
      </p>
    );
  }
  return (
    <>
      <p>
        <span className="font-semibold">Kan mee in de aangifte van {joins}.</span> Bij het afsluiten van dat kwartaal kies je of ze meegaan. Je kunt er ook een suppletie van maken.
      </p>
      {supplement?.filedBefore?.byObjection && (
        <p>
          <span className="font-semibold text-warning">Let op.</span> Over dit kwartaal is al een suppletie ingediend. De Belastingdienst zegt dat je een ingediende suppletie wijzigt met een bezwaar, en ook dat een klein bedrag mee mag in de volgende aangifte.
        </p>
      )}
    </>
  );
}

function OpenCorrections({ d, mayMake }: { d: VatQuarter; mayMake: boolean }) {
  const open = d.openCorrections;
  if (!open) return null;
  return (
    <section className="mt-3 flex flex-col gap-2 text-sm" aria-labelledby={`open-corrections-heading-${d.quarter}`} data-testid={`open-corrections-${d.quarter}`}>
      <h3 id={`open-corrections-heading-${d.quarter}`} className="font-semibold">Open correcties op deze aangifte</h3>
      <CorrectionEntries entries={open.entries} />
      <p className="font-semibold">Per saldo {netVatText(open.netVatCents)}.</p>
      <TermNotice text={open.termNotice} />
      <OpenStatus open={open} supplement={d.supplement} />
      {mayMake && d.supplement && <MakeSupplement year={d.year} quarter={d.quarter} supplement={d.supplement} today={today()} />}
    </section>
  );
}

/** 3b as filed and as it should be, for the letter (B253). */
function Rubric3b({ d }: { d: VatQuarter }) {
  if (!d.rubric3b) return null;
  const { filed, correct } = d.rubric3b;
  const same = filed.roundedCents === correct.roundedCents;
  const amount = (a: typeof filed) => (
    <>
      <Money cents={a.roundedCents} />
      {a.exactCents !== a.roundedCents && <span className="block text-xs text-muted-foreground">exact {formatEuro(a.exactCents)}</span>}
    </>
  );
  return (
    <section className="mt-3 flex flex-col gap-2 text-sm" aria-labelledby={`rubric-3b-heading-${d.quarter}`} data-testid={`rubric-3b-${d.quarter}`}>
      <h3 id={`rubric-3b-heading-${d.quarter}`} className="font-semibold">Rubriek 3b, voor de brief</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt>Zoals aangegeven</dt>
        <dd className="text-right" data-testid="rubric-3b-filed">{amount(filed)}</dd>
        <dt>Zoals het moet zijn</dt>
        <dd className="text-right" data-testid="rubric-3b-correct">{amount(correct)}</dd>
      </dl>
      <p>
        {same
          ? 'De correcties op rubriek 3b heffen elkaar op. Een brief is alleen nodig als je er al een hebt gestuurd met een ander bedrag.'
          : 'Stuur een brief met deze bedragen aan het Central Liaison Office van de Belastingdienst. Daelder maakt die brief niet en houdt niet bij of je hem hebt verstuurd. Dit verschil komt nooit in een latere aangifte.'}
      </p>
    </section>
  );
}

function ClosedSupplement({ d, s, maySetFiledOn }: { d: VatQuarter; s: Supplement; maySetFiledOn: boolean }) {
  const id = `${d.quarter}-${s.supplementNo}`;
  return (
    <section className="mt-3 flex flex-col gap-2 text-sm" aria-labelledby={`supplement-heading-${id}`} data-testid={`supplement-${id}`}>
      <h3 id={`supplement-heading-${id}`} className="font-semibold">Suppletie {s.supplementNo}</h3>
      <p className="text-muted-foreground">
        Afgesloten op {formatDateNl(s.closedAt.slice(0, 10))}; {s.filedOn ? `ingediend op ${formatDateNl(s.filedOn)}` : `nog niet ingediend, uiterlijk ${formatDateNl(s.dueDate)}`}.
      </p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4">
        <dt className="font-medium">{differenceLabel(s.payableCents)}</dt>
        <dd className="text-right font-medium" data-testid={`supplement-payable-${id}`}><Money cents={Math.abs(s.payableCents)} /></dd>
      </dl>
      {s.payableCents > 0 && <p>{PAY_LATER}</p>}
      <TermNotice text={s.termNotice} />
      {!s.filedOn && maySetFiledOn && <SetFiledOnButton vatReturnId={s.vatReturnId} what="suppletie" id={`supplement-${id}`} />}
      <h4 className="mt-2">Verwerkte correcties</h4>
      <CorrectionEntries entries={s.corrections.entries} />
      {/* Open until it is filed: these are what goes on the form. */}
      <details open={!s.filedOn}>
        <summary className="cursor-pointer py-2 font-semibold">Cijfers voor het formulier</summary>
        <SupplementFigures quarter={d} figures={s} asOf={s.filedOn ? undefined : today()} />
      </details>
      {s.journalEntryId && (
        <Link className="inline-flex min-h-10 items-center self-start underline underline-offset-4" href={`/rapporten/journaal?q=${encodeURIComponent(`Btw-suppletie ${vatQuarterLabel(d)}`)}`}>
          Boeking in het journaal
        </Link>
      )}
    </section>
  );
}

/** Everything about corrections on a closed quarter, and the corrections on earlier quarters that went along in its return. */
export function ClosedQuarter({ d, mayMakeSupplement, maySetFiledOn }: { d: VatQuarter; mayMakeSupplement: boolean; maySetFiledOn: boolean }) {
  return (
    <>
      {d.includedCorrections.length > 0 && (
        <div className="flex flex-col gap-2 text-sm" data-testid={`included-corrections-${d.quarter}`}>
          {d.includedCorrections.map((g) => (
            <p key={vatQuarterLabel(g)}>
              Verwerkt bij deze aangifte: correcties op {vatQuarterLabel(g)} ({bookings(g.entries.length)}), per saldo {netVatText(g.netVatCents)}.
            </p>
          ))}
          {/* A correction on 3b alone adds nothing to this return. */}
          {d.includedCorrections.some((g) => g.rubrics.some((r) => r.rubric !== '3b')) && <ReturnParts quarter={d.quarter} figures={d} />}
        </div>
      )}
      <OpenCorrections d={d} mayMake={mayMakeSupplement} />
      <Rubric3b d={d} />
      {d.supplements.map((s) => <ClosedSupplement key={s.vatReturnId} d={d} s={s} maySetFiledOn={maySetFiledOn} />)}
    </>
  );
}
