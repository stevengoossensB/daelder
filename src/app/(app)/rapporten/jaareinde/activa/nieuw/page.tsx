import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { formatEuro } from '@/core/money';
import { requireSessionCtx } from '@/lib/session';
import { getAssetForm } from '@/services/belgium/fixed-assets';
import { getBookkeepingCountry } from '@/services/country';
import { ReportHeader, formatDateNl } from '../../../shared';
import { createAssetAction } from '../actions';

export const metadata: Metadata = { title: 'Activum toevoegen' };

export default async function NieuwActivumPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const form = await getAssetForm(ctx);
  const chosen = form.sources.find((s) => s.purchaseDocumentId === sp.inkoop);
  return (
    <div className="max-w-2xl">
      <ReportHeader title="Activum toevoegen" description="Een investering die je over meer jaren afschrijft. Bedragen in EUR." />
      <ActionForm action={createAssetAction} needs="fixed_asset.create" submit="Toevoegen" testId="asset-form" className="flex flex-col gap-5 border-t border-rule pt-5 text-sm">
        <Field label="Naam" htmlFor="asset-name"><Input id="asset-name" name="name" maxLength={200} defaultValue={chosen?.description ?? ''} /></Field>
        <Field label="Inkoopstuk" htmlFor="asset-source" hint="Geboekte aankopen op een rekening van klasse 2 die nog niet volledig in het register staan.">
          <NativeSelect id="asset-source" name="source" defaultValue={chosen ? `${chosen.purchaseDocumentId}|${chosen.ledgerAccountId}` : ''}>
            <option value="">Geen: uit een vorige boekhouding</option>
            {form.sources.map((s) => <option key={`${s.purchaseDocumentId}|${s.ledgerAccountId}`} value={`${s.purchaseDocumentId}|${s.ledgerAccountId}`}>{`${formatDateNl(s.date)} ${s.label}: ${formatEuro(s.openCents)}`}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Rekening (alleen zonder inkoopstuk)" htmlFor="asset-account">
          <NativeSelect id="asset-account" name="account" defaultValue="">
            <option value="">Kies een rekening</option>
            {form.accounts.map((a) => <option key={a.id} value={a.id}>{`${a.code} ${a.name}`}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Aanschafwaarde" htmlFor="asset-cost" hint="Met de btw die je niet kan aftrekken. Leeg bij een inkoopstuk: het hele bedrag dat nog niet in het register staat."><Input id="asset-cost" name="cost" inputMode="decimal" className="max-w-56 text-right" /></Field>
        <Field label="Restwaarde (optioneel)" htmlFor="asset-residual" hint="Wat het op het einde nog waard is. Dat deel schrijf je niet af."><Input id="asset-residual" name="residual" inputMode="decimal" className="max-w-56 text-right" /></Field>
        <Field label="In gebruik vanaf" htmlFor="asset-date"><Input id="asset-date" name="inUseOn" type="date" defaultValue={chosen?.date ?? ''} className="max-w-56" /></Field>
        <div className="grid gap-5 @2xl/main:grid-cols-2">
          <Field label="Gebruiksduur in jaren" htmlFor="asset-years"><Input id="asset-years" name="years" inputMode="numeric" className="max-w-56 text-right" /></Field>
          <Field label="Of percentage per jaar" htmlFor="asset-rate"><Input id="asset-rate" name="rate" inputMode="decimal" className="max-w-56 text-right" /></Field>
        </div>
        {form.canUseFullFirstYear ? (
          <Field label="Eerste jaar" htmlFor="asset-first" hint="Een eenmanszaak mag het eerste jaar volledig afschrijven.">
            <NativeSelect id="asset-first" name="firstYear" defaultValue="pro_rata">
              <option value="pro_rata">Per dag vanaf de ingebruikname</option>
              <option value="full">Volledig jaar</option>
            </NativeSelect>
          </Field>
        ) : (
          <p className="text-muted-foreground">Het eerste jaar telt per dag vanaf de ingebruikname.</p>
        )}
        <fieldset className="flex flex-col gap-5 border-t border-rule pt-4">
          <legend className="font-medium">Al in een vorige boekhouding afgeschreven?</legend>
          <div className="grid gap-5 @2xl/main:grid-cols-2">
            <Field label="Al afgeschreven" htmlFor="asset-opening"><Input id="asset-opening" name="opening" inputMode="decimal" className="max-w-56 text-right" /></Field>
            <Field label="Tot en met jaar" htmlFor="asset-opening-year"><Input id="asset-opening-year" name="openingYear" inputMode="numeric" className="max-w-56 text-right" /></Field>
          </div>
        </fieldset>
      </ActionForm>
    </div>
  );
}
