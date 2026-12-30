import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { FiledAccountsError, type FiledAccounts, type FiledFigures, openingBalance, openingDifferences, parseFiledAccounts } from '@/core/belgium/filed-accounts';
import { type CapitalModel, SECTION_NAMES, sectionRubrics } from '@/core/belgium/nbb-rubrics';
import { filedAccounts, ledgerAccounts, manualEntries } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from '../context';
import { storeDocument } from '../documents';
import { insertManualEntryDraft } from '../manual-entries';
import { mutate, parseInput, read } from '../run';
import { limitUploads } from '../upload-limit';
import { requireBelgianCompany } from './company';

/**
 * Last year's annual accounts as filed with the National Bank (docs/beslissingen-belgie.md BE33): the figures stay as
 * comparatives, and a memoriaal draft opens the next year with them.
 */

const ONLY = 'Starten vanaf een neergelegde jaarrekening';
const MAX_BYTES = 5 * 1024 * 1024;
const idempotencyKey = z.string().min(1).max(200).optional();

const rubricSchema = z.object({ section: z.enum(SECTION_NAMES as ['assets', ...typeof SECTION_NAMES]), code: z.string(), label: z.string(), currentCents: z.number().int(), priorCents: z.number().int() });

export const filedAccountsViewSchema = z.object({
  id: z.uuid(),
  fiscalYear: z.number().int(),
  companyName: z.string().nullable(),
  modelSize: z.enum(['micro', 'abridged', 'full']),
  /** With capital (nv) or without (bv, cv). */
  capital: z.enum(['capital', 'no_capital']),
  documentId: z.uuid(),
  /** Every heading the filing gives, for its year and the year before it. */
  rubrics: z.array(rubricSchema),
  opening: z
    .object({
      manualEntryId: z.uuid(),
      date: z.string(),
      status: z.enum(['draft', 'posted', 'reversed']),
      /** What the filing does not tell; the user settles it before posting. */
      notes: z.array(z.object({ rubric: z.string(), label: z.string(), amountCents: z.number().int(), account: z.string(), note: z.string() })),
      /** Headings the entry no longer gives back as filed, because amounts were moved. */
      differences: z.array(z.object({ code: z.string(), label: z.string(), filedCents: z.number().int(), bookedCents: z.number().int() })),
    })
    .nullable(),
});
export type FiledAccountsView = z.infer<typeof filedAccountsViewSchema>;
export const filedAccountsListSchema = z.object({ items: z.array(filedAccountsViewSchema) });

type Row = typeof filedAccounts.$inferSelect;
interface StoredFigures {
  current: FiledFigures;
  prior: FiledFigures;
  /** Of the full model; a filing that was read before Daelder knew these has none (BE113). */
  notes?: FiledAccounts['notes'];
}

/** The figures of one filing, for the comparatives of the next annual accounts. */
export async function loadFiledFigures(tx: Tx, ctx: Ctx, fiscalYear: number): Promise<(StoredFigures & { capital: CapitalModel; modelSize: string }) | null> {
  const [row] = await tx.select().from(filedAccounts).where(and(eq(filedAccounts.administrationId, ctx.administrationId), eq(filedAccounts.fiscalYear, fiscalYear)));
  return row ? { ...(row.figures as StoredFigures), capital: row.capital, modelSize: row.modelSize } : null;
}

