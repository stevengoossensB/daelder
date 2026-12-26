import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { allLedgerAccounts } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { type FixedAsset, listFixedAssets } from '@/services/belgium/fixed-assets';
import { getBookkeepingCountry } from '@/services/country';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { createDepreciationAction, deleteAssetAction, disposeAssetAction } from './actions';

export const metadata: Metadata = { title: 'Activaregister' };

const STATUS = { open: 'Te boeken', draft: 'Concept', posted: 'Geboekt' } as const;

function Asset({ a, year, revenue }: { a: FixedAsset; year: number; revenue: { id: string; label: string }[] }) {
  const id = `asset-${a.id}`;
  return (
    <details className="border-b py-3" data-testid="asset" data-name={a.name}>
      <summary className="cursor-pointer">
        <span className="font-medium">{a.name}</span>{' '}
        <span className="text-sm text-muted-foreground">
          boekwaarde <Money cents={a.bookValueCents} />
        </span>{' '}
        {a.disposal && <Badge variant="secondary">{a.disposal.kind === 'sale' ? 'Verkocht' : 'Buiten gebruik'}{a.disposal.status === 'draft' ? ' (concept)' : ''}</Badge>}
        {a.purchaseReversed && <Badge variant="destructive">Inkoopstuk tegengeboekt</Badge>}
      </summary>
      <div className="flex flex-col gap-4 py-3 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">Rekening</dt><dd>{a.assetAccount}</dd>
          <dt className="text-muted-foreground">Aanschafwaarde</dt><dd><Money cents={a.costCents} />{a.residualCents > 0 && <>, restwaarde <Money cents={a.residualCents} /></>}</dd>
          <dt className="text-muted-foreground">In gebruik</dt><dd>{formatDateNl(a.inUseOn)}</dd>
          <dt className="text-muted-foreground">Afschrijving</dt><dd>{a.lifeMonths !== null ? `${a.lifeMonths % 12 === 0 ? `${a.lifeMonths / 12} jaar` : `${a.lifeMonths} maanden`}` : `${String(a.rateBps! / 100).replace('.', ',')}% per jaar`}{a.firstYear === 'full' ? ', eerste jaar volledig' : ''}</dd>
          {a.purchaseDocumentId && <><dt className="text-muted-foreground">Inkoopstuk</dt><dd><Link className="underline underline-offset-4" href={`/inkoop/${a.purchaseDocumentId}`}>Bekijken</Link></dd></>}
        </dl>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Jaar</TableHead>
              <TableHead className="text-right">Afschrijving</TableHead>
              <TableHead className="text-right">Boekwaarde einde jaar</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {a.schedule.map((s) => (
              <TableRow key={s.year} data-testid="schedule-row" className={s.year === year ? 'font-medium' : undefined}>
                <TableCell>{s.year}</TableCell>
                <TableCell className="text-right"><Money cents={s.chargeCents} bare /></TableCell>
                <TableCell className="text-right"><Money cents={s.bookValueCents} bare /></TableCell>
                <TableCell>{a.disposal && s.year >= Number(a.disposal.date.slice(0, 4)) && s.status === 'open' ? 'Vervalt' : STATUS[s.status]}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!a.disposal && (
          <details>
            <summary className="cursor-pointer underline underline-offset-4">Verkocht of buiten gebruik</summary>
            <ActionForm action={disposeAssetAction} needs="fixed_asset.create_disposal_draft" submit="Concept maken" testId="disposal-form" className="mt-3 flex max-w-xl flex-col gap-4">
              <input type="hidden" name="id" value={a.id} />
              <Field label="Wat is er gebeurd?" htmlFor={`${id}-kind`}>
                <NativeSelect id={`${id}-kind`} name="kind" defaultValue="sale">
                  <option value="sale">Verkocht</option>
                  <option value="scrapping">Buiten gebruik gesteld</option>
                </NativeSelect>
              </Field>
              <Field label="Datum" htmlFor={`${id}-date`}><Input id={`${id}-date`} name="date" type="date" className="max-w-56" /></Field>
              <Field label="Opbrengst zonder btw" htmlFor={`${id}-proceeds`} hint="Leeg bij buitengebruikstelling. De verkoop zelf boek je met een verkoopfactuur."><Input id={`${id}-proceeds`} name="proceeds" inputMode="decimal" className="max-w-56 text-right" /></Field>
              <Field label="Rekening van de verkoopfactuur" htmlFor={`${id}-account`} hint="De opbrengst gaat van deze rekening naar de meerwaarde of minderwaarde.">
                <NativeSelect id={`${id}-account`} name="proceedsAccount" defaultValue={revenue.find((r) => r.label.startsWith('743000'))?.id ?? ''}>
                  {revenue.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                </NativeSelect>
              </Field>
            </ActionForm>
          </details>
        )}
        {a.bookings.length === 0 && (
          <ActionForm action={deleteAssetAction} needs="fixed_asset.delete" submit="Uit het register halen" variant="outline"><input type="hidden" name="id" value={a.id} /></ActionForm>
        )}
      </div>
    </details>
  );
}

/** The register of fixed assets: Belgium only (BE30). */
export default async function ActivaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const year = parseYear(sp);
  const [register, accounts] = await Promise.all([listFixedAssets(ctx, { year }), allLedgerAccounts(ctx)]);
  const toDraft = register.dueCents - register.draftCents;
  const differences = register.comparison.filter((c) => c.differenceCents !== 0);
  const revenue = accounts.filter((a) => a.type === 'revenue').map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }));
  return (
    <div className="max-w-5xl">
      <ReportHeader title={`Activaregister, ${year}`} description="Investeringen met hun afschrijving per jaar. Bedragen in EUR.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      {(await sessionCan('fixed_asset.create')) && <div className="mb-6"><Button nativeButton={false} render={<Link href="/rapporten/jaareinde/activa/nieuw" />}>Activum toevoegen</Button></div>}
      {register.earlierYearsOpen.length > 0 && (
        <Alert className="mb-4" data-testid="earlier-years">
          <AlertDescription>Nog niet geboekt: {register.earlierYearsOpen.map((y) => `afschrijving ${y.year}`).join(', ')}. Kies dat jaar om de boeking te maken. Is het jaar afgesloten, overleg dan met je boekhouder.</AlertDescription>
        </Alert>
      )}
      <section className="mb-6 flex flex-col gap-3 border-t border-rule pt-4" data-testid="depreciation-year">
        <h2 className="text-lg">Afschrijving {year}</h2>
        <p className="text-sm">
          {register.dueCents === 0 ? 'Alles is geboekt.' : <>Nog definitief te boeken: <Money cents={register.dueCents} />{register.draftCents > 0 && <>, waarvan <Money cents={register.draftCents} /> als concept klaarstaat bij <Link className="underline underline-offset-4" href="/memoriaal">Memoriaal</Link></>}.</>}
        </p>
        {toDraft > 0 && !register.yearClosed && (
          <ActionForm action={createDepreciationAction} needs="fixed_asset.create_depreciation_draft" submit={`Concept voor ${year} maken`} testId="depreciation-form"><input type="hidden" name="year" value={year} /></ActionForm>
        )}
      </section>
      <section className="mb-8 border-t border-rule" data-testid="assets">
        {register.items.length === 0 && <p className="py-4 text-sm text-muted-foreground">Nog geen activa. Boek de aankoop op een rekening van klasse 2 en voeg ze daarna hier toe.</p>}
        {register.items.map((a) => <Asset key={a.id} a={a} year={year} revenue={revenue} />)}
      </section>
      {register.comparison.length > 0 && (
        <section className="flex flex-col gap-3" data-testid="asset-comparison">
          <h2 className="text-lg">Register en grootboek op 31 december {year}</h2>
          <p className="text-sm text-muted-foreground">{differences.length === 0 ? 'Het register klopt met het grootboek.' : 'Er zijn verschillen. Voeg een ontbrekend activum toe, of kijk de boekingen op die rekening na.'}</p>
          <Table>
            <TableHeader><TableRow><TableHead>Rekening</TableHead><TableHead className="text-right">Register</TableHead><TableHead className="text-right">Grootboek</TableHead><TableHead className="text-right">Verschil</TableHead></TableRow></TableHeader>
            <TableBody>
              {register.comparison.map((c) => (
                <TableRow key={c.account}>
                  <TableCell className="whitespace-normal">{c.account}</TableCell>
                  <TableCell className="text-right"><Money cents={c.registerCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={c.ledgerCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={c.differenceCents} bare /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}
