import { useEffect, useState, useSyncExternalStore } from "react";
import { useSessionController, useSessionState } from "../../session/context";
import { decideInstallOffer, getInstallStore, type InstallMode, type InstallStore } from "../../pwa/install";
import { isFreshSession } from "../../pwa/fresh-report";
import { needsIosInstallHint } from "../../pwa/platform";
import { useAnySheetOpen } from "../Sheet";
import { InstallOffer, IosInstallHint } from "./InstallSheets";

interface Props {
  /** Quiet time on the report before the sheet, so the heading is read first. */
  delayMs?: number;
  store?: InstallStore;
  /** Test seam; defaults to real platform detection. */
  iosHint?: boolean;
}

/**
 * Mounted by the report screen. Opens the install sheet at most once ever (settings.installOfferShown),
 * only after a report this app run just produced (not an old one reopened), never on the sample,
 * never while another sheet is open, and only after the student has been idle for `delayMs`.
 */
export function InstallOfferHost({ delayMs = 1200, store: storeProp, iosHint }: Props) {
  const controller = useSessionController();
  const state = useSessionState();
  const store = storeProp ?? getInstallStore();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const sheetOpen = useAnySheetOpen();
  const [shown, setShown] = useState<boolean | null>(null);
  const [open, setOpen] = useState<InstallMode | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    controller.settings
      .get()
      .then((s) => live && setShown(s.installOfferShown))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [controller]);

  const fresh = state.report ? isFreshSession(state.report.sessionId) : false;
  const mode =
    shown === null || !fresh
      ? null
      : decideInstallOffer({
          status: state.status,
          report: state.report,
          installOfferShown: shown,
          snapshot,
          iosHint: iosHint ?? needsIosInstallHint(),
        });

  // Wait for a quiet moment: no sheet open, and no touch/key/scroll for delayMs.
  useEffect(() => {
    if (!mode || sheetOpen) return;
    let id = 0;
    const arm = () => {
      window.clearTimeout(id);
      id = window.setTimeout(() => {
        setShown(true);
        setOpen(mode);
        controller.settings.save({ installOfferShown: true }).catch(() => {});
      }, delayMs);
    };
    const events = ["pointerdown", "keydown", "scroll"] as const;
    for (const e of events) window.addEventListener(e, arm, { passive: true, capture: true });
    arm();
    return () => {
      window.clearTimeout(id);
      for (const e of events) window.removeEventListener(e, arm, { capture: true });
    };
  }, [mode, sheetOpen, delayMs, controller]);

  if (open === "android") {
    return (
      <InstallOffer
        busy={busy}
        onInstall={() => {
          if (busy) return;
          setBusy(true);
          void store.promptInstall().finally(() => {
            setBusy(false);
            setOpen(null);
          });
        }}
        onClose={() => setOpen(null)}
      />
    );
  }
  if (open === "ios") return <IosInstallHint onClose={() => setOpen(null)} />;
  return null;
}
