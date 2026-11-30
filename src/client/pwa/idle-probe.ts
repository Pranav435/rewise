/**
 * What the app tells the update code about where the student is (App.tsx sets these once the app is up; until
 * then, and on the sign-in screen, both say "not now").
 */
let busy: () => boolean = () => false;
let safe: () => boolean = () => false;

/** A live session is running: no update checks, no downloads competing with the speech stream. */
export function setBusyProbe(fn: () => boolean): void {
  busy = fn;
}
export function isBusy(): boolean {
  return busy();
}

/** Restarting the app now would lose nothing (auto-update.ts isSafeToRestart). */
export function setSafeToRestartProbe(fn: () => boolean): void {
  safe = fn;
}
export function isSafeToRestartNow(): boolean {
  return safe();
}
