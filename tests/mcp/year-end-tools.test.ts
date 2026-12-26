import '../helpers/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bookedPurchase, createBelgianTenant } from '../helpers/belgium';
import { accountId, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool as call, connectMcp, toolError } from '../helpers/mcp';

// PLAN.md 8, row 0: the tools for the end of the year with the real MCP client. The read tools also run in
// belgium-tools.test.ts (another administration, a Dutch administration). A draft books nothing.

type Draft = { id: string; status: string; lines: { ledgerAccountId: string; amountCents: number }[] };
let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createBelgianTenant>>;
let N: Awaited<ReturnType<typeof createTenant>>;
const acc = (code: string) => accountId(A.administrationId, code);
const connect = (t: { userId: string; administrationId: string }, scope?: string) => connectMcp(server.url, t, scope);

/** A write tool needs the scope, a Belgian administration, and one of its own. */
async function refusesOthers(name: string, args: Record<string, unknown>) {
  const reader = await connect(A);
  expect(await toolError(reader, name, args), `${name} with a read token`).not.toBeNull();
  await reader.close();
  const dutch = await connect(N, 'read write');
  expect(await toolError(dutch, name, args), `${name} in a Dutch administration`).toMatch(/Belgische administratie/);
  await dutch.close();
}

beforeAll(async () => {
  server = await startAppServer();
  A = await createBelgianTenant('MCP jaareinde', 'owner', { legalForm: 'company' });
  N = await createTenant('MCP jaareinde NL');
});
afterAll(async () => {
  await server?.close();
});

describe('fixed assets (BE30)', () => {
  it('registers an asset, and prepares its depreciation and its sale as drafts', async () => {
    const bill = await bookedPurchase(A.ctx, { number: 'MCP-A1', date: '2025-01-01', accountCode: '240100', amountCents: 100_000 });
    const client = await connect(A, 'read write');
    const args = { name: 'Laptop', purchase_document_id: bill.id, asset_account_id: await acc('240100'), in_use_on: '2025-01-01', life_months: 48, idempotency_key: 'asset-1' };
    await refusesOthers('create_fixed_asset', args);
    const asset = await call<{ id: string }>(client, 'create_fixed_asset', args);
    expect(asset).toMatchObject({ costCents: 100_000, schedule: [{ year: 2025, chargeCents: 25_000 }, {}, {}, {}] });
    expect(await call(client, 'create_fixed_asset', args)).toMatchObject({ id: asset.id });

    const depreciation = { year: 2025, idempotency_key: 'dep-1' };
    await refusesOthers('create_depreciation_draft', depreciation);
    const draft = await call<Draft>(client, 'create_depreciation_draft', depreciation);
    expect(draft.status).toBe('draft');
    expect(draft.lines.map((l) => [l.ledgerAccountId, l.amountCents])).toEqual([[await acc('630200'), 25_000], [await acc('240109'), -25_000]]);
    expect(await call(client, 'list_fixed_assets', { year: 2025 })).toMatchObject({ dueCents: 25_000, draftCents: 25_000 });

    const sale = { id: asset.id, kind: 'sale', date: '2025-06-01', proceeds_cents: 90_000, idempotency_key: 'sale-1' };
    await refusesOthers('create_asset_disposal_draft', sale);
    expect(await toolError(client, 'create_asset_disposal_draft', sale)).toMatch(/als concept/);
    await client.close();
  });
});
