/** Standalone and platform detection for the install flow. Pure functions over a window-like object. */

interface PlatformWindow {
  navigator: { userAgent: string; platform?: string; maxTouchPoints?: number; standalone?: boolean };
  matchMedia?: (query: string) => { matches: boolean };
}

/** True when the app runs from the home screen (installed) rather than in a browser tab. */
export function isStandalone(win: PlatformWindow = window): boolean {
  if (win.navigator.standalone === true) return true;
  if (typeof win.matchMedia !== "function") return false;
  return ["standalone", "fullscreen", "minimal-ui"].some((m) => win.matchMedia?.(`(display-mode: ${m})`).matches);
}

/** iPhone, iPad, or iPadOS (which reports a Mac UA but has a touch screen). */
export function isIos(win: PlatformWindow = window): boolean {
  const { userAgent, platform, maxTouchPoints } = win.navigator;
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  return (platform === "MacIntel" || /Macintosh/.test(userAgent)) && (maxTouchPoints ?? 0) > 1;
}

/** Third-party iOS browsers and in-app webviews: they cannot Add to Home Screen the way Safari does. */
const NOT_SAFARI = /CriOS|FxiOS|EdgiOS|FBAN|FBAV|Instagram|GSA\//;

/** iOS Safari only, and the app is not yet installed. Other iOS browsers and webviews get nothing. */
export function needsIosInstallHint(win: PlatformWindow = window): boolean {
  return isIos(win) && !isStandalone(win) && !NOT_SAFARI.test(win.navigator.userAgent);
}
