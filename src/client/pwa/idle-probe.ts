let probe: () => boolean = () => false;
/** The app tells the registrar when it is idle on home (no session, no report). */
export function setIdleOnHomeProbe(fn: () => boolean): void {
  probe = fn;
}
export function isIdleOnHome(): boolean {
  return probe();
}
