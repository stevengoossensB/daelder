import pg from 'pg';
import { accountId, ownerUrl, vatCodeId } from './db';

/** Entries straight into the tables, past the services: also before an imported auditfile, where the database takes none since migration 0047. */

type Owner = { administrationId: string; userId: string };
/** `vat`: the component in rubric 1a with V21, or in 5b with I21. */
export type EarlyEntry = { date: string; vatDate?: string; source?: string; reverses?: string; lines?: [account: string, cents: number, vat?: 'base' | 'vat' | 'input'][] };

/** Numbers from 1000 on, after the ones the services give out. */
export async function insertEntry(c: pg.Client, T: Owner, e: EarlyEntry): Promise<string> {
  const r = await c.query<{ id: string }>(
    `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, reverses_entry_id, created_via)
     values ($1, (select greatest(999, max(entry_no)) + 1 from journal_entries where administration_id = $1), $2, $3, 'Test', $4, $5, 'ui') returning id`,
    [T.administrationId, e.date, e.vatDate ?? e.date, e.source ?? 'manual', e.reverses ?? null],
  );
  const [v21, i21] = [await vatCodeId(T.administrationId, 'V21'), await vatCodeId(T.administrationId, 'I21')];
  for (const [i, [code, cents, vat]] of (e.lines ?? [['4900', 100], ['0520', -100]]).entries()) {
    const tags = !vat ? [null, null, null] : vat === 'input' ? [i21, '5b', 'vat'] : [v21, '1a', vat];
    await c.query(
      `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_code_id, vat_rubric, vat_component) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [T.administrationId, r.rows[0]!.id, i + 1, await accountId(T.administrationId, code), cents, ...tags],
    );
  }
  return r.rows[0]!.id;
}

/** An entry before the import, as an administration can have from before that rule. In one transaction, as other test files use the table too. */
export async function insertEarly(T: Owner, e: EarlyEntry): Promise<string> {
  const c = new pg.Client({ connectionString: ownerUrl() });
  await c.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.administration_id', $1, true), set_config('app.user_id', $2, true)`, [T.administrationId, T.userId]);
    await c.query('alter table journal_entries disable trigger journal_entries_ledger_import');
    const id = await insertEntry(c, T, e);
    await c.query('set constraints all immediate');
    await c.query('alter table journal_entries enable trigger journal_entries_ledger_import');
    await c.query('commit');
    return id;
  } finally {
    await c.end();
  }
}
