/**
 * Entry point named by index.html. The page ships a static first-paint shell, so the app bundle waits until
 * that shell has been painted: the shell (and LCP) never compete with the bundle for network or main thread.
 * Whichever comes first: the first-contentful-paint entry, or a frame plus a short timer.
 */
let started = false;
const start = (): void => {
  if (started) return;
  started = true;
  import("./main").catch(showLoadFailure);
};

/**
 * The app could not be downloaded (a first visit on a weak connection, before the service worker holds it). Retrying
 * the import cannot help: a browser keeps a failed module for the life of the page. So the shell says so and offers a
 * reload, which happens by itself when the connection comes back.
 */
function showLoadFailure(): void {
  const root = document.getElementById("root");
  if (!root || document.getElementById("load-failed")) return;
  const box = document.createElement("div");
  box.id = "load-failed";
  box.className = "page-main";
  box.innerHTML =
    '<section class="card stack" role="alert"><p>Rewise couldn\'t finish loading. Check your connection, then reload.</p>' +
    '<button type="button" class="btn btn--primary">Reload</button></section>';
  box.querySelector("button")?.addEventListener("click", () => location.reload());
  root.prepend(box);
  window.addEventListener("online", () => location.reload(), { once: true });
}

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