async function view(tx: Tx, ctx: Ctx, row: Row): Promise<FiledAccountsView> {
  const figures = row.figures as StoredFigures;
  const filed = { periodEnd: `${row.fiscalYear}-12-31`, capital: row.capital, size: row.modelSize, ...figures };
  let opening: FiledAccountsView['opening'] = null;
  if (row.openingEntryId) {
    const [entry] = await tx.select().from(manualEntries).where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.id, row.openingEntryId)));
    const lines = entry!.lines as { ledgerAccountId: string; amountCents: number }[];
    const reversed = await tx.execute(sql`
      select 1 from journal_entries e join journal_entries v on v.administration_id = e.administration_id and v.reverses_entry_id = e.id
       where e.administration_id = ${ctx.administrationId} and e.manual_entry_id = ${row.openingEntryId}`);
    const codes = new Map(
      (lines.length ? await tx.select({ id: ledgerAccounts.id, code: ledgerAccounts.code }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), inArray(ledgerAccounts.id, lines.map((l) => l.ledgerAccountId)))) : []).map((a) => [a.id, a.code]),
    );
    opening = {
      manualEntryId: row.openingEntryId,
      date: entry!.date,
      status: reversed.rows.length ? 'reversed' : (entry!.status as 'draft' | 'posted'),
      notes: openingBalance(filed).lines.flatMap((l) => (l.note ? [{ rubric: l.rubric, label: l.label, amountCents: Math.abs(l.amountCents), account: `${l.account.code} ${l.account.name}`, note: l.note }] : [])),
      differences: openingDifferences(filed, lines.map((l) => ({ code: codes.get(l.ledgerAccountId)!, balanceCents: l.amountCents }))),
    };
  }
  return {
    id: row.id,
    fiscalYear: row.fiscalYear,
    companyName: row.companyName,
    modelSize: row.modelSize,
    capital: row.capital,
    documentId: row.documentId,
    rubrics: SECTION_NAMES.flatMap((section) =>
      sectionRubrics(section, row.capital, row.modelSize === 'full' ? 'full' : 'small').flatMap((r) => {
        const [now, before] = [figures.current[section][r.code] ?? 0, figures.prior[section][r.code] ?? 0];
        return now === 0 && before === 0 ? [] : [{ section, code: r.code, label: r.label, currentCents: now, priorCents: before }];
      }),
    ),
    opening,
  };
}

/** The filings of this administration, newest year first. */
export async function listFiledAccounts(ctx: Ctx): Promise<{ items: FiledAccountsView[] }> {
  return read(ctx, async (tx) => {
    await requireBelgianCompany(tx, ctx, ONLY);
    const rows = await tx.select().from(filedAccounts).where(eq(filedAccounts.administrationId, ctx.administrationId)).orderBy(desc(filedAccounts.fiscalYear));
    const items: FiledAccountsView[] = [];
    for (const row of rows) items.push(await view(tx, ctx, row));
    return { items };
  });
}

/** The accounts of the opening balance; what the chart does not have yet is added. */
async function accountIds(tx: Tx, ctx: Ctx, wanted: readonly { code: string; name: string; type: 'asset' | 'liability' | 'equity' }[]): Promise<Map<string, string>> {
  const existing = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), inArray(ledgerAccounts.code, wanted.map((a) => a.code))));
  const ids = new Map<string, string>();
  for (const a of wanted) {
    const found = existing.find((x) => x.code === a.code);
    if (found && found.type !== a.type) throw new ServiceError('validation', `Rekening ${a.code} bestaat al met een ander type. De beginbalans heeft haar nodig voor ${a.name}.`);
    if (found?.archivedAt) await tx.update(ledgerAccounts).set({ archivedAt: null }).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, found.id)));
    const [row] = found ? [found] : await tx.insert(ledgerAccounts).values({ administrationId: ctx.administrationId, ...a, closesAtYearEnd: false }).returning();
    ids.set(a.code, row!.id);
  }
  return ids;
}

export const importFiledAccountsInput = z
  .object({
    filename: z.string().trim().min(1).max(255),
    bytes: z.custom<Uint8Array>((v) => v instanceof Uint8Array, 'Geen bestand.').refine((b) => b.byteLength > 0 && b.byteLength <= MAX_BYTES, 'Het bestand is leeg of groter dan 5 MB.'),
    /** Prepares the opening balance of the next year. Without it only the figures are kept, as comparatives. */
    opening: z.boolean().default(true),
    idempotencyKey,
  })
  .strict();

