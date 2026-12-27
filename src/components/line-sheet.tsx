import { PlusIcon } from '@/components/icons';
import { cn } from 'cn';

/** A table whose cells are fields (the lines of an invoice, receipt or journal entry), with what follows it on the same sheet. */
export function LineSheet({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="line-sheet" className={cn('overflow-clip rounded-lg border border-input bg-field', className)} {...props} />;
}

/** The last row of the lines: adds one more. */
export function AddLineButton({ children, ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className="flex min-h-11 w-full cursor-pointer items-center gap-2 px-3 text-left text-sm font-semibold hover:bg-field-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground disabled:pointer-events-none disabled:text-muted-foreground"
      {...props}
    >
      <PlusIcon className="size-4.5 text-muted-foreground" /> {children}
    </button>
  );
}

/** The foot of the sheet, with the totals at the right. */
export function LineSheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('border-t bg-field-off px-3 pt-2 pb-4', className)} {...props} />;
}
