import { describe, expect, it } from 'vitest';
import { STANDARD_VAT_CODES, chartForLegalForm } from '../../src/core/seed-data';
import { sumGrids } from '../../src/core/vat-report';
import { TEST_ADMINISTRATION_ID } from '../../src/db/seed';
import btwOverzicht from '../fixtures/verwacht/btw-overzicht.json';
import { asOwner } from '../helpers/db';

describe('seed on an empty database', () => {
  it('loads the standard chart of accounts and the VAT codes', async () => {
    const acc = await asOwner<{ code: string; name: string; type: string; system_role: string | null }>('select code, name, type, system_role from ledger_accounts where administration_id = $1 order by code', [TEST_ADMINISTRATION_ID]);
    expect(acc.rows).toEqual(chartForLegalForm('company').map((a) => ({ code: a.code, name: a.name, type: a.type, system_role: a.systemRole })));
    const codes = await asOwner<{ code: string; rate_bps: number; base_rubric: string | null; vat_rubric: string | null; deduction_rubric: string | null }>(
      'select code, rate_bps, base_rubric, vat_rubric, deduction_rubric from vat_codes where administration_id = $1',
      [TEST_ADMINISTRATION_ID],
    );
    expect(codes.rows).toHaveLength(23);
    for (const c of STANDARD_VAT_CODES) {
      expect(codes.rows.find((r) => r.code === c.code)).toEqual({ code: c.code, rate_bps: c.rateBps, base_rubric: c.baseRubric, vat_rubric: c.vatRubric, deduction_rubric: c.deductionRubric });
    }
  });

  it('the booked test administration gives the hand-calculated VAT return', async () => {
    const lines = await asOwner<{ amount_cents: number; vat_rubric: string | null; vat_component: string | null; code: string }>(
      'select l.amount_cents, l.vat_rubric, l.vat_component, a.code from journal_lines l join ledger_accounts a on a.id = l.ledger_account_id where l.administration_id = $1',
      [TEST_ADMINISTRATION_ID],
    );
    const result = sumGrids(lines.rows.map((l) => ({ amountCents: Number(l.amount_cents), vatRubric: l.vat_rubric as never, vatComponent: l.vat_component as never, accountCode: l.code })));
    const { _toelichting, ...expected } = btwOverzicht;
    void _toelichting;
    expect(result).toEqual(expected);
  });

  it('journal entry numbers are gapless', async () => {
    const r = await asOwner<{ entry_no: number }>('select entry_no from journal_entries where administration_id = $1 order by entry_no', [TEST_ADMINISTRATION_ID]);
    expect(r.rows.map((x) => Number(x.entry_no))).toEqual(r.rows.map((_, i) => i + 1));
  });
});
