import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type FiledAccountsView, listFiledAccounts } from '@/services/belgium/filed-accounts';
import { Money, ReportHeader, formatDateNl } from '../../shared';
import { deleteFilingAction, importFilingAction } from './actions';

export const metadata: Metadata = { title: 'Vorige jaarrekening' };

const STATUS = { draft: 'Beginbalans: concept', posted: 'Beginbalans geboekt', reversed: 'Beginbalans tegengeboekt' } as const;
const SECTIONS = { assets: 'Activa', liabilities: 'Passiva', income: 'Resultatenrekening', appropriation: 'Resultaatverwerking' } as const;

function Filing({ f }: { f: FiledAccountsView }) {
  const o = f.opening;
  return (
    <section className="flex flex-col gap-4 border-t border-rule py-5 text-sm" data-testid="filing">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg">Jaarrekening {f.fiscalYear}{f.companyName && `, ${f.companyName}`}</h2>
        <Badge variant={o?.status === 'posted' ? 'secondary' : 'outline'} data-testid="opening-status">{o ? STATUS[o.status] : 'Alleen ter vergelijking'}</Badge>
      </div>
      {o && (
        <p>
          <Link className="underline underline-offset-4" href={`/memoriaal/${o.manualEntryId}`}>Beginbalans van {formatDateNl(o.date)} bekijken{o.status === 'draft' && ' en aanpassen'}</Link>
        </p>
      )}
      {o && o.differences.length > 0 && o.status !== 'reversed' && (
        <Alert data-testid="opening-differences">
          <AlertDescription>
            De beginbalans wijkt af van de neergelegde jaarrekening:{' '}
            {o.differences.map((d, i) => <span key={d.code}>{i > 0 && ', '}{d.label} ({d.code}) <Money cents={d.bookedCents} /> in plaats van <Money cents={d.filedCents} /></span>)}. Dat kan kloppen als de jaarrekening een bedrag bij een andere rubriek zette.
          </AlertDescription>
        </Alert>
      )}
      {o?.status === 'draft' && o.notes.length > 0 && (
        <div>
          <h3 className="mb-2 font-medium">Na te kijken voor je definitief maakt</h3>
          <ul className="flex flex-col gap-2" data-testid="opening-notes">
            {o.notes.map((n) => (
              <li key={n.rubric}><span className="font-medium">{n.account}</span>, <Money cents={n.amountCents} />. {n.note}</li>
            ))}
          </ul>
        </div>
      )}
      <details>
        <summary className="cursor-pointer underline underline-offset-4">Cijfers uit de jaarrekening</summary>
        <Table className="mt-3">
          <TableHeader>
            <TableRow><TableHead>Rubriek</TableHead><TableHead /><TableHead className="text-right">{f.fiscalYear}</TableHead><TableHead className="text-right">{f.fiscalYear - 1}</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {f.rubrics.map((r) => (
              <TableRow key={`${r.section}-${r.code}`} data-testid="filed-rubric">
                <TableCell>{r.code}</TableCell>
                <TableCell className="whitespace-normal"><span className="sr-only">{SECTIONS[r.section]}: </span>{r.label}</TableCell>
                <TableCell className="text-right"><Money cents={r.currentCents} bare /></TableCell>
                <TableCell className="text-right"><Money cents={r.priorCents} bare /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
      {o?.status !== 'posted' && (
        <ActionForm action={deleteFilingAction} needs="filed_accounts.delete" submit={o?.status === 'draft' ? 'Verwijderen, met het concept' : 'Verwijderen'} variant="outline"><input type="hidden" name="id" value={f.id} /></ActionForm>
      )}
    </section>
  );
}

/** Starting from the annual accounts filed last year: Belgian companies only (BE33). */
export default async function VorigeJaarrekeningPage() {
  const ctx = await requireSessionCtx();
  const administration = await getAdministration(ctx);
  if (administration.bookkeepingCountry !== 'BE') notFound();
  if (administration.legalForm !== 'company') {
    return <ReportHeader title="Vorige jaarrekening" description="Alleen een vennootschap legt een jaarrekening neer. Een eenmanszaak begint met een eigen beginbalans bij Memoriaal." />;
  }
  const { items } = await listFiledAccounts(ctx);
  return (
    <div className="max-w-4xl">
      <ReportHeader title="Vorige jaarrekening" description="Begin met de cijfers die vorig jaar bij de Nationale Bank zijn neergelegd." />
      <ActionForm action={importFilingAction} needs="filed_accounts.import" submit="Inlezen" testId="filing-form" className="mb-8 flex max-w-2xl flex-col gap-5 border-t border-rule pt-5 text-sm">
        <Field label="XBRL-bestand" htmlFor="filing-file" hint="Gratis te downloaden bij de Balanscentrale (consult.cbso.nbb.be), naast de pdf. Bestanden van voor april 2022 hebben een oude indeling en worden niet gelezen.">
          <Input id="filing-file" name="file" type="file" accept=".xbrl,.xml" />
        </Field>
        <label className="flex items-start gap-3">
          <input type="checkbox" name="opening" defaultChecked className="mt-1" />
          <span>Maak een beginbalans op 1 januari na dat boekjaar. Er wordt nog niets geboekt.</span>
        </label>
      </ActionForm>
      {items.map((f) => <Filing key={f.id} f={f} />)}
    </div>
  );
}
