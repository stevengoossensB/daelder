import { type Cents } from '../money';

/**
 * Comparing two companies of the same owner (docs/beslissingen-belgie.md BE42). What one side has as a debit, the other has
 * as a credit of the same amount. Only what does not mirror is of interest.
 */

export interface MirrorItem {
  id: string;
  date: string;
  amountCents: Cents;
  /** The number of the invoice. */
  reference: string | null;
  description: string | null;
}

export interface Mirror {
  matched: [ours: MirrorItem, theirs: MirrorItem][];
  /** The same invoice number with another amount. */
  different: { ours: MirrorItem; theirs: MirrorItem; differenceCents: Cents }[];
  onlyOurs: MirrorItem[];
  onlyTheirs: MirrorItem[];
}

const byDate = (a: MirrorItem, b: MirrorItem) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
const plain = (reference: string | null) => (reference ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Pairs invoices by their number. When a number occurs twice on one side, the equal amount goes first. */
export function mirrorReferences(ours: readonly MirrorItem[], theirs: readonly MirrorItem[]): Mirror {
  const left = [...theirs].sort(byDate);
  const out: Mirror = { matched: [], different: [], onlyOurs: [], onlyTheirs: [] };
  for (const o of [...ours].sort(byDate)) {
    const number = plain(o.reference);
    const same = left.filter((t) => number !== '' && plain(t.reference) === number);
    const found = same.find((t) => t.amountCents === -o.amountCents) ?? same[0];
    if (!found) {
      out.onlyOurs.push(o);
      continue;
    }
    left.splice(left.indexOf(found), 1);
    const differenceCents = o.amountCents + found.amountCents;
    if (differenceCents === 0) out.matched.push([o, found]);
    else out.different.push({ ours: o, theirs: found, differenceCents });
  }
  out.onlyTheirs = left;
  return out;
}

/** Pairs movements by opposite amount within `days`; of several possible pairs the nearest in time goes first. */
export function mirrorItems(ours: readonly MirrorItem[], theirs: readonly MirrorItem[], days: number): Mirror {
  const byAmount = new Map<Cents, MirrorItem[]>();
  for (const t of theirs) byAmount.set(t.amountCents, [...(byAmount.get(t.amountCents) ?? []), t]);
  const candidates = ours
    .flatMap((o) => (byAmount.get(-o.amountCents) ?? []).map((t) => ({ o, t, gap: Math.abs(dayNumber(o.date) - dayNumber(t.date)) })))
    .filter((c) => c.gap <= days)
    .sort((a, b) => a.gap - b.gap || byDate(a.o, b.o) || byDate(a.t, b.t));
  const used = new Set<MirrorItem>();
  const matched: Mirror['matched'] = [];
  for (const { o, t } of candidates) {
    if (used.has(o) || used.has(t)) continue;
    used.add(o).add(t);
    matched.push([o, t]);
  }
  const open = (list: readonly MirrorItem[]) => list.filter((i) => !used.has(i)).sort(byDate);
  return { matched, different: [], onlyOurs: open(ours), onlyTheirs: open(theirs) };
}

/** What touches the period. The other side may have booked just before or after it, so more is read than is shown. */
export function mirrorWithin(m: Mirror, from: string, to: string): Mirror {
  const inside = (i: MirrorItem) => i.date >= from && i.date <= to;
  return {
    matched: m.matched.filter(([o, t]) => inside(o) || inside(t)),
    different: m.different.filter((d) => inside(d.ours) || inside(d.theirs)),
    onlyOurs: m.onlyOurs.filter(inside),
    onlyTheirs: m.onlyTheirs.filter(inside),
  };
}
