import { useState, type ReactNode } from "react";
import { useSessionController } from "../../session/context";
import { announce } from "../announce";
import { DeleteSessionSheet, type DeleteTarget } from "./SessionList";

/**
 * Delete flow shared by the home list and the full list: request -> confirm sheet -> controller.history.delete.
 * Cancelling lets the sheet return focus to the Delete button; after a real delete that button is gone, so the
 * caller moves focus (afterDelete) once the fresh list is rendered.
 */
export function useDeleteSession(
  refresh: () => Promise<void>,
  afterDelete: () => void,
): {
  request: (target: DeleteTarget) => void;
  sheet: ReactNode;
} {
  const controller = useSessionController();
  const [target, setTarget] = useState<DeleteTarget | null>(null);

  /** Invariant 2: nothing is announced while a session is being listened to; the status is read at the moment of speaking. */
  function announceIdle(message: string) {
    const status = controller.getState().status;
    if (status === "listening" || status === "interrupted" || status === "stopping") return;
    announce(message);
  }

  async function confirm() {
    if (!target) return;
    const id = target.session.id;
    setTarget(null);
    try {
      await controller.history.delete(id);
      await refresh();
      announceIdle("Session deleted.");
      window.setTimeout(afterDelete, 0);
    } catch {
      announceIdle("Couldn't delete that session.");
    }
  }

  const sheet = target ? (
    <DeleteSessionSheet onCancel={() => setTarget(null)} onConfirm={() => void confirm()} />
  ) : null;
  return { request: setTarget, sheet };
}
