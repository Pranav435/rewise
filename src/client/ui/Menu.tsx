import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { registerSheet } from "./navigation";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  /** Runs once the menu has closed and focus is back on its button, so a sheet it opens returns focus there. */
  onSelect: () => void;
  danger?: boolean;
}

interface MenuButtonProps {
  /** The button's accessible name, e.g. "Options for the session from Today, 7:40 pm". */
  label: string;
  items: readonly MenuItem[];
  className?: string;
  /** Inside the button: an icon. */
  children: ReactNode;
}

/**
 * A menu button (the WAI-ARIA menu button pattern): a short list of actions opens under the button. Arrow keys move,
 * Home and End jump, Escape or Tab close, a tap outside closes, and the back gesture closes it before anything else.
 */
export function MenuButton({ label, items, className, children }: MenuButtonProps) {
  const [open, setOpen] = useState<{ anchor: HTMLButtonElement; start: "first" | "last" } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = useCallback((refocus: boolean) => {
    setOpen(null);
    if (refocus) buttonRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`btn btn--icon${className ? ` ${className}` : ""}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open !== null}
        aria-controls={open ? menuId : undefined}
        onClick={(e) => (open ? close(false) : setOpen({ anchor: e.currentTarget, start: "first" }))}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          setOpen({ anchor: e.currentTarget, start: e.key === "ArrowUp" ? "last" : "first" });
        }}
      >
        {children}
      </button>
      {open && <MenuPopup id={menuId} label={label} anchor={open.anchor} items={items} start={open.start} onClose={close} />}
    </>
  );
}

const EDGE = 8;

function MenuPopup({
  id,
  label,
  anchor,
  items,
  start,
  onClose,
}: {
  id: string;
  label: string;
  anchor: HTMLElement;
  items: readonly MenuItem[];
  start: "first" | "last";
  onClose: (refocus: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const place = useCallback(() => {
    const menu = ref.current;
    if (!menu) return;
    const r = anchor.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    // Right edges aligned, under the button; above it when there is no room below.
    const left = Math.min(Math.max(EDGE, r.right - w), vw - w - EDGE);
    const below = r.bottom + 4;
    const top = below + h > vh - EDGE && r.top - h - 4 >= EDGE ? r.top - h - 4 : below;
    setPos({ top, left });
  }, [anchor]);

  useLayoutEffect(() => {
    place();
  }, [place]);

  // Focus moves in once the menu is placed: before that it is hidden, and a hidden element cannot take focus.
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (!pos || focused.current) return;
    focused.current = true;
    const items = ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    const target = start === "last" ? items?.[items.length - 1] : items?.[0];
    target?.focus({ preventScroll: true });
  }, [pos, start]);

  // The back gesture closes the menu first, like a sheet.
  useEffect(() => registerSheet(() => onClose(true)), [onClose]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.contains(t)) onClose(false);
    };
    const resize = () => onClose(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, onClose, place]);

  function onKeyDown(e: React.KeyboardEvent) {
    const all = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = all.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => all[(n + all.length) % all.length]?.focus();
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Escape" || e.key === "Tab") onClose(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return createPortal(
    // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- focus sits on the items (roving), never the menu
    <div
      ref={ref}
      id={id}
      className="menu"
      role="menu"
      aria-label={label}
      style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: "hidden" }}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={`menu__item${item.danger ? " menu__item--danger" : ""}`}
          onClick={() => {
            onClose(true);
            item.onSelect();
          }}
        >
          {item.icon && (
            <span className="menu__icon" aria-hidden="true">
              {item.icon}
            </span>
          )}
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
