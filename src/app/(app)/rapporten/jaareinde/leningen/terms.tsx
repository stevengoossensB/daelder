import { Field } from '@/components/form-bits';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';

export const METHOD_LABELS = { equal_instalments: 'Vaste termijnen', equal_capital: 'Vast kapitaal per termijn', at_end: 'Kapitaal op het einde', own: 'Aflossingsplan van de bank' } as const;

/** How a loan is repaid: the terms, or the schedule of the bank. For a new loan and for a new schedule. */
export function LoanTerms({ id }: { id: string }) {
  return (
    <>
      <Field label="Aflossing" htmlFor={`${id}-method`} hint="Heb je een aflossingsplan van de bank, neem dan dat: de bank rekent soms met dagen of een andere formule.">
        <NativeSelect id={`${id}-method`} name="method" defaultValue="equal_instalments">
          {Object.entries(METHOD_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </NativeSelect>
      </Field>
      <div className="grid gap-5 @2xl/main:grid-cols-2">
        <Field label="Rentevoet per jaar (%)" htmlFor={`${id}-rate`}><Input id={`${id}-rate`} name="rate" inputMode="decimal" className="text-right" /></Field>
        <Field label="Aantal termijnen" htmlFor={`${id}-count`}><Input id={`${id}-count`} name="count" inputMode="numeric" className="text-right" /></Field>
        <Field label="Een termijn per" htmlFor={`${id}-months`}>
          <NativeSelect id={`${id}-months`} name="monthsPer" defaultValue="1">
            <option value="1">Maand</option><option value="3">Kwartaal</option><option value="6">Half jaar</option><option value="12">Jaar</option>
          </NativeSelect>
        </Field>
        <Field label="Eerste vervaldag" htmlFor={`${id}-first`}><Input id={`${id}-first`} name="firstDueOn" type="date" /></Field>
      </div>
      <Field label="Aflossingsplan van de bank" htmlFor={`${id}-schedule`} hint="Alleen als je dat hierboven koos. Een regel per termijn: datum, kapitaal en rente, met een puntkomma of een tab ertussen. Kopiëren uit een rekenblad kan.">
        <Textarea id={`${id}-schedule`} name="schedule" rows={5} placeholder="31/01/2026;1.000,00;45,50" />
      </Field>
    </>
  );
}
