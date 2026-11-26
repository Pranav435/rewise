import { useSyncExternalStore } from "react";
import { updateStore, type UpdateStore } from "../../pwa/update";

/** Quiet "Update ready · Reload" control. Render it only where a reload is harmless (idle home). */
export function UpdateReady({ store = updateStore }: { store?: UpdateStore }) {
  const ready = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  if (!ready) return null;
  return (
    <p className="small muted row">
      <span>Update ready</span>
      <span aria-hidden="true">·</span>
      <button type="button" className="btn btn--quiet" onClick={() => void store.apply()}>
        Reload
      </button>
    </p>
  );
}
