import { beforeAll, describe, expect, it } from 'vitest';
import { completeOnboarding, getAdministration, listMyAdministrations, needsOnboarding, updateAdministration } from '../../src/services/administration';
import { ServiceError } from '../../src/services/context';
import { getJournalEntry, listJournalEntries, postJournalEntry, reverseJournalEntry } from '../../src/services/journal';
import { createLedgerAccount, deleteLedgerAccount, listLedgerAccounts, updateLedgerAccount } from '../../src/services/ledger-accounts';
import { createVatCode, listVatCodes, updateVatCode } from '../../src/services/vat-codes';
import { accountId, appClient, asOwner, createTenant, vatCodeId } from '../helpers/db';

let T: Awaited<ReturnType<typeof createTenant>>;

beforeAll(async () => {
  T = await createTenant('Services BV');
});

const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));

describe('onboarding', () => {
  it('is shown to the owner until it is completed, and only once', async () => {
    const O = await createTenant('Onboarding');
    expect(await needsOnboarding(O.ctx)).toBe(true);
    const done = await completeOnboarding(O.ctx, { legalForm: 'sole_proprietorship', name: 'Atelier', kvkNumber: '12345678', bookkeepingStartDate: '2026-01-01' });
    expect(done).toMatchObject({ legalForm: 'sole_proprietorship', name: 'Atelier', kvkNumber: '12345678', bookkeepingStartDate: '2026-01-01' });
    expect(await needsOnboarding(O.ctx)).toBe(false);
    await expect(completeOnboarding(O.ctx, { legalForm: 'sole_proprietorship', name: 'Anders' })).rejects.toSatisfy((e) => code(e) === 'conflict');
    expect((await getAdministration(O.ctx)).name).toBe('Atelier');
    const audit = await asOwner<{ action: string }>('select action from audit_log where administration_id = $1', [O.administrationId]);
    expect(audit.rows).toEqual([{ action: 'administration.onboard' }]);
  });

  it('refuses a legal form that is not supported yet, in the service and in the database', async () => {
    const O = await createTenant('Onboarding bv');
    await expect(completeOnboarding(O.ctx, { legalForm: 'invented_form' } as never)).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(asOwner(`update administrations set legal_form = 'invented_form' where id = $1`, [O.administrationId])).rejects.toThrow(/administrations_legal_form_check/);
    expect(await needsOnboarding(O.ctx)).toBe(true);
  });

  it('is not shown to a viewer, who cannot save it either', async () => {
    const V = await createTenant('Onboarding kijker', 'viewer');
    expect(await needsOnboarding(V.ctx)).toBe(false);
    await expect(completeOnboarding(V.ctx, { legalForm: 'sole_proprietorship' })).rejects.toSatisfy((e) => code(e) === 'forbidden');
  });
});

