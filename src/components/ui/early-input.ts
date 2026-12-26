'use client';

import { type Ref, type RefCallback, useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

type FieldElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
interface FieldProps {
  value?: unknown;
  checked?: boolean;
}

/**
 * What someone fills in before React is active on the page stays visible, but React does not report it: the
 * form would save the old value while showing the new one. This gives that value to onChange as if it was
 * typed now. For controlled fields and for files; another field without `value` or `checked` is read from the
 * page anyway.
 */
export function useEarlyInput<T extends FieldElement>(ref: Ref<T> | undefined, props: FieldProps): RefCallback<T> {
  const element = useRef<T>(null);
  // True only while React takes over a page from the server; a field that appears later has nothing to replay.
  const hydrating = useSyncExternalStore(noSubscription, () => false, () => true);
  const first = useRef({ ...props, hydrating });

  useEffect(() => {
    const replay = element.current && first.current.hydrating && earlyInput(element.current, first.current);
    // Once: in development React runs an effect twice.
    first.current.hydrating = false;
    // Not during this commit: React would put the old value back before the form has seen the new one.
    if (replay) queueMicrotask(replay);
  }, []);

  return useCallback((node) => {
    element.current = node;
    const cleanup = assign(ref, node);
    return () => {
      element.current = null;
      if (cleanup) cleanup();
      else assign(ref, null);
    };
  }, [ref]);
}

const noSubscription = () => () => {};

function assign<T>(ref: Ref<T> | undefined, node: T | null): void | (() => void) {
  if (typeof ref === 'function') return ref(node);
  if (ref) Object.assign(ref, { current: node });
}

/** Reads what is on the page now, since the next render puts the old value back; the result replays it. */
function earlyInput(el: FieldElement, { value, checked }: FieldProps): (() => unknown) | null {
  if (el.disabled) return null;
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    // Of a radio group only the chosen one counts; its change turns the others off.
    if (checked === undefined || el.checked === checked || (el.type === 'radio' && !el.checked)) return null;
    return () => {
      el.checked = checked;
      el.click();
    };
  }
  if (el instanceof HTMLInputElement && el.type === 'file') {
    return el.files?.length ? () => el.dispatchEvent(new Event('change', { bubbles: true })) : null;
  }
  if (value === undefined || value === null || el.value === String(value)) return null;
  // Without a matching option the browser shows the first one; that is not a choice.
  if (el instanceof HTMLSelectElement) {
    const options = [...el.options];
    if (el.value === (options.find((o) => o.defaultSelected) ?? options.find((o) => !o.disabled))?.value) return null;
  }
  const typed = el.value;
  return () => {
    // React ignores an event for a value it has already seen. So put the old value back through the element,
    // which React follows, and the typed one through the prototype.
    el.value = String(value);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value')?.set?.call(el, typed);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  };
}
