import { type Reopening } from '@/services/reports';
import { formatDateNl } from '../shared';

/** Earlier closings that were reopened; they stay visible after closing again. */
export function Reopenings({ items }: { items: Reopening[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-sm text-muted-foreground" data-testid="reopenings">
      {items.map((r) => (
        <li key={r.reopenedAt}>
          Heropend op {formatDateNl(r.reopenedAt.slice(0, 10))}
          {r.reopenedBy ? ` door ${r.reopenedBy}` : ''} (was afgesloten op {formatDateNl(r.closedAt.slice(0, 10))}). Reden: {r.reason}
        </li>
      ))}
    </ul>
  );
}
