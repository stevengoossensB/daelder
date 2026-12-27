'use client';

import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { SettingsSection } from '../instellingen/section';
import { revokeClientAction } from './actions';
import { ConfirmBox } from './confirm-box';
import { Row } from './row';

export interface ClientRow {
  clientId: string;
  administrationId: string | null;
  administrationName: string | null;
  name: string;
  canWrite: boolean;
  connectedOn: string;
  lastUsedOn: string | null;
}

const keyOf = (c: ClientRow) => `${c.clientId} ${c.administrationId ?? ''}`;

export function ClientsSection({ clients }: { clients: ClientRow[] }) {
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function disconnect(c: ClientRow) {
    setError(null);
    start(async () => {
      const r = await revokeClientAction(c.clientId, c.administrationId);
      if (r.ok) setAsking(null);
      else setError(r.error);
    });
  }

  return (
    <SettingsSection title="Gekoppelde apps" description="Programma's en AI-assistenten die via MCP bij je boekhouding kunnen.">
      <div className="flex flex-col gap-3">
        {clients.length === 0 ? (
          <p className="border-t border-rule pt-3 text-muted-foreground">Er zijn geen apps gekoppeld.</p>
        ) : (
          <ul className="border-t border-rule">
            {clients.map((c) => (
              <Row
                key={keyOf(c)}
                testId="client-row"
                title={c.name}
                facts={
                  <>
                    <span>{c.administrationName ?? 'Administratie waar je geen toegang meer toe hebt'}</span>
                    <span>{c.canWrite ? 'Lezen en wijzigen' : 'Lezen'}</span>
                    <span>Gekoppeld op {c.connectedOn}</span>
                    {c.lastUsedOn && <span>Laatst gebruikt op {c.lastUsedOn}</span>}
                    {/* The app chooses its own name, so show what identifies it too. */}
                    {c.clientId !== c.name && <span className="w-full text-xs">{c.clientId}</span>}
                  </>
                }
                action={
                  <Button type="button" variant="remove" size="sm" disabled={pending} onClick={() => setAsking(keyOf(c))}>
                    <RemoveIcon className="size-4.5" /> Ontkoppelen
                  </Button>
                }
              >
                {asking === keyOf(c) && (
                  <ConfirmBox
                    testId="confirm-disconnect"
                    question={`"${c.name}" ontkoppelen? De app kan daarna niet meer bij deze administratie.`}
                    confirmLabel="Ja, ontkoppelen"
                    pending={pending}
                    onConfirm={() => disconnect(c)}
                    onCancel={() => setAsking(null)}
                  />
                )}
              </Row>
            ))}
          </ul>
        )}
        <FormError error={error} />
      </div>
    </SettingsSection>
  );
}
