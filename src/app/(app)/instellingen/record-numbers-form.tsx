'use client';

import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import type { RecordKind } from '@/core/record-number';
import type { RecordNumberingState } from '@/services/record-numbers';
import { numberExistingRecords, saveRecordNumbering } from './actions';
import { SettingsSection } from './section';

const WORDS: Record<RecordKind, { one: string; many: string; number: string; numbers: string }> = {
  customer: { one: 'klant', many: 'klanten', number: 'klantnummer', numbers: 'Klantnummers' },
  product: { one: 'product', many: 'producten', number: 'productnummer', numbers: 'Productnummers' },
};

function KindForm({ kind, initial }: { kind: RecordKind; initial: RecordNumberingState }) {
  const [state, setState] = useState(initial);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [prefix, setPrefix] = useState(initial.prefix);
  const [start, setStart] = useState(initial.start);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const w = WORDS[kind];
  const missing = state.withoutNumber;

  function run(action: () => ReturnType<typeof saveRecordNumbering>, message: string) {
    setError(null);
    setSaved(null);
    startTransition(async () => {
      const r = await action();
      if (!r.ok) return setError(r.error);
      setState(r.data);
      setSaved(message);
    });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveRecordNumbering({ kind, enabled, prefix, start }), `${w.numbers} opgeslagen.`);
      }}
      className="flex flex-col gap-3"
      data-testid={`${kind}-numbering`}
    >
      <label htmlFor={`${kind}-enabled`} className="flex items-center gap-2">
        <Choice id={`${kind}-enabled`} type="checkbox" className="size-4 shrink-0 accent-primary" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Nieuwe {w.many} krijgen een nummer
      </label>
      {enabled && (
        <FieldSheet>
          <Field label="Voorvoegsel" htmlFor={`${kind}-prefix`} className="flex-[1_1_9rem]" hint="Mag leeg zijn."><Input id={`${kind}-prefix`} value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={10} /></Field>
          <Field label="Eerste nummer" htmlFor={`${kind}-start`} className="flex-[2_1_14rem]" hint="Nullen vooraan bepalen de lengte. Na een wijziging telt de nummering vanaf hier verder."><Input id={`${kind}-start`} value={start} onChange={(e) => setStart(e.target.value)} inputMode="numeric" maxLength={9} /></Field>
        </FieldSheet>
      )}
      {state.nextNumber && (
        <p className="text-sm">
          Volgend {w.number}: <span className="font-semibold tabular-nums" data-testid={`next-${kind}-number`}>{state.nextNumber}</span>
        </p>
      )}
      <FormError error={error} />
      <FormSuccess message={saved} />
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" variant="outline" disabled={pending}>{w.numbers} opslaan</Button>
        {state.enabled && missing > 0 && (
          <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => numberExistingRecords(kind), missing === 1 ? `1 ${w.one} heeft nu een nummer.` : `${missing} ${w.many} hebben nu een nummer.`)}>
            {missing === 1 ? `1 ${w.one} zonder nummer nummeren` : `${missing} ${w.many} zonder nummer nummeren`}
          </Button>
        )}
      </div>
    </form>
  );
}

export function RecordNumbersForm({ numbering }: { numbering: Record<RecordKind, RecordNumberingState> }) {
  return (
    <SettingsSection title="Klant- en productnummers" description="Een vast nummer om op te zoeken. Je kunt bij een klant of product ook zelf een nummer invullen; wat al in gebruik is, slaat de nummering over.">
      <div className="flex flex-col gap-8">
        <KindForm kind="customer" initial={numbering.customer} />
        <KindForm kind="product" initial={numbering.product} />
      </div>
    </SettingsSection>
  );
}
