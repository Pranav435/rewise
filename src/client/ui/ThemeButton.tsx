import { useState, useSyncExternalStore } from "react";
import { IconMonitor, IconMoon, IconSun } from "./icons";
import { Sheet } from "./Sheet";
import { THEME_LABELS, getTheme, setTheme, subscribeTheme, type ThemeMode } from "./theme";

const MODES: ThemeMode[] = ["light", "dark", "system"];
const ICON = { light: IconSun, dark: IconMoon, system: IconMonitor } as const;
/** Short enough for three side by side on a phone; the full name is THEME_LABELS. */
const SHORT: Readonly<Record<ThemeMode, string>> = { light: "Light", dark: "Dark", system: "System" };

/**
 * Light, Dark or System default as one three-way switch: real radio buttons (arrow keys move between them) drawn as a
 * segmented control. In Settings and in the top bar's Appearance sheet.
 */
export function ThemeOptions() {
  const mode = useSyncExternalStore(subscribeTheme, getTheme, getTheme);
  return (
    <fieldset className="theme-toggle" aria-label="Theme">
      {MODES.map((m) => {
        const ModeIcon = ICON[m];
        return (
          <label key={m} className="theme-toggle__item" title={THEME_LABELS[m]}>
            <input type="radio" name="theme" value={m} checked={mode === m} aria-label={THEME_LABELS[m]} onChange={() => setTheme(m)} />
            <ModeIcon className="theme-toggle__icon" />
            <span aria-hidden="true">{SHORT[m]}</span>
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
