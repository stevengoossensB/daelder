import { Field } from '@/components/form-bits';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { CONSOLIDATION, CONSOLIDATION_CODES, type Participation } from '@/core/belgium/annual-accounts-full';
import { formatEuro } from '@/core/money';
import type { AnnualAccountsView } from '@/services/belgium/annual-accounts';

type Full = NonNullable<AnnualAccountsView['full']>;
type Note = Full['notes'][number];

/** Empty rows to add to, below what is there. */
const NEW_LINES = 2;
const euro = (cents: number) => formatEuro(cents).slice(4);
const show = (type: string, n: number) => (type.startsWith('am') ? euro(n) : type === 'dec1' ? `${Math.trunc(n / 10)},${n % 10}` : String(n));
const PAIR = 'grid gap-5 @2xl/main:grid-cols-2';

function Cell({ note, column, value, typed }: { note: Note; column: 'v' | 'p'; value: number | null; typed: number | undefined }) {
  if (value === null) return <TableCell />;
  if (note.derived) return <TableCell className="text-right tabular-nums" data-testid={`note-${note.code}`}>{show(note.type, value)}</TableCell>;
  return (
    <TableCell>
      <Input name={`${column}.${note.code}`} aria-label={`${note.code} ${note.label}${column === 'p' ? ', vorig jaar' : ''}`} inputMode={note.type.startsWith('int') ? 'numeric' : 'decimal'} defaultValue={typed === undefined ? '' : show(note.type, typed)} placeholder={show(note.type, value)} className="ml-auto w-36 text-right" />
    </TableCell>
  );
}

