import { Alert, AlertDescription } from '@/components/ui/alert';
import { cn } from 'cn';
import { Label } from '@/components/ui/label';
import type { ErrorDetail } from '@/lib/action';

/**
 * One field: a cell with its label inside. Without a FieldSheet around it, it has its own border.
 * What is not a single input, select or textarea (checkboxes, a group of buttons) does not go in a Field.
 */
export function Field({ label, htmlFor, hint, children, className }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div
      data-slot="field"
      className={cn(
        'relative flex min-w-0 flex-col rounded-lg border border-input bg-field transition-colors has-[:is(input,select,textarea):hover]:bg-field-hover has-[:is(input,select,textarea):disabled]:bg-field-off has-[:is(input,select,textarea):focus]:bg-field-focus has-[:is(input,select,textarea):focus]:outline-2 has-[:is(input,select,textarea):focus]:-outline-offset-2 has-[:is(input,select,textarea):focus]:outline-foreground has-aria-invalid:outline-2 has-aria-invalid:-outline-offset-2 has-aria-invalid:outline-destructive',
        // In a sheet: hairlines at the right and below, cut off by the sheet at its edges.
        'in-data-[slot=field-sheet]:grow in-data-[slot=field-sheet]:rounded-none in-data-[slot=field-sheet]:border-0 in-data-[slot=field-sheet]:shadow-[1px_0_0_var(--border),0_1px_0_var(--border)]',
        className,
      )}
    >
      <Label htmlFor={htmlFor} className="px-3 pt-2 text-xs">{label}</Label>
      {children}
      {hint && <p className="px-3 pb-2 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Fields that belong together, joined into one sheet with hairlines between them. */
export function FieldSheet({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-sheet" className={cn('flex flex-wrap gap-px overflow-clip rounded-lg border border-input bg-field', className)} {...props} />;
}

export function FormError({ error, details }: { error: string | null; details?: ErrorDetail[] }) {
  if (!error) return null;
  return (
    <Alert variant="destructive" data-testid="form-error">
      <AlertDescription>
        <p>{error}</p>
        {details && details.length > 0 && (
          <ul className="mt-1 list-disc pl-5">
            {details.map((d, i) => (
              <li key={`${d.code ?? ''}-${i}`}>{d.message}</li>
            ))}
          </ul>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function FormSuccess({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="text-sm text-success" data-testid="form-success" role="status">
      {message}
    </p>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
