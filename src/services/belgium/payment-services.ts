import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { pairReceipts } from '@/core/belgium/pleo';
import { PaymentReportError, type StripeReport, parseStripePayouts, stripeEntryLines } from '@/core/belgium/stripe';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { ledgerAccounts, pleoReceipts, stripePayoutEntries, vatCodes } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { isLocked } from '../closing';
import { requireCountry } from '../country';
import { type Ctx, ServiceError, notFound } from '../context';
import { insertManualEntryDraft, toDef } from '../manual-entries';
import { uploadPurchaseDocument } from '../purchases';
import { mutate, parseInput, read, requirePermission } from '../run';

/**
 * Payment services beside the bank (docs/beslissingen-belgie.md BE40, BE41): payouts of Stripe become memoriaal drafts over a
 * clearing account, and receipts of Pleo become purchase drafts next to their payment. Nothing is posted here.
 */

const ONLY = 'Betaaldiensten';
const CLEARING = '580100';
/** The bank receives a payout within a few days. */
const BANK_DAYS = 10;
const MAX_REPORT_BYTES = 5 * 1024 * 1024;
const cents = z.number().int();
const idempotencyKey = z.string().min(1).max(200).optional();
const bytesOf = z.custom<Uint8Array>((v) => v instanceof Uint8Array && v.byteLength > 0, 'Geen bestand.');

export const paymentServicesSchema = z.object({
  year: z.number().int(),
  stripe: z.object({
    clearingAccount: z.string(),
    clearingBalanceCents: cents.describe('Saldo van de tussenrekening nu. Nul als elke uitbetaling op de bank staat en is geboekt.'),
    payouts: z.array(
      z.object({
        payoutId: z.string(),
        date: z.string(),
        netCents: cents,
        entries: z.array(z.object({ manualEntryId: z.uuid(), date: z.string(), salesCents: cents, refundsCents: cents, feesCents: cents, status: z.enum(['draft', 'posted', 'reversed']) })),
        bank: z.enum(['found', 'missing', 'several']).describe('Of er rond de datum een banktransactie van precies dit bedrag is.'),
        bankTransactionId: z.uuid().nullable(),
      }),
    ),
  }),
  pleo: z.array(
    z.object({
      bankTransactionId: z.uuid(),
      date: z.string(),
      amountCents: cents,
      name: z.string().nullable(),
      receiptNumber: z.string().nullable(),
      purchaseDocumentId: z.uuid().nullable(),
      purchaseStatus: z.string().nullable(),
    }),
  ),
});
export type PaymentServices = z.infer<typeof paymentServicesSchema>;

export const stripeResultSchema = z.object({
  created: z.array(z.object({ payoutId: z.string(), date: z.string(), netCents: cents, manualEntryIds: z.array(z.uuid()) })),
  alreadyThere: z.number().int(),
  skipped: z.array(z.object({ payoutId: z.string(), date: z.string(), reason: z.string() })),
  unsettledRows: z.number().int(),
});
export type StripeResult = z.infer<typeof stripeResultSchema>;

export const receiptsResultSchema = z.object({
  attached: z.array(z.object({ name: z.string(), bankTransactionId: z.uuid(), purchaseDocumentId: z.uuid() })),
  alreadyThere: z.number().int(),
  skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
});
export type ReceiptsResult = z.infer<typeof receiptsResultSchema>;

const yearInput = z.object({ year: z.number().int().min(FIRST_ENTRY_YEAR).max(2099) }).strict();

