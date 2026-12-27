'use client';

import { Field, FieldSheet } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Button, ButtonGroup } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { equalShares, formatSharePercentage, FULL_SHARE_PPM, MAX_PARTNERS, parseSharePercentage } from '@/core/partners';

/** A partner as typed in a form; `id` only for a partner that already exists. */
export interface PartnerRow {
  key: string;
  id?: string;
  name: string;
  percentage: string;
}

let added = 0;
const newRow = (): PartnerRow => ({ key: `new-${++added}`, name: '', percentage: '0' });

/** Name and share of the result per partner, with the total and a button to divide equally. */
export function PartnerFields({ rows, onChange, canRemove }: { rows: PartnerRow[]; onChange: (rows: PartnerRow[]) => void; canRemove: (row: PartnerRow) => boolean }) {
  const shares = rows.map((r) => parseSharePercentage(r.percentage));
  const total = shares.every((s) => s !== null) ? shares.reduce<number>((a, s) => a + s!, 0) : null;
  const set = (key: string, change: Partial<PartnerRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...change } : r)));

  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="partner-fields">
      {rows.map((r, i) => (
        <div key={r.key} className="flex flex-wrap items-center gap-2.5" data-testid="partner-row">
          <FieldSheet className="flex-[1_1_18rem]">
            <Field label={`Naam vennoot ${i + 1}`} htmlFor={`partner-name-${i}`} className="flex-[2_1_11rem]">
              <Input id={`partner-name-${i}`} value={r.name} maxLength={100} onChange={(e) => set(r.key, { name: e.target.value })} />
            </Field>
            <Field label={`Aandeel vennoot ${i + 1} (%)`} htmlFor={`partner-share-${i}`} className="flex-[1_1_10rem]">
              <Input id={`partner-share-${i}`} value={r.percentage} inputMode="decimal" onChange={(e) => set(r.key, { percentage: e.target.value })} />
            </Field>
          </FieldSheet>
          {canRemove(r) && (
            <Button type="button" variant="remove" className="ml-auto" aria-label={`Vennoot ${i + 1} verwijderen`} onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>
              <RemoveIcon className="size-4.5" /> Verwijderen
            </Button>
          )}
        </div>
      ))}
      <p role="status" data-testid="partner-total" className={total === FULL_SHARE_PPM ? undefined : 'font-semibold text-destructive'}>
        {total === null
          ? 'Vul van elke vennoot een percentage in.'
          : total === FULL_SHARE_PPM
            ? 'Samen 100%.'
            : `Samen ${formatSharePercentage(total)}%; dat moet precies 100% zijn.`}
      </p>
      {shares.includes(0) && <p data-testid="partner-zero-hint">0% is bedoeld voor een vennoot die is uitgetreden. Wie nog meedoet, mag je niet blijvend van alle winst uitsluiten, ook niet met drie of meer vennoten: de hele vof kan dan ongeldig zijn. Een klein percentage mag wel.</p>}
      <ButtonGroup className="self-start">
        {rows.length < MAX_PARTNERS && (
          <Button type="button" variant="outline" onClick={() => onChange([...rows, newRow()])}>
            Vennoot toevoegen
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            const equal = equalShares(rows.length);
            onChange(rows.map((r, i) => ({ ...r, percentage: formatSharePercentage(equal[i]!) })));
          }}
        >
          Gelijk verdelen
        </Button>
      </ButtonGroup>
    </div>
  );
}
