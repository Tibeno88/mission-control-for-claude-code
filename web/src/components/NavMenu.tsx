import { type KeyboardEvent, useCallback, useRef, useState } from "react";
import { useDismiss } from "../lib/useDismiss";

export type MainView = "live" | "team" | "tasks" | "dashboard" | "history" | "config";

export const VIEWS: ReadonlyArray<{ value: MainView; label: string }> = [
  { value: "live", label: "LIVE" },
  { value: "team", label: "TEAM" },
  { value: "tasks", label: "TASKS" },
  { value: "dashboard", label: "DASHBOARD" },
  { value: "history", label: "HISTORY" },
  { value: "config", label: "CONFIG" },
];

interface NavMenuProps {
  view: MainView;
  onViewChange: (view: MainView) => void;
}

/** Reactor icon doubling as the page menu: keeps the header on one line. */
export function NavMenu({ view, onViewChange }: NavMenuProps) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = VIEWS.find((entry) => entry.value === view)?.label ?? "";

  const items = (): HTMLButtonElement[] =>
    Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ??
        [],
    );

  const toggle = (): void => {
    setOpen((value) => !value);
    // Menu items mount on the next render: focus the active one then.
    requestAnimationFrame(() => {
      const list = items();
      (list.find((el) => el.dataset.view === view) ?? list[0])?.focus();
    });
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!open) return;
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number): void => {
      event.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(list.length - 1);
    else if (event.key === "Escape" || event.key === "Tab") {
      close();
      if (event.key === "Escape") triggerRef.current?.focus();
    }
  };

  return (
    <div className="nav-menu" ref={ref} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="nav-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="nav-popover"
        aria-label={`Menu de navigation — page actuelle : ${current}`}
        title="Changer de page"
        onClick={toggle}
      >
        <svg viewBox="0 0 40 40" className="reactor" aria-hidden="true">
          <circle
            cx="20"
            cy="20"
            r="17"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.25"
            strokeWidth="1"
          />
          <circle
            cx="20"
            cy="20"
            r="11"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.5"
            strokeWidth="1"
            strokeDasharray="4 3"
          />
          <path
            className="reactor-arc"
            d="M20 3 A17 17 0 0 1 37 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
          <circle
            className="reactor-core"
            cx="20"
            cy="20"
            r="4"
            fill="currentColor"
          />
        </svg>
      </button>
      {open && (
        <div
          id="nav-popover"
          className="nav-popover"
          role="menu"
          aria-label="Pages"
        >
          {VIEWS.map((entry) => (
            <button
              key={entry.value}
              type="button"
              role="menuitemradio"
              aria-checked={view === entry.value}
              data-view={entry.value}
              className="nav-item mono"
              onClick={() => {
                onViewChange(entry.value);
                close();
                triggerRef.current?.focus();
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
