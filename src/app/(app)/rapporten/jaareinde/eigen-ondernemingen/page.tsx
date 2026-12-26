import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { Mirror, MirrorItem } from '@/core/belgium/own-companies';
import { requireSessionCtx } from '@/lib/session';
import { compareOwnCompanies, listComparableAccounts, listOwnCompanies } from '@/services/belgium/own-companies';
import { getBookkeepingCountry } from '@/services/country';
import { FilterField, FilterForm, Money, ReportHeader, YearSelect, formatDateNl, param, parseYear } from '../../shared';

export const metadata: Metadata = { title: 'Tussen eigen ondernemingen' };

const LINK = 'underline underline-offset-4';

function Section({ id, title, text, mirror, names, href }: { id: string; title: string; text: string; mirror: Mirror; names: [string, string]; href?: (id: string) => string }) {
  // Links only for this administration: the other one has to be opened first.
  const ref = (i: MirrorItem | null, ours: boolean) => (i ? (ours && href ? <Link className={LINK} href={href(i.id)}>{i.reference ?? i.description ?? 'Openen'}</Link> : (i.reference ?? i.description ?? '')) : 'Ontbreekt');
  const rows = [
    ...mirror.different.map((d) => ({ ours: d.ours as MirrorItem | null, theirs: d.theirs as MirrorItem | null, difference: d.differenceCents })),
    ...mirror.onlyOurs.map((o) => ({ ours: o, theirs: null, difference: o.amountCents })),
    ...mirror.onlyTheirs.map((t) => ({ ours: null, theirs: t, difference: t.amountCents })),
  ].sort((a, b) => (a.ours ?? a.theirs)!.date.localeCompare((b.ours ?? b.theirs)!.date));
  return (
    <section className="border-t border-rule py-5" data-testid={`own-${id}`}>
      <h2 className="text-lg">{title}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{text} {mirror.matched.length} komen overeen{rows.length === 0 ? '.' : `, ${rows.length} niet.`}</p>
      {rows.length > 0 && (
        <Table>
          <TableHeader><TableRow><TableHead>Datum</TableHead><TableHead>{names[0]}</TableHead><TableHead className="text-right">Bedrag</TableHead><TableHead>{names[1]}</TableHead><TableHead className="text-right">Bedrag</TableHead><TableHead className="text-right">Verschil</TableHead></TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={`${r.ours?.id}-${r.theirs?.id}`}>
                <TableCell>{formatDateNl((r.ours ?? r.theirs)!.date)}</TableCell>
                <TableCell className="whitespace-normal">{ref(r.ours, true)}</TableCell><TableCell className="text-right">{r.ours && <Money cents={r.ours.amountCents} bare />}</TableCell>
                <TableCell className="whitespace-normal">{ref(r.theirs, false)}</TableCell><TableCell className="text-right">{r.theirs && <Money cents={r.theirs.amountCents} bare />}</TableCell>
                <TableCell className="text-right"><Money cents={r.difference} bare /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** Two administrations of the same user side by side (BE42). Reads only. */
export default async function EigenOndernemingenPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const sp = await searchParams;
  const year = parseYear(sp);
  const companies = await listOwnCompanies(ctx);
  const other = companies.find((c) => c.id === param(sp, 'met'));
  const [mine, theirs] = other ? await Promise.all([listComparableAccounts(ctx, ctx.administrationId), listComparableAccounts(ctx, other.id)]) : [[], []];
  const own = mine.find((a) => a.id === param(sp, 'rekening'));
  const mirror = theirs.find((a) => a.id === param(sp, 'spiegel'));
  const v = other ? await compareOwnCompanies(ctx, { year, otherId: other.id, accountId: own?.id, otherAccountId: mirror?.id }) : null;
  const names: [string, string] = v ? [v.ours.name, v.theirs.name] : ['', ''];
  return (
    <div className="max-w-5xl">
      <ReportHeader title={`Tussen eigen ondernemingen, ${year}`} description="Wat de ene onderneming aan de andere factureert of betaalt, hoort daar ook in de boeken te staan. Hier zie je wat maar aan een kant staat of een ander bedrag heeft. Er wordt niets geboekt.">
        {companies.length > 0 && (
          <FilterForm testId="own-companies-form">
            <YearSelect year={year} />
            <FilterField label="Vergelijken met" htmlFor="met"><NativeSelect id="met" name="met" defaultValue={other?.id ?? ''}><option value="">Kies</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect></FilterField>
            {other && (
              <>
                <FilterField label="Rekening hier" htmlFor="rekening"><NativeSelect id="rekening" name="rekening" defaultValue={own?.id ?? ''}><option value="">Geen</option>{mine.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</NativeSelect></FilterField>
                <FilterField label={`Rekening bij ${other.name}`} htmlFor="spiegel"><NativeSelect id="spiegel" name="spiegel" defaultValue={mirror?.id ?? ''}><option value="">Geen</option>{theirs.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</NativeSelect></FilterField>
              </>
            )}
          </FilterForm>
        )}
      </ReportHeader>
      {companies.length === 0 && <p className="text-sm">Je bent geen lid van een andere Belgische administratie. Zodra dat zo is, kun je ze hier vergelijken.</p>}
      {v && (
        <>
          {v.warnings.length > 0 && <Alert className="mb-4"><AlertDescription><ul className="list-disc pl-5">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription></Alert>}
          <Section id="sales" title={`Facturen van ${names[0]} aan ${names[1]}`} text="Vergeleken op factuurnummer." mirror={v.sales} names={names} href={(id) => `/verkoop/${id}`} />
          <Section id="purchases" title={`Facturen van ${names[1]} aan ${names[0]}`} text="Vergeleken op factuurnummer." mirror={v.purchases} names={names} href={(id) => `/inkoop/${id}`} />
          <Section id="payments" title="Betalingen" text="Vergeleken op bedrag, met hoogstens vijf dagen verschil." mirror={v.payments} names={names} />
          {v.accounts ? (
            <>
              <Section id="accounts" title={`${v.ours.account!.label} tegenover ${v.theirs.account!.label}`} text="Vergeleken op bedrag." mirror={v.accounts.mirror} names={names} />
              <p className="text-sm" data-testid="own-balance">Saldo op 31 december: <Money cents={v.ours.account!.balanceCents} /> en <Money cents={v.theirs.account!.balanceCents} />. {v.accounts.differenceCents === 0 ? 'Ze zijn elkaars spiegelbeeld.' : <>Verschil: <Money cents={v.accounts.differenceCents} />.</>}</p>
            </>
          ) : (
            <p className="border-t border-rule py-5 text-sm">Kies bovenaan een rekening aan elke kant om ook de saldi te vergelijken, bijvoorbeeld de rekening-courant.</p>
          )}
        </>
      )}
    </div>
  );
}
