'use client';

import { useState } from 'react';
import { BankMark } from '@/components/bank-mark';
import { Choice } from '@/components/ui/choice';
import { BANK_GUIDES, type BankId, guideFor } from '@/core/bank-guides';
import { GuideSteps } from './guide';

const BANKS: { value: string; name: string; bank: BankId | null }[] = [
  ...(Object.keys(BANK_GUIDES) as BankId[]).map((id) => ({ value: id, name: BANK_GUIDES[id].name, bank: id })),
  { value: 'other', name: 'Andere bank', bank: null },
];

/** Before the first account: which bank, and then how to download there. Nothing is saved. */
export function BankChoice() {
  const [value, setValue] = useState('');
  const chosen = BANKS.find((b) => b.value === value);
  return (
    <div className="flex flex-col gap-4">
      <fieldset>
        <legend className="mb-2 font-semibold">Welke bank heb je?</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {BANKS.map((b) => (
            <label
              key={b.value}
              className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-field p-2 transition-colors hover:bg-muted has-checked:border-foreground has-checked:bg-muted has-checked:ring-1 has-checked:ring-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-foreground"
            >
              <Choice type="radio" name="bank" value={b.value} className="sr-only" checked={value === b.value} onChange={() => setValue(b.value)} />
              <BankMark bank={b.bank} />
              <span className="min-w-0 text-sm font-semibold">{b.name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {chosen && <GuideSteps guide={guideFor(chosen.bank, null)} />}
    </div>
  );
}