export async function getPaymentServices(ctx: Ctx, input: z.input<typeof yearInput>): Promise<PaymentServices> {
  const { year } = parseInput(yearInput, input);
  const [from, to] = [`${year}-01-01`, `${year}-12-31`];
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const adm = ctx.administrationId;
    const entries = await tx.execute<{ payout_id: string; payout_date: string; net: string; entry: string; date: string; sales: string; refunds: string; fees: string; status: 'draft' | 'posted' | 'reversed' }>(sql`
      select s.payout_id, s.payout_date::text, s.payout_net_cents::text as net, s.manual_entry_id as entry, m.date::text as date,
             s.sales_cents::text as sales, s.refunds_cents::text as refunds, s.fees_cents::text as fees,
             case when e.id is null then 'draft' when exists (select 1 from journal_entries v where v.administration_id = e.administration_id and v.reverses_entry_id = e.id) then 'reversed' else 'posted' end as status
        from stripe_payout_entries s
        join manual_entries m on m.administration_id = s.administration_id and m.id = s.manual_entry_id
        left join journal_entries e on e.administration_id = s.administration_id and e.manual_entry_id = s.manual_entry_id and e.reverses_entry_id is null
       where s.administration_id = ${adm} and s.payout_date between ${from}::date and ${to}::date
       order by s.payout_date desc, s.payout_id, s.month`);
    const bank = await tx.execute<{ payout_id: string; n: number; id: string | null }>(sql`
      select p.payout_id, count(t.id)::int as n, min(t.id::text) as id
        from (select distinct payout_id, payout_date, payout_net_cents from stripe_payout_entries where administration_id = ${adm} and payout_date between ${from}::date and ${to}::date) p
        left join bank_transactions t on t.administration_id = ${adm} and t.amount_cents = p.payout_net_cents and t.booking_date between p.payout_date and p.payout_date + ${BANK_DAYS}::int
       group by p.payout_id`);
    const payouts = new Map<string, PaymentServices['stripe']['payouts'][number]>();
    for (const e of entries.rows) {
      const found = bank.rows.find((b) => b.payout_id === e.payout_id);
      const n = found?.n ?? 0;
      const p = payouts.get(e.payout_id) ?? { payoutId: e.payout_id, date: e.payout_date, netCents: Number(e.net), entries: [], bank: n === 0 ? 'missing' : n === 1 ? 'found' : 'several', bankTransactionId: n === 1 ? found!.id : null };
      payouts.set(e.payout_id, p);
      p.entries.push({ manualEntryId: e.entry, date: e.date, salesCents: Number(e.sales), refundsCents: Number(e.refunds), feesCents: Number(e.fees), status: e.status });
    }
    const balance = await tx.execute<{ code: string; name: string; total: string }>(sql`
      select a.code, a.name, coalesce((select sum(l.amount_cents) from journal_lines l where l.administration_id = a.administration_id and l.ledger_account_id = a.id), 0)::text as total
        from ledger_accounts a where a.administration_id = ${adm} and a.code = ${CLEARING}`);
    const pleo = await pleoPayments(tx, ctx, { from, to });
    const clearing = balance.rows[0];
    return {
      year,
      stripe: { clearingAccount: clearing ? `${clearing.code} ${clearing.name}` : CLEARING, clearingBalanceCents: Number(clearing?.total ?? 0), payouts: [...payouts.values()] },
      pleo: pleo.map(({ id, ...p }) => ({ bankTransactionId: id, ...p })),
    };
  });
}

/** Payments that came from an export of Pleo, with their receipt. */
async function pleoPayments(tx: Tx, ctx: Ctx, period?: { from: string; to: string }) {
  const r = await tx.execute<{ id: string; date: string; amount: string; name: string | null; receipt: string | null; document: string | null; status: string | null }>(sql`
    select t.id, t.booking_date::text as date, t.amount_cents::text as amount, t.counterparty_name as name, nullif(t.raw->>'Receipt', '') as receipt, d.id as document, d.status
      from bank_transactions t
      join bank_imports i on i.administration_id = t.administration_id and i.id = t.import_id and i.format = 'pleo'
      left join pleo_receipts p on p.administration_id = t.administration_id and p.bank_transaction_id = t.id
      left join purchase_documents d on d.administration_id = p.administration_id and d.id = p.purchase_document_id
     where t.administration_id = ${ctx.administrationId} ${period ? sql`and t.booking_date between ${period.from}::date and ${period.to}::date` : sql``}
     order by t.booking_date desc, t.id desc`);
  return r.rows.map((x) => ({ id: x.id, date: x.date, amountCents: Number(x.amount), name: x.name, receiptNumber: x.receipt, purchaseDocumentId: x.document, purchaseStatus: x.status }));
}

