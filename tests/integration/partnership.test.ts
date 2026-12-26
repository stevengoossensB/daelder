import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { completeOnboarding } from '../../src/services/administration';
import { bookBankTransaction, confirmRuleProposals, createBankAccount, createBookingRule, importBankFile, listBankTransactions, listBookingRules, updateBookingRule } from '../../src/services/bank';
import { closeFiscalYear, listFiscalYearClosings } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { createLedgerAccount, deleteLedgerAccount, listLedgerAccounts, updateLedgerAccount } from '../../src/services/ledger-accounts';
import { previewLedgerImport, uploadLedgerFile } from '../../src/services/ledger-import';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { getPartnerCapital, listPartners, updatePartners } from '../../src/services/partners';
import { renderYearOverviewHtml } from '../../src/lib/pdf/year-overview-html';
import { getYearOverview } from '../../src/services/reports';
import { ingCsv } from '../helpers/bank';
import { accountId, appClient, asOwner, createTenant, inAppTransaction } from '../helpers/db';
import { miniXaf } from '../helpers/mini-xaf';
import { createPartnership, reopenYear } from '../helpers/partnership';
import { tenantWithRoles } from '../helpers/members';

// PLAN.md fase 14: partners in the services and the database, next to the worked out administrations in tests/mcp.

const code = (e: unknown) => (e as { code?: string }).code;
const HALVES = [{ name: 'Anna', profitSharePpm: 500000 }, { name: 'Bram', profitSharePpm: 500000 }];
const vof = (name: string, partners = HALVES) => createPartnership({ name, vatPeriod: 'none', partners });
async function post(ctx: Ctx, date: string, lines: [string, number][]) {
  const draft = await createManualEntryDraft(ctx, { date, description: 'Boeking', lines: await Promise.all(lines.map(async ([c, amountCents]) => ({ ledgerAccountId: await accountId(ctx.administrationId, c), amountCents }))) });
  return postManualEntry(ctx, { id: draft.id });
}
const ids = async (ctx: Ctx) => (await listPartners(ctx)).items.map((p) => p.id);
const divide = async (ctx: Ctx, ...cents: number[]) => (await ids(ctx)).map((partnerId, i) => ({ partnerId, amountCents: cents[i]! }));

