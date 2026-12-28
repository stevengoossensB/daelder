'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Money } from '@/components/money';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateNl } from '@/core/sales-invoice';
import type { ActionResult, ErrorDetail } from '@/lib/action';
import { ADMINISTRATION_HEADER, documentAdministration } from '@/lib/shown-administration';
import type { ExpertmPreview, ExpertmResult, ExpertmUpload } from '@/services/belgium/expertm-import';
import type { AccountTarget } from '@/services/ledger-import';
import { SettingsSection } from '../../section';
import { askProgress, compareBalance, confirmYears, previewYears } from './actions';

type Option = { id: string; label: string };
type Comparison = { year: string; accounts: number; differences: { code: string; name: string; importCents: number; trialBalanceCents: number }[] };

const POLL_MS = 2000;
const LOST = 'Het opladen is afgebroken. Laad de pagina opnieuw en probeer het nog eens.';

const suggested = (p: ExpertmPreview): Record<string, AccountTarget> =>
  Object.fromEntries(p.accounts.map((a) => [a.code, a.suggestion.kind === 'existing' ? { kind: 'existing', ledgerAccountId: a.suggestion.ledgerAccountId } : a.suggestion]));

async function send(file: File): Promise<ActionResult<ExpertmUpload>> {
  try {
    const r = await fetch(`/api/expertm?filename=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { [ADMINISTRATION_HEADER]: documentAdministration() ?? '' }, redirect: 'error' });
    const answer = (await r.json()) as ExpertmUpload & { error?: string };
    return r.ok ? { ok: true, data: answer } : { ok: false, error: answer.error ?? LOST };
  } catch {
    return { ok: false, error: LOST };
  }
}

export function ExpertmFlow({ imported, converterRuns, accounts }: { imported: boolean; converterRuns: boolean; accounts: Option[] }) {
  const router = useRouter();
  const alive = useRef(true);
  const [status, setStatus] = useState<string | null>(null);
  const [preview, setPreview] = useState<ExpertmPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, AccountTarget>>({});
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<ExpertmResult | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [refused, setRefused] = useState<{ error: string; details?: ErrorDetail[] } | null>(null);
  const [asking, setAsking] = useState(false);
  const [pending, run] = useTransition();

  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  function fail(r: { error: string; details?: ErrorDetail[] }) {
    setError(r.error);
    setDetails(r.details);
  }

  function show(p: ExpertmPreview) {
    setPreview(p);
    setMapping(suggested(p));
    setComparison(null);
    setAsking(false);
    setRefused(null);
  }

  /** Waits for the converter; gives the document, or null when it failed or the user left. */
  async function converted(job: string, filename: string): Promise<string | null> {
    while (alive.current) {
      const r = await askProgress({ job, filename });
      if (!r.ok) {
        fail(r);
        return null;
      }
      if (r.data.state === 'done') return r.data.documentId;
      setStatus(r.data.converterRuns ? 'De back-up wordt omgezet. Dat duurt meestal minder dan een minuut.' : 'De omzetter antwoordt niet. Kijk na of hij nog draait; daarna gaat dit vanzelf verder.');
      await new Promise((done) => setTimeout(done, POLL_MS));
    }
    return null;
  }

  async function onFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    setError(null);
    setDetails(undefined);
    setPreview(null);
    setStatus('Het bestand wordt opgeladen...');
    const sent = await send(file);
    if (!sent.ok) fail(sent);
    else {
      const documentId = sent.data.kind === 'document' ? sent.data.documentId : await converted(sent.data.job, file.name);
      if (documentId) {
        setStatus('De boekjaren worden gelezen...');
        const r = await previewYears({ documentId });
        if (r.ok) show(r.data);
        else fail(r);
      }
    }
    setStatus(null);
    // The same file can be chosen again after an error.
    input.value = '';
  }

  function chooseYears(first: number, last: number) {
    if (!preview) return;
    setError(null);
    run(async () => {
      const r = await previewYears({ documentId: preview.documentId, firstYear: first, lastYear: Math.max(first, last) });
      if (r.ok) show(r.data);
      else fail(r);
    });
  }

  function confirm() {
    if (!preview?.selection) return;
    setRefused(null);
    const { firstYear, lastYear } = preview.selection;
    run(async () => {
      const r = await confirmYears({ documentId: preview.documentId, firstYear, lastYear, accountMapping: mapping });
      setAsking(false);
      if (!r.ok) return setRefused(r);
      setResult(r.data);
      setPreview(null);
      router.refresh();
    });
  }

  const blocked = !preview?.selection || preview.blockers.length > 0;
  return (
    <div className="flex flex-col gap-6">
      {!preview && !result && !imported && (
        <SettingsSection title="Back-up kiezen" description="Je ziet eerst wat er in staat. Er wordt pas iets geboekt na je bevestiging.">
          <div className="flex flex-col gap-4 text-sm">
            <p>
              Kies het bestand <strong>Exp_&lt;dossier&gt;.bak</strong>. Het staat in de map <strong>Epp</strong> van je dossier. Werkt je boekhouder met Expert/M, vraag dan een back-up van je dossier. Eén bestand
              bevat alle boekjaren.
            </p>
            {converterRuns ? (
              <p className="text-muted-foreground" data-testid="converter-status">De omzetter voor Expert/M draait. Je back-up blijft op deze installatie en wordt na het omzetten verwijderd.</p>
            ) : (
              <Alert data-testid="converter-status">
                <AlertTitle>Zet eerst de omzetter aan</AlertTitle>
                <AlertDescription>
                  <p>Een back-up van Expert/M is een bestand van Microsoft SQL Server. Een aparte hulpcontainer leest dat bestand. Wie Daelder beheert, start hem één keer op de computer waar Daelder draait:</p>
                  <ol className="mt-2 list-decimal pl-5">
                    <li>Lees de licentie van SQL Server Express en zet <code>EXPERTM_ACCEPT_EULA=Y</code> in het instellingenbestand (<code>.env</code> of <code>.env.prod</code>).</li>
                    <li>Start hem met <code>docker compose --profile expertm up -d expertm</code>. De handleiding (docs/expertm.md) geeft de opdracht voor elke installatie.</li>
                  </ol>
                  <Button type="button" variant="outline" className="mt-3" onClick={() => router.refresh()}>Opnieuw kijken</Button>
                </AlertDescription>
              </Alert>
            )}
            <label htmlFor="expertm-file" className="sr-only">Back-up van Expert/M</label>
            <Input id="expertm-file" type="file" accept=".bak,.ndjson,.gz" disabled={status !== null} onChange={(e) => void onFile(e.target)} className="max-w-md" />
            <p className="text-muted-foreground">Is de back-up al elders omgezet, kies dan het bestand .ndjson of .ndjson.gz.</p>
            {status && <p role="status" data-testid="expertm-status">{status}</p>}
          </div>
        </SettingsSection>
      )}
      <FormError error={error} details={details} />

      {result && (
        <Alert data-testid="expertm-result">
          <AlertTitle>Import voltooid: {formatDateNl(result.periodStart)} t/m {formatDateNl(result.periodEnd)}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-5">
              <li>{result.entryCount} boekingen</li>
              <li>{result.accountsCreated} nieuwe grootboekrekeningen en {result.bankAccountsCreated} bankrekeningen</li>
              <li>{result.contactsCreated} nieuwe contacten, {result.contactsMatched} bestaande contacten herkend</li>
              <li>{result.salesInvoicesImported} openstaande verkoopfacturen en {result.purchaseDocumentsImported} openstaande inkoopfacturen</li>
              <li>{result.salesInvoicesListed} andere verkoopfacturen en {result.purchaseDocumentsListed} andere inkoopfacturen, alleen in de lijsten</li>
              <li>In Daelder boek je vanaf {formatDateNl(result.bookkeepingStartDate)}</li>
            </ul>
            <p className="mt-2">Sluit de geïmporteerde jaren nog af bij Afsluiten, het oudste jaar eerst. Zo kan ook het eerste jaar in Daelder later worden afgesloten.</p>
            <List items={result.warnings} className="mt-2" />
          </AlertDescription>
        </Alert>
      )}

      {preview && (
        <div className="flex flex-col gap-6" data-testid="expertm-preview">
          <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="expertm-years">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="expertm-years" className="text-lg">Boekjaren in {preview.filename}</h2>
              <Button type="button" variant="outline" disabled={pending} onClick={() => setPreview(null)}>Ander bestand kiezen</Button>
            </div>
            <p className="text-sm text-muted-foreground">{[preview.companyName, preview.program].filter(Boolean).join(', ')}</p>
            <Table data-testid="expertm-year-table">
              <TableHeader>
                <TableRow>
                  <TableHead>Boekjaar</TableHead>
                  <TableHead className="@max-2xl/main:hidden">Periode</TableHead>
                  <TableHead className="@max-xl/main:hidden">In Expert/M</TableHead>
                  <TableHead className="text-right">Stukken</TableHead>
                  <TableHead className="text-right">Resultaat (EUR)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.years.map((y) => {
                  const s = preview.selection;
                  const chosen = s !== null && y.from >= s.periodStart && y.to <= s.periodEnd;
                  return (
                    <TableRow key={y.id} className={chosen ? undefined : 'text-muted-foreground'} data-testid={chosen ? 'chosen-year' : 'other-year'}>
                      <TableCell>{y.label}{chosen ? '' : ' (niet gekozen)'}</TableCell>
                      <TableCell className="whitespace-normal @max-2xl/main:hidden">{formatDateNl(y.from)} - {formatDateNl(y.to)}</TableCell>
                      <TableCell className="@max-xl/main:hidden">{y.closed ? 'Afgesloten' : y.over ? 'Nog open' : 'Loopt nog'}</TableCell>
                      <TableCell className="text-right tabular-nums">{y.documents}</TableCell>
                      <TableCell className="text-right"><Money cents={y.resultCents} bare /></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {preview.selection && (
              <div className="grid max-w-md grid-cols-2 gap-4">
                <YearSelect label="Eerste boekjaar" value={preview.selection.firstYear} years={preview.years} disabled={pending} onChange={(v) => chooseYears(v, preview.selection!.lastYear)} />
                <YearSelect label="Laatste boekjaar" value={preview.selection.lastYear} years={preview.years.filter((y) => y.from >= preview.selection!.periodStart)} disabled={pending} onChange={(v) => chooseYears(preview.selection!.firstYear, v)} />
              </div>
            )}
            {pending && !asking && <p role="status" className="text-sm text-muted-foreground">De gekozen jaren worden berekend...</p>}
          </section>

          {preview.blockers.length > 0 && (
            <Alert variant="destructive" data-testid="expertm-blockers">
              <AlertTitle>Zo kan de import niet doorgaan</AlertTitle>
              <AlertDescription><List items={preview.blockers} /></AlertDescription>
            </Alert>
          )}
          {preview.warnings.length > 0 && (
            <Alert data-testid="expertm-warnings">
              <AlertTitle>Let op</AlertTitle>
              <AlertDescription><List items={preview.warnings} /></AlertDescription>
            </Alert>
          )}

          {preview.selection && (
            <>
              <BalanceCheck key={`${preview.selection.firstYear}-${preview.selection.lastYear}`} preview={preview} comparison={comparison} onResult={setComparison} />
              <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="expertm-open">
                <h2 id="expertm-open" className="text-lg">Nog te betalen op {formatDateNl(preview.selection.periodEnd)}</h2>
                <p className="text-sm text-muted-foreground">Deze facturen komen als openstaand in Daelder, zodat je latere betalingen eraan kunt koppelen.</p>
                <Table data-testid="expertm-open-items">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="@max-xl/main:hidden">Soort</TableHead>
                      <TableHead>Relatie</TableHead>
                      <TableHead>Nummer</TableHead>
                      <TableHead className="@max-xl/main:hidden">Datum</TableHead>
                      <TableHead className="text-right">Openstaand (EUR)</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preview.openItems.length === 0 && (
                      <TableRow><TableCell colSpan={5} className="text-muted-foreground">Alles is betaald.</TableCell></TableRow>
                    )}
                    {preview.openItems.map((o, i) => (
                      <TableRow key={`${o.number}-${i}`}>
                        <TableCell className="@max-xl/main:hidden">{o.side === 'debtors' ? 'Verkoop' : 'Inkoop'}</TableCell>
                        <TableCell className="whitespace-normal">{o.relationName ?? '-'}</TableCell>
                        <TableCell className="whitespace-normal">{o.number}</TableCell>
                        <TableCell className="@max-xl/main:hidden">{formatDateNl(o.date)}</TableCell>
                        <TableCell className="text-right"><Money cents={o.openCents} bare /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {preview.counts.openItems > preview.openItems.length && <p className="text-sm text-muted-foreground">En nog {preview.counts.openItems - preview.openItems.length} facturen.</p>}
                {preview.counts.listedItems > 0 && <p className="text-sm text-muted-foreground">Ook {preview.counts.listedItems} andere facturen en creditnota&apos;s komen in de lijsten van Inkoop en Verkoop. Ze staan niet meer open.</p>}
              </section>

              <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="expertm-accounts">
                <h2 id="expertm-accounts" className="text-lg">Rekeningen</h2>
                <p className="text-sm text-muted-foreground" data-testid="expertm-account-summary">
                  {Object.values(mapping).filter((t) => t.kind === 'existing').length} rekeningen bestaan al in Daelder en {Object.values(mapping).filter((t) => t.kind === 'new').length} worden toegevoegd, met hetzelfde nummer als dat kan. Je hoeft hier niets te doen.
                </p>
                <div><Button type="button" variant="outline" aria-expanded={checking} onClick={() => setChecking(!checking)}>{checking ? 'Rekeningen verbergen' : 'Rekeningen nakijken'}</Button></div>
                {checking && <Accounts preview={preview} accounts={accounts} mapping={mapping} onChange={(code, t) => setMapping((m) => ({ ...m, [code]: t }))} />}
              </section>

              <section className="flex flex-col gap-3 border-t border-rule pt-5">
                <Alert>
                  <AlertTitle>Dit kan niet ongedaan worden gemaakt</AlertTitle>
                  <AlertDescription>
                    De geïmporteerde jaren zijn daarna alleen-lezen, en een tweede import kan niet. Maak eerst een back-up van Daelder, of probeer het uit in een aparte administratie.
                  </AlertDescription>
                </Alert>
                {/* Next to the button: the top of this page is far away. */}
                <FormError error={refused?.error ?? null} details={refused?.details} />
                {asking ? (
                  <div role="alertdialog" aria-label="Import bevestigen" className="flex flex-wrap items-center gap-2.5 border-y border-rule py-4">
                    <span className="text-sm">{preview.counts.entries} boekingen van {formatDateNl(preview.selection.periodStart)} t/m {formatDateNl(preview.selection.periodEnd)} nu importeren?</span>
                    <Button type="button" disabled={pending} onClick={confirm}>{pending ? 'Bezig, dit kan enkele minuten duren...' : 'Ja, importeren'}</Button>
                    <Button type="button" variant="outline" disabled={pending} onClick={() => setAsking(false)}>Annuleren</Button>
                  </div>
                ) : (
                  <div><Button type="button" disabled={blocked || pending} onClick={() => setAsking(true)} data-testid="expertm-confirm">Importeren</Button></div>
                )}
              </section>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function List({ items, className }: { items: string[]; className?: string }) {
  return items.length === 0 ? null : <ul className={`list-disc pl-5 ${className ?? ''}`}>{items.map((x) => <li key={x}>{x}</li>)}</ul>;
}

function YearSelect({ label, value, years, disabled, onChange }: { label: string; value: number; years: ExpertmPreview['years']; disabled: boolean; onChange: (year: number) => void }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      {label}
      <NativeSelect value={String(value)} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
        {years.filter((y) => y.over).map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
        {years.filter((y) => !y.over && y.id === value).map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
      </NativeSelect>
    </label>
  );
}

/** Optional: a trial balance that Expert/M made, next to what the import gives. */
function BalanceCheck({ preview, comparison, onResult }: { preview: ExpertmPreview; comparison: Comparison | null; onResult: (c: Comparison | null) => void }) {
  const s = preview.selection!;
  const [year, setYear] = useState(s.lastYear);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  function check(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    const data = new FormData();
    data.set('file', file);
    data.set('documentId', preview.documentId);
    data.set('firstYear', String(s.firstYear));
    data.set('lastYear', String(s.lastYear));
    data.set('year', String(year));
    setError(null);
    onResult(null);
    run(async () => {
      const r = await compareBalance(data);
      if (r.ok) onResult(r.data);
      else setError(r.error);
      input.value = '';
    });
  }
  return (
    <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="expertm-check">
      <h2 id="expertm-check" className="text-lg">Nakijken met een proefbalans (hoeft niet)</h2>
      <p className="text-sm text-muted-foreground">Staat er in de dossiermap een proefbalans BAL&lt;jaar&gt;.xml, dan vergelijkt Daelder elke rekening ermee.</p>
      <div className="grid max-w-xl gap-4 @xl/main:grid-cols-2">
        <YearSelect label="Boekjaar van de proefbalans" value={year} years={preview.years.filter((y) => y.from >= s.periodStart && y.to <= s.periodEnd)} disabled={pending} onChange={setYear} />
        <label className="flex flex-col gap-1.5 text-sm">
          Proefbalans (BAL&lt;jaar&gt;.xml)
          <Input type="file" accept=".xml" disabled={pending} onChange={(e) => check(e.target)} />
        </label>
      </div>
      <FormError error={error} />
      {comparison && comparison.differences.length === 0 && <p role="status" className="text-sm" data-testid="balance-check">Boekjaar {comparison.year} klopt: alle {comparison.accounts} rekeningen zijn tot op de cent gelijk.</p>}
      {comparison && comparison.differences.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="balance-check">
          <p role="status" className="text-sm">In boekjaar {comparison.year} {comparison.differences.length === 1 ? 'verschilt 1 rekening' : `verschillen ${comparison.differences.length} rekeningen`}. Meestal is er na de proefbalans nog geboekt. De boekingen in de back-up tellen.</p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rekening</TableHead>
                <TableHead className="text-right">Back-up (EUR)</TableHead>
                <TableHead className="text-right">Proefbalans (EUR)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {comparison.differences.map((d) => (
                <TableRow key={d.code}>
                  <TableCell className="whitespace-normal">{d.code} {d.name}</TableCell>
                  <TableCell className="text-right"><Money cents={d.importCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={d.trialBalanceCents} bare /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

function Accounts({ preview, accounts, mapping, onChange }: { preview: ExpertmPreview; accounts: Option[]; mapping: Record<string, AccountTarget>; onChange: (code: string, t: AccountTarget) => void }) {
  return (
    <Table data-testid="expertm-accounts">
      <TableHeader>
        <TableRow>
          <TableHead>Rekening in Expert/M</TableHead>
          <TableHead className="text-right @max-2xl/main:hidden">Eindsaldo (EUR)</TableHead>
          <TableHead className="w-2/5">In Daelder</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {preview.accounts.map((a) => {
          const t = mapping[a.code]!;
          const fresh: Extract<AccountTarget, { kind: 'new' }> = a.suggestion.kind === 'new' ? a.suggestion : { kind: 'new', code: '', name: a.name.slice(0, 200), type: a.type };
          return (
            <TableRow key={a.code}>
              <TableCell className="whitespace-normal">
                <div className="font-medium">{a.code}</div>
                <div className="text-xs text-muted-foreground">{a.name}</div>
              </TableCell>
              <TableCell className="text-right @max-2xl/main:hidden"><Money cents={a.closingCents} bare /></TableCell>
              <TableCell>
                <NativeSelect aria-label={`Rekening ${a.code} in Daelder`} value={t.kind === 'new' ? 'new' : t.ledgerAccountId} onChange={(e) => onChange(a.code, e.target.value === 'new' ? fresh : { kind: 'existing', ledgerAccountId: e.target.value })}>
                  {!a.documents && <option value="new">Nieuwe rekening</option>}
                  {accounts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </NativeSelect>
                {t.kind === 'new' && (
                  <div className="mt-2 grid grid-cols-[6rem_1fr] gap-2">
                    <Input aria-label={`Nummer voor ${a.code}`} value={t.code} onChange={(e) => onChange(a.code, { ...t, code: e.target.value.trim() })} />
                    <Input aria-label={`Naam voor ${a.code}`} value={t.name} onChange={(e) => onChange(a.code, { ...t, name: e.target.value })} />
                  </div>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