export async function importFiledAccounts(ctx: Ctx, input: z.input<typeof importFiledAccountsInput>): Promise<FiledAccountsView> {
  const { idempotencyKey: key, bytes, ...data } = parseInput(importFiledAccountsInput, input);
  limitUploads(ctx);
  return mutate(ctx, { action: 'filed_accounts.import', entityType: 'filed_accounts', input: { ...data, size: bytes.byteLength }, idempotencyKey: key }, async (tx) => {
    const administration = await requireBelgianCompany(tx, ctx, ONLY);
    if (!administration.enterpriseNumber) throw new ServiceError('validation', 'Vul eerst het ondernemingsnummer in bij Instellingen: het bestand moet van dezelfde onderneming zijn.');
    let filed: ReturnType<typeof parseFiledAccounts>;
    let opening: ReturnType<typeof openingBalance>;
    try {
      let xml: string;
      try {
        xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        throw new FiledAccountsError('Dit is geen XBRL-bestand van een jaarrekening. Download bij de Balanscentrale het XBRL-bestand, niet de pdf.');
      }
      filed = parseFiledAccounts(xml);
      opening = openingBalance(filed);
    } catch (e) {
      if (e instanceof FiledAccountsError) throw new ServiceError('validation', e.message);
      throw e;
    }
    if (filed.enterpriseNumber !== administration.enterpriseNumber) throw new ServiceError('validation', `Deze jaarrekening is van een andere onderneming (${filed.enterpriseNumber}).`);
    if (!filed.periodEnd.endsWith('-12-31')) throw new ServiceError('validation', 'Daelder ondersteunt alleen een boekjaar dat op 31 december eindigt.');
    const fiscalYear = Number(filed.periodEnd.slice(0, 4));
    const [existing] = await tx.select({ id: filedAccounts.id }).from(filedAccounts).where(and(eq(filedAccounts.administrationId, ctx.administrationId), eq(filedAccounts.fiscalYear, fiscalYear)));
    if (existing) throw new ServiceError('conflict', `De jaarrekening van ${fiscalYear} is al ingelezen. Verwijder ze eerst.`);
    const document = await storeDocument(tx, ctx, { kind: 'ledger_file', filename: data.filename, mimeType: 'application/xml', bytes });

    let openingEntryId: string | null = null;
    if (data.opening) {
      const earlier = await tx.execute(sql`select 1 from journal_entries where administration_id = ${ctx.administrationId} and date <= ${filed.periodEnd}::date limit 1`);
      if (earlier.rows.length) throw new ServiceError('validation', `Er staan al boekingen in ${fiscalYear} of eerder. Een beginbalans zou die dubbel tellen. Lees het bestand in zonder beginbalans.`);
      const other = await tx.execute(sql`select 1 from filed_accounts where administration_id = ${ctx.administrationId} and opening_entry_id is not null limit 1`);
      if (other.rows.length) throw new ServiceError('validation', 'Er is al een beginbalans uit een andere jaarrekening. Een administratie heeft er maar één.');
      const ids = await accountIds(tx, ctx, opening.lines.map((l) => l.account));
      const draft = await insertManualEntryDraft(tx, ctx, {
        date: opening.date,
        description: `Beginbalans uit de neergelegde jaarrekening van ${fiscalYear}`,
        lines: opening.lines.map((l) => ({ ledgerAccountId: ids.get(l.account.code)!, amountCents: l.amountCents, description: `Rubriek ${l.rubric}: ${l.label}`, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null })),
        documentId: document.id,
        opening: true,
      });
      openingEntryId = draft.id;
    }
    const [row] = await tx
      .insert(filedAccounts)
      .values({ administrationId: ctx.administrationId, fiscalYear, documentId: document.id, modelSize: filed.size, capital: filed.capital, companyName: filed.name?.slice(0, 200) ?? null, figures: { current: filed.current, prior: filed.prior, ...(filed.size === 'full' ? { notes: filed.notes } : {}) } satisfies StoredFigures, openingEntryId, createdByUserId: ctx.userId })
      .returning();
    return { result: await view(tx, ctx, row!), entityId: row!.id, summary: { fiscalYear, model: filed.size, opening: data.opening } };
  });
}

/** Removes a filing with its opening draft; a posted opening balance has to be reversed first. */
export async function deleteFiledAccounts(ctx: Ctx, input: { id: string }): Promise<{ id: string }> {
  const { id } = parseInput(z.object({ id: z.uuid() }).strict(), input);
  return mutate(ctx, { action: 'filed_accounts.delete', entityType: 'filed_accounts', input: { id } }, async (tx) => {
    const [row] = await tx.select().from(filedAccounts).where(and(eq(filedAccounts.administrationId, ctx.administrationId), eq(filedAccounts.id, id)));
    if (!row) throw notFound('Neergelegde jaarrekening');
    // Locks the draft, so it is not posted at the same time.
    if (row.openingEntryId) await tx.select({ id: manualEntries.id }).from(manualEntries).where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.id, row.openingEntryId))).for('update');
    const { opening } = await view(tx, ctx, row);
    if (opening?.status === 'posted') throw new ServiceError('validation', 'De beginbalans is al geboekt. Boek ze eerst tegen bij Memoriaal.');
    await tx.delete(filedAccounts).where(and(eq(filedAccounts.administrationId, ctx.administrationId), eq(filedAccounts.id, id)));
    if (opening?.status === 'draft') await tx.delete(manualEntries).where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.id, opening.manualEntryId)));
    return { result: { id }, entityId: id, summary: { fiscalYear: row.fiscalYear } };
  });
}
