import { useCallback, useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconClose } from "./icons";
import { registerSheet } from "./navigation";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Shared sheet stack (module store). Sheets are exclusive: anything that wants to open a sheet on
 * its own (the install offer) waits until `useAnySheetOpen()` is false. Escape closes only the top.
 */
const openSheets: symbol[] = [];
const sheetListeners = new Set<() => void>();
const emitSheets = () => sheetListeners.forEach((l) => l());

function pushSheet(token: symbol): () => void {
  openSheets.push(token);
  emitSheets();
  return () => {
    const i = openSheets.lastIndexOf(token);
    if (i >= 0) openSheets.splice(i, 1);
    emitSheets();
  };
}

export function isAnySheetOpen(): boolean {
  return openSheets.length > 0;
}

export function subscribeSheets(listener: () => void): () => void {
  sheetListeners.add(listener);
  return () => sheetListeners.delete(listener);
}

/** True while any sheet is mounted (including one that is animating closed). */
export function useAnySheetOpen(): boolean {
  return useSyncExternalStore(subscribeSheets, isAnySheetOpen, () => false);
}

/** How many open sheets have made each background element inert; `inert` is removed only at zero. */
const inertCounts = new Map<HTMLElement, number>();

function inertBackground(except: HTMLElement | null): () => void {
  const mine: HTMLElement[] = [];
  for (const el of Array.from(document.body.children)) {
    if (el === except || el.id === "rewise-announcer" || !(el instanceof HTMLElement)) continue;
    const count = inertCounts.get(el) ?? 0;
    if (count === 0) {
      if (el.hasAttribute("inert")) continue; // inert for someone else's reasons: not ours to touch
      el.setAttribute("inert", "");
    }
    inertCounts.set(el, count + 1);
    mine.push(el);
  }
  return () => {
    for (const el of mine) {
      const count = (inertCounts.get(el) ?? 1) - 1;
      if (count <= 0) {
        inertCounts.delete(el);
        el.removeAttribute("inert");
      } else inertCounts.set(el, count);
    }
  };
}

function reduced(): boolean {
  return typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface SheetProps {
  title: string;
  /** Longer context (a topic title); clamped to two lines, full text in the title attribute. */
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  /** Label for the close button; confirmation sheets may omit the header button. */
  showClose?: boolean;
}

/**
 * Bottom sheet: slides up, drag the handle down to dismiss, traps focus, closes on Escape and on
 * the back gesture, and returns focus to whatever opened it. Mount it to open, unmount to close.
 */
export function Sheet({ title, subtitle, onClose, children, showClose = true }: SheetProps) {
  const titleId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    const root = rootRef.current;
    if (reduced() || !root) {
      onCloseRef.current();
      return;
    }
    root.dataset.closing = "true";
    window.setTimeout(() => onCloseRef.current(), 180);
  }, []);

  // Back gesture closes the top sheet first.
  useEffect(() => registerSheet(requestClose), [requestClose]);

  // Escape closes only the top-most sheet, wherever focus happens to be.
  useEffect(() => {
    const token = Symbol("sheet");
    const pop = pushSheet(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || openSheets[openSheets.length - 1] !== token) return;
      e.preventDefault();
      requestClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      pop();
    };
  }, [requestClose]);

  // Focus management and background inerting.
  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const root = rootRef.current;
    const restore = inertBackground(root);
    panelRef.current?.focus({ preventScroll: true });
    return () => {
      restore();
      if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) {
      e.preventDefault();
      panel.focus();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === panel)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    } else if (!panel.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }

  // Drag to dismiss: pointer events, transform only.
  const drag = useRef<{ startY: number; lastY: number; lastT: number; v: number; dy: number } | null>(null);
  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { startY: e.clientY, lastY: e.clientY, lastT: e.timeStamp, v: 0, dy: 0 };
    if (panelRef.current) panelRef.current.dataset.dragging = "true";
  }
  function onPointerMove(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || !panelRef.current) return;
    d.dy = Math.max(0, e.clientY - d.startY);
    const dt = Math.max(1, e.timeStamp - d.lastT);
    d.v = (e.clientY - d.lastY) / dt;
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    panelRef.current.style.transform = `translateY(${d.dy}px)`;
  }
  function endDrag() {
    const d = drag.current;
    drag.current = null;
    const panel = panelRef.current;
    if (!d || !panel) return;
    delete panel.dataset.dragging;
    const dismiss = d.dy > panel.offsetHeight * 0.3 || d.v > 0.6;
    panel.style.transform = "";
    if (dismiss) requestClose();
  }

  return createPortal(
    <div className="sheet-root" ref={rootRef}>
      <div className="sheet-scrim" onClick={requestClose} aria-hidden="true" />
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- focus trap and Escape live on the dialog */}
      <div
        className="sheet"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div
          className="sheet__grab"
          aria-hidden="true"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
        <div className="sheet__head">
          <div className="sheet__titles">
            <h2 id={titleId}>{title}</h2>
            {subtitle && (
              <p className="sheet__sub" title={subtitle}>
                {subtitle}
              </p>
            )}
          </div>
          {showClose && (
            <button type="button" className="btn btn--quiet" onClick={requestClose} aria-label="Close">
              <IconClose />
            </button>
          )}
        </div>
        <div className="sheet__body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
