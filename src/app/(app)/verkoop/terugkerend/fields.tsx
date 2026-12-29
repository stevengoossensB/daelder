import { Field } from '@/components/form-bits';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { formatEuro } from '@/core/money';
import { formatQuantity } from '@/core/sales-invoice';
import type { RecurringInvoice } from '@/services/recurring-invoices';

const plainEuro = (cents: number) => formatEuro(cents).replace('EUR ', '');

type Values = Pick<RecurringInvoice, 'intervalMonths' | 'nextDate' | 'endDate' | 'reference' | 'notes' | 'lines'>;

/** The fields of a recurring invoice. The product, VAT code and account of a line come from the invoice it was made from. */
export function RecurringFields({ v, vatNames }: { v: Values; vatNames: Map<string, string> }) {
  return (
    <>
      <div className="grid gap-4 @2xl/main:grid-cols-3">
        <Field label="Om de hoeveel maanden" htmlFor="intervalMonths" hint="1 is elke maand, 3 elk kwartaal, 12 elk jaar.">
          <Input id="intervalMonths" name="intervalMonths" inputMode="numeric" defaultValue={v.intervalMonths} />
        </Field>
        <Field label="Volgende datum" htmlFor="nextDate" hint="Ook de factuurdatum. De 31e wordt in een kortere maand de laatste dag.">
          <Input id="nextDate" name="nextDate" type="date" defaultValue={v.nextDate} />
        </Field>
        <Field label="Einddatum" htmlFor="endDate" hint="Mag leeg blijven.">
          <Input id="endDate" name="endDate" type="date" defaultValue={v.endDate ?? ''} />
        </Field>
      </div>
      <p className="text-muted-foreground">Met {'{maand}'}, {'{kwartaal}'} of {'{jaar}'} in een tekst komt daar telkens de juiste periode te staan. Haal een maand die er vast in staat dus weg.</p>
      {v.lines.map((l, i) => {
        const n = i + 1;
        return (
          <fieldset key={n} className="flex flex-col gap-4 border-t border-rule pt-4" data-testid="recurring-line">
            <legend className="sr-only">Regel {n}</legend>
            <input type="hidden" name={`product-${n}`} value={l.productId ?? ''} />
            <input type="hidden" name={`vat-${n}`} value={l.vatCodeId} />
            <input type="hidden" name={`account-${n}`} value={l.revenueAccountId} />
            <Field label={`Omschrijving regel ${n}`} htmlFor={`description-${n}`}>
              <Textarea id={`description-${n}`} name={`description-${n}`} maxLength={2000} defaultValue={l.description} />
            </Field>
            <div className="grid gap-4 @2xl/main:grid-cols-3">
              <Field label={`Aantal regel ${n}`} htmlFor={`quantity-${n}`}>
                <Input id={`quantity-${n}`} name={`quantity-${n}`} inputMode="decimal" defaultValue={formatQuantity(l.quantityMilli)} />
              </Field>
              <Field label={`Prijs regel ${n}`} htmlFor={`price-${n}`} hint={vatNames.get(l.vatCodeId)}>
                <Input id={`price-${n}`} name={`price-${n}`} inputMode="decimal" defaultValue={plainEuro(l.unitPriceCents)} />
              </Field>
              {v.lines.length > 1 && (
                <label className="flex items-center gap-2"><Choice type="checkbox" className="size-4 accent-primary" name={`drop-${n}`} value="1" /> Weglaten</label>
              )}
            </div>
          </fieldset>
        );
      })}
      <div className="grid gap-4 border-t border-rule pt-4 @2xl/main:grid-cols-2">
        <Field label="Referentie" htmlFor="reference"><Input id="reference" name="reference" maxLength={200} defaultValue={v.reference ?? ''} /></Field>
        <Field label="Notities op de factuur" htmlFor="notes"><Textarea id="notes" name="notes" maxLength={2000} defaultValue={v.notes ?? ''} /></Field>
      </div>
    </>
  );
}
