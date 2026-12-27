'use client';

import * as React from 'react';
import { cn } from 'cn';
import { CONTROL } from './control';
import { useEarlyInput } from './early-input';

/** A native select in the style of Input; works with getByLabel and needs no popup. */
function NativeSelect({ className, children, ref, ...props }: React.ComponentProps<'select'>) {
  return (
    <select
      ref={useEarlyInput(ref, props)}
      data-slot="native-select"
      className={cn(
        CONTROL,
        'h-10.5 cursor-pointer appearance-none truncate bg-(image:--chevron) bg-size-[0.9375rem] bg-origin-content bg-position-[right_-1.375rem_center] bg-no-repeat pr-8 dark:[&>option]:bg-background in-data-[slot=field]:h-8.5 in-data-[slot=field]:pb-1.5',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export { NativeSelect };
