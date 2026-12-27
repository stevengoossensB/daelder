/** Totals at the right of a document: hairlines between the rows, a double line under the large total. */
export function Totals({ children, ...props }: React.ComponentProps<'dl'>) {
  return <dl className="ml-auto w-full max-w-xs" {...props}>{children}</dl>;
}

export function TotalRow({ label, total = false, testId, children }: { label: string; total?: boolean; testId?: string; children: React.ReactNode }) {
  return (
    <div className={total ? 'flex items-baseline justify-between gap-4 mt-1 border-t border-b-3 border-t-rule border-b-rule [border-bottom-style:double] py-2' : 'flex justify-between gap-4 py-1.5 [&>dt]:text-muted-foreground'}>
      <dt className={total ? 'font-bold' : undefined}>{label}</dt>
      <dd className={total ? 'condensed text-[2.625rem] leading-[3.125rem] font-semibold tracking-tight tabular-nums' : 'tabular-nums'} data-testid={testId}>{children}</dd>
    </div>
  );
}
