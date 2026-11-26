import { useEffect, useState, useSyncExternalStore } from "react";
import { useSessionController, useSessionState } from "../../session/context";
import { decideInstallOffer, getInstallStore, type InstallMode, type InstallStore } from "../../pwa/install";
import { needsIosInstallHint } from "../../pwa/platform";
import { InstallOffer, IosInstallHint } from "./InstallSheets";

interface Props {
  /** Pause before the sheet so the report heading is read first. */
  delayMs?: number;
  store?: InstallStore;
  /** Test seam; defaults to real platform detection. */
  iosHint?: boolean;
}

/**
 * Mounted by the report screen. Opens the install sheet at most once ever (settings.installOfferShown),
 * only on a completed real report, never on the sample and never while a session is running.
 */
export function InstallOfferHost({ delayMs = 1200, store: storeProp, iosHint }: Props) {
  const controller = useSessionController();
  const state = useSessionState();
  const store = storeProp ?? getInstallStore();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [shown, setShown] = useState<boolean | null>(null);
  const [open, setOpen] = useState<InstallMode | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void controller.settings.get().then((s) => live && setShown(s.installOfferShown));
    return () => {
      live = false;
    };
  }, [controller]);

  const mode =
    shown === null
      ? null
      : decideInstallOffer({
          status: state.status,
          report: state.report,
          installOfferShown: shown,
          snapshot,
          iosHint: iosHint ?? needsIosInstallHint(),
        });

  useEffect(() => {
    if (!mode) return;
    const id = window.setTimeout(() => {
      setShown(true);
      setOpen(mode);
      void controller.settings.save({ installOfferShown: true });
    }, delayMs);
    return () => window.clearTimeout(id);
  }, [mode, delayMs, controller]);

  if (open === "android") {
    return (
      <InstallOffer
        busy={busy}
        onInstall={() => {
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
