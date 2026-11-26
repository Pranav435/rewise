import { useEffect, useState } from "react";
import { flushSync } from "react-dom";

type VT = { startViewTransition?: (cb: () => void) => unknown };

function canTransition(): boolean {
  const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return typeof (document as unknown as VT).startViewTransition === "function" && !reduced;
}

/**
 * Returns `value`, but when the browser supports View Transitions the swap happens inside one.
 * Without support (or with reduced motion) it is a plain, synchronous swap.
 */
export function useTransitioned<T>(value: T): T {
  const [shown, setShown] = useState(value);
  const supported = canTransition();
  useEffect(() => {
    if (!supported || shown === value) return;
    (document as unknown as Required<VT>).startViewTransition(() => {
      flushSync(() => setShown(value));
    });
  }, [value, shown, supported]);
  return supported ? shown : value;
}
