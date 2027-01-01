import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonGroup } from '@/components/ui/button';
import type { QuarterRef } from '@/services/vat-corrections';

/** What the screens say about a booking that corrects a VAT quarter whose return is closed (B250, B254). */

export const vatQuarterLabel = ({ year, quarter }: QuarterRef): string => `Q${quarter} ${year}`;

/** Where the VAT of a correction goes, and what decides how it is declared (B251). */
export const CORRECTION_LIMIT_TEXT = 'De btw telt in het eerste kwartaal dat nog niet is afgesloten. Tot en met EUR 1.000 btw in totaal mag een correctie mee in de volgende aangifte; daarboven is een suppletie nodig.';

const KINDS = {
  booking: { subject: 'Deze boeking', nothing: 'Er is nu niets geboekt.', confirm: 'Boeken als correctie' },
  reversal: { subject: 'De tegenboeking', nothing: 'Er is nu niets tegengeboekt.', confirm: 'Tegenboeken als correctie' },
  invoice: { subject: 'Deze factuur', nothing: 'Er is nu niets definitief gemaakt.', confirm: 'Definitief maken als correctie' },
};
export type CorrectionKind = keyof typeof KINDS;

/** The question itself, for a place that has its own frame around it. `titleId` names that frame. */
export function CorrectionQuestionBody({ quarter, kind, pending, onConfirm, onCancel, titleId }: { quarter: QuarterRef; kind: CorrectionKind; pending: boolean; onConfirm: () => void; onCancel: () => void; titleId?: string }) {
  const { subject, nothing, confirm } = KINDS[kind];
  return (
    <>
      <p id={titleId} className="font-semibold">De btw-aangifte over {vatQuarterLabel(quarter)} is al afgesloten. {nothing}</p>
      <p>
        {subject} wordt een correctie op die aangifte. De btw telt in het eerste kwartaal dat nog niet is afgesloten. Of de correctie mee kan in de volgende aangifte of dat er een suppletie nodig is, zie je bij het afsluiten van dat kwartaal: tot en met EUR 1.000 btw in totaal mag ze mee.
      </p>
      <div className="flex flex-wrap items-center gap-2.5">
        <ButtonGroup>
          <Button type="button" variant="outline" className="max-md:h-12" onClick={onConfirm} disabled={pending}>{confirm}</Button>
          <Button type="button" variant="outline" className="max-md:h-12" onClick={onCancel}>Annuleren</Button>
        </ButtonGroup>
      </div>
    </>
  );
}

/** Asked after the service refused to book a correction without a confirmation. */
export function CorrectionQuestion(props: Omit<React.ComponentProps<typeof CorrectionQuestionBody>, 'titleId'>) {
  return (
    <Alert data-testid="confirm-vat-correction" role="alert">
      <AlertDescription className="flex flex-col gap-3">
        <CorrectionQuestionBody {...props} />
      </AlertDescription>
    </Alert>
  );
}

/** Before booking, when the screen knows it already: the button that books then confirms it. */
export function CorrectionNotice({ quarter }: { quarter: QuarterRef }) {
  return (
    <Alert data-testid="vat-correction-notice" role="note">
      <AlertDescription>
        De btw-aangifte over {vatQuarterLabel(quarter)} is al afgesloten. Als je dit boekt, wordt het een correctie op die aangifte. {CORRECTION_LIMIT_TEXT}
      </AlertDescription>
    </Alert>
  );
}

/** On what was reversed: how its VAT went out of a closed return (B254). */
export function ReversedAsCorrection({ quarter }: { quarter: QuarterRef }) {
  return <p data-testid="reversed-as-correction">Tegengeboekt als correctie op de btw-aangifte over {vatQuarterLabel(quarter)}.</p>;
}

/** On what is booked. */
export function CorrectionNote({ quarter }: { quarter: QuarterRef }) {
  return (
    <Alert data-testid="vat-correction-note" role="note">
      <AlertDescription>Correctie op de btw-aangifte over {vatQuarterLabel(quarter)}</AlertDescription>
    </Alert>
  );
}