function Notes({ notes, v }: { notes: Note[]; v: AnnualAccountsView }) {
  const { values, priorValues } = v.input.full;
  return (
    <Table>
      <TableHeader><TableRow><TableHead>Rubriek</TableHead><TableHead>Code</TableHead><TableHead className="text-right">{v.year}</TableHead><TableHead className="text-right">{v.year - 1}</TableHead></TableRow></TableHeader>
      <TableBody>
        {notes.map((n, i) => {
          const start = n.code.endsWith('P');
          return (
            <TableRow key={n.code}>
              <TableCell className="whitespace-normal">{n.heading && n.heading !== notes[i - 1]?.heading && <span className="block text-muted-foreground">{n.heading}</span>}{n.label}</TableCell>
              <TableCell>{n.code}</TableCell>
              {start ? <TableCell /> : <Cell note={n} column="v" value={n.current} typed={values[n.code]} />}
              {start ? <Cell note={n} column="v" value={n.current} typed={values[n.code]} /> : <Cell note={n} column="p" value={n.prior} typed={priorValues[n.code]} />}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function Lines({ table, v }: { table: Full['lineTables'][number]; v: AnnualAccountsView }) {
  const lines = v.input.full.lines[table.id] ?? [];
  const rows = Math.min(lines.length + NEW_LINES, 200);
  const field = (i: number, name: 'amount' | 'prior' | 'shares', label: string, value: string) => <Input name={`l.${table.id}.${i}.${name}`} aria-label={`${table.label}: ${label}, regel ${i + 1}`} placeholder={label} inputMode={name === 'shares' ? 'numeric' : 'decimal'} defaultValue={value} className="w-32 text-right" />;
  return (
    <div className="flex flex-col gap-2">
      <p>{table.label}</p>
      <input type="hidden" name={`rows.${table.id}`} value={rows} />
      {Array.from({ length: rows }, (_, i) => {
        const l = lines[i];
        return (
          <div key={i} className="flex flex-wrap gap-2">
            <Input name={`l.${table.id}.${i}.title`} aria-label={`${table.label}: omschrijving, regel ${i + 1}`} placeholder="Omschrijving" maxLength={5000} defaultValue={l?.title ?? ''} className="min-w-56 flex-1" />
            {table.shares && field(i, 'shares', 'Aandelen', l?.shares ? String(l.shares) : '')}
            {field(i, 'amount', 'Bedrag', l?.amountCents ? euro(l.amountCents) : '')}
            {table.prior && field(i, 'prior', 'Vorig jaar', l?.priorCents ? euro(l.priorCents) : '')}
          </div>
        );
      })}
    </div>
  );
}

function ParticipationFields({ p, i }: { p?: Participation; i: number }) {
  const field = (name: string, label: string, value: string, type = 'text') => <Field label={label} htmlFor={`part${i}-${name}`}><Input id={`part${i}-${name}`} name={`part${i}.${name}`} type={type} defaultValue={value} maxLength={200} /></Field>;
  const percentage = (bps: number | undefined) => (bps ? `${Math.trunc(bps / 100)},${String(bps % 100).padStart(2, '0')}` : '');
  return (
    <fieldset className="flex flex-col gap-4 rounded-lg border border-rule p-4">
      <legend className="px-1">{p?.name ?? 'Deelneming toevoegen'}</legend>
      <div className={PAIR}>
        {field('name', 'Naam', p?.name ?? '')}{field('enterpriseNumber', 'Ondernemingsnummer (Belgisch)', p?.enterpriseNumber ?? '')}
        {field('street', 'Straat', p?.street ?? '')}{field('number', 'Huisnummer', p?.number ?? '')}{field('postalCode', 'Postcode', p?.postalCode ?? '')}{field('city', 'Gemeente', p?.city ?? '')}{field('country', 'Land (code)', p?.country ?? 'BE')}
        {field('kind', 'Aard van de aandelen', p?.kind ?? '')}{field('shares', 'Aantal aandelen', p?.shares ? String(p.shares) : '')}{field('direct', 'Rechtstreeks (%)', percentage(p?.directBps))}{field('subsidiaries', 'Via dochters (%)', percentage(p?.subsidiariesBps))}
        {field('accountsOn', 'Laatste jaarrekening per', p?.accountsOn ?? '', 'date')}{field('currency', 'Munt (code)', p?.currency ?? 'EUR')}{field('equity', 'Eigen vermogen', p?.accountsOn ? euro(p.equityCents) : '')}{field('result', 'Nettoresultaat', p?.accountsOn ? euro(p.resultCents) : '')}
      </div>
    </fieldset>
  );
}

/** Open once something is typed in it, so that a line stays in sight after saving. */
const Section = ({ title, id, open, children }: { title: string; id: string; open: boolean; children: React.ReactNode }) => (
  <details open={open} className="border-t border-rule pt-4" data-testid={`note-section-${id}`}>
    <summary className="cursor-pointer">{title}</summary>
    <div className="mt-4 flex flex-col gap-6">{children}</div>
  </details>
);

/** The notes of the full model (BE111): what the books say stands in grey, what is typed goes before it. */
export function FullNotesFields({ v, full }: { v: AnnualAccountsView; full: Full }) {
  const { input } = v;
  const titles = new Map(full.notes.map((n) => [n.section, n.title]));
  const ids = [...new Set([...full.notes, ...full.lineTables, ...full.texts].map((x) => x.section)), '6.5.1', '6.18.1'].sort((a, b) => a.localeCompare(b, 'nl', { numeric: true }));
  const { values, priorValues, lines, texts } = input.full;
  const typed = (id: string) =>
    full.notes.some((n) => n.section === id && (n.code in values || n.code in priorValues)) || full.lineTables.some((t) => t.section === id && lines[t.id]?.length) || full.texts.some((t) => t.section === id && texts[t.id]);
  const partRows = Math.min(input.full.participations.length + 1, 200);
  const held = (
      <Section key="6.5.1" id="6.5.1" open={input.full.participations.length > 0} title="6.5.1 Deelnemingen">
        <p className="text-muted-foreground">Ondernemingen waarin de vennootschap een deelneming heeft, of minstens 10% van de aandelen. Een rij zonder naam telt niet mee.</p>
        <input type="hidden" name="participationRows" value={partRows} />
        {Array.from({ length: partRows }, (_, i) => <ParticipationFields key={i} i={i} p={input.full.participations[i]} />)}
      </Section>
  );
  const group = (
      <Section key="6.18.1" id="6.18.1" open={input.full.consolidation !== 'none'} title="6.18.1 Geconsolideerde jaarrekening">
        <Field label="Geconsolideerde jaarrekening" htmlFor="aa-consolidation" hint="Is de vennootschap vrijgesteld omdat haar moeder consolideert? Vul dat aan in de toepassing van de Nationale Bank.">
          <NativeSelect id="aa-consolidation" name="consolidation" defaultValue={input.full.consolidation}>{CONSOLIDATION_CODES.map((c) => <option key={c} value={c}>{CONSOLIDATION[c].label}</option>)}</NativeSelect>
        </Field>
      </Section>
  );
  return (
    <div className="flex flex-col gap-4" data-testid="full-notes">
      <div className="border-t border-rule pt-4">
        <h3 className="font-medium">Toelichting van het volledig model</h3>
        <p className="mt-1 text-muted-foreground">Een grijs bedrag komt uit de boekhouding en wordt gebruikt zolang het veld leeg is. Vul alleen in wat de boekhouding niet weet of wat anders moet. Een code zonder veld wordt berekend.</p>
      </div>
      <input type="hidden" name="fullForm" value="1" />
      {full.priorHeadings.length > 0 && (
        <Section id="prior" open={full.priorHeadings.some((h) => h.code in input.full.priorValues)} title={`Cijfers van ${v.year - 1} die de vorige neerlegging niet had`}>
          <p className="text-muted-foreground">De vorige jaarrekening had een kleiner model. Vul de bedragen van {v.year - 1} in die er niet in staan.</p>
          <div className={PAIR}>
            {full.priorHeadings.map((h) => {
              const typed = input.full.priorValues[h.code];
              return <Field key={h.code} label={`${h.label} (${h.code})`} htmlFor={`prior-${h.code}`}><Input id={`prior-${h.code}`} name={`h.${h.code}`} inputMode="decimal" defaultValue={typed === undefined ? '' : euro(typed)} className="text-right" /></Field>;
            })}
          </div>
        </Section>
      )}
      {ids.map((id) => id === '6.5.1' ? held : id === '6.18.1' ? group : (
        <Section key={id} id={id} open={typed(id)} title={`${id} ${titles.get(id) ?? 'Voorzieningen voor overige risico’s en kosten'}`}>
          {full.notes.some((n) => n.section === id) && <Notes notes={full.notes.filter((n) => n.section === id)} v={v} />}
          {full.lineTables.filter((t) => t.section === id).map((t) => <Lines key={t.id} table={t} v={v} />)}
          {full.texts.filter((t) => t.section === id).map((t) => <Field key={t.id} label={t.label} htmlFor={`text-${t.id}`}><Textarea id={`text-${t.id}`} name={`t.${t.id}`} rows={3} defaultValue={input.full.texts[t.id] ?? ''} /></Field>)}
        </Section>
      ))}
    </div>
  );
}
