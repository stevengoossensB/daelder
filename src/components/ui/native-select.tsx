'use client';

import * as React from 'react';
import { cn } from 'cn';
import { useEarlyInput } from './early-input';

/** A native select in the style of Input; works with getByLabel and needs no popup. */
function NativeSelect({ className, children, ref, ...props }: React.ComponentProps<'select'>) {
  return (
    <select
      ref={useEarlyInput(ref, props)}
      data-slot="native-select"
      className={cn(
        'h-10 w-full min-w-0 rounded-lg border border-input bg-transparent px-2 py-1 text-base transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 md:text-sm dark:[&>option]:bg-background',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export { NativeSelect };
