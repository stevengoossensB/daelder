import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { CAR_ACCOUNT_CODES, isCarVatCode } from '@/core/belgium/car-vat';
import { type VatCodeDef } from '@/core/vat';
import { ledgerAccounts, vatCodes } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from '../context';
import { requireCountry } from '../country';
import { mutate, parseInput, read } from '../run';

/**
 * How the owner deducts the VAT on cars (docs/beslissingen-belgie.md BE27): the VAT code that the car accounts
 * suggest. It is kept as the default code of those accounts, so everything that suggests a code follows it and
 * nothing that is booked changes. A setting, so not available through MCP (SPEC.md); list_ledger_accounts shows it.
 */

const ONLY = 'De btw-aftrek voor auto’s';

export const carVatSchema = z.object({
  /** The code all car accounts suggest; null when they differ or have none. */
  vatCodeId: z.uuid().nullable(),
  accounts: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string(), defaultVatCodeId: z.uuid().nullable() })),
  /** The codes to choose from, the highest deduction first. */
  options: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string(), deductibleBps: z.number().int() })),
});
export type CarVat = z.infer<typeof carVatSchema>;

async function carVat(tx: Tx, ctx: Ctx): Promise<CarVat> {
  const accounts = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, defaultVatCodeId: ledgerAccounts.defaultVatCodeId })
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), inArray(ledgerAccounts.code, [...CAR_ACCOUNT_CODES]), isNull(ledgerAccounts.archivedAt)))
    .orderBy(asc(ledgerAccounts.code));
  const codes = await tx.select().from(vatCodes).where(and(eq(vatCodes.administrationId, ctx.administrationId), isNull(vatCodes.archivedAt))).orderBy(asc(vatCodes.code));
  const chosen = new Set(accounts.map((a) => a.defaultVatCodeId));
  return {
    vatCodeId: chosen.size === 1 ? (accounts[0]?.defaultVatCodeId ?? null) : null,
    accounts,
    options: codes
      .filter((c) => isCarVatCode(c as unknown as VatCodeDef))
      .map((c) => ({ id: c.id, code: c.code, name: c.name, deductibleBps: c.deductibleBps }))
      .sort((a, b) => b.deductibleBps - a.deductibleBps),
  };
}

export function getCarVat(ctx: Ctx): Promise<CarVat> {
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    return carVat(tx, ctx);
  });
}

export const setCarVatInput = z.object({ vatCodeId: z.uuid(), idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** Makes a code the suggestion of every car account. Bookings and drafts keep the code they have. */
export function setCarVat(ctx: Ctx, input: z.input<typeof setCarVatInput>): Promise<CarVat> {
  const { idempotencyKey, vatCodeId } = parseInput(setCarVatInput, input);
  return mutate(ctx, { action: 'administration.set_car_vat', entityType: 'administration', input: { vatCodeId }, idempotencyKey }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const { accounts, options } = await carVat(tx, ctx);
    const code = options.find((o) => o.id === vatCodeId);
    if (!code) throw new ServiceError('validation', 'Kies een inkoopcode van 21% waarvan de btw maar voor een deel aftrekbaar is.');
    if (accounts.length === 0) throw new ServiceError('validation', `Er is geen rekening voor auto’s (${CAR_ACCOUNT_CODES.join(' of ')}) in gebruik.`);
    await tx
      .update(ledgerAccounts)
      .set({ defaultVatCodeId: vatCodeId })
      .where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), inArray(ledgerAccounts.id, accounts.map((a) => a.id))));
    return { result: await carVat(tx, ctx), entityId: ctx.administrationId, summary: { code: code.code, accounts: accounts.map((a) => a.code) } };
  });
}
