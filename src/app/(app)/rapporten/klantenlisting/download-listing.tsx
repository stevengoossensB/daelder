'use client';

import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { startIntervatExport } from '../export/actions';

export function DownloadListing({ year, disabled, hint }: { year: number; disabled: boolean; hint: string | null }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  return (
    <div className="mt-6 flex flex-col gap-2">
      <div>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || pending}
          onClick={() => {
            setError(null);
            run(async () => {
              const r = await startIntervatExport('intervat_client_listing', { year }, crypto.randomUUID());
              if (r.ok) window.location.assign(r.data.downloadUrl);
              else setError(r.error);
            });
          }}
        >
          Bestand voor Intervat (xml)
        </Button>
      </div>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      <FormError error={error} />
    </div>
  );
}
