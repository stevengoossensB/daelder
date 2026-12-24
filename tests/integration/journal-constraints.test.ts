import type pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { accountId, appClient, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';

// Database level, as the app role with raw SQL (PLAN.md fase 2).

let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
let bank: string;
let revenue: string;
let payable: string;
let v21: string;
let bRevenue: string;
let seq = 1000;

async function insertEntry(c: pg.Client, date: string, lines: [string, number, string?, string?, string?][], adm = A.administrationId, vatDate = date) {
  const e = await c.query<{ id: string }>(
    `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via)
     values ($1, $2, $3, $4, 'test', 'manual', 'system') returning id`,
    [adm, seq++, date, vatDate],
  );
  const id = e.rows[0]!.id;
  let n = 1;
  for (const [acc, amount, code, rubric, component] of lines) {
    await c.query(
      `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_code_id, vat_rubric, vat_component)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [adm, id, n++, acc, amount, code ?? null, rubric ?? null, component ?? null],
    );
  }
  return id;
}

const ctxA = () => ({ userId: A.userId, administrationId: A.administrationId });

beforeAll(async () => {
  A = await createTenant('Constraints A');
  B = await createTenant('Constraints B');
  bank = await accountId(A.administrationId, '1000');
  revenue = await accountId(A.administrationId, '8000');
  payable = await accountId(A.administrationId, '1500');
  v21 = await vatCodeId(A.administrationId, 'V21');
  bRevenue = await accountId(B.administrationId, '8000');
});

describe('journal constraints as app role', () => {
  it('a balanced entry commits', async () => {
    const err = await inAppTransaction(ctxA(), async (c) => {
      await insertEntry(c, '2026-04-01', [[bank, 12100], [revenue, -10000, v21, '1a', 'base'], [payable, -2100, v21, '1a', 'vat']]);
    });
    expect(err).toBeUndefined();
  });

  it('an unbalanced entry fails at commit', async () => {
    const err = await inAppTransaction(ctxA(), async (c) => {
      await insertEntry(c, '2026-04-01', [[bank, 100], [revenue, -99]]);
    });
    expect(err?.message).toMatch(/not balanced/);
  });

  it('an entry with one line fails', async () => {
    const err = await inAppTransaction(ctxA(), async (c) => {
      await insertEntry(c, '2026-04-01', [[bank, 100]]);
    });
    expect(err?.message).toMatch(/at least two lines/);
  });

  it('an entry without lines fails', async () => {
    const err = await inAppTransaction(ctxA(), async (c) => {
      await insertEntry(c, '2026-04-01', []);
    });
    expect(err?.message).toMatch(/at least two lines/);
  });

  it('a zero line fails', async () => {
    const err = await inAppTransaction(ctxA(), async (c) => {
      await insertEntry(c, '2026-04-01', [[bank, 100], [revenue, -100], [revenue, 0]]);
    });
    expect(err?.message).toMatch(/journal_lines_amount_check/);
  });

  it('a rubric without component or VAT code fails', async () => {
    const err = await inAppTransaction(ctxA(), async (c) => {
      await insertEntry(c, '2026-04-01', [[bank, 100], [revenue, -100, undefined, '1a', 'base']]);
    });
    expect(err?.message).toMatch(/journal_lines_rubric_requires_component_and_code|does not belong to the VAT code/);
  });

  describe('immutability', () => {
    let entryId: string;
    beforeAll(async () => {
      await inAppTransaction(ctxA(), async (c) => {
        entryId = await insertEntry(c, '2026-04-02', [[bank, 500], [revenue, -500]]);
      });
    });

    it.each([
      ['UPDATE journal_entries', `update journal_entries set description = 'x' where id = $1`],
      ['DELETE journal_entries', `delete from journal_entries where id = $1`],
      ['UPDATE journal_lines', `update journal_lines set amount_cents = 1 where entry_id = $1`],
      ['DELETE journal_lines', `delete from journal_lines where entry_id = $1`],
    ])('%s fails', async (_name, statement) => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(statement, [entryId]);
      });
      expect(err?.message).toMatch(/permission denied/);
    });

    it('the trigger also refuses UPDATE and DELETE for the owner role', async () => {
      await expect(asOwner(`update journal_entries set description = 'x' where id = $1`, [entryId])).rejects.toThrow(/immutable/);
      await expect(asOwner(`delete from journal_lines where entry_id = $1`, [entryId])).rejects.toThrow(/immutable/);
    });

    it('adding a line to an existing entry fails', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(
          `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 3, $3, 1), ($1, $2, 4, $4, -1)`,
          [A.administrationId, entryId, bank, revenue],
        );
      });
      expect(err?.message).toMatch(/only be added in the transaction that created/);
    });
  });

  describe('period locks', () => {
    beforeAll(async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2025-01-01', '2025-12-31')`, [A.administrationId]);
        await c.query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2026-01-01', '2026-03-31')`, [A.administrationId]);
      });
      expect(err).toBeUndefined();
    });

    it('an entry in a full lock fails', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(c, '2025-06-30', [[bank, 100], [revenue, -100]]);
      });
      expect(err?.message).toMatch(/Period of .* is closed/);
    });

    it('an entry with a VAT line in a VAT lock fails', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(c, '2026-02-15', [[bank, 12100], [revenue, -10000, v21, '1a', 'base'], [payable, -2100, v21, '1a', 'vat']]);
      });
      expect(err?.message).toMatch(/VAT period of .* is closed/);
    });

    it('an entry without VAT lines in a VAT lock succeeds', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(c, '2026-02-15', [[bank, 100], [revenue, -100]]);
      });
      expect(err).toBeUndefined();
    });

    it('an entry with VAT lines whose VAT date falls in a full lock fails, even if its date is open (M3)', async () => {
      const ieud = await vatCodeId(A.administrationId, 'IEUD');
      const receivable = await accountId(A.administrationId, '1400');
      const creditors = await accountId(A.administrationId, '1600');
      const cost = await accountId(A.administrationId, '4210');
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(
          c,
          '2026-04-05',
          [[cost, 8000, ieud, '4b', 'base'], [receivable, 1680, ieud, '5b', 'vat'], [payable, -1680, ieud, '4b', 'vat'], [creditors, -8000]],
          A.administrationId,
          '2025-12-20',
        );
      });
      expect(err?.message).toMatch(/VAT period of .* is closed/);
    });

    it('a VAT date inside a VAT lock fails even when the entry date is open', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(c, '2026-04-10', [[bank, 12100], [revenue, -10000, v21, '1a', 'base'], [payable, -2100, v21, '1a', 'vat']], A.administrationId, '2026-03-31');
      });
      expect(err?.message).toMatch(/VAT period of .* is closed/);
    });

    it('the first open day after a VAT lock is accepted', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(c, '2026-04-01', [[bank, 12100], [revenue, -10000, v21, '1a', 'base'], [payable, -2100, v21, '1a', 'vat']]);
      });
      expect(err).toBeUndefined();
    });

    it('the owner role cannot change or remove a lock either (trigger)', async () => {
      await expect(asOwner(`delete from period_locks where administration_id = $1`, [A.administrationId])).rejects.toThrow(/immutable/);
    });

    it('overlapping locks of the same kind are refused', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2026-03-01', '2026-06-30')`, [A.administrationId]);
      });
      expect(err?.message).toMatch(/period_locks_no_overlap/);
    });

    it('a lock cannot be removed by the app role', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`delete from period_locks where administration_id = $1`, [A.administrationId]);
      });
      expect(err?.message).toMatch(/permission denied/);
    });

    it('a lock of A does not block B', async () => {
      const err = await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
        await insertEntry(c, '2025-06-30', [[bRevenue, 100], [await accountId(B.administrationId, '1000'), -100]], B.administrationId);
      });
      expect(err).toBeUndefined();
    });
  });

  describe('booking and closing do not race (M2)', () => {
    it('a booking waits for a concurrent closing and then sees its lock', async () => {
      const closer = await appClient();
      const booker = await appClient();
      try {
        for (const c of [closer, booker]) {
          await c.query('begin');
          await c.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [A.userId, A.administrationId]);
        }
        await closer.query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2023-01-01', '2023-12-31')`, [A.administrationId]);
        let booked = false;
        const booking = insertEntry(booker, '2023-06-01', [[bank, 100], [revenue, -100]]).then(() => {
          booked = true;
        });
        // Handle the refusal from the start: it can arrive before the commit below returns.
        const refused = expect(booking).rejects.toThrow(/Period of .* is closed/);
        await new Promise((r) => setTimeout(r, 300));
        expect(booked).toBe(false); // blocked on the period guard
        await closer.query('commit');
        await refused;
      } finally {
        await booker.query('rollback').catch(() => undefined);
        await closer.end();
        await booker.end();
      }
    });

    it('a closing waits for a concurrent booking to commit', async () => {
      // Its own administration: A has a later year closed, which refuses this date (B75).
      const C = await createTenant('Gelijktijdig BV');
      const [cBank, cRevenue] = [await accountId(C.administrationId, '1000'), await accountId(C.administrationId, '8000')];
      const closer = await appClient();
      const booker = await appClient();
      try {
        for (const c of [closer, booker]) {
          await c.query('begin');
          await c.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [C.userId, C.administrationId]);
        }
        await insertEntry(booker, '2022-06-01', [[cBank, 100], [cRevenue, -100]], C.administrationId);
        let closed = false;
        const closing = closer
          .query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2022-01-01', '2022-12-31')`, [C.administrationId])
          .then(() => {
            closed = true;
          });
        await new Promise((r) => setTimeout(r, 300));
        expect(closed).toBe(false);
        await booker.query('commit');
        await closing;
        const seen = await closer.query<{ n: number }>(`select count(*)::int as n from journal_entries where date = '2022-06-01'`);
        expect(seen.rows[0]?.n).toBe(1); // the closing sees the committed booking
        await closer.query('commit');
      } finally {
        await closer.query('rollback').catch(() => undefined);
        await closer.end();
        await booker.end();
      }
    });
  });

  describe('period guard details (N2, N7)', () => {
    it('lock_periods_for_closing refuses to run without an active administration', async () => {
      const err = await inAppTransaction({}, async (c) => {
        await c.query('select app.lock_periods_for_closing()');
      });
      expect(err?.message).toMatch(/No active administration/);
    });

    it('context A cannot take the period guard of B through a lock or entry insert', async () => {
      for (const statement of [
        `insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2030-01-01', '2030-03-31')`,
        `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 999999, '2030-01-01', '2030-01-01', 'x', 'manual', 'system')`,
      ]) {
        const err = await inAppTransaction(ctxA(), async (c) => {
          await c.query(statement, [B.administrationId]);
        });
        expect(err?.message).toMatch(/outside the active administration/);
      }
    });
  });

  describe('cross-tenant references', () => {
    it('a line of A referring to an account of B fails', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(c, '2026-04-03', [[bank, 100], [bRevenue, -100]]);
      });
      expect(err?.message).toMatch(/journal_lines_ledger_account_fk/);
    });

    it('inserting a row for B while A is active fails on the policy', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`insert into ledger_accounts (administration_id, code, name, type) values ($1, '9999', 'x', 'expense')`, [B.administrationId]);
      });
      expect(err?.message).toMatch(/row-level security/);
    });

    it('A cannot point a default VAT code at a code of B', async () => {
      const bV21 = await vatCodeId(B.administrationId, 'V21');
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`update ledger_accounts set default_vat_code_id = $1 where id = $2`, [bV21, revenue]);
      });
      expect(err?.message).toMatch(/ledger_accounts_default_vat_code_fk/);
    });
  });

  describe('master data guards', () => {
    it('a used VAT code cannot change its rate', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`update vat_codes set rate_bps = 2000 where id = $1`, [v21]);
      });
      expect(err?.message).toMatch(/is in use/);
    });

    it('an account with lines cannot change type', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`update ledger_accounts set type = 'expense' where id = $1`, [revenue]);
      });
      expect(err?.message).toMatch(/cannot change once it has journal lines/);
    });

    it('a rubric that does not belong to the VAT code fails (M4)', async () => {
      const i21 = await vatCodeId(A.administrationId, 'I21');
      const cost = await accountId(A.administrationId, '4210');
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(c, '2026-04-02', [[cost, 2100, i21, '1a', 'vat'], [bank, -2100]]);
      });
      expect(err?.message).toMatch(/does not belong to the VAT code/);
    });

    it.each([
      ['5b as base', '5b', 'base'],
      ['1e as VAT', '1e', 'vat'],
      ['3b as VAT', '3b', 'vat'],
    ])('the component/rubric pair %s is refused', async (_n, rubric, component) => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await insertEntry(c, '2026-04-02', [[bank, 100, v21, rubric, component], [revenue, -100]]);
      });
      expect(err?.message).toMatch(/journal_lines_component_rubric_check|does not belong to the VAT code/);
    });

    it.each([
      ['purchase charged with a sales rubric', `('X1', 'x', 'purchase', 2100, 'charged', '1a', null, '5b')`],
      ['sales charged without VAT rubric', `('X2', 'x', 'sales', 2100, 'charged', '1a', null, null)`],
      ['purchase charged without deduction', `('X3', 'x', 'purchase', 2100, 'charged', null, null, null)`],
      ['sales with deduction', `('X4', 'x', 'sales', 0, 'none', '1e', null, '5b')`],
      ['reverse charge with mismatched rubrics', `('X5', 'x', 'purchase', 2100, 'reverse_charge', '4b', '4a', '5b')`],
    ])('an inconsistent VAT code is refused: %s (M5)', async (_n, values) => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(
          `insert into vat_codes (administration_id, code, name, direction, rate_bps, mechanism, base_rubric, vat_rubric, deduction_rubric)
           select $1, v.* from (values ${values}) as v(code, name, direction, rate_bps, mechanism, base_rubric, vat_rubric, deduction_rubric)`,
          [A.administrationId],
        );
      });
      expect(err?.message).toMatch(/vat_codes_mapping_check/);
    });

    it('a system account cannot change type, even without lines (K1)', async () => {
      const debtors = await accountId(A.administrationId, '1100');
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`update ledger_accounts set type = 'expense' where id = $1`, [debtors]);
      });
      expect(err?.message).toMatch(/system account .* cannot change/);
    });

    it('the audit log cannot be changed, also not by the owner', async () => {
      await asOwner(`insert into audit_log (administration_id, source, action, entity_type) values ($1, 'system', 'test', 'test')`, [A.administrationId]);
      await expect(asOwner(`update audit_log set action = 'x' where administration_id = $1`, [A.administrationId])).rejects.toThrow(/immutable/);
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`delete from audit_log where administration_id = $1`, [A.administrationId]);
      });
      expect(err?.message).toMatch(/permission denied/);
    });

    it('KOR cannot be switched on (B22)', async () => {
      const err = await inAppTransaction(ctxA(), async (c) => {
        await c.query(`update administrations set kor_enabled = true where id = $1`, [A.administrationId]);
      });
      expect(err?.message).toMatch(/administrations_kor_check/);
    });
  });
});
