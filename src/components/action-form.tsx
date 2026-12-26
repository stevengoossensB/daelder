'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { FormError, FormSuccess } from '@/components/form-bits';
import { ReadOnly } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import type { ActionResult, ErrorDetail } from '@/lib/action';
import type { Action } from '@/services/permissions';

/** What a form action gives back: another page to go to, or a message to show here. */
export interface FormOutcome {
  href?: string;
  message?: string;
}

/** A form around a server action: it shows the error or the message, and goes to the page the action names. */
export function ActionForm({
  action,
  needs,
  submit,
  testId,
  variant,
  className = 'flex flex-col gap-5 text-sm',
  keepValues = false,
  children,
}: {
  action: (form: FormData) => Promise<ActionResult<FormOutcome>>;
  /** What the form does; who may not do it sees the fields without the button. */
  needs: Action;
  submit: string;
  testId?: string;
  variant?: 'default' | 'outline';
  className?: string;
  /** For a form that edits something: what was typed stays after saving. */
  keepValues?: boolean;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const allowed = useCan()(needs);
  const [error, setError] = useState<{ text: string; details?: ErrorDetail[] } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, run] = useTransition();

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const element = e.currentTarget;
    const form = new FormData(element);
    setError(null);
    setMessage(null);
    run(async () => {
      const r = await action(form);
      if (!r.ok) return setError({ text: r.error, details: r.details });
      if (r.data.href) return router.push(r.data.href);
      if (!keepValues) element.reset();
      setMessage(r.data.message ?? null);
      router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className={className} data-testid={testId}>
      <ReadOnly when={!allowed}>{children}</ReadOnly>
      <FormError error={error?.text ?? null} details={error?.details} />
      <FormSuccess message={message} />
      {allowed && (
        <div>
          <Button type="submit" variant={variant} disabled={pending}>
            {pending ? 'Bezig...' : submit}
          </Button>
        </div>
      )}
    </form>
  );
}
