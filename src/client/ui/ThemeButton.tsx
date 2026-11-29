import { useState, useSyncExternalStore } from "react";
import { IconMonitor, IconMoon, IconSun } from "./icons";
import { Sheet } from "./Sheet";
import { THEME_LABELS, getTheme, setTheme, subscribeTheme, type ThemeMode } from "./theme";

const MODES: ThemeMode[] = ["light", "dark", "system"];
const ICON = { light: IconSun, dark: IconMoon, system: IconMonitor } as const;

/** Light, Dark or System default, as a radio list. In the Appearance sheet and in Settings. */
export function ThemeOptions() {
  const mode = useSyncExternalStore(subscribeTheme, getTheme, getTheme);
  return (
    <fieldset className="theme-options" aria-label="Theme">
      {MODES.map((m) => {
        const ModeIcon = ICON[m];
        return (
          <label key={m} className="radio theme-option">
            <input type="radio" name="theme" value={m} checked={mode === m} onChange={() => setTheme(m)} />
            <span className="radio__dot" aria-hidden="true" />
            <ModeIcon className="theme-option__icon" />
            <span>{THEME_LABELS[m]}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** Top-bar control: shows the current mode's icon; opens a sheet to pick Light, Dark or System default. */
export function ThemeButton() {
  const mode = useSyncExternalStore(subscribeTheme, getTheme, getTheme);
  const [open, setOpen] = useState(false);
  const Icon = ICON[mode];
  return (
    <>
      <button
        type="button"
        className="btn btn--icon topbar__icon"
        aria-label={`Theme: ${THEME_LABELS[mode]}`}
        onClick={() => setOpen(true)}
      >
        <Icon />
      </button>
      {open && (
        <Sheet title="Appearance" onClose={() => setOpen(false)}>
          <ThemeOptions />
        </Sheet>
      )}
    </>
  );
}