// ===== Stripe =====

export const createStripeDraftsInput = z
  .object({
    bytes: bytesOf,
    salesAccountId: z.uuid(),
    salesVatCodeId: z.uuid(),
    feesAccountId: z.uuid(),
    /** The user confirms the VAT on the fees by choosing its code; the app only proposes reverse charge. */
    feesVatCodeId: z.uuid(),
    idempotencyKey,
  })
  .strict();

/** One draft per payout and month of the sales. Payouts that are already there, or that are not certain, are left out. */
export async function createStripeDrafts(ctx: Ctx, input: z.input<typeof createStripeDraftsInput>): Promise<StripeResult> {
  const { idempotencyKey: key, bytes, ...data } = parseInput(createStripeDraftsInput, input);
  await requirePermission(ctx, 'stripe_payout.create_drafts');
  if (bytes.byteLength > MAX_REPORT_BYTES) throw new ServiceError('validation', 'Het rapport is groter dan 5 MB.');
  let report: StripeReport;
  try {
    report = parseStripePayouts(new TextDecoder().decode(bytes));
  } catch (e) {
    if (e instanceof PaymentReportError) throw new ServiceError('validation', e.message);
    throw e;
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return mutate(ctx, { action: 'stripe_payout.create_drafts', entityType: 'stripe_payout', input: { sha256, ...data }, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const adm = ctx.administrationId;
    // Two uploads of one report at the same time would both find nothing.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`stripe:${adm}`}, 0))`);
    const accounts = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, adm));
    const byCode = (code: string) => accounts.find((a) => a.code === code);
    const byRole = (role: string) => accounts.find((a) => a.systemRole === role)!;
    const clearing = byCode(CLEARING);
    if (!clearing) throw notFound(`Grootboekrekening ${CLEARING}`);
    const sales = accounts.find((a) => a.id === data.salesAccountId);
    const fees = accounts.find((a) => a.id === data.feesAccountId);
    if (sales?.type !== 'revenue') throw new ServiceError('validation', 'Kies een omzetrekening voor de verkopen.');
    if (fees?.type !== 'expense' || fees.systemRole) throw new ServiceError('validation', 'Kies een kostenrekening voor de kosten van Stripe.');
    const codes = await tx.select().from(vatCodes).where(and(eq(vatCodes.administrationId, adm), inArray(vatCodes.id, [data.salesVatCodeId, data.feesVatCodeId])));
    const [salesCode, feesCode] = [data.salesVatCodeId, data.feesVatCodeId].map((id) => codes.find((c) => c.id === id));
    if (salesCode?.direction !== 'sales') throw new ServiceError('validation', 'Kies een btw-code voor verkoop.');
    if (feesCode?.direction !== 'purchase' || feesCode.mechanism === 'charged') throw new ServiceError('validation', 'Kies voor de kosten een btw-code zonder btw op de factuur: Stripe rekent een Belgische onderneming geen btw aan.');

    const stored = new Set((await tx.select({ id: stripePayoutEntries.payoutId, month: stripePayoutEntries.month }).from(stripePayoutEntries).where(eq(stripePayoutEntries.administrationId, adm))).map((r) => `${r.id}|${r.month}`));
    const result: StripeResult = { created: [], alreadyThere: 0, skipped: [...report.skipped], unsettledRows: report.unsettledRows };
    for (const p of report.payouts) {
      const filled = p.parts.filter((x) => x.salesCents !== 0 || x.refundsCents !== 0 || x.feesCents !== 0);
      // Of a payout with two entries, one may have been deleted as a draft: only that one comes back.
      const parts = filled.filter((x) => !stored.has(`${p.id}|${x.month}`));
      if (filled.length > 0 && parts.length === 0) {
        result.alreadyThere++;
        continue;
      }
      let locked = false;
      for (const part of parts) locked ||= await isLocked(tx, ctx, part.date, ['full', 'vat']);
      if (locked || parts.length === 0) {
        result.skipped.push({ payoutId: p.id, date: p.date, reason: locked ? 'Er zitten verkopen in van een periode die al is afgesloten.' : 'Er staan geen bedragen in.' });
        continue;
      }
      const manualEntryIds: string[] = [];
      for (const part of parts) {
        const lines = stripeEntryLines(part, { accounts: { clearing: clearing.id, sales: sales.id, fees: fees.id, vatPayable: byRole('vat_payable').id, vatReceivable: byRole('vat_receivable').id }, salesCode: toDef(salesCode), feesCode: toDef(feesCode) });
        const draft = await insertManualEntryDraft(tx, ctx, {
          date: part.date,
          description: `Stripe-uitbetaling ${p.id} van ${p.date}`,
          lines: lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: l.description, vatCodeId: l.vatCode === null ? null : l.vatCode === salesCode.code ? salesCode.id : feesCode.id, salesInvoiceId: null, purchaseDocumentId: null })),
        });
        await tx.insert(stripePayoutEntries).values({ administrationId: adm, payoutId: p.id, payoutDate: p.date, payoutNetCents: p.netCents, month: part.month, salesCents: part.salesCents, refundsCents: part.refundsCents, feesCents: part.feesCents, manualEntryId: draft.id, createdByUserId: ctx.userId });
        manualEntryIds.push(draft.id);
      }
      result.created.push({ payoutId: p.id, date: p.date, netCents: p.netCents, manualEntryIds });
    }
    return { result, summary: { created: result.created.length, alreadyThere: result.alreadyThere, skipped: result.skipped.length } };
  });
}