describe('the setup of a vof', () => {
  it('gives every partner four accounts, and no private account without a partner', async () => {
    const ctx = await vof('Schema');
    const { items } = await listLedgerAccounts(ctx, { includeArchived: true });
    const [a, b] = await ids(ctx);
    expect(items.filter((x) => x.type === 'equity').map((x) => [x.code, x.name, x.partnerId])).toEqual([
      ['0900', 'Onverdeeld resultaat', undefined],
      ['0910', 'Kapitaal Anna', a], ['0911', 'Privéstortingen Anna', a], ['0912', 'Privé-opnamen Anna', a], ['0913', 'Privé: inkomstenbelasting en Zvw Anna', a],
      ['0920', 'Kapitaal Bram', b], ['0921', 'Privéstortingen Bram', b], ['0922', 'Privé-opnamen Bram', b], ['0923', 'Privé: inkomstenbelasting en Zvw Bram', b],
    ]);
  });

  it.each([
    ['no partners', undefined], ['one partner', [{ name: 'Anna', profitSharePpm: 1000000 }]],
    ['99.9999%', [{ name: 'Anna', profitSharePpm: 500000 }, { name: 'Bram', profitSharePpm: 499999 }]],
    ['the same name twice', [{ name: 'Anna', profitSharePpm: 500000 }, { name: 'anna ', profitSharePpm: 500000 }]],
    ['ten partners', Array.from({ length: 10 }, (_, i) => ({ name: `V${i}`, profitSharePpm: 100000 }))],
  ])('refuses %s, and changes nothing', async (_, partners) => {
    const t = await createTenant('Geweigerde vof');
    await expect(completeOnboarding(t.ctx, { legalForm: 'partnership', partners })).rejects.toSatisfy((e) => code(e) === 'validation');
    const r = await asOwner(`select 1 from ledger_accounts where administration_id = $1 and code like '09%'`, [t.administrationId]);
    expect(r.rowCount).toBe(0);
  });

  it('refuses partners for another legal form', async () => {
    const t = await createTenant('Eenmanszaak met vennoten');
    await expect(completeOnboarding(t.ctx, { legalForm: 'sole_proprietorship', partners: HALVES })).rejects.toThrow(/Alleen een vof of maatschap/);
    await expect(updatePartners(t.ctx, { partners: HALVES })).rejects.toThrow(/Alleen een vof of maatschap/);
    await expect(closeFiscalYear(t.ctx, { year: 2024, distribution: [] })).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('takes nine partners', async () => {
    const ctx = await vof('Negen', Array.from({ length: 9 }, (_, i) => ({ name: `Vennoot ${i + 1}`, profitSharePpm: i === 0 ? 111112 : 111111 })));
    expect((await listPartners(ctx)).items.map((p) => p.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(await accountId(ctx.administrationId, '0993')).toBeTruthy();
  });
});

describe('changing partners', () => {
  it('renames the accounts, changes percentages and adds a partner, but removes nobody', async () => {
    const ctx = await vof('Wijzigen');
    const [a, b] = await ids(ctx);
    await expect(updatePartners(ctx, { partners: [{ id: a, name: 'Anna', profitSharePpm: 1000000 }] })).rejects.toThrow(/kan niet weg/);
    await expect(updatePartners(ctx, { partners: [{ id: a, name: 'Anna', profitSharePpm: 500000 }, { id: b, name: 'Bram', profitSharePpm: 400000 }] })).rejects.toThrow(/100/);
    // Another name and percentages, and a third partner.
    const { items } = await updatePartners(ctx, { partners: [{ id: a, name: 'Anna de Wit', profitSharePpm: 400000 }, { id: b, name: 'Bram', profitSharePpm: 350000 }, { name: 'Cas', profitSharePpm: 250000 }] });
    expect(items.map((p) => [p.position, p.name, p.profitSharePercentage])).toEqual([[1, 'Anna de Wit', '40'], [2, 'Bram', '35'], [3, 'Cas', '25']]);
    const names = (await listLedgerAccounts(ctx)).items.filter((x) => x.partnerId).map((x) => x.name);
    expect(names).toContain('Kapitaal Anna de Wit');
    expect(names).toContain('Privé-opnamen Cas');
  });

  it('lets two partners swap names', async () => {
    const ctx = await vof('Namen wisselen');
    const [a, b] = await ids(ctx);
    const { items } = await updatePartners(ctx, { partners: [{ id: a, name: 'Bram', profitSharePpm: 500000 }, { id: b, name: 'Anna', profitSharePpm: 500000 }] });
    expect(items.map((p) => [p.id, p.name])).toEqual([[a, 'Bram'], [b, 'Anna']]);
    expect((await listLedgerAccounts(ctx)).items.find((x) => x.code === '0910')!.name).toBe('Kapitaal Bram');
  });

  it('closes a year with something on a private account from before the choice of a vof', async () => {
    const t = await createTenant('Oude privérekening');
    await completeOnboarding(t.ctx, { legalForm: 'partnership', partners: HALVES, vatPeriod: 'none' });
    const id = await accountId(t.administrationId, '0530');
    await updateLedgerAccount(t.ctx, { id, archived: false });
    await post(t.ctx, '2024-03-01', [['0530', 700], ['1000', -700]]);
    await closeFiscalYear(t.ctx, { year: 2024, distribution: await divide(t.ctx, 0, 0) });
    expect(await getPartnerCapital(t.ctx, { year: 2024 })).toMatchObject({ yearClosed: true, otherEquityCents: -700, totals: { closingCents: 0 } });
  });

  it('leaves the accounts of a partner alone', async () => {
    const ctx = await vof('Vaste rekeningen');
    const id = await accountId(ctx.administrationId, '0911');
    await expect(updateLedgerAccount(ctx, { id, name: 'Anders' })).rejects.toThrow(/hoort bij een vennoot/);
    await expect(updateLedgerAccount(ctx, { id, archived: true })).rejects.toThrow(/hoort bij een vennoot/);
    await expect(deleteLedgerAccount(ctx, { id })).rejects.toThrow(/hoort bij een vennoot/);
  });

  it('does not take a code that is in use', async () => {
    const ctx = await vof('Bezette code');
    await createLedgerAccount(ctx, { code: '0930', name: 'Eigen rekening', type: 'equity' });
    const [a, b] = await ids(ctx);
    await updatePartners(ctx, { partners: [{ id: a, name: 'Anna', profitSharePpm: 400000 }, { id: b, name: 'Bram', profitSharePpm: 400000 }, { name: 'Cas', profitSharePpm: 200000 }] });
    const own = (await listLedgerAccounts(ctx)).items.filter((x) => x.name.endsWith(' Cas'));
    expect(own).toHaveLength(4);
    expect(new Set(own.map((x) => x.code)).has('0930')).toBe(false);
  });
});

describe('closing with a division', () => {
  it('needs a part for every partner, together exactly the result', async () => {
    const ctx = await vof('Verdeling');
    await post(ctx, '2024-03-01', [['1000', 10001], ['8000', -10001]]);
    await expect(closeFiscalYear(ctx, { year: 2024 })).rejects.toThrow(/Verdeel eerst het resultaat/);
    await expect(closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 5000, 5000) })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(closeFiscalYear(ctx, { year: 2024, distribution: (await divide(ctx, 10001)).slice(0, 1) })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(closeFiscalYear(ctx, { year: 2024, distribution: [{ partnerId: randomUUID(), amountCents: 10001 }] })).rejects.toSatisfy((e) => code(e) === 'not_found');
    expect((await getPartnerCapital(ctx, { year: 2024 })).partners.map((p) => p.proposedShareCents)).toEqual([5001, 5000]);
    // One partner may bear more than the result, the other less than nothing.
    await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 12001, -2000) });
    expect((await getPartnerCapital(ctx, { year: 2024 })).partners.map((p) => p.closingCents)).toEqual([12001, -2000]);
    expect((await listFiscalYearClosings(ctx)).items[0]!.distribution!.map((d) => [d.name, d.amountCents, d.profitSharePpm])).toEqual([['Anna', 12001, 500000], ['Bram', -2000, 500000]]);
  });

  it('closes a year without any booking with nothing for everybody', async () => {
    const ctx = await vof('Leeg jaar');
    await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 0, 0) });
    expect((await getPartnerCapital(ctx, { year: 2024 }))).toMatchObject({ yearClosed: true, totals: { closingCents: 0 } });
  });

  it('keeps the percentage of a closed year after a change', async () => {
    const ctx = await vof('Oud percentage');
    await post(ctx, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 500, 500) });
    const [a, b] = await ids(ctx);
    await updatePartners(ctx, { partners: [{ id: a, name: 'Anna', profitSharePpm: 700000 }, { id: b, name: 'Bram', profitSharePpm: 300000 }] });
    await post(ctx, '2025-03-01', [['1000', 1000], ['8000', -1000]]);
    expect((await getPartnerCapital(ctx, { year: 2024 })).partners.map((p) => p.profitSharePercentage)).toEqual(['50', '50']);
    expect((await getPartnerCapital(ctx, { year: 2025 })).partners.map((p) => [p.profitSharePercentage, p.proposedShareCents])).toEqual([['70', 700], ['30', 300]]);
  });

  it('keeps the percentages of the year when it is reopened after a partner joined', async () => {
    const ctx = await vof('Later erbij');
    await post(ctx, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 600, 400) });
    const [a, b] = await ids(ctx);
    await updatePartners(ctx, { partners: [{ id: a, name: 'Anna', profitSharePpm: 400000 }, { id: b, name: 'Bram', profitSharePpm: 350000 }, { name: 'Cas', profitSharePpm: 250000 }] });
    const shares = async (year: number) => (await getPartnerCapital(ctx, { year })).partners.map((p) => [p.name, p.profitSharePercentage, p.proposedShareCents]);
    expect(await shares(2024)).toEqual([['Anna', '50', null], ['Bram', '50', null], ['Cas', '0', null]]);
    await reopenYear(ctx, 2024);
    expect(await shares(2024)).toEqual([['Anna', '50', 500], ['Bram', '50', 500], ['Cas', '0', 0]]);
    const again = await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 500, 500, 0) });
    expect(again.distribution!.map((d) => d.profitSharePpm)).toEqual([500000, 500000, 0]);
    expect(await shares(2025)).toEqual([['Anna', '40', 0], ['Bram', '35', 0], ['Cas', '25', 0]]);
  });

  it('may be divided by the role Volledig, who may not change the partners', async () => {
    const T = await tenantWithRoles('Vof met rollen');
    await completeOnboarding(T.people.owner.ctx, { legalForm: 'partnership', partners: HALVES, vatPeriod: 'none' });
    const { ctx } = T.people.bookkeeper;
    await post(ctx, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    const [a, b] = await ids(ctx);
    const change = { partners: [{ id: a, name: 'Anna', profitSharePpm: 900000 }, { id: b, name: 'Bram', profitSharePpm: 100000 }] };
    await expect(updatePartners(ctx, change)).rejects.toThrow('Alleen een eigenaar mag dit wijzigen.');
    await expect(closeFiscalYear(T.people.preparer.ctx, { year: 2024, distribution: await divide(ctx, 900, 100) })).rejects.toSatisfy((e) => code(e) === 'forbidden');
    await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 900, 100) });
    await updatePartners(T.people.owner.ctx, change);
  });
});

