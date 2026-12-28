/** Between the passkey, the first choice, and the other way. */
export function OrDivider({ children }: { children: React.ReactNode }) {
  return (
    <div className="my-5 flex w-full max-w-sm items-center gap-3 text-base text-muted-foreground">
      <span className="h-px flex-1 bg-rule" aria-hidden />
      {children}
      <span className="h-px flex-1 bg-rule" aria-hidden />
    </div>
  );
}
