/** One passkey, device or app: facts at the left, its button at the right or below on a narrow screen. */
export function Row({ testId, title, facts, action, children }: { testId: string; title: React.ReactNode; facts: React.ReactNode; action?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li className="flex flex-col gap-3 border-b py-3" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-52 wrap-anywhere">
          <p className="font-semibold">{title}</p>
          <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">{facts}</p>
        </div>
        {action}
      </div>
      {children}
    </li>
  );
}
