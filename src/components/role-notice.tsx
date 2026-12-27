'use client';

import Link from 'next/link';
import { useReadOnly } from '@/components/access-provider';
import { READ_ONLY_REFUSAL } from '@/services/permissions';

/** Shown where a form or button was left out because the role, or the state of the administration, does not allow it. */
export function RoleNotice({ back, children }: { back?: { href: string; label: string }; children?: React.ReactNode }) {
  const readOnly = useReadOnly();
  return (
    <p className="text-sm text-muted-foreground" data-testid="role-notice">
      {readOnly ? READ_ONLY_REFUSAL : (children ?? 'Je rol mag dit niet. Een eigenaar kan je rol wijzigen.')}
      {back && (
        <>
          {' '}
          <Link className="text-foreground underline underline-offset-4" href={back.href}>
            {back.label}
          </Link>
        </>
      )}
    </p>
  );
}

/** For a preparer, where the button that books or finalizes a finished draft was. */
export const READY_FOR_BOOKKEEPER = 'Klaar. Iemand met de rol Volledig of de eigenaar maakt dit definitief.';

/** Disables every field in it when `when`; otherwise it adds no markup at all. */
export function ReadOnly({ when, children }: { when: boolean; children: React.ReactNode }) {
  return when ? (
    <fieldset disabled className="contents">
      {children}
    </fieldset>
  ) : (
    children
  );
}
