import { describe, expect, it } from 'vitest';
import { type MirrorItem, mirrorItems, mirrorReferences, mirrorWithin } from './own-companies';

const item = (id: string, date: string, amountCents: number, reference: string | null = null): MirrorItem => ({ id, date, amountCents, reference, description: null });

describe('two own companies (BE42)', () => {
  it('pairs invoices by number, whatever the writing, and shows a different amount', () => {
    const r = mirrorReferences(
      [item('a1', '2026-01-10', 12_100, '2026-0001'), item('a2', '2026-02-10', 5_000, '2026-0002'), item('a3', '2026-03-10', 700, '2026-0003')],
      [item('b1', '2026-01-12', -12_100, '2026 0001'), item('b2', '2026-02-10', -5_500, '20260002'), item('b3', '2026-03-10', -700, 'zonder')],
    );
    expect(r.matched).toHaveLength(1);
    expect(r.different.map((d) => [d.ours.id, d.theirs.id, d.differenceCents])).toEqual([['a2', 'b2', -500]]);
    expect(r.onlyOurs.map((i) => i.id)).toEqual(['a3']);
    expect(r.onlyTheirs.map((i) => i.id)).toEqual(['b3']);
  });

  it('does not pair a number that one side has twice', () => {
    const r = mirrorReferences([item('a1', '2026-01-10', 100, 'X1')], [item('b1', '2026-01-10', -100, 'X1'), item('b2', '2026-01-11', -100, 'X1')]);
    expect(r).toMatchObject({ matched: [[{ id: 'a1' }, { id: 'b1' }]], onlyTheirs: [{ id: 'b2' }] });
  });

  it('pairs movements by opposite amount, the nearest date first, within the days', () => {
    const r = mirrorItems(
      [item('a1', '2026-01-10', -10_000), item('a2', '2026-01-20', -10_000), item('a3', '2026-03-01', 500)],
      [item('b1', '2026-01-21', 10_000), item('b2', '2026-01-10', 10_000), item('b3', '2026-04-01', -500), item('b4', '2026-01-10', -10_000)],
      5,
    );
    expect(r.matched).toHaveLength(2);
    expect(r.onlyOurs.map((i) => i.id)).toEqual(['a3']);
    expect(r.onlyTheirs.map((i) => i.id)).toEqual(['b4', 'b3']);
  });

  it('shows only what touches the year, but looks a little further for the other side', () => {
    const r = mirrorWithin(mirrorItems([item('a1', '2025-12-31', -500), item('a2', '2025-12-30', 900)], [item('b1', '2026-01-02', 500), item('b2', '2027-01-05', 1)], 5), '2026-01-01', '2026-12-31');
    expect(r).toMatchObject({ matched: [[{ id: 'a1' }, { id: 'b1' }]], onlyOurs: [], onlyTheirs: [] });
  });
});
