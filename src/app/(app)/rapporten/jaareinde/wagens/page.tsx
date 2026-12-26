import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CAR_FUELS, CAR_FUEL_LABELS } from '@/core/belgium/cars';
import { formatEuro } from '@/core/money';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type CarView, getCarYear, listCarAssets } from '@/services/belgium/cars';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { assignCostsAction, saveCarAction, setBenefitAction } from './actions';

export const metadata: Metadata = { title: 'Wagenregister' };

const percent = (bps: number) => `${String(bps / 100).replace('.', ',')}%`;

function CarForm({ car, assets }: { car?: CarView; assets: { id: string; name: string }[] }) {
  const id = car?.id ?? 'new';
  return (
    <ActionForm action={saveCarAction} needs="car.save" submit={car ? 'Wijzigen' : 'Toevoegen'} testId={car ? undefined : 'car-form'} keepValues={!!car} variant={car ? 'outline' : 'default'} className="mt-3 flex max-w-2xl flex-col gap-5 text-sm">
      {car && <input type="hidden" name="id" value={car.id} />}
      <div className="grid gap-5 @2xl/main:grid-cols-2">
        <Field label="Naam" htmlFor={`${id}-name`} hint="Bijvoorbeeld merk en model."><Input id={`${id}-name`} name="name" maxLength={200} defaultValue={car?.name ?? ''} /></Field>
        <Field label="Brandstof" htmlFor={`${id}-fuel`}>
          <NativeSelect id={`${id}-fuel`} name="fuel" defaultValue={car?.fuel ?? ''}><option value="">Kies</option>{CAR_FUELS.map((f) => <option key={f} value={f}>{CAR_FUEL_LABELS[f]}</option>)}</NativeSelect>
        </Field>
        <Field label="CO2-uitstoot (g/km)" htmlFor={`${id}-co2`} hint="Staat op het gelijkvormigheidsattest. Bij een valse hybride telt de uitstoot van het gewone model."><Input id={`${id}-co2`} name="co2" inputMode="numeric" defaultValue={car?.co2 ?? ''} className="max-w-56 text-right" /></Field>
        <Field label="Besteld op" htmlFor={`${id}-ordered`} hint="De dag dat de bestelbon of het leasecontract is getekend. Die beslist over de aftrek."><Input id={`${id}-ordered`} name="orderedOn" type="date" defaultValue={car?.orderedOn ?? ''} className="max-w-56" /></Field>
        <Field label="In gebruik vanaf" htmlFor={`${id}-from`}><Input id={`${id}-from`} name="inUseFrom" type="date" defaultValue={car?.inUseFrom ?? ''} className="max-w-56" /></Field>
        <Field label="Tot (optioneel)" htmlFor={`${id}-until`}><Input id={`${id}-until`} name="inUseUntil" type="date" defaultValue={car?.inUseUntil ?? ''} className="max-w-56" /></Field>
        <Field label="Activum (gekochte auto)" htmlFor={`${id}-asset`} hint="Dan telt ook de afschrijving uit het activaregister mee.">
          <NativeSelect id={`${id}-asset`} name="fixedAsset" defaultValue={car?.fixedAssetId ?? ''}><option value="">Geen: leasing of huur</option>{assets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</NativeSelect>
        </Field>
      </div>
      <label className="flex items-start gap-3"><input type="checkbox" name="van" defaultChecked={car?.van ?? false} className="mt-1" /><span>Lichte vrachtwagen volgens de fiscale regels: geen beperking op de kosten</span></label>
    </ActionForm>
  );
}

function Car({ c, year, assets }: { c: CarView; year: number; assets: { id: string; name: string }[] }) {
  const r = c.result;
  const row = (label: string, cents: number, strong = false) => <TableRow className={strong ? 'font-medium' : undefined}><TableCell className="whitespace-normal">{label}</TableCell><TableCell className="text-right"><Money cents={cents} bare /></TableCell></TableRow>;
  return (
    <section className="border-t border-rule py-5" data-testid="car">
      <h2 className="text-lg">{c.name}</h2>
      <p className="text-sm text-muted-foreground">
        {c.van ? 'Lichte vrachtwagen' : CAR_FUEL_LABELS[c.fuel]}{!c.van && c.co2 !== null && `, ${c.co2} g CO2`}, besteld op {formatDateNl(c.orderedOn)}. Aftrekbaar in {year}: <span data-testid="car-rate">{percent(r.otherBps)}</span>{r.fuelBps !== r.otherBps && `, brandstof ${percent(r.fuelBps)}`}.
      </p>
      <Table className="mt-3 max-w-2xl">
        <TableBody>
          {row('Kosten', r.otherCents)}
          {r.fuelCents !== 0 && row('Brandstof', r.fuelCents)}
          {r.depreciationCents !== 0 && row('Afschrijving', r.depreciationCents)}
          {row('Totaal', r.totalCents, true)}
          {row('Verworpen volgens CO2 (1205)', r.rejectedCents)}
          {r.benefitCents !== 0 && row(`Verworpen: ${r.privateFuel ? '40' : '17'}% van het voordeel van alle aard (1206)`, r.benefitRejectedCents)}
          {row('Aftrekbaar', r.deductibleCents, true)}
        </TableBody>
      </Table>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer underline underline-offset-4">Voordeel van alle aard {year}</summary>
        <ActionForm key={year} action={setBenefitAction} needs="car.set_benefit" submit="Bewaren" variant="outline" keepValues className="mt-3 flex max-w-xl flex-col gap-4">
          <input type="hidden" name="year" value={year} /><input type="hidden" name="carId" value={c.id} />
          <Field label="Voordeel van het hele jaar" htmlFor={`${c.id}-benefit`} hint="Neem het over van de loonfiches van wie privé met de auto rijdt."><Input id={`${c.id}-benefit`} name="benefit" inputMode="decimal" defaultValue={r.benefitCents ? formatEuro(r.benefitCents).slice(4) : ''} className="max-w-56 text-right" /></Field>
          <label className="flex items-start gap-3"><input type="checkbox" name="privateFuel" defaultChecked={r.privateFuel} className="mt-1" /><span>De vennootschap betaalt ook de brandstof of stroom voor privéritten</span></label>
        </ActionForm>
      </details>
      <details className="mt-3 text-sm"><summary className="cursor-pointer underline underline-offset-4">Gegevens wijzigen</summary><CarForm car={c} assets={assets} /></details>
    </section>
  );
}

/** The cars of a Belgian company and what of their costs is deductible (BE35). */
export default async function WagensPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  const administration = await getAdministration(ctx);
  if (administration.bookkeepingCountry !== 'BE') notFound();
  if (administration.legalForm !== 'company') return <ReportHeader title="Wagenregister" description="Dit overzicht volgt de regels voor een vennootschap. Voor een eenmanszaak telt ook het beroepsdeel van de kilometers; reken dat na met je boekhouder." />;
  const year = parseYear(await searchParams);
  const [v, assets] = await Promise.all([getCarYear(ctx, { year }), listCarAssets(ctx)]);
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Wagenregister, ${year}`} description="Welk deel van de autokosten de vennootschap van haar winst mag aftrekken. De btw staat hier los van. Bedragen in EUR.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      {v.warnings.length > 0 && <Alert className="mb-4" data-testid="car-warnings"><AlertDescription><ul className="list-disc pl-5">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription></Alert>}
      <p className="mb-4 text-sm" data-testid="cars-rejected">Samen verworpen in {year}: <Money cents={v.rejectedCents + v.benefitRejectedCents} />.</p>
      {v.cars.length === 0 && <p className="text-sm text-muted-foreground">Nog geen auto’s voor dit jaar.</p>}
      {v.cars.map((c) => <Car key={c.id} c={c} year={year} assets={assets} />)}
      <details className="border-t border-rule py-5 text-sm" open={v.cars.length === 0}><summary className="cursor-pointer text-lg">Auto toevoegen</summary><CarForm assets={assets} /></details>
      {v.lines.length > 0 && (
        <section className="border-t border-rule py-5" data-testid="car-lines">
          <h2 className="mb-2 text-lg">Geboekte autokosten</h2>
          <p className="mb-3 text-sm text-muted-foreground">Is er maar één auto, dan horen de kosten daar vanzelf bij. Anders kies je de auto hieronder. Bij een plug-in hybride zeg je ook wat brandstof is.</p>
          <ActionForm action={assignCostsAction} needs="car.assign_costs" submit="Toewijzen" testId="car-lines-form">
            <Table>
              <TableHeader><TableRow><TableHead /><TableHead>Datum</TableHead><TableHead>Omschrijving</TableHead><TableHead>Rekening</TableHead><TableHead>Auto</TableHead><TableHead className="text-right">Bedrag</TableHead></TableRow></TableHeader>
              <TableBody>
                {v.lines.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell><input type="checkbox" name="line" value={l.id} aria-label={`${l.description}, boeking ${l.entryNo}`} /></TableCell>
                    <TableCell>{formatDateNl(l.date)}</TableCell>
                    <TableCell className="whitespace-normal">{l.description}</TableCell>
                    <TableCell className="whitespace-normal">{l.account}</TableCell>
                    <TableCell className="whitespace-normal">{l.carId ? `${v.cars.find((c) => c.id === l.carId)?.name ?? ''}${l.fuel ? ' (brandstof)' : ''}` : 'Te kiezen'}</TableCell>
                    <TableCell className="text-right"><Money cents={l.amountCents} bare /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="grid max-w-2xl items-end gap-5 @2xl/main:grid-cols-2">
              <Field label="Aangeduide kosten horen bij" htmlFor="assign-car"><NativeSelect id="assign-car" name="carId" defaultValue=""><option value="">Geen eigen keuze</option>{v.cars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect></Field>
              <label className="flex items-center gap-3 py-2"><input type="checkbox" name="fuel" /><span>Het is brandstof</span></label>
            </div>
          </ActionForm>
        </section>
      )}
    </div>
  );
}
