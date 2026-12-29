'use client';

import { CameraIcon, UploadIcon } from 'lucide-react';
import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { useEarlyInput } from '@/components/ui/early-input';
import { type UploadedDocument, uploadDocument, uploadDocumentOfMany } from './actions';

const MAX_BYTES = 20 * 1024 * 1024;
const TOO_LARGE = 'Het bestand is groter dan 20 MB.';

/** One file of several. */
interface Item {
  name: string;
  state: 'waiting' | 'busy' | 'done' | 'refused';
  document?: UploadedDocument;
  error?: string;
}

/** What became of all of them, so that a refused one in a long list is not missed. */
function summary(items: readonly Item[]): string {
  const refused = items.filter((i) => i.state === 'refused').length;
  const known = items.filter((i) => i.document?.duplicate).length;
  const made = items.length - refused - known;
  const parts = [made > 0 && (made === 1 ? '1 concept gemaakt' : `${made} concepten gemaakt`), known > 0 && `${known} al eerder geüpload`, refused > 0 && `${refused} niet geüpload`];
  return `Klaar: ${parts.filter(Boolean).join(', ')}.`;
}

const formOf = (file: File) => {
  const data = new FormData();
  data.set('file', file);
  return data;
};

/** `readLater`: several files wait for a reading with a limit on the cost (BE83). */
export function UploadArea({ readLater = false }: { readLater?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const [pending, start] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileRef = useEarlyInput(fileInput, {});
  const cameraRef = useEarlyInput(cameraInput, {});

  // Another page of the app is fine, but closing or reloading the tab loses the files that still wait.
  const uploadingMany = pending && items.length > 0;
  useEffect(() => {
    if (!uploadingMany) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploadingMany]);

  function upload(list: FileList | null) {
    // A copy: the browser empties the list when the input is cleared.
    const files = Array.from(list ?? []);
    if (files.length === 0 || pending) return;
    setError(null);
    setItems([]);
    if (files.length === 1) uploadOne(files[0]!);
    else uploadMany(files);
  }

  function uploadOne(file: File) {
    if (file.size > MAX_BYTES) return setError(TOO_LARGE);
    start(async () => {
      const r = await uploadDocument(formOf(file));
      if (r && !r.ok) setError(r.error);
    });
  }

  /** One after the other, so that each request stays within the limit for one file. */
  function uploadMany(files: File[]) {
    const results: Item[] = files.map((f) => ({ name: f.name, state: 'waiting' }));
    const show = (i: number, item: Omit<Item, 'name'>) => {
      results[i] = { name: files[i]!.name, ...item };
      setItems([...results]);
    };
    // Before the transition: what is set inside it shows only after its first wait.
    show(0, { state: 'busy' });
    start(async () => {
      for (const [i, file] of files.entries()) {
        if (file.size > MAX_BYTES) {
          show(i, { state: 'refused', error: TOO_LARGE });
          continue;
        }
        show(i, { state: 'busy' });
        try {
          const r = await uploadDocumentOfMany(formOf(file), readLater);
          if (r.ok) show(i, { state: 'done', document: r.data });
          else {
            show(i, { state: 'refused', error: r.error });
            if (r.code === 'rate_limited') {
              for (let j = i + 1; j < files.length; j++) show(j, { state: 'refused', error: 'Niet geüpload: er zijn te veel bestanden achter elkaar geüpload.' });
              return;
            }
          }
        } catch (e) {
          // Signed out, or another administration in another tab: Next.js goes to that page.
          unstable_rethrow(e);
          show(i, { state: 'refused', error: 'Het uploaden is mislukt. Controleer de verbinding en probeer dit bestand opnieuw.' });
        }
      }
    });
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    upload(e.target.files);
    e.target.value = '';
  }

  const finished = items.filter((i) => i.state === 'done' || i.state === 'refused').length;
  const hint = !pending
    ? 'Sleep bonnen of facturen hierheen: pdf, foto of e-factuur (UBL), maximaal 20 MB per bestand.'
    : uploadingMany
      ? `Bezig met uploaden${readLater ? '' : ' en uitlezen'}: ${finished} van ${items.length} klaar. Laat dit tabblad open tot alles klaar is.`
      : 'Bezig met uploaden en uitlezen...';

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
          upload(e.dataTransfer.files);
        }}
        className={`flex flex-wrap items-center gap-x-4 gap-y-3 border border-dashed px-4 py-3 transition-colors ${dragging ? 'border-rule bg-muted' : 'border-input'}`}
      >
        <UploadIcon className="size-5 text-muted-foreground max-md:hidden" aria-hidden />
        <p className="min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground">{hint}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={pending} onClick={() => fileInput.current?.click()}>Bestanden kiezen</Button>
          <Button type="button" variant="outline" className="md:hidden" disabled={pending} onClick={() => cameraInput.current?.click()}><CameraIcon /> Foto maken</Button>
        </div>
        <input ref={fileRef} data-testid="upload-input" aria-label="Bestanden uploaden" className="sr-only" type="file" multiple accept="application/pdf,image/*,.xml,application/xml,text/xml" onChange={onPick} disabled={pending} />
        <input ref={cameraRef} data-testid="camera-input" aria-label="Foto maken" className="sr-only" type="file" accept="image/*" capture="environment" onChange={onPick} disabled={pending} tabIndex={-1} />
      </div>
      <FormError error={error} />
      <p role="status" className="text-sm font-medium empty:hidden" data-testid="upload-summary">{!pending && items.length > 0 && summary(items)}</p>
      {items.length > 0 && (
        <ul className="flex flex-col divide-y border text-sm" data-testid="upload-results">
          {items.map((item, i) => (
            <li key={`${item.name}-${i}`} data-testid="upload-result" data-state={item.document?.duplicate ? 'duplicate' : item.state} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2">
              <span className="min-w-0 font-medium break-all">{item.name}</span>
              {item.state === 'waiting' && <span className="text-muted-foreground">Wacht</span>}
              {item.state === 'busy' && <span className="text-muted-foreground">Bezig...</span>}
              {item.state === 'refused' && <span className="text-destructive">{item.error}</span>}
              {item.document && (
                <span>
                  {item.document.duplicate ? 'Was al geüpload' : 'Concept gemaakt'}.
                  {/* Not before all are done: until then the link would wait for the file that is being uploaded. */}
                  {!pending && <> <Link className="underline underline-offset-4" href={`/inkoop/${item.document.id}`} aria-label={`${item.name} bekijken`}>Bekijken</Link></>}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
