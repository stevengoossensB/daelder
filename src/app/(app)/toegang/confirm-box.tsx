import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

/** A question asked on the page itself before something is taken away. */
export function ConfirmBox({ testId, question, confirmLabel, pending, onConfirm, onCancel }: { testId: string; question: string; confirmLabel: string; pending: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Alert data-testid={testId}>
      <AlertDescription className="flex flex-col gap-3 wrap-anywhere">
        <p>{question}</p>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button type="button" variant="destructive" onClick={onConfirm} disabled={pending}>{confirmLabel}</Button>
          <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>Annuleren</Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
