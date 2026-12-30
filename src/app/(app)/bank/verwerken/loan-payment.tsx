'use client';

import { useState } from 'react';
import { Money } from '@/components/money';
import { Button } from '@/components/ui/button';
import { formatDateNl } from '@/core/sales-invoice';
import type { BankBookingInput } from '@/services/bank';
import type { LoanPaymentOption } from '@/services/belgium/loans';

type Option = { key: string; title: string; principalCents: number; interestCents: number; instalmentId: string | null; loan: LoanPaymentOption };

/** The instalment with its own interest; the rest of the payment is capital. An extra repayment has no interest. */
function optionsOf(amountCents: number, loans: LoanPaymentOption[]): Option[] {
  return loans.flatMap((loan) => {
    const out: Option[] = [];
    if (loan.next && loan.next.interestCents <= amountCents) {
      out.push({ key: `${loan.loanId}-next`, title: `${loan.name}, termijn van ${formatDateNl(loan.next.dueOn)}`, principalCents: amountCents - loan.next.interestCents, interestCents: loan.next.interestCents, instalmentId: loan.next.instalmentId, loan });
    }
    out.push({ key: `${loan.loanId}-extra`, title: `${loan.name}, extra aflossing`, principalCents: amountCents, interestCents: 0, instalmentId: null, loan });
    return out.filter((o) => o.principalCents <= loan.remainingCents);
  });
}

/** A payment to a lender, split into capital and interest from the loan register. Belgium only (BE94). */
export function LoanPayment({ amountCents, loans, busy, onBook }: { amountCents: number; loans: LoanPaymentOption[]; busy: boolean; onBook: (booking: BankBookingInput, label: string) => void }) {
  const options = optionsOf(amountCents, loans);
  const exact = options.filter((o) => o.instalmentId !== null && o.principalCents === o.loan.next!.principalCents);
  const [open, setOpen] = useState(false);
  if (options.length === 0) return null;
  const shown = open ? options : exact;
  return (
    <section className="flex flex-col gap-2 text-sm" aria-label="Aflossing van een lening" data-testid="loan-payment">
      {shown.length > 0 && <h2 className="text-sm font-semibold [font-stretch:normal]">{open ? 'Aflossing van welke lening?' : 'Past bij een lening'}</h2>}
      {shown.map((o) => (
        <div key={o.key} className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="loan-option">
          <span>
            {o.title}: kapitaal <Money cents={o.principalCents} />, rente <Money cents={o.interestCents} />
          </span>
          <Button type="button" variant="outline" className="max-md:h-12" disabled={busy} onClick={() => onBook({ type: 'loan_payment', loanId: o.loan.loanId, instalmentId: o.instalmentId, interestCents: o.interestCents }, 'Aflossing')}>
            Boek als aflossing
          </Button>
        </div>
      ))}
      <button type="button" className="cursor-pointer self-start text-muted-foreground underline underline-offset-4" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Toch geen aflossing' : exact.length > 0 ? 'Andere lening of extra aflossing' : 'Is dit een aflossing van een lening?'}
      </button>
    </section>
  );
}
