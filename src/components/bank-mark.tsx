import { cn } from 'cn';
import { BankIcon } from '@/components/icons';
import type { BankId } from '@/core/bank-guides';

// Our own tiles, not the logos: those are trademarks. A colour that fits the bank and its short name,
// each pair with at least 4.5:1 contrast. The same in light and dark.
const MARKS: Record<BankId, { short: string; className: string }> = {
  abnamro: { short: 'ABN', className: 'bg-[#00665e] text-white' },
  asn: { short: 'ASN', className: 'bg-[#3d6b21] text-white' },
  bunq: { short: 'bunq', className: 'bg-[#141414] text-white' },
  ing: { short: 'ING', className: 'bg-[#ff6200] text-[#141414]' },
  knab: { short: 'Knab', className: 'bg-[#8fdcd3] text-[#141414]' },
  rabobank: { short: 'Rabo', className: 'bg-[#000f9f] text-white' },
  regiobank: { short: 'Regio', className: 'bg-[#f5c400] text-[#141414]' },
  sns: { short: 'SNS', className: 'bg-[#6a2c91] text-white' },
  triodos: { short: 'Trio', className: 'bg-[#0b4f6c] text-white' },
};

/** A square that shows at a glance which bank; decoration next to the name of the bank or the account. */
export function BankMark({ bank }: { bank: BankId | null }) {
  const mark = bank ? MARKS[bank] : null;
  return (
    <span
      aria-hidden
      data-testid="bank-mark"
      data-bank={bank ?? 'other'}
      className={cn('flex size-10 shrink-0 items-center justify-center rounded-lg text-xs leading-none font-bold ring-1 ring-foreground/15 ring-inset select-none', mark ? mark.className : 'bg-muted text-foreground')}
    >
      {mark ? mark.short : <BankIcon />}
    </span>
  );
}