describe('the database', () => {
  /** A year closing written by hand as the app role; `parts` is the division, `lines` what the entry books on capital. */
  async function rawClosing(ctx: Ctx, parts: number[], lines: [code: string, cents: number][], late: [code: string, cents: number][] = [], ppm = 500000) {
    const partners = await ids(ctx);
    const accounts = new Map(await Promise.all([...lines, ...late].map(async ([c]) => [c, await accountId(ctx.administrationId, c)] as const)));
    return inAppTransaction({ userId: ctx.userId, administrationId: ctx.administrationId }, async (c) => {
      const adm = ctx.administrationId;
      await c.query('select app.lock_periods_for_closing()');
      const closing = (await c.query<{ id: string }>(`insert into fiscal_year_closings (administration_id, year, closed_by_user_id, created_via) values ($1, 2024, $2, 'ui') returning id`, [adm, ctx.userId])).rows[0]!.id;
      for (const [i, cents] of parts.entries()) await c.query('insert into profit_distributions values ($1, $2, $3, $4, $5)', [adm, closing, partners[i], cents, ppm]);
      const entry = (await c.query<{ id: string }>(
        `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, fiscal_year_closing_id, created_via)
         values ($1, 900, '2024-12-31', '2024-12-31', 'raw', 'year_close', $2, 'system') returning id`, [adm, closing])).rows[0]!.id;
      for (const [i, [account, cents]] of lines.entries()) {
        await c.query('insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, $3, $4, $5)', [adm, entry, i + 1, accounts.get(account), cents]);
      }
      await c.query(`insert into period_locks (administration_id, start_date, end_date, kind) values ($1, '2024-01-01', '2024-12-31', 'full')`, [adm]);
      if (late.length === 0) return;
      // The checks so far are done here; what follows in the same transaction must be checked again.
      await c.query('set constraints all immediate');
      const values = late.map(([account, cents], i) => `('${adm}', '${entry}', ${lines.length + i + 1}, '${accounts.get(account)}', ${cents})`);
      await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ${values.join(', ')}`);
    });
  }

  it('checks lines that are added to the closing entry after the other checks', async () => {
    const ctx = await vof('Late regels');
    await post(ctx, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    const good: [string, number][] = [['8000', 1000], ['0910', -500], ['0920', -500]];
    expect((await rawClosing(ctx, [500, 500], good, [['0910', 400], ['0920', -400]]))?.message).toMatch(/does not follow the division/);
    expect((await rawClosing(ctx, [500, 500], good, [['1000', 400], ['0920', -400]]))?.message).toMatch(/may only have lines on revenue, expense and equity/);
    expect((await rawClosing(ctx, [500, 500], good, [['8000', 400], ['0920', -400]]))?.message).toMatch(/are not 0 on 31-12/);
    expect(await rawClosing(ctx, [500, 500], good)).toBeUndefined();

    const sole = (await createTenant('Late regels eenmanszaak')).ctx;
    await post(sole, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    const closing: [string, number][] = [['8000', 1000], ['0500', -1000]];
    expect((await rawClosing(sole, [], closing, [['1000', 400], ['0500', -400]]))?.message).toMatch(/may only have lines on revenue, expense and equity/);
    expect((await rawClosing(sole, [], closing, [['8000', 400], ['0500', -400]]))?.message).toMatch(/are not 0 on 31-12/);
    expect(await rawClosing(sole, [], closing)).toBeUndefined();
  });

  it('refuses a division that is not exactly the result, or an entry that does not follow it', async () => {
    const ctx = await vof('Ruwe afsluiting');
    await post(ctx, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    const good: [string, number][] = [['8000', 1000], ['0910', -600], ['0920', -400]];
    expect((await rawClosing(ctx, [600, 399], good))?.message).toMatch(/division of the result of 2024 is 999 cents, but the result is 1000/);
    expect((await rawClosing(ctx, [600, 401], good))?.message).toMatch(/is 1001 cents/);
    expect((await rawClosing(ctx, [1000], good))?.message).toMatch(/part of the result for every partner/);
    expect((await rawClosing(ctx, [], good))?.message).toMatch(/part of the result for every partner/);
    expect((await rawClosing(ctx, [500, 500], good))?.message).toMatch(/does not follow the division/);
    expect((await rawClosing(ctx, [600, 400], [['8000', 1000], ['0900', -1000]]))?.message).toMatch(/does not follow the division/);
    expect((await rawClosing(ctx, [600, 400], good, [], 0))?.message).toMatch(/percentages in the division of the result of 2024 add up to 0 ppm/);
    expect(await rawClosing(ctx, [600, 400], good)).toBeUndefined();
  });

  it('refuses private of one partner on the capital of another', async () => {
    const ctx = await vof('Privé verwisseld');
    await post(ctx, '2024-02-01', [['1000', 500], ['0911', -500]]);
    await post(ctx, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    expect((await rawClosing(ctx, [500, 500], [['8000', 1000], ['0911', 500], ['0910', -500], ['0920', -1000]]))?.message).toMatch(/does not follow the division/);
    expect(await rawClosing(ctx, [500, 500], [['8000', 1000], ['0911', 500], ['0910', -1000], ['0920', -500]])).toBeUndefined();
  });

  it('never changes a division, and takes none outside its closing', async () => {
    const ctx = await vof('Vaste verdeling');
    await post(ctx, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    const closing = await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 500, 500) });
    const [a] = await ids(ctx);
    await expect(asOwner('update profit_distributions set amount_cents = 1 where administration_id = $1', [ctx.administrationId])).rejects.toThrow(/immutable/);
    await expect(asOwner('delete from profit_distributions where administration_id = $1', [ctx.administrationId])).rejects.toThrow(/immutable/);
    await expect(asOwner('insert into profit_distributions values ($1, $2, $3, 1, 1)', [ctx.administrationId, closing.id, a])).rejects.toThrow(/transaction of its fiscal year closing/);
    await reopenYear(ctx, 2024);
    const kept = await asOwner('select 1 from profit_distributions where administration_id = $1', [ctx.administrationId]);
    expect(kept.rowCount).toBe(2);
    await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 1000, 0) });
    expect((await getPartnerCapital(ctx, { year: 2024 })).partners.map((p) => p.profitShareCents)).toEqual([1000, 0]);
  });

  it('keeps partners complete, and only in a vof or maatschap', async () => {
    const ctx = await vof('Volledig');
    const adm = ctx.administrationId;
    const as = { userId: ctx.userId, administrationId: adm };
    expect((await inAppTransaction(as, async (c) => void (await c.query('update partners set profit_share_ppm = 400000 where position = 1'))))?.message).toMatch(/add up to 900000 ppm/);
    expect((await inAppTransaction(as, async (c) => void (await c.query(`insert into partners (administration_id, name, position, profit_share_ppm) values ($1, 'Cas', 3, 0)`, [adm]))))?.message).toMatch(/misses a ledger account/);
    expect((await inAppTransaction(as, async (c) => void (await c.query('update partners set position = 5 where position = 1'))))?.message).toMatch(/position of a partner are fixed/);
    expect((await inAppTransaction(as, async (c) => void (await c.query('delete from partners'))))?.message).toMatch(/permission denied/);
    await expect(asOwner(`update ledger_accounts set partner_id = null, partner_role = null where administration_id = $1 and code = '0911'`, [adm])).rejects.toThrow(/is fixed/);
    await expect(asOwner(`insert into ledger_accounts (administration_id, code, name, type, closes_at_year_end, partner_id, partner_role) select $1, 'T1', 'x', 'asset', false, id, 'capital' from partners where administration_id = $1 limit 1`, [adm])).rejects.toThrow(/partner_check|partner_role_key/);
    const sole = await createTenant('Geen vof');
    await expect(asOwner(`insert into partners (administration_id, name, position, profit_share_ppm) values ($1, 'Anna', 1, 1000000)`, [sole.administrationId])).rejects.toThrow(/Only a partnership has partners/);
    await expect(asOwner(`update administrations set legal_form = 'partnership' where id = $1`, [sole.administrationId])).rejects.toThrow(/two to nine partners/);
  });
});

describe('isolation', () => {
  it('shows and links nothing of another administration', async () => {
    const [a, b] = [await vof('Vof A'), await vof('Vof B')];
    await post(b, '2024-03-01', [['1000', 1000], ['8000', -1000]]);
    await closeFiscalYear(b, { year: 2024, distribution: await divide(b, 500, 500) });
    const [other] = await ids(b);
    const as = { userId: a.userId, administrationId: a.administrationId };
    expect(await inAppTransaction(as, async (c) => {
      for (const table of ['partners', 'profit_distributions']) {
        const r = await c.query<{ n: number }>(`select count(*)::int as n from ${table} where administration_id = $1`, [b.administrationId]);
        expect(r.rows[0]!.n, table).toBe(0);
      }
      expect((await c.query('update partners set name = $1 where id = $2', ['x', other])).rowCount).toBe(0);
    })).toBeUndefined();
    expect((await inAppTransaction(as, async (c) => void (await c.query(`insert into partners (administration_id, name, position, profit_share_ppm) values ($1, 'x', 9, 0)`, [b.administrationId]))))?.message).toMatch(/row-level security/);
    expect((await inAppTransaction(as, async (c) => void (await c.query(`insert into profit_distributions values ($1, $2, $3, 1, 1)`, [b.administrationId, randomUUID(), other]))))?.message).toMatch(/row-level security|transaction of its/);
    const c = await appClient();
    try {
      for (const table of ['partners', 'profit_distributions']) expect((await c.query(`select 1 from ${table}`)).rowCount, table).toBe(0);
    } finally {
      await c.end();
    }
    await expect(createBookingRule(a, { name: 'x', matchField: 'description', matchValue: 'x', action: 'private', partnerId: other })).rejects.toSatisfy((e) => code(e) === 'not_found');
  });
});

describe('booking rules', () => {
  it('propose and book private of the partner of the rule', async () => {
    const ctx = await vof('Regels');
    const [a, b] = await ids(ctx);
    const rule = await createBookingRule(ctx, { name: 'Bram', matchField: 'counterparty_name', matchValue: 'Bram', action: 'private', partnerId: b });
    await expect(updateBookingRule(ctx, { id: rule.id, partnerId: null })).rejects.toThrow(/Kies de vennoot/);
    await expect(createBookingRule(ctx, { name: 'x', matchField: 'description', matchValue: 'x', action: 'book', ledgerAccountId: await accountId(ctx.administrationId, '4900'), partnerId: a })).rejects.toThrow(/alleen bij een privéregel/);
    await createBankAccount(ctx, { iban: 'NL13TEST0123456789', name: 'Bank', ledgerAccountId: await accountId(ctx.administrationId, '1000') });
    await importBankFile(ctx, { filename: 'bank.csv', bytes: Buffer.from(ingCsv('NL13TEST0123456789', [{ date: '2024-02-01', amountCents: -2500, name: 'Bram' }, { date: '2024-02-02', amountCents: 1000, name: 'Anna' }], 0)) });
    const { items } = await listBankTransactions(ctx, { status: 'unprocessed' });
    expect(items.find((t) => t.counterpartyName === 'Bram')!.ruleProposal).toMatchObject({ action: 'private', partnerId: b });
    expect((await confirmRuleProposals(ctx, {})).booked).toHaveLength(1);
    const other = items.find((t) => t.counterpartyName === 'Anna')!.id;
    await expect(bookBankTransaction(ctx, { id: other, booking: { type: 'private' } })).rejects.toThrow(/van welke vennoot/);
    await bookBankTransaction(ctx, { id: other, booking: { type: 'private', partnerId: a } });
    expect((await getPartnerCapital(ctx, { year: 2024 })).partners.map((p) => [p.depositsCents, p.withdrawalsCents])).toEqual([[1000, 0], [0, -2500]]);
    await updateBookingRule(ctx, { id: rule.id, action: 'book', ledgerAccountId: await accountId(ctx.administrationId, '4900') });
    expect((await listBookingRules(ctx)).items[0]).not.toHaveProperty('partnerId');
  });
});

describe('an auditfile of another package', () => {
  it('warns about equity that belongs to no partner', async () => {
    const ctx = await vof('Import');
    const file = await uploadLedgerFile(ctx, { filename: 'a.xaf', bytes: miniXaf({ year: 2024, txs: [{ date: '2024-02-01', lines: [['8000', -1000], ['0500', 1000]] }] }) });
    const { warnings } = await previewLedgerImport(ctx, { documentId: file.documentId });
    expect(warnings.join(' ')).toContain('de juiste vennoot');
  });

  it('finds the partner by the number in the RGS code', async () => {
    const ctx = await vof('Import met firmanten');
    const plain = new TextDecoder().decode(miniXaf({ year: 2024, txs: [{ date: '2024-02-01', lines: [['1300', 9000], ['0500', -5000], ['0600', -3000], ['0601', -1000]] }] }));
    const account = (id: string, name: string, rgs: string) => `<ledgerAccount><accID>${id}</accID><accDesc>${name}</accDesc><accTp>B</accTp><RGScode>${rgs}</RGScode></ledgerAccount>`;
    const xml = plain.replace('</generalLedger>', `${account('0600', 'Kapitaal vennoot 2', 'BEivKa2Ond')}${account('0601', 'Stortingen 2', 'BEivKa2Prs')}</generalLedger>`);
    const file = await uploadLedgerFile(ctx, { filename: 'a.xaf', bytes: new TextEncoder().encode(xml) });
    const { accounts } = await previewLedgerImport(ctx, { documentId: file.documentId });
    const codes = Object.fromEntries(accounts.map((a) => [a.xafId, a.suggestion?.code]));
    expect(codes).toMatchObject({ '0500': '0910', '0600': '0920', '0601': '0921' });
  });
});

describe('the year overview', () => {
  it('shows the capital per partner, with the proposal until the year is closed', async () => {
    const ctx = await vof('Jaaroverzicht');
    await post(ctx, '2024-03-01', [['1000', 1001], ['8000', -1001]]);
    const html = async () => renderYearOverviewHtml({ ...(await getYearOverview(ctx, { year: 2024 })), generatedOn: '2025-01-01' });
    expect(await html()).toMatch(/Kapitaal per vennoot 2024[\s\S]*Anna \(50%\)[\s\S]*nog niet verdeeld[\s\S]*Anna [^,]*5,01, Bram [^.]*5,00/);
    await closeFiscalYear(ctx, { year: 2024, distribution: await divide(ctx, 1, 1000) });
    expect(await html()).not.toContain('nog niet verdeeld');
    const sole = await createTenant('Zonder kapitaaltabel');
    expect(await getYearOverview(sole.ctx, { year: 2024 })).not.toHaveProperty('partnerCapital');
  });
});