describe('administration', () => {
  it('reads and updates the active administration, with an audit row', async () => {
    expect((await getAdministration(T.ctx)).name).toBe('Services BV');
    const updated = await updateAdministration(T.ctx, { legalName: 'Services', kvkNumber: '12345678', vatId: 'NL123456789B01', city: 'Utrecht' });
    expect(updated).toMatchObject({ legalName: 'Services', kvkNumber: '12345678', city: 'Utrecht' });
    const audit = await asOwner<{ action: string; source: string; actor_user_id: string }>('select action, source, actor_user_id from audit_log where administration_id = $1', [T.administrationId]);
    expect(audit.rows).toContainEqual({ action: 'administration.update', source: 'ui', actor_user_id: T.userId });
  });

  it('rejects invalid input and KOR', async () => {
    await expect(updateAdministration(T.ctx, { kvkNumber: '123' })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(updateAdministration(T.ctx, { korEnabled: true } as never)).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('lists the administrations of the user', async () => {
    expect(await listMyAdministrations(T.userId)).toEqual([{ id: T.administrationId, name: 'Services BV' }]);
  });
});

describe('ledger accounts', () => {
  it('lists the seeded chart, creates, renames, archives and deletes', async () => {
    const page = await listLedgerAccounts(T.ctx);
    expect(page.items).toHaveLength(41);
    const created = await createLedgerAccount(T.ctx, { code: '4250', name: 'Licenties', type: 'expense' });
    expect(created).toMatchObject({ code: '4250', archived: false });
    expect((await updateLedgerAccount(T.ctx, { id: created.id, name: 'Softwarelicenties' })).name).toBe('Softwarelicenties');
    expect((await updateLedgerAccount(T.ctx, { id: created.id, archived: true })).archived).toBe(true);
    expect((await listLedgerAccounts(T.ctx)).items.find((a) => a.id === created.id)).toBeUndefined();
    expect((await listLedgerAccounts(T.ctx, { includeArchived: true })).items.find((a) => a.id === created.id)).toBeDefined();
    await deleteLedgerAccount(T.ctx, { id: created.id });
  });

  it('refuses deleting an account that has journal lines, with a clear message', async () => {
    const acc = await createLedgerAccount(T.ctx, { code: '4255', name: 'In gebruik', type: 'expense' });
    await postJournalEntry(T.ctx, { date: '2026-05-05', description: 'Gebruik', lines: [{ ledgerAccountId: acc.id, amountCents: 5 }, { ledgerAccountId: await accountId(T.administrationId, '1000'), amountCents: -5 }] });
    const err = await deleteLedgerAccount(T.ctx, { id: acc.id }).catch((e: unknown) => e);
    expect((err as ServiceError).message).toBe('Dit item is nog in gebruik en kan niet worden verwijderd.');
  });

  it('refuses a duplicate code and deleting a system account', async () => {
    await expect(createLedgerAccount(T.ctx, { code: '8000', name: 'Dubbel', type: 'revenue' })).rejects.toSatisfy((e) => code(e) === 'conflict');
    const debtors = await accountId(T.administrationId, '1100');
    await expect(deleteLedgerAccount(T.ctx, { id: debtors })).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('pages by code', async () => {
    const all = (await listLedgerAccounts(T.ctx)).items;
    const p1 = await listLedgerAccounts(T.ctx, { limit: all.length - 1 });
    expect(p1.items).toHaveLength(all.length - 1);
    const p2 = await listLedgerAccounts(T.ctx, { limit: all.length - 1, cursor: p1.nextCursor ?? undefined });
    expect([...p1.items, ...p2.items]).toEqual(all);
    expect(p2.nextCursor).toBeNull();
  });
});

describe('VAT codes', () => {
  it('lists, creates and updates; a used code keeps its rate', async () => {
    expect((await listVatCodes(T.ctx)).items).toHaveLength(14);
    const created = await createVatCode(T.ctx, { code: 'IEUD9', name: 'Inkoop diensten EU 9% verlegd', direction: 'purchase', rateBps: 900, mechanism: 'reverse_charge', baseRubric: '4b', vatRubric: '4b', deductionRubric: '5b', periodBasis: 'delivery_date' });
    expect(created.rateBps).toBe(900);
    expect((await updateVatCode(T.ctx, { id: created.id, rateBps: 1000 })).rateBps).toBe(1000);
    const v21 = await vatCodeId(T.administrationId, 'V21');
    await postJournalEntry(T.ctx, {
      date: '2026-05-01',
      description: 'Gebruik V21',
      lines: [
        { ledgerAccountId: await accountId(T.administrationId, '1100'), amountCents: 121 },
        { ledgerAccountId: await accountId(T.administrationId, '8000'), amountCents: -100, vatCodeId: v21, vatRubric: '1a', vatComponent: 'base' },
        { ledgerAccountId: await accountId(T.administrationId, '1500'), amountCents: -21, vatCodeId: v21, vatRubric: '1a', vatComponent: 'vat' },
      ],
    });
    await expect(updateVatCode(T.ctx, { id: v21, rateBps: 2000 })).rejects.toSatisfy((e) => code(e) === 'validation');
    expect((await updateVatCode(T.ctx, { id: v21, name: 'Omzet hoog tarief' })).name).toBe('Omzet hoog tarief');
  });

  it.each([
    ['purchase charged with a sales rubric', { code: 'BAD1', direction: 'purchase', rateBps: 2100, mechanism: 'charged', baseRubric: '1a', deductionRubric: '5b' }],
    ['sales charged without VAT rubric', { code: 'BAD2', direction: 'sales', rateBps: 2100, mechanism: 'charged', baseRubric: '1a' }],
    ['purchase charged without deduction', { code: 'BAD3', direction: 'purchase', rateBps: 2100, mechanism: 'charged' }],
  ] as const)('refuses a VAT code: %s', async (_n, input) => {
    await expect(createVatCode(T.ctx, { name: 'Fout', ...input })).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('refuses rate 0 on a charged code with a specific message (N4)', async () => {
    const v9 = await vatCodeId(T.administrationId, 'V9');
    const err = await updateVatCode(T.ctx, { id: v9, rateBps: 0 }).catch((e: unknown) => e);
    expect((err as ServiceError).message).toBe('Dit tarief past niet bij het mechanisme van de btw-code.');
  });

  it('keeps the words for reverse charge on a code: other words are fine, none are not (B235)', async () => {
    const vverl = await vatCodeId(T.administrationId, 'VVERL');
    for (const invoiceNote of [null, '', 'Bedankt']) {
      await expect(updateVatCode(T.ctx, { id: vverl, invoiceNote })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('De wet vraagt dan de woorden "btw verlegd" op de factuur') });
    }
    expect((await updateVatCode(T.ctx, { id: vverl, invoiceNote: 'Btw verlegd naar de afnemer' })).invoiceNote).toBe('Btw verlegd naar de afnemer');
    expect((await updateVatCode(T.ctx, { id: vverl, name: 'Verlegd' })).invoiceNote).toBe('Btw verlegd naar de afnemer');
    // The text about an exemption is for the user to decide.
    expect((await updateVatCode(T.ctx, { id: await vatCodeId(T.administrationId, 'VVRIJ'), invoiceNote: null })).invoiceNote).toBeNull();
  });

  it('refuses an own code in 3b without the words or the VAT id of the customer (B235)', async () => {
    const eu = { code: 'EU2', name: 'Diensten EU', direction: 'sales', rateBps: 0, mechanism: 'none', baseRubric: '3b' } as const;
    await expect(createVatCode(T.ctx, { ...eu, requiresCustomerVatId: true })).rejects.toMatchObject({ code: 'validation', details: ['sales_reverse_charge_needs_note'] });
    await expect(createVatCode(T.ctx, { ...eu, invoiceNote: 'Btw verlegd' })).rejects.toMatchObject({ code: 'validation', details: ['sales_3b_needs_customer_vat_id'], message: expect.stringContaining('ICP-opgave') });
    expect(await createVatCode(T.ctx, { ...eu, requiresCustomerVatId: true, invoiceNote: 'Reverse charge' })).toMatchObject({ code: 'EU2' });
  });

  it('an old own code in 3b can still get its text, a name and be archived (B235)', async () => {
    const { rows } = await asOwner<{ id: string }>(`insert into vat_codes (administration_id, code, name, direction, rate_bps, mechanism, base_rubric) values ($1, 'OUD3B', 'Oud', 'sales', 0, 'none', '3b') returning id`, [T.administrationId]);
    const id = rows[0]!.id;
    expect((await updateVatCode(T.ctx, { id, name: 'Nog ouder' })).name).toBe('Nog ouder');
    expect((await updateVatCode(T.ctx, { id, invoiceNote: 'Btw verlegd' })).invoiceNote).toBe('Btw verlegd');
    expect((await updateVatCode(T.ctx, { id, archived: true })).archived).toBe(true);
  });

  it('says what to do when the rate of a used code is changed, whoever asks (B239)', async () => {
    const i9 = await vatCodeId(T.administrationId, 'I9');
    await postJournalEntry(T.ctx, {
      date: '2026-05-04',
      description: 'Gebruik I9',
      lines: [
        { ledgerAccountId: await accountId(T.administrationId, '4600'), amountCents: 100, vatCodeId: i9 },
        { ledgerAccountId: await accountId(T.administrationId, '1400'), amountCents: 9, vatCodeId: i9, vatRubric: '5b', vatComponent: 'vat' },
        { ledgerAccountId: await accountId(T.administrationId, '1600'), amountCents: -109 },
      ],
    });
    for (const source of ['ui', 'system'] as const) {
      await expect(updateVatCode({ ...T.ctx, source }, { id: i9, rateBps: 1000 })).rejects.toMatchObject({
        code: 'validation',
        message: 'Deze btw-code staat al in een boeking, dus het tarief en de rubrieken liggen vast. Maak een nieuwe btw-code met het andere tarief en archiveer deze.',
      });
    }
    // The same rate is no change, and everything else can still change.
    expect(await updateVatCode(T.ctx, { id: i9, rateBps: 900, name: 'Inkoop laag', archived: true })).toMatchObject({ rateBps: 900, name: 'Inkoop laag', archived: true });
    expect((await listVatCodes(T.ctx)).items.map((c) => c.id)).not.toContain(i9);
    expect((await listVatCodes(T.ctx, { includeArchived: true })).items.map((c) => c.id)).toContain(i9);
    expect((await updateVatCode(T.ctx, { id: i9, archived: false })).archived).toBe(false);
  });

  it('refuses a code that exists, also an archived one, and says so', async () => {
    const own = { code: 'DUBBEL', name: 'Eerste', direction: 'purchase', rateBps: 0, mechanism: 'none' } as const;
    const { id } = await createVatCode(T.ctx, own);
    await updateVatCode(T.ctx, { id, archived: true });
    await expect(createVatCode(T.ctx, own)).rejects.toMatchObject({ code: 'conflict', message: 'Er is al een btw-code met deze code, misschien een gearchiveerde. Kies een andere code.' });
  });

  it('says in Dutch which typed field is wrong', async () => {
    const own = { code: 'GOED', name: 'Goed', direction: 'purchase', rateBps: 2100, mechanism: 'charged', deductionRubric: '5b' } as const;
    const message = (input: object) => createVatCode(T.ctx, { ...own, ...input }).then(() => 'accepted', (e: unknown) => (e as ServiceError).message);
    expect(await message({ code: 'met spatie' })).toBe('Een code heeft 1 tot 12 tekens: hoofdletters, cijfers, - en _.');
    expect(await message({ name: '  ' })).toBe('Vul een naam in, van hoogstens 200 tekens.');
    expect(await message({ rateBps: 10001 })).toBe('Het tarief ligt tussen 0% en 100%.');
    expect(await message({ invoiceNote: 'x'.repeat(201) })).toBe('De tekst op de factuur heeft hoogstens 200 tekens.');
    expect(await message({ code: '', name: '' })).toBe('Een code heeft 1 tot 12 tekens: hoofdletters, cijfers, - en _. Vul een naam in, van hoogstens 200 tekens.');
    // Not something a person types: a fault of the caller.
    expect(await message({ mechanism: 'other' })).toBe('Ongeldige invoer.');
    const v21 = await vatCodeId(T.administrationId, 'V21');
    await expect(updateVatCode(T.ctx, { id: v21, name: '' })).rejects.toMatchObject({ message: 'Vul een naam in, van hoogstens 200 tekens.' });
  });

  it('refuses an inconsistent mapping', async () => {
    await expect(createVatCode(T.ctx, { code: 'BAD', name: 'Fout', direction: 'sales', rateBps: 2100, mechanism: 'reverse_charge', vatRubric: '1a', deductionRubric: '5b' })).rejects.toSatisfy((e) => code(e) === 'validation');
  });
});

describe('journal entries', () => {
  it('posts, reads, lists and reverses; a reversal happens once', async () => {
    const bank = await accountId(T.administrationId, '1000');
    const priv = await accountId(T.administrationId, '0510');
    const posted = await postJournalEntry(T.ctx, { date: '2026-05-02', description: 'Storting', lines: [{ ledgerAccountId: bank, amountCents: 5000 }, { ledgerAccountId: priv, amountCents: -5000 }] });
    const entry = await getJournalEntry(T.ctx, posted.id);
    expect(entry.lines.map((l) => l.amountCents)).toEqual([5000, -5000]);
    expect(entry.createdVia).toBe('ui');
    const reversal = await reverseJournalEntry(T.ctx, { entryId: posted.id, date: '2026-05-03' });
    const rev = await getJournalEntry(T.ctx, reversal.id);
    expect(rev.reversesEntryId).toBe(posted.id);
    expect(rev.lines.map((l) => l.amountCents)).toEqual([-5000, 5000]);
    expect(reversal.entryNo).toBe(posted.entryNo + 1);
    await expect(reverseJournalEntry(T.ctx, { entryId: posted.id, date: '2026-05-03' })).rejects.toSatisfy((e) => code(e) === 'conflict');
    const list = await listJournalEntries(T.ctx, { limit: 1 });
    expect(list.items[0]?.id).toBe(reversal.id);
    expect(list.nextCursor).not.toBeNull();
  });

  it('refuses an unbalanced entry before touching the database', async () => {
    const bank = await accountId(T.administrationId, '1000');
    const priv = await accountId(T.administrationId, '0510');
    await expect(postJournalEntry(T.ctx, { date: '2026-05-02', description: 'Scheef', lines: [{ ledgerAccountId: bank, amountCents: 5000 }, { ledgerAccountId: priv, amountCents: -4999 }] })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(postJournalEntry(T.ctx, { date: '2026-05-02', description: 'Float', lines: [{ ledgerAccountId: bank, amountCents: 0.5 }, { ledgerAccountId: priv, amountCents: -0.5 }] })).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('refuses a rubric that does not belong to the VAT code', async () => {
    const i21 = await vatCodeId(T.administrationId, 'I21');
    await expect(
      postJournalEntry(T.ctx, {
        date: '2026-05-04',
        description: 'Verkeerde rubriek',
        lines: [
          { ledgerAccountId: await accountId(T.administrationId, '4210'), amountCents: 21, vatCodeId: i21, vatRubric: '1a', vatComponent: 'vat' },
          { ledgerAccountId: await accountId(T.administrationId, '1000'), amountCents: -21 },
        ],
      }),
    ).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('refuses a VAT amount on an account other than the VAT accounts (N3)', async () => {
    const i21 = await vatCodeId(T.administrationId, 'I21');
    await expect(
      postJournalEntry(T.ctx, {
        date: '2026-05-04',
        description: '5b op kosten',
        lines: [
          { ledgerAccountId: await accountId(T.administrationId, '4210'), amountCents: 21, vatCodeId: i21, vatRubric: '5b', vatComponent: 'vat' },
          { ledgerAccountId: await accountId(T.administrationId, '1000'), amountCents: -21 },
        ],
      }),
    ).rejects.toSatisfy((e) => e instanceof ServiceError && /Te vorderen btw/.test(e.message));
  });

  it('a booking that waits for a closing finishes without deadlock (N1)', async () => {
    const closer = await appClient();
    try {
      await closer.query('begin');
      await closer.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [T.userId, T.administrationId]);
      await closer.query('select app.lock_periods_for_closing()');
      const bank = await accountId(T.administrationId, '1000');
      const priv = await accountId(T.administrationId, '0510');
      let done = false;
      const booking = postJournalEntry(T.ctx, { date: '2026-12-01', description: 'Tijdens afsluiten', lines: [{ ledgerAccountId: bank, amountCents: 3 }, { ledgerAccountId: priv, amountCents: -3 }] }).then((r) => {
        done = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 300));
      expect(done).toBe(false);
      // The closer now books its own entry (row lock on the number sequence) and closes.
      await closer.query(
        `insert into number_sequences (administration_id, kind, series_key, next_value) values ($1, 'journal_entry', 'all', 2)
         on conflict (administration_id, kind, series_key) do update set next_value = number_sequences.next_value + 1`,
        [T.administrationId],
      );
      await closer.query(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2026-10-01', '2026-10-31')`, [T.administrationId]);
      await closer.query('commit');
      await expect(booking).resolves.toMatchObject({ entryNo: expect.any(Number) });
    } finally {
      await closer.end();
    }
  });

  it('refuses a reversal dated before the original', async () => {
    const bank = await accountId(T.administrationId, '1000');
    const priv = await accountId(T.administrationId, '0510');
    const posted = await postJournalEntry(T.ctx, { date: '2026-05-10', description: 'Later', lines: [{ ledgerAccountId: bank, amountCents: 10 }, { ledgerAccountId: priv, amountCents: -10 }] });
    await expect(reverseJournalEntry(T.ctx, { entryId: posted.id, date: '2026-05-09' })).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('gives a Dutch message for a closed VAT period, using the VAT date', async () => {
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2026-07-01', '2026-09-30')`, [T.administrationId]);
    const v21 = await vatCodeId(T.administrationId, 'V21');
    const err = await postJournalEntry(T.ctx, {
      date: '2026-10-02',
      vatDate: '2026-09-30',
      description: 'Btw-datum in gesloten kwartaal',
      lines: [
        { ledgerAccountId: await accountId(T.administrationId, '1100'), amountCents: 121 },
        { ledgerAccountId: await accountId(T.administrationId, '8000'), amountCents: -100, vatCodeId: v21, vatRubric: '1a', vatComponent: 'base' },
        { ledgerAccountId: await accountId(T.administrationId, '1500'), amountCents: -21, vatCodeId: v21, vatRubric: '1a', vatComponent: 'vat' },
      ],
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).message).toBe('De btw-periode van deze boeking is afgesloten.');
  });

  it('refuses an entry in a closed period (database lock)', async () => {
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2024-01-01', '2024-12-31')`, [T.administrationId]);
    const bank = await accountId(T.administrationId, '1000');
    const priv = await accountId(T.administrationId, '0510');
    await expect(postJournalEntry(T.ctx, { date: '2024-06-01', description: 'Te laat', lines: [{ ledgerAccountId: bank, amountCents: 1 }, { ledgerAccountId: priv, amountCents: -1 }] })).rejects.toSatisfy((e) => code(e) === 'validation');
  });
});

describe('idempotency and audit', () => {
  it('the same key and input returns the stored answer; other input is a conflict', async () => {
    const input = { code: '4260', name: 'Idempotent', type: 'expense' as const, idempotencyKey: 'key-1' };
    const first = await createLedgerAccount(T.ctx, input);
    const second = await createLedgerAccount(T.ctx, input);
    expect(second).toEqual(first);
    await expect(createLedgerAccount(T.ctx, { ...input, name: 'Anders' })).rejects.toSatisfy((e) => code(e) === 'conflict');
    const audit = await asOwner<{ n: number }>(`select count(*)::int as n from audit_log where administration_id = $1 and idempotency_key = 'key-1'`, [T.administrationId]);
    expect(audit.rows[0]?.n).toBe(1);
  });

  it('records the source and client of an MCP mutation', async () => {
    await createLedgerAccount({ ...T.ctx, source: 'mcp', clientId: 'https://claude.ai/client.json' }, { code: '4270', name: 'Via MCP', type: 'expense' });
    const r = await asOwner<{ source: string; oauth_client_id: string }>(`select source, oauth_client_id from audit_log where administration_id = $1 and action = 'ledger_account.create' and summary->>'code' = '4270'`, [T.administrationId]);
    expect(r.rows).toEqual([{ source: 'mcp', oauth_client_id: 'https://claude.ai/client.json' }]);
  });
});

describe('roles', () => {
  it('a viewer can read but not change', async () => {
    const V = await createTenant('Viewer BV', 'viewer');
    expect((await getAdministration(V.ctx)).name).toBe('Viewer BV');
    await expect(updateAdministration(V.ctx, { city: 'Gouda' })).rejects.toSatisfy((e) => code(e) === 'forbidden');
    await expect(createLedgerAccount(V.ctx, { code: '4280', name: 'x', type: 'expense' })).rejects.toSatisfy((e) => code(e) === 'forbidden');
  });
});