// ===== Pleo =====

export const attachPleoReceiptsInput = z.object({ files: z.array(z.object({ filename: z.string().trim().min(1).max(255), bytes: bytesOf }).strict()).min(1).max(100), idempotencyKey }).strict();

/** Each receipt whose number belongs to exactly one payment becomes a purchase draft beside it. */
export async function attachPleoReceipts(ctx: Ctx, input: z.input<typeof attachPleoReceiptsInput>): Promise<ReceiptsResult> {
  const { files, idempotencyKey: key } = parseInput(attachPleoReceiptsInput, input);
  await requirePermission(ctx, 'pleo_receipt.attach');
  const payments = await read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    return pleoPayments(tx, ctx);
  });
  if (payments.length === 0) throw new ServiceError('validation', 'Er zijn nog geen betalingen van Pleo. Importeer eerst de export van Pleo bij Bank.');
  const { pairs, skipped } = pairReceipts(payments.map((p) => ({ id: p.id, receipt: p.receiptNumber })), files.map((f) => ({ name: f.filename, hash: createHash('sha256').update(f.bytes).digest('hex') })));
  const result: ReceiptsResult = { attached: [], alreadyThere: 0, skipped };
  for (const pair of pairs) {
    const file = files[pair.file]!;
    if (payments.find((p) => p.id === pair.paymentId)!.purchaseDocumentId) {
      result.alreadyThere++;
      continue;
    }
    try {
      const doc = await uploadPurchaseDocument(ctx, { filename: file.filename, bytes: new Uint8Array(file.bytes) });
      const linked = await mutate<boolean>(ctx, { action: 'pleo_receipt.attach', entityType: 'purchase_document', input: { bankTransactionId: pair.paymentId, purchaseDocumentId: doc.id }, idempotencyKey: key && `${key}:${pair.receiptNumber}` }, async (tx) => {
        const rows = await tx
          .insert(pleoReceipts)
          .values({ administrationId: ctx.administrationId, bankTransactionId: pair.paymentId, purchaseDocumentId: doc.id, receiptNumber: pair.receiptNumber, createdByUserId: ctx.userId })
          .onConflictDoNothing()
          .returning({ id: pleoReceipts.id });
        return { result: rows.length === 1, entityId: doc.id };
      });
      if (linked) result.attached.push({ name: file.filename, bankTransactionId: pair.paymentId, purchaseDocumentId: doc.id });
      else result.skipped.push({ name: file.filename, reason: 'Dit bestand hoort al bij een andere betaling.' });
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      result.skipped.push({ name: file.filename, reason: e.message });
    }
  }
  return result;
}
