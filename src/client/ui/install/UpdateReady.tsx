import { useSyncExternalStore } from "react";
import { updateStore, type UpdateStore } from "../../pwa/update";

/**
 * A quiet line on home once a new version is downloaded: Rewise switches to it by itself the next time the student
 * leaves the app (src/client/pwa/auto-update.ts), and "Update now" does it at once. Render it only where a reload is
 * harmless (idle home).
 */
export function UpdateReady({ store = updateStore }: { store?: UpdateStore }) {
  const ready = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  if (!ready) return null;
  return (
    <p className="small muted row update-ready">
      <span>A new version of Rewise is ready. It installs by itself when you next leave the app.</span>
      <button type="button" className="btn btn--quiet" onClick={() => void store.applyNow()}>
        Update now
      </button>
    </p>
  );
}
