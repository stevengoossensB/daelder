'use client';

import { useState, useTransition } from 'react';
import { startExport } from '@/app/(app)/rapporten/export/actions';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import type { ExportKind } from '@/services/export';

/** Makes one file and downloads it; an error, such as what is still missing, shows below the button. */
export function DownloadExport({ kind, year, label, disabled, variant = 'outline' }: { kind: ExportKind; year: number; label: string; disabled?: boolean; variant?: 'default' | 'outline' }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          type="button"
          variant={variant}
          disabled={disabled || pending}
          onClick={() => {
            setError(null);
            run(async () => {
              const r = await startExport(kind, year, crypto.randomUUID());
              if (r.ok) window.location.assign(r.data.downloadUrl);
              else setError(r.error);
            });
          }}
        >
          {pending ? 'Bezig...' : label}
        </Button>
      </div>
      <FormError error={error} />
    </div>
  );
}
