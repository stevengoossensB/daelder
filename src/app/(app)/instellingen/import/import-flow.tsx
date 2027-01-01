'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Money } from '@/components/money';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import type { ErrorDetail } from '@/lib/action';
import type { AccountTarget, LedgerImportPreview, LedgerImportResult } from '@/services/ledger-import';
import { SettingsSection } from '../section';
import { confirmAuditfile, uploadAuditfile } from './actions';

type Option = { id: string; label: string };
type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
const TYPE_LABELS: Record<AccountType, string> = { asset: 'Activa', liability: 'Schulden', equity: 'Eigen vermogen', revenue: '', expense: '' };

interface AccountChoice {
  /** An existing ledger account id, or "new". */
  target: string;
  code: string;
  name: string;
  type: AccountType;
}

function initialChoice(a: LedgerImportPreview['accounts'][number]): AccountChoice {
  const s = a.suggestion;
  if (!s) return { target: '', code: '', name: a.description, type: 'asset' };
  if (s.kind === 'existing') return { target: s.ledgerAccountId, code: '', name: '', type: 'asset' };
  return { target: 'new', code: s.code, name: s.name, type: s.type };
}

export function ImportFlow({ accounts, vatCodes, withVat, result: words }: { accounts: Option[]; vatCodes: Option[]; withVat: boolean; result: { revenue: string; expenses: string } }) {
  const typeLabels: Record<AccountType, string> = { ...TYPE_LABELS, revenue: words.revenue, expense: words.expenses };
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<LedgerImportPreview | null>(null);
  const [choices, setChoices] = useState<Record<string, AccountChoice>>({});
  const [vatChoices, setVatChoices] = useState<Record<string, string>>({});
  const [result, setResult] = useState<LedgerImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [asking, setAsking] = useState(false);
  /** Only asked for a file without an opening balance (B248). */
  const [startsAtZero, setStartsAtZero] = useState(false);
  const [pending, run] = useTransition();

  function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setDetails(undefined);
    setResult(null);
    setPreview(null);
    setStartsAtZero(false);
    const data = new FormData();
    data.set('file', file);
    run(async () => {
      const r = await uploadAuditfile(data);
      if (!r.ok) {
        setError(r.error);
        setDetails(r.details);
        return;
      }
      setPreview(r.data);
      setChoices(Object.fromEntries(r.data.accounts.filter((a) => a.used).map((a) => [a.xafId, initialChoice(a)])));
      setVatChoices(Object.fromEntries(r.data.vatCodes.filter((v) => v.used).map((v) => [v.xafId, v.suggestedVatCodeId ?? ''])));
    });
  }

  const usedAccounts = preview?.accounts.filter((a) => a.used) ?? [];
  const usedVat = preview?.vatCodes.filter((v) => v.used) ?? [];
  const accountsOk = usedAccounts.every((a) => {
    const c = choices[a.xafId];
    return c && (c.target === 'new' ? c.code.trim() !== '' && c.name.trim() !== '' : c.target !== '');
  });
  const vatOk = usedVat.every((v) => vatChoices[v.xafId]);
  const blocked = (preview?.blockers.length ?? 0) > 0;
  const mapped = accountsOk && vatOk;
  const missingOpening = preview?.missingOpeningBalance ?? null;
  const canConfirm = preview !== null && !blocked && mapped && (!missingOpening || startsAtZero);
  // Shown apart, above the others.
  const otherWarnings = preview?.warnings.filter((w) => w !== missingOpening?.warning) ?? [];

  function confirm() {
    if (!preview) return;
    setError(null);
    setDetails(undefined);
    const accountMapping: Record<string, AccountTarget> = {};
    for (const a of usedAccounts) {
      const c = choices[a.xafId]!;
      accountMapping[a.xafId] = c.target === 'new' ? { kind: 'new', code: c.code.trim(), name: c.name.trim(), type: c.type } : { kind: 'existing', ledgerAccountId: c.target };
    }
    run(async () => {
      const r = await confirmAuditfile({ documentId: preview.documentId, accountMapping, vatCodeMapping: vatChoices, ...(missingOpening ? { startsAtZero } : {}) });
      setAsking(false);
      if (!r.ok) {
        setError(r.error);
        setDetails(r.details);
        return;
      }
      setResult(r.data);
      setPreview(null);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {!preview && !result && (
        <SettingsSection title="Auditfile kiezen" description="Kies het .xaf-bestand uit je vorige boekhoudpakket. Je ziet eerst een voorbeeld; er wordt pas iets geboekt na je bevestiging.">
          <label htmlFor="xaf-file" className="sr-only">Auditfile (.xaf)</label>
          <Input id="xaf-file" ref={fileInput} type="file" accept=".xaf,.xml,application/xml,text/xml" disabled={pending} onChange={(e) => onFile(e.target.files?.[0])} className="max-w-md" />
          {pending && <p className="mt-2 text-sm text-muted-foreground" role="status">Bestand wordt gelezen...</p>}
        </SettingsSection>
      )}
      <FormError error={error} details={details} />

      {result && (
        <Alert data-testid="import-result">
          <AlertTitle>Import voltooid: boekjaar {result.fiscalYear}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-5">
              <li>{result.entryCount} boekingen{result.openingEntryId ? ' en een beginbalans' : ''} ({formatDateNl(result.periodStart)} - {formatDateNl(result.periodEnd)})</li>
              <li>{result.accountsCreated} nieuwe grootboekrekeningen</li>
              <li>{result.contactsCreated} nieuwe contacten, {result.contactsMatched} bestaande contacten herkend</li>
              <li>{result.salesInvoicesImported} openstaande verkoopfacturen en {result.purchaseDocumentsImported} openstaande inkoopstukken</li>
              <li>Start van de boekhouding: {formatDateNl(result.bookkeepingStartDate)}</li>
            </ul>
            {result.warnings.length > 0 && (
              <ul className="mt-2 list-disc pl-5">
                {result.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
          </AlertDescription>
        </Alert>
      )}

      {preview && (
        <div className="flex flex-col gap-6" data-testid="import-preview">
          <section className="flex flex-col gap-3 border-t border-rule pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg">Voorbeeld: {preview.filename}</h2>
              <Button type="button" variant="outline" onClick={() => { setPreview(null); if (fileInput.current) fileInput.current.value = ''; }}>
                Ander bestand kiezen
              </Button>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm @2xl/main:grid-cols-4">
              <div><dt className="text-muted-foreground">Formaat</dt><dd data-testid="preview-format">{preview.format === 'xaf_4_0' ? 'XAF 4.0' : 'XAF 3.2'}</dd></div>
              <div><dt className="text-muted-foreground">Boekjaar</dt><dd data-testid="preview-year">{preview.fiscalYear}</dd></div>
              <div><dt className="text-muted-foreground">Periode</dt><dd>{formatDateNl(preview.periodStart)} - {formatDateNl(preview.periodEnd)}</dd></div>
              <div><dt className="text-muted-foreground">Pakket</dt><dd>{preview.software ?? '-'}</dd></div>
              <div><dt className="text-muted-foreground">Bedrijf</dt><dd>{preview.companyName ?? '-'}</dd></div>
              <div><dt className="text-muted-foreground">Rekeningen</dt><dd>{preview.counts.accounts} ({preview.counts.usedAccounts} in gebruik)</dd></div>
              <div><dt className="text-muted-foreground">Boekingen</dt><dd>{preview.counts.transactions} ({preview.counts.lines} regels)</dd></div>
              <div><dt className="text-muted-foreground">Relaties</dt><dd>{preview.counts.relations}</dd></div>
              <div><dt className="text-muted-foreground">Beginbalans (debet)</dt><dd className="tabular-nums">{formatEuro(preview.totals.openingDebitCents)}</dd></div>
              <div><dt className="text-muted-foreground">Boekingen (debet)</dt><dd className="tabular-nums">{formatEuro(preview.totals.transactionsDebitCents)}</dd></div>
            </dl>
          </section>

          {preview.blockers.length > 0 && (
            <Alert variant="destructive" data-testid="preview-blockers">
              <AlertTitle>Deze import kan niet worden doorgevoerd</AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-5">{preview.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
              </AlertDescription>
            </Alert>
          )}
          {missingOpening && (
            <Alert variant="destructive" data-testid="preview-missing-opening">
              <AlertTitle>Geen beginbalans</AlertTitle>
              <AlertDescription>{missingOpening.warning}</AlertDescription>
            </Alert>
          )}
          {otherWarnings.length > 0 && (
            <Alert data-testid="preview-warnings">
              <AlertTitle>Let op</AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-5">{otherWarnings.map((w) => <li key={w}>{w}</li>)}</ul>
              </AlertDescription>
            </Alert>
          )}

          <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="map-accounts">
            <h2 id="map-accounts" className="text-lg">Rekeningen koppelen</h2>
            <p className="text-sm text-muted-foreground">Alleen rekeningen met saldo of boekingen hoeven gekoppeld te worden. Kies een bestaande rekening of maak een nieuwe aan.</p>
            <Table data-testid="account-mapping" className="@max-2xl/main:block">
              <TableHeader className="@max-2xl/main:hidden">
                <TableRow>
                  <TableHead>XAF-rekening</TableHead>
                  <TableHead className="text-right @max-2xl/main:hidden">Beginsaldo (EUR)</TableHead>
                  <TableHead className="text-right">Eindsaldo (EUR)</TableHead>
                  <TableHead className="w-2/5 @max-2xl/main:hidden">Koppelen aan</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="@max-2xl/main:block">
                {usedAccounts.map((a) => {
                  const c = choices[a.xafId]!;
                  const set = (p: Partial<AccountChoice>) => setChoices((cs) => ({ ...cs, [a.xafId]: { ...cs[a.xafId]!, ...p } }));
                  return (
                    <TableRow key={a.xafId} data-testid="account-row" className="@max-2xl/main:grid @max-2xl/main:grid-cols-[1fr_auto]">
                      <TableCell className="whitespace-normal">
                        <div className="font-medium">{a.xafId}</div>
                        <div className="text-xs text-muted-foreground">{a.description}</div>
                      </TableCell>
                      <TableCell className="text-right @max-2xl/main:hidden"><Money cents={a.openingCents} bare /></TableCell>
                      <TableCell className="text-right">
                        <span aria-hidden className="block text-xs text-muted-foreground @2xl/main:hidden">Eindsaldo (EUR)</span>
                        <Money cents={a.closingCents} bare />
                      </TableCell>
                      <TableCell className="@max-2xl/main:col-span-2 @max-2xl/main:px-0">
                        <NativeSelect aria-label={`Koppeling rekening ${a.xafId}`} value={c.target} onChange={(e) => set({ target: e.target.value })}>
                          <option value="">Kies een rekening</option>
                          <option value="new">Nieuwe rekening aanmaken</option>
                          {accounts.map((o) => (
                            <option key={o.id} value={o.id}>{o.label}</option>
                          ))}
                        </NativeSelect>
                        {c.target === 'new' && (
                          <div className="mt-2 grid grid-cols-[5rem_1fr] gap-2 @4xl/main:grid-cols-[5rem_1fr_9rem]">
                            <Input aria-label={`Code nieuwe rekening ${a.xafId}`} placeholder="Code" value={c.code} onChange={(e) => set({ code: e.target.value })} />
                            <Input aria-label={`Naam nieuwe rekening ${a.xafId}`} placeholder="Naam" value={c.name} onChange={(e) => set({ name: e.target.value })} />
                            <NativeSelect className="@max-4xl/main:col-span-2" aria-label={`Soort nieuwe rekening ${a.xafId}`} value={c.type} onChange={(e) => set({ type: e.target.value as AccountType })}>
                              {(Object.keys(typeLabels) as AccountType[]).map((t) => (
                                <option key={t} value={t}>{typeLabels[t]}</option>
                              ))}
                            </NativeSelect>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </section>

          {withVat && (
            <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="map-vat">
              <h2 id="map-vat" className="text-lg">Btw-codes koppelen</h2>
              <Table data-testid="vat-mapping">
                <TableHeader>
                  <TableRow>
                    <TableHead>XAF-btw-code</TableHead>
                    <TableHead className="@max-2xl/main:hidden">Rubrieken</TableHead>
                    <TableHead className="@max-2xl/main:hidden">Regels</TableHead>
                    <TableHead className="w-2/5">Koppelen aan</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {usedVat.length === 0 && (
                    <TableRow><TableCell colSpan={4} className="text-muted-foreground">Geen btw-codes in gebruik.</TableCell></TableRow>
                  )}
                  {usedVat.map((v) => (
                    <TableRow key={v.xafId} data-testid="vat-row">
                      <TableCell className="whitespace-normal">
                        <div className="font-medium">{v.xafId}</div>
                        <div className="text-xs text-muted-foreground">{v.description}</div>
                      </TableCell>
                      <TableCell className="@max-2xl/main:hidden">{v.rubrics.join(', ') || '-'}</TableCell>
                      <TableCell className="tabular-nums @max-2xl/main:hidden">{v.lineCount}</TableCell>
                      <TableCell>
                        <NativeSelect aria-label={`Koppeling btw-code ${v.xafId}`} value={vatChoices[v.xafId] ?? ''} onChange={(e) => setVatChoices((vs) => ({ ...vs, [v.xafId]: e.target.value }))}>
                          <option value="">Kies een btw-code</option>
                          {vatCodes.map((o) => (
                            <option key={o.id} value={o.id}>{o.label}</option>
                          ))}
                        </NativeSelect>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}

          <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="open-items">
            <h2 id="open-items" className="text-lg">Openstaande posten die worden aangemaakt</h2>
            <p className="text-sm text-muted-foreground">Openstaande debiteuren en crediteuren per einde boekjaar, zodat latere betalingen te koppelen zijn.</p>
            <Table data-testid="open-items-preview">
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
                  <TableRow><TableCell colSpan={5} className="text-muted-foreground">Geen openstaande posten.</TableCell></TableRow>
                )}
                {preview.openItems.map((o, i) => (
                  <TableRow key={`${o.number}-${i}`}>
                    <TableCell className="@max-xl/main:hidden">{o.side === 'debtors' ? 'Debiteur' : 'Crediteur'}</TableCell>
                    <TableCell className="whitespace-normal">{o.relationName ?? '-'}</TableCell>
                    <TableCell className="whitespace-normal">{o.number}</TableCell>
                    <TableCell className="@max-xl/main:hidden">{formatDateNl(o.date)}</TableCell>
                    <TableCell className="text-right"><Money cents={o.openCents} bare /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>

          <section className="flex flex-col gap-3 border-t border-rule pt-5">
            <Alert data-testid="import-warning">
              <AlertTitle>Dit kan niet ongedaan worden gemaakt</AlertTitle>
              <AlertDescription>
                Geïmporteerde historie is alleen-lezen: je kunt de boekingen niet meer wijzigen of verwijderen, en hetzelfde boekjaar kan niet nog een keer worden geïmporteerd. Correcties doe je met een memoriaalboeking.
              </AlertDescription>
            </Alert>
            {missingOpening && !blocked && (
              <label className="flex cursor-pointer items-start gap-3 text-sm">
                <Choice type="checkbox" className="mt-0.5 size-4 shrink-0 accent-foreground" checked={startsAtZero} disabled={pending} onChange={(e) => { setStartsAtZero(e.target.checked); setAsking(false); }} data-testid="starts-at-zero" />
                <span>{missingOpening.confirmation}</span>
              </label>
            )}
            {!mapped && !blocked && <p className="text-sm text-muted-foreground">Koppel eerst alle rekeningen{withVat ? ' en btw-codes' : ''} in gebruik.</p>}
            {!asking && (
              <div>
                <Button type="button" disabled={!canConfirm || pending} onClick={() => setAsking(true)} data-testid="import-confirm">
                  Importeren
                </Button>
              </div>
            )}
            {asking && (
              <div role="alertdialog" aria-label="Import bevestigen" className="flex flex-wrap items-center gap-2.5 border-y border-rule py-4" data-testid="import-confirm-box">
                <span className="text-sm">Boekjaar {preview.fiscalYear} nu importeren?</span>
                <Button type="button" disabled={pending} onClick={confirm}>{pending ? 'Bezig...' : 'Ja, importeren'}</Button>
                <Button type="button" variant="outline" disabled={pending} onClick={() => setAsking(false)}>Annuleren</Button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
