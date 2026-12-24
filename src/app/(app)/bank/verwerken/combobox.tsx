'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';

export interface ComboOption {
  value: string;
  label: string;
}

/**
 * A small keyboard combobox: typing filters, arrows move, Enter chooses the highlighted option
 * and then calls onCommit with the chosen value.
 */
export function Combobox({
  id,
  label,
  options,
  value,
  onChange,
  onCommit,
  autoFocus,
}: {
  id: string;
  label: string;
  options: ComboOption[];
  value: string;
  onChange: (value: string) => void;
  onCommit: (value: string) => void;
  autoFocus?: boolean;
}) {
  const listId = useId();
  const ref = useRef<HTMLInputElement>(null);
  const selected = options.find((o) => o.value === value);
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const filtered = useMemo(() => {
    const q = (query ?? '').trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, query]);

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  function choose(o: ComboOption) {
    onChange(o.value);
    setQuery(null);
    setOpen(false);
    onCommit(o.value);
  }

  return (
    <div className="relative flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <Input
        className="max-md:h-10"
        ref={ref}
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && filtered[active] ? `${listId}-${filtered[active]!.value}` : undefined}
        autoComplete="off"
        value={query ?? selected?.label ?? ''}
        onFocus={(e) => {
          e.currentTarget.select();
          setOpen(true);
          setActive(Math.max(0, options.findIndex((o) => o.value === value)));
        }}
        onBlur={() => {
          setOpen(false);
          setQuery(null);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(a + 1, filtered.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            const pick = filtered[active];
            // Without a match nothing is highlighted, so Enter does nothing.
            if (open) {
              if (pick) choose(pick);
            } else if (selected) onCommit(selected.value);
          }
        }}
      />
      {open && (
        <ul id={listId} role="listbox" aria-label={`${label} (opties)`} className="absolute top-full z-20 mt-1 max-h-56 w-full overflow-auto border border-rule bg-popover p-1 text-sm">
          {filtered.length === 0 && <li className="px-2 py-1 text-muted-foreground">Geen resultaten</li>}
          {filtered.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-${o.value}`}
              role="option"
              aria-selected={i === active}
              className={`cursor-pointer px-2 py-1 max-md:py-2.5 ${i === active ? 'bg-muted' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(o);
              }}
              // Not onMouseEnter: that also fires when the list opens under a pointer that does not move.
              onMouseMove={() => setActive(i)}
            >
              {o.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
