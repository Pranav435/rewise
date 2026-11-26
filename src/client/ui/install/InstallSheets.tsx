import { Sheet } from "../Sheet";

interface InstallOfferProps {
  onInstall: () => void;
  onClose: () => void;
  busy?: boolean;
}

/** Android / Chromium: offered once, after the student's first real report. */
export function InstallOffer({ onInstall, onClose, busy = false }: InstallOfferProps) {
  return (
    <Sheet title="Keep Rewise on your home screen" onClose={onClose} showClose={false}>
      <p>Open it in one tap, and it works without a connection.</p>
      <div className="stack">
        <button type="button" className="btn btn--primary" onClick={onInstall} aria-disabled={busy || undefined}>
          Install
        </button>
        <button type="button" className="btn btn--quiet" onClick={onClose}>
          Not now
        </button>
      </div>
    </Sheet>
  );
}

/** iOS Safari has no install prompt, so the hint spells out the steps. */
export function IosInstallHint({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title="Keep Rewise on your home screen" onClose={onClose} showClose={false}>
      <p>Tap the Share button, then Add to Home Screen. Rewise then opens like an app.</p>
      <p className="small muted">On iOS 26 the Share button may be under the “…” menu.</p>
      <button type="button" className="btn btn--primary" onClick={onClose}>
        Got it
      </button>
    </Sheet>
  );
}
