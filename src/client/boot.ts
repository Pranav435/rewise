/**
 * Entry point named by index.html. The page ships a static first-paint shell, so the app bundle waits until
 * that shell has been painted: the shell (and LCP) never compete with the bundle for network or main thread.
 * Whichever comes first: the first-contentful-paint entry, or a frame plus a short timer.
 */
let started = false;
const start = (): void => {
  if (started) return;
  started = true;
  void import("./main");
};

try {
  new PerformanceObserver((list, observer) => {
    if (list.getEntriesByName("first-contentful-paint").length === 0) return;
    observer.disconnect();
    setTimeout(start, 50);
  }).observe({ type: "paint", buffered: true });
} catch {
  /* PerformanceObserver paint entries unsupported */
}
// Not every engine reports first-contentful-paint promptly (and a hidden tab never paints), so a frame plus a
// short timer is the backstop; the app is never held back more than ~150 ms behind the shell.
requestAnimationFrame(() => setTimeout(start, 100));
setTimeout(start, 1500);
