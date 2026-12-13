/**
 * Study tools made in the background and kept with their session (src/shared/study-tools.ts; owner, 2026-12-13).
 *
 * A tool is made here, not in the sheet that shows it: closing the sheet, opening another tool or another session, or
 * starting a new one never stops it. Once whole it is saved on the phone with its session and, for a signed-in student,
 * with the account (which keeps the newer copy of each tool, so two phones never undo each other). Opening it again
 * shows the saved copy; only Regenerate makes it again, and the new one is saved in its place. A regeneration that
 * fails leaves the saved copy as it was.
 *
 * Pure of React and the browser: the engine gives it the stream and the storage, and tests give it fakes.
 */
import type { ResourceRequest } from "@shared/api";
import type { StudyToolsController, ToolState } from "@shared/controller";
import type { StudyToolsRepository } from "@shared/storage";
import {
  STUDY_TOOL_MAX_CHARS,
  mergeTools,
  newestFirst,
  toolKey,
  type SavedTool,
  type SessionTools,
} from "@shared/study-tools";

/** The account's copy of a session's tools (signed in only). */
export interface RemoteTools {
  /** The account's copy, or null when it has none. */
  getTools(sessionId: string): Promise<SessionTools | null>;
  /** Sends this phone's copy; the account keeps the newer of each tool. */
  putTools(tools: SessionTools): Promise<void>;
}

export interface StudyToolsDeps {
  /** Streams a tool's text for its session (the engine's streamResource, for that session even when another is open). */
  stream(sessionId: string, request: ResourceRequest, signal: AbortSignal): AsyncIterable<string>;
  local: StudyToolsRepository;
  remote?: RemoteTools | null;
  now(): number;
  /** Whether a session's tools are kept (never the bundled sample's). */
  keeps(sessionId: string): boolean;
  log(message: string, error?: unknown): void;
}

const NOTHING: ToolState = { saved: null, making: null, failed: false };
const id = (sessionId: string, key: string) => `${sessionId}\n${key}`;

export function createStudyTools(deps: StudyToolsDeps): StudyToolsController {
  const states = new Map<string, ToolState>();
  const running = new Map<string, AbortController>();
  const loads = new Map<string, Promise<void>>();
  const loaded = new Set<string>();
  const listeners = new Set<() => void>();
  /** Writes one after another, so two tools finishing together never lose one another. */
  let writes: Promise<void> = Promise.resolve();

  const emit = () => {
    for (const l of [...listeners]) l();
  };
  const update = (at: string, patch: Partial<ToolState>) => {
    states.set(at, { ...(states.get(at) ?? NOTHING), ...patch });
    emit();
  };
  /** A saved copy shown only when it is newer than the one already shown. */
  const offer = (sessionId: string, tool: SavedTool) => {
    const at = id(sessionId, tool.key);
    const shown = states.get(at)?.saved;
    if (!shown || tool.madeAt > shown.madeAt) states.set(at, { ...(states.get(at) ?? NOTHING), saved: tool });
  };

  function keep(sessionId: string, tool: SavedTool): void {
    writes = writes
      .then(async () => {
        await loads.get(sessionId);
        const stored = await deps.local.getTools(sessionId);
        const tools = newestFirst([tool, ...(stored?.tools ?? []).filter((t) => t.key !== tool.key)]);
        const doc: SessionTools = { sessionId, tools, updatedAt: deps.now() };
        await deps.local.saveTools(doc);
        await deps.remote?.putTools(doc).catch((e: unknown) => deps.log("could not save study tools to the account", e));
      })
      .catch((e: unknown) => deps.log("could not save study tools", e));
  }

  return {
    get: (sessionId, key) => states.get(id(sessionId, key)) ?? NOTHING,

    loaded: (sessionId) => !deps.keeps(sessionId) || loaded.has(sessionId),

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    load(sessionId) {
      if (!deps.keeps(sessionId)) return Promise.resolve();
      const already = loads.get(sessionId);
      if (already) return already;
      const p = (async () => {
        const local = await deps.local.getTools(sessionId).catch((e: unknown) => {
          deps.log("could not read study tools", e);
          return null;
        });
        let tools = local?.tools ?? [];
        for (const t of tools) offer(sessionId, t);
        if (deps.remote) {
          // The account's copy (another phone's, or this one's before signing out): the newer of each is kept here.
          const remote = await deps.remote.getTools(sessionId).catch((e: unknown) => {
            deps.log("could not read study tools from the account", e);
            return null;
          });
          const merged = remote ? mergeTools(tools, remote.tools) : null;
          if (merged) {
            tools = merged;
            for (const t of tools) offer(sessionId, t);
            await deps.local.saveTools({ sessionId, tools, updatedAt: deps.now() }).catch((e: unknown) => deps.log("could not save study tools", e));
          }
          // What only this phone has (made offline, or before signing in) goes up.
          if (tools.length > 0 && (!remote || mergeTools(remote.tools, tools))) {
            await deps.remote.putTools({ sessionId, tools, updatedAt: deps.now() }).catch((e: unknown) => deps.log("could not save study tools to the account", e));
          }
        }
        loaded.add(sessionId);
        emit();
      })();
      loads.set(sessionId, p);
      return p;
    },

    make(sessionId, request) {
      const key = toolKey(request);
      const at = id(sessionId, key);
      if (running.has(at)) return;
      const ac = new AbortController();
      running.set(at, ac);
      const types = request.kind === "practice" ? request.types : undefined;
      update(at, { making: { text: "", ...(types ? { types } : {}) }, failed: false });
      void (async () => {
        let text = "";
        try {
          for await (const chunk of deps.stream(sessionId, request, ac.signal)) {
            if (ac.signal.aborted) return;
            text += chunk;
            update(at, { making: { text, ...(types ? { types } : {}) } });
          }
          if (ac.signal.aborted) return;
          if (!text.trim()) throw new Error("Nothing came back.");
          const before = states.get(at)?.saved;
          const tool: SavedTool = {
            key,
            kind: request.kind,
            text,
            ...(types ? { types } : {}),
            // Always newer than the copy it replaces, so it wins wherever the two meet.
            madeAt: Math.max(deps.now(), (before?.madeAt ?? 0) + 1),
          };
          update(at, { saved: tool, making: null, failed: false });
          if (deps.keeps(sessionId) && text.length <= STUDY_TOOL_MAX_CHARS) keep(sessionId, tool);
        } catch (e) {
          if (ac.signal.aborted) return;
          deps.log(`could not make the ${request.kind}`, e);
          // A copy made before stays as it was.
          update(at, { making: null, failed: true });
        } finally {
          if (running.get(at) === ac) running.delete(at);
        }
      })();
    },

    forget(sessionId) {
      const prefix = `${sessionId}\n`;
      for (const [at, ac] of running) {
        if (!at.startsWith(prefix)) continue;
        ac.abort();
        running.delete(at);
      }
      for (const at of [...states.keys()]) if (at.startsWith(prefix)) states.delete(at);
      loads.delete(sessionId);
      loaded.delete(sessionId);
      emit();
    },

    settled: () => writes,
  };
}
