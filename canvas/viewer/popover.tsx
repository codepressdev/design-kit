/**
 * A small popover: a trigger and a panel under it, closed by a click
 * outside, Escape (focus back on the trigger), or the panel asking. A menu
 * (`role="menu"`) takes focus when it opens, on its checked item or else its
 * first, and moves it with the arrow keys, Home and End. A dialog with
 * `takeFocus` puts focus on its panel.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

const MENU_ITEM = '[role="menuitem"], [role="menuitemradio"]';

function menuItems(panel: HTMLElement | null): HTMLElement[] {
  return panel ? [...panel.querySelectorAll<HTMLElement>(MENU_ITEM)] : [];
}

function onMenuKey(event: ReactKeyboardEvent<HTMLDivElement>) {
  const items = menuItems(event.currentTarget);
  if (!items.length) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const last = items.length - 1;
  const next =
    event.key === "ArrowDown"
      ? at < 0 || at === last
        ? 0
        : at + 1
      : event.key === "ArrowUp"
        ? at <= 0
          ? last
          : at - 1
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? last
            : null;
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

/** How far a panel keeps from the window's sides. */
const EDGE = 8;

export function Popover({
  trigger,
  children,
  label,
  className = "",
  panelClassName = "",
  triggerClassName = "cpv-action",
  role = "dialog",
  testId,
  fixed = false,
  takeFocus = false,
  open: controlled,
  onOpenChange,
}: {
  /** The trigger's content; the popover draws the button. */
  trigger: (open: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
  /** The trigger's accessible name and tooltip. */
  label: string;
  className?: string;
  panelClassName?: string;
  triggerClassName?: string;
  role?: "dialog" | "menu";
  testId?: string;
  /** Placed against the window under the trigger, for a trigger inside a
   *  box that clips (the bar's chips): never cut off by it. */
  fixed?: boolean;
  /** A dialog that takes focus when it opens (its panel), so a keyboard or
   *  screen reader is in it at once. */
  takeFocus?: boolean;
  /** Opened and closed by its host as well (a banner's "View leases"). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const current = useRef(open);
  current.current = open;
  const changed = useRef(onOpenChange);
  changed.current = onOpenChange;
  const setOpen = useCallback((next: boolean | ((was: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(current.current) : next;
    current.current = value;
    setOwn(value);
    changed.current?.(value);
  }, []);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  const id = useId();
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!open || !fixed) {
      setAt(null);
      return;
    }
    const trigger = button.current?.getBoundingClientRect();
    const width = panel.current?.offsetWidth ?? 0;
    if (!trigger) return;
    const room = document.documentElement.clientWidth - EDGE;
    setAt({
      top: Math.round(trigger.bottom + 6),
      left: Math.round(
        Math.max(EDGE, Math.min(trigger.right - width, room - width)),
      ),
    });
  }, [open, fixed]);
  // Kept inside the window: a panel that would run off a side (a phone's
  // Pages menu) slides back in.
  useLayoutEffect(() => {
    if (!open || fixed) {
      setShift(0);
      return;
    }
    const rect = panel.current?.getBoundingClientRect();
    if (!rect) return;
    const left = rect.left - shift;
    const right = rect.right - shift;
    const room = document.documentElement.clientWidth - EDGE;
    const next = left < EDGE ? EDGE - left : right > room ? room - right : 0;
    if (Math.abs(next - shift) > 0.5) setShift(next);
  }, [open, shift, fixed]);
  const placed = at !== null;
  useEffect(() => {
    // A placed panel takes focus once it has its place (it is hidden, and
    // cannot hold focus, until then).
    if (!open || (fixed && !placed)) return;
    if (role !== "menu") {
      if (takeFocus) panel.current?.focus();
      return;
    }
    const items = menuItems(panel.current);
    (
      items.find((item) => item.getAttribute("aria-checked") === "true") ??
      items[0]
    )?.focus();
  }, [open, role, fixed, placed, takeFocus]);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    // A click into a page's frame never reaches this document: its blur does.
    const onBlur = () => setOpen(false);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, setOpen]);
  return (
    <div ref={box} className={`cpv-popover ${className}`}>
      <button
        ref={button}
        type="button"
        aria-haspopup={role}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={label}
        data-testid={testId}
        className={triggerClassName}
        onClick={() => setOpen((was) => !was)}
      >
        {trigger(open)}
      </button>
      {open ? (
        <div
          ref={panel}
          style={
            fixed
              ? {
                  position: "fixed",
                  right: "auto",
                  top: at?.top ?? 0,
                  left: at?.left ?? 0,
                  visibility: at ? undefined : "hidden",
                }
              : shift
                ? { transform: `translateX(${shift}px)` }
                : undefined
          }
          id={id}
          role={role}
          tabIndex={takeFocus && role !== "menu" ? -1 : undefined}
          onKeyDown={role === "menu" ? onMenuKey : undefined}
          aria-label={label}
          className={`cpv-panel ${panelClassName}`}
          data-testid={testId ? `${testId}-panel` : undefined}
        >
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
