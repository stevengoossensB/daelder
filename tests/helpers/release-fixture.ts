import { type SoftPasskey } from './authenticator';

/**
 * An invented installation of a released version (tests/fixtures/releases/<version>), made by
 * scripts/release-fixture.ts with the code of that release. `backup/` is a backup as that version made it.
 */
export interface ReleaseFixture {
  version: string;
  /** The last migration of that version. */
  migration: string;
  appUrl: string;
  /** Invented; the signing keys in the database are encrypted with it. */
  authSecret: string;
  userId: string;
  administrationId: string;
  passkey: SoftPasskey;
  /** An MCP connection made through the real OAuth flow, valid until 2099. */
  mcp: { clientId: string; refreshToken: string };
  /** What the release itself answered, see releaseView(). */
  expected: unknown;
}

type Reports = Pick<typeof import('../../src/services/reports'), 'getVatReport' | 'getBalanceSheet' | 'getProfitAndLoss'>;
type Closing = Pick<typeof import('../../src/services/closing'), 'listVatReturns' | 'listFiscalYearClosings' | 'listPeriodLocks'>;
type Ctx = import('../../src/services/context').Ctx;

/** The figures, closed periods and drill-down that must be the same after an update. */
export async function releaseView(ctx: Ctx, services: Reports & Closing): Promise<unknown> {
  const out: Record<string, unknown> = {
    vatReturns: await services.listVatReturns(ctx),
    closings: await services.listFiscalYearClosings(ctx),
    locks: await services.listPeriodLocks(ctx),
  };
  for (const year of [2025, 2026]) {
    out[`vat ${year}`] = await services.getVatReport(ctx, { year });
    out[`balance ${year}`] = await services.getBalanceSheet(ctx, { date: `${year}-12-31` });
    out[`result ${year}`] = await services.getProfitAndLoss(ctx, { from: `${year}-01-01`, to: `${year}-12-31` } as never);
  }
  return JSON.parse(JSON.stringify(out));
}
