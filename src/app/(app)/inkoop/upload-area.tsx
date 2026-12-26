'use client';

import { CameraIcon, UploadIcon } from 'lucide-react';
import { useRef, useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { useEarlyInput } from '@/components/ui/early-input';
import { uploadDocument } from './actions';

const MAX_BYTES = 20 * 1024 * 1024;

/** `ubl`: a Belgian administration also takes an electronic invoice (BE29). */
export function UploadArea({ ubl = false }: { ubl?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pending, start] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileRef = useEarlyInput(fileInput, {});
  const cameraRef = useEarlyInput(cameraInput, {});

  function upload(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.size > MAX_BYTES) return setError('Het bestand is groter dan 20 MB.');
    const data = new FormData();
    data.set('file', file);
    start(async () => {
      const r = await uploadDocument(data);
      if (r && !r.ok) setError(r.error);
    });
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    upload(e.target.files?.[0]);
    e.target.value = '';
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        data-testid="upload-area"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          upload(e.dataTransfer.files[0]);
        }}
        className={`flex flex-wrap items-center gap-x-4 gap-y-3 border border-dashed px-4 py-3 transition-colors ${dragging ? 'border-rule bg-muted' : 'border-input'}`}
      >
        <UploadIcon className="size-5 text-muted-foreground max-md:hidden" aria-hidden />
        <p className="min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground">{pending ? 'Bezig met uploaden en uitlezen...' : `Sleep een bon of factuur hierheen (pdf${ubl ? ', e-factuur in UBL' : ''} of foto, maximaal 20 MB).`}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={pending} onClick={() => fileInput.current?.click()}>Bestand kiezen</Button>
          <Button type="button" variant="outline" className="md:hidden" disabled={pending} onClick={() => cameraInput.current?.click()}><CameraIcon /> Foto maken</Button>
        </div>
        <input ref={fileRef} data-testid="upload-input" aria-label="Bestand uploaden" className="sr-only" type="file" accept={`application/pdf,image/*${ubl ? ',.xml,application/xml,text/xml' : ''}`} onChange={onPick} disabled={pending} />
        <input ref={cameraRef} data-testid="camera-input" aria-label="Foto maken" className="sr-only" type="file" accept="image/*" capture="environment" onChange={onPick} disabled={pending} tabIndex={-1} />
      </div>
      <FormError error={error} />
    </div>
  );
}
