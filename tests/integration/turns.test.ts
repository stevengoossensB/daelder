import '../helpers/storage';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as bankFile from '../../src/core/bank-file';
import { appPool, closePools } from '../../src/db/pools';
import { withAdministration } from '../../src/db/tenant';
import { BusyError, MAX_ALL_TRANSACTIONS, MAX_TRANSACTIONS, MAX_WAITING, inTurn } from '../../src/db/turns';
import { confirmRuleProposals, importBankFile } from '../../src/services/bank';
import { read } from '../../src/services/run';
import { asOwner, createTenant } from '../helpers/db';

afterAll(closePools);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('turns', () => {
  it('run at most so many at a time, in order, also after an error', async () => {
    let active = 0;
    let most = 0;
    const order: number[] = [];
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        inTurn('test', 2, async () => {
          order.push(i);
          most = Math.max(most, ++active);
          await sleep(5);
          active--;
          if (i % 3 === 0) throw new Error('x');
        }),
      ),
    );
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(4);
    await expect(inTurn('test', 2, async () => 'nog steeds')).resolves.toBe('nog steeds');
  });

  it('refuse when too many are waiting, and go on after that', async () => {
    let release = () => {};
    const first = inTurn('vol', 1, () => new Promise<void>((r) => (release = r)), 2);
    const waiting = [inTurn('vol', 1, async () => 1, 2), inTurn('vol', 1, async () => 2, 2)];
    await expect(inTurn('vol', 1, async () => 3, 2)).rejects.toThrow(BusyError);
    release();
    await first;
    expect(await Promise.all(waiting)).toEqual([1, 2]);
    await expect(inTurn('vol', 1, async () => 4, 2)).resolves.toBe(4);
  });
});

describe('database connections (B105)', () => {
  it('one user with many slow requests leaves room for the others', async () => {
    const busy = await createTenant('Druk');
    const other = await createTenant('Ander');
    let running = 0;
    let most = 0;
    // More than the pool has, each half a second.
    const slow = Array.from({ length: 14 }, () =>
      withAdministration(busy.ctx, async (tx) => {
        most = Math.max(most, ++running);
        await tx.execute(sql`select pg_sleep(0.3)`);
        running--;
      }),
    );
    await sleep(50);
    const start = performance.now();
    await withAdministration(other.ctx, (tx) => tx.execute(sql`select 1`));
    expect(performance.now() - start).toBeLessThan(250);
    await Promise.all(slow);
    expect(most).toBe(MAX_TRANSACTIONS);
  });

  it('counts the users of one administration together', async () => {
    const a = await createTenant('Samen');
    const b = await createTenant('Collega');
    await asOwner(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'owner')`, [a.administrationId, b.userId]);
    let running = 0;
    let most = 0;
    await Promise.all(
      [a.userId, b.userId].flatMap((userId) =>
        Array.from({ length: 5 }, () =>
          withAdministration({ userId, administrationId: a.administrationId }, async (tx) => {
            most = Math.max(most, ++running);
            await tx.execute(sql`select pg_sleep(0.05)`);
            running--;
          }),
        ),
      ),
    );
    expect(most).toBe(MAX_TRANSACTIONS);
  });

  it('many users together leave a connection for the health check', async () => {
    const tenants = await Promise.all(['A', 'B', 'C'].map((n) => createTenant(`Samen ${n}`)));
    let running = 0;
    let most = 0;
    const all = tenants.flatMap(({ ctx }) =>
      Array.from({ length: 6 }, () =>
        withAdministration(ctx, async (tx) => {
          most = Math.max(most, ++running);
          await tx.execute(sql`select pg_sleep(0.2)`);
          running--;
        }),
      ),
    );
    await sleep(50);
    const start = performance.now();
    await appPool().query('select 1');
    expect(performance.now() - start).toBeLessThan(100);
    await Promise.all(all);
    expect(most).toBe(MAX_ALL_TRANSACTIONS);
  });

  it('a flood of requests gets a clear refusal instead of an endless line', async () => {
    const { ctx } = await createTenant('Vloed');
    const results = await Promise.allSettled(Array.from({ length: MAX_WAITING + MAX_TRANSACTIONS + 20 }, () => read(ctx, async () => 1)));
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(20);
    expect(refused[0]!.reason).toMatchObject({ code: 'rate_limited' });
  });

  it('bank files wait for their turn before they are read', async () => {
    const { ctx } = await createTenant('Bestanden');
    const parse = vi.spyOn(bankFile, 'parseBankStatements');
    let release = () => {};
    const busy = [0, 1].map(() => inTurn(`upload:${ctx.userId}`, 2, () => new Promise<void>((r) => { const before = release; release = () => { before(); r(); }; })));
    const imports = Promise.allSettled([0, 1, 2].map(() => importBankFile(ctx, { filename: 'x.csv', bytes: new TextEncoder().encode('geen bankbestand') })));
    await sleep(100);
    expect(parse).not.toHaveBeenCalled();
    release();
    await Promise.all(busy);
    expect((await imports).map((r) => r.status === 'rejected' && (r.reason as { code: string }).code)).toEqual(['validation', 'validation', 'validation']);
    expect(parse).toHaveBeenCalledTimes(3);
    parse.mockRestore();
  });

  it('only a few runs of confirming proposals wait', async () => {
    const { ctx } = await createTenant('Bevestigen');
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => confirmRuleProposals(ctx)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
    expect(results.filter((r) => r.status === 'rejected').map((r) => (r.reason as { code: string }).code)).toEqual(Array(4).fill('rate_limited'));
  });

  it('a transaction inside another one does not wait for itself', async () => {
    const { ctx } = await createTenant('Genest');
    const nested = () => withAdministration(ctx, () => withAdministration(ctx, async () => 1));
    expect(await Promise.all(Array.from({ length: MAX_TRANSACTIONS }, nested))).toHaveLength(MAX_TRANSACTIONS);
  });

  it('somebody who may only look cannot start confirming proposals', async () => {
    const { ctx } = await createTenant('Kijker', 'viewer');
    await expect(confirmRuleProposals(ctx)).rejects.toMatchObject({ code: 'forbidden' });
  });
});
