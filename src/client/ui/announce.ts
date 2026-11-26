/** Writes to the app's single live region (#rewise-announcer). Never call during a session. */
export function announce(message: string): void {
  const el = document.getElementById("rewise-announcer");
  if (!el) return;
  el.textContent = "";
  window.setTimeout(() => {
    el.textContent = message;
  }, 50);
}
