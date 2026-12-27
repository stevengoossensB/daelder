/**
 * The look of every input, select and textarea. On its own a control has its own border; inside a Field the
 * field draws the border and the focus, so that fields can be joined into one sheet (see form-bits.tsx).
 */
export const CONTROL =
  "w-full min-w-0 rounded-lg border border-input bg-field px-3 text-base text-foreground transition-[background-color,border-color] placeholder:text-muted-foreground hover:bg-field-hover focus:bg-field-focus focus:outline-2 focus:-outline-offset-2 focus:outline-foreground disabled:cursor-default disabled:bg-field-off disabled:text-foreground disabled:opacity-100 aria-invalid:border-destructive aria-invalid:outline-2 aria-invalid:-outline-offset-2 aria-invalid:outline-destructive md:text-sm in-data-[slot=field]:rounded-none in-data-[slot=field]:border-0 in-data-[slot=field]:bg-transparent in-data-[slot=field]:outline-none!"

/**
 * A control in a cell of a LineSheet (invoice, receipt, journal entry): the cell is the field. This is the
 * height below a visible label; where the lines form a table the screen adds `h-11 pb-0` at that width.
 */
export const LINE_CONTROL = "h-8.5 rounded-none border-0 bg-transparent pb-1.5"
