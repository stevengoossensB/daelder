'use client';

import * as React from 'react';
import { useEarlyInput } from './early-input';

/** A native checkbox or radio button that keeps a choice made before the page was active. */
function Choice({ ref, ...props }: React.ComponentProps<'input'> & { type: 'checkbox' | 'radio' }) {
  return <input ref={useEarlyInput(ref, props)} {...props} />;
}

export { Choice };
