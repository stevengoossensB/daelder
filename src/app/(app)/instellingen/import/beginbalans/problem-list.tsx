import { Alert, AlertDescription } from '@/components/ui/alert';
import type { Problem } from './state';

/** What the last check found in this step. */
export function ProblemList({ problems }: { problems: Problem[] }) {
  if (problems.length === 0) return null;
  return (
    <Alert variant="destructive" data-testid="step-problems">
      <AlertDescription>
        <ul className="list-disc pl-5">{problems.map((p, i) => <li key={`${p.key ?? ''}-${i}`}>{p.message}</li>)}</ul>
      </AlertDescription>
    </Alert>
  );
}
