import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { formatEuro } from '@/core/money';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type FeeYear, getNationalNumbers, listFeeSlips } from '@/services/belgium/fee-slips';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { deleteIdentityAction, saveDecisionAction, saveIdentityAction, setAccountsAction } from './actions';

export const metadata: Metadata = { title: 'Fiches 281.50' };

const PAIR = 'grid gap-5 @2xl/main:grid-cols-2';
const euro = (cents: number) => (cents === 0 ? '' : formatEuro(cents).slice(4));

function Payee({ item: p, year, national, owner }: { item: FeeYear['items'][number]; year: number; national: string | undefined; owner: boolean }) {
  const id = p.contactId;
  const i = p.identity;
  const s = p.slip;
  const field = (name: string, label: string, value: string, hint?: string) => <Field label={label} htmlFor={`${id}-${name}`} hint={hint}><Input id={`${id}-${name}`} name={name} defaultValue={value} maxLength={200} autoComplete="off" /></Field>;
  const boxes: [string, string, number][] = [['2.060', 'Commissies, makelaarslonen, handelsrestorno’s', s.commissionCents], ['2.061', 'Erelonen of vacatiegelden', s.feeCents], ['2.062', 'Voordelen van alle aard', s.benefitCents], ['2.063', 'Kosten voor rekening van de begunstigde', s.expenseCents]];
  return (
    <section className="border-t border-rule py-5" data-testid="payee">
      <h2 className="text-lg">{p.name}</h2>
      <p className="text-sm text-muted-foreground" data-testid="payee-state">
        {s.needed ? (s.ready ? 'Fiche nodig, gegevens volledig.' : `Fiche nodig. ${s.missing.join(' ')}`) : 'Geen fiche nodig.'} Betaald op factuur: <Money cents={p.invoicedCents} />. Zonder factuur: <Money cents={p.otherCents} />.
      </p>
      {s.needed && (
        <Table className="mt-3 max-w-2xl">
          <TableBody>
            {boxes.filter(([, , c]) => c !== 0).map(([code, label, c]) => <TableRow key={code}><TableCell>{code}</TableCell><TableCell className="whitespace-normal">{label}</TableCell><TableCell className="text-right"><Money cents={c} bare /></TableCell></TableRow>)}
            <TableRow className="font-medium"><TableCell /><TableCell>Totaal</TableCell><TableCell className="text-right"><Money cents={s.totalCents} bare /></TableCell></TableRow>
          </TableBody>
        </Table>
      )}
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer underline underline-offset-4">{p.decision ? 'Keuze wijzigen' : 'Keuze bevestigen'}</summary>
        <ActionForm key={year} action={saveDecisionAction} needs="fee_slips.decide" submit="Bevestigen" keepValues className="mt-3 flex max-w-2xl flex-col gap-5">
          <input type="hidden" name="year" value={year} /><input type="hidden" name="contactId" value={id} />
          <div className={PAIR}>
            <Field label="Op de fiche" htmlFor={`${id}-slip`}><NativeSelect id={`${id}-slip`} name="slip" defaultValue={p.decision?.slip ?? 'auto'}><option value="auto">Alleen wat zonder factuur is betaald</option><option value="all">Alles</option><option value="none">Niets</option></NativeSelect></Field>
            <Field label="Soort" htmlFor={`${id}-box`}><NativeSelect id={`${id}-box`} name="box" defaultValue={p.decision?.box ?? 'fee'}><option value="fee">Erelonen</option><option value="commission">Commissies</option></NativeSelect></Field>
            <Field label="Voordelen van alle aard" htmlFor={`${id}-benefit`}><Input id={`${id}-benefit`} name="benefit" inputMode="decimal" defaultValue={euro(p.decision?.benefitCents ?? 0)} className="max-w-56 text-right" /></Field>
            <Field label="Kosten voor rekening van de begunstigde" htmlFor={`${id}-expense`}><Input id={`${id}-expense`} name="expense" inputMode="decimal" defaultValue={euro(p.decision?.expenseCents ?? 0)} className="max-w-56 text-right" /></Field>
          </div>
          {field('reason', 'Reden', p.decision?.reason ?? '', 'Nodig als alles of niets op de fiche komt.')}
        </ActionForm>
      </details>
      {owner && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer underline underline-offset-4">Wie is dit</summary>
          <ActionForm action={saveIdentityAction} needs="fee_slips.identity" submit="Bewaren" keepValues className="mt-3 flex max-w-2xl flex-col gap-5">
            <input type="hidden" name="contactId" value={id} />
            <div className={PAIR}>
              <Field label="Soort" htmlFor={`${id}-kind`}><NativeSelect id={`${id}-kind`} name="kind" defaultValue={i?.kind ?? 'individual'}><option value="individual">Natuurlijke persoon</option><option value="company">Vennootschap of vereniging</option></NativeSelect></Field>
              {field('name', 'Familienaam of naam', i?.name ?? '')}
              {field('firstName', 'Voornaam', i?.firstName ?? '')}
              {field('street', 'Straat', i?.street ?? '')}
              {field('number', 'Huisnummer', i?.number ?? '')}
              {field('box', 'Bus', i?.box ?? '')}
              {field('postalCode', 'Postcode', i?.postalCode ?? '')}
              {field('city', 'Gemeente', i?.city ?? '')}
              {field('country', 'Land (twee letters)', i?.country ?? 'BE')}
              {field('enterpriseNumber', 'Ondernemingsnummer', i?.enterpriseNumber ?? '')}
              {field('nationalNumber', 'Rijksregisternummer', national ?? '', 'Alleen voor een natuurlijke persoon. Alleen de eigenaar ziet dit nummer.')}
            </div>
          </ActionForm>
          {i && <ActionForm action={deleteIdentityAction} needs="fee_slips.identity_delete" submit="Persoonsgegevens verwijderen" variant="outline" className="mt-4"><input type="hidden" name="contactId" value={id} /></ActionForm>}
        </details>
      )}
    </section>
  );
}

