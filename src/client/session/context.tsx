/**
 * React access to the SessionController (contract: src/shared/controller.ts).
 * Owned by the orchestrator. The engine package provides the controller in main.tsx;
 * UI code reads it only through these hooks.
 */
import { createContext, useContext, useSyncExternalStore } from "react";
import type { MaterialAttachState, MemorySnapshot, SessionController } from "@shared/controller";
import type { LibrarySnapshot } from "@shared/library";
import type { SessionState } from "@shared/session";
import type { SessionRecord } from "@shared/storage";

export const SessionControllerContext = createContext<SessionController | null>(null);

export function useSessionController(): SessionController {
  const controller = useContext(SessionControllerContext);
  if (!controller) throw new Error("SessionControllerContext is missing a provider");
  return controller;
}

export function useSessionState(): SessionState {
  const controller = useSessionController();
  return useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
}

export function useOrphan(): SessionRecord | null {
  const controller = useSessionController();
  return useSyncExternalStore(controller.subscribeOrphan, controller.getOrphan, controller.getOrphan);
}

export function useMaterialState(): MaterialAttachState {
  const controller = useSessionController();
  return useSyncExternalStore(controller.subscribeMaterial, controller.getMaterial, controller.getMaterial);
}

/** What Rewise knows about the student (memory). */
export function useMemory(): MemorySnapshot {
  const controller = useSessionController();
  return useSyncExternalStore(controller.memory.subscribe, controller.memory.get, controller.memory.get);
}

/** How the student organises their sessions: categories, pins, their own names. */
export function useLibrary(): LibrarySnapshot {
  const controller = useSessionController();
  return useSyncExternalStore(controller.library.subscribe, controller.library.get, controller.library.get);
}
