'use client';

import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { ActionResult } from '@/lib/action';
import { SettingsSection } from '../instellingen/section';
import { revokeOtherSessionsAction, revokeSessionAction } from './actions';
import { Row } from './row';

export interface SessionRow {
  id: string;
  current: boolean;
  device: string;
  ipAddress: string | null;
  signedInOn: string;
  expiresOn: string;
}

export function SessionsSection({ sessions, mail }: { sessions: SessionRow[]; mail: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function run(action: () => Promise<ActionResult>) {
    setError(null);
    start(async () => {
      const r = await action();
      if (!r.ok) setError(r.error);
    });
  }

  return (
    <SettingsSection title="Ingelogde apparaten" description="Zie je iets dat je niet herkent, log dat apparaat dan uit.">
      <div className="flex flex-col gap-3">
        <ul className="border-t border-rule">
          {sessions.map((s) => (
            <Row
              key={s.id}
              testId="session-row"
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {s.device}
                  {s.current && <Badge variant="secondary">Dit apparaat</Badge>}
                </span>
              }
              facts={
                <>
                  {s.ipAddress && <span>IP-adres {s.ipAddress}</span>}
                  <span>Ingelogd op {s.signedInOn}</span>
                  <span>Verloopt op {s.expiresOn}</span>
                </>
              }
              action={
                !s.current && (
                  <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => run(() => revokeSessionAction(s.id))}>
                    Uitloggen
                  </Button>
                )
              }
            />
          ))}
        </ul>
        <FormError error={error} />
        {sessions.some((s) => !s.current) && (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">Gekoppelde apps blijven gekoppeld; die ontkoppel je hieronder bij Gekoppelde apps.{mail ? ' Ook onthouden apparaten vragen daarna weer om een code.' : ''}</p>
            <Button type="button" variant="outline" disabled={pending} onClick={() => run(revokeOtherSessionsAction)}>
              Alle andere uitloggen
            </Button>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