/** The slips 281.50 for fees and commissions of a calendar year (BE37). */
export default async function FichesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getAdministration(ctx)).bookkeepingCountry !== 'BE') notFound();
  const year = parseYear(await searchParams);
  const [v, national] = await Promise.all([listFeeSlips(ctx, { year }), getNationalNumbers(ctx)]);
  const needed = v.items.filter((i) => i.slip.needed).length;
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Fiches 281.50, ${year}`} description="Erelonen en commissies die in dit jaar betaald zijn, zonder btw. Een fiche is nodig boven 250 euro per persoon, voor wat geen btw-plichtige uit de Europese Economische Ruimte gefactureerd heeft. Zonder fiche is de kost niet aftrekbaar. Bedragen in EUR.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      {v.warnings.length > 0 && <Alert className="mb-4"><AlertDescription><ul className="list-disc pl-5">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription></Alert>}
      <p className="mb-4 text-sm" data-testid="fiches-summary">
        {needed === 0 ? 'Voor dit jaar is geen fiche nodig.' : <>{needed} {needed === 1 ? 'fiche' : 'fiches'}, samen <Money cents={v.totalCents} />. {v.ready ? 'Alles is bevestigd en volledig.' : 'Er ontbreken nog gegevens.'} Vul de fiches in op Belcotax-on-web, voor 30 juni van volgend jaar. De app maakt nog geen bestand om op te laden.</>}
      </p>
      {v.items.map((p) => <Payee key={p.contactId} item={p} year={year} national={national?.[p.contactId]} owner={national !== null} />)}
      {v.unlinked.length > 0 && (
        <section className="border-t border-rule py-5"><h2 className="mb-2 text-lg">Betalingen zonder relatie</h2>
          <Table><TableBody>{v.unlinked.map((t) => <TableRow key={t.transactionId}><TableCell>{formatDateNl(t.date)}</TableCell><TableCell className="whitespace-normal">{t.name ?? 'Zonder naam'}</TableCell><TableCell className="text-right"><Money cents={t.amountCents} bare /></TableCell></TableRow>)}</TableBody></Table>
        </section>
      )}
      <details className="border-t border-rule py-5 text-sm"><summary className="cursor-pointer">Rekeningen met erelonen en commissies: {v.accounts.join(', ')}</summary>
        <ActionForm key={year} action={setAccountsAction} needs="fee_slips.accounts" submit="Bewaren" variant="outline" keepValues className="mt-3 flex max-w-xl flex-col gap-4">
          <input type="hidden" name="year" value={year} />
          <Field label="Rekeningen" htmlFor="fee-accounts" hint="Codes met een komma ertussen. Bezoldigingen van bestuurders en personeel horen hier niet bij."><Input id="fee-accounts" name="accounts" defaultValue={v.accounts.join(', ')} /></Field>
        </ActionForm>
      </details>
    </div>
  );
}
