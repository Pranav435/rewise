// @vitest-environment jsdom
import { useState } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Report } from "@shared/report";
import { SessionControllerContext } from "../../session/context";
import { createFakeController } from "../testing/fake-controller";
import type { InstallStore } from "../../pwa/install";
import { markFreshSession, resetFreshSessions } from "../../pwa/fresh-report";
import { Sheet } from "../Sheet";
import { InstallOfferHost } from "./InstallOfferHost";

const report = (sessionId: string): Report => ({ sessionId, status: "complete", durationMs: 60000, topics: [], doubts: [], gaps: [] });

function fakeStore(canPrompt: boolean): InstallStore & { prompted: number } {
  const snap = { canPrompt, installed: false };
  const s = {
    prompted: 0,
    getSnapshot: () => snap,
    subscribe: () => () => {},
    promptInstall: async () => {
      s.prompted++;
      return "accepted" as const;
    },
    dispose: () => {},
  };
  return s;
}

afterEach(() => {
  resetFreshSessions();
});

async function setup(opts: {
  status?: "report" | "listening";
  sessionId?: string;
  shown?: boolean;
  canPrompt?: boolean;
  ios?: boolean;
  fresh?: boolean;
  children?: React.ReactNode;
}) {
  if (opts.fresh !== false) markFreshSession(opts.sessionId ?? "s-1");
  const controller = createFakeController(
    { status: opts.status ?? "report", report: report(opts.sessionId ?? "s-1") },
    { installOfferShown: opts.shown ?? false },
  );
  const store = fakeStore(opts.canPrompt ?? true);
  render(
    <SessionControllerContext.Provider value={controller}>
      <InstallOfferHost delayMs={opts.children ? 100 : 0} store={store} iosHint={opts.ios ?? false} />
      {opts.children}
    </SessionControllerContext.Provider>,
  );
  // Let settings load and the (zero) delay elapse; positive cases then wait on findBy*.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  return { controller, store };
}

describe("InstallOfferHost", () => {
  it("opens the Android sheet after a real report, installs, and records the flag", async () => {
    const { controller, store } = await setup({});
    expect(await screen.findByRole("dialog", { name: "Keep Rewise on your home screen" })).toBeInTheDocument();
    expect(controller.calls.saved).toEqual([{ installOfferShown: true }]);
    await userEvent.click(screen.getByRole("button", { name: "Install" }));
    expect(store.prompted).toBe(1);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Not now closes the sheet; the flag was already set", async () => {
    const { controller } = await setup({});
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(controller.calls.saved).toEqual([{ installOfferShown: true }]);
  });

  it("shows the iOS steps when there is no install event", async () => {
    await setup({ canPrompt: false, ios: true });
    expect(await screen.findByText(/Tap the Share button, then Add to Home Screen/)).toBeInTheDocument();
    expect(screen.getByText(/iOS 26/)).toBeInTheDocument();
  });

  it("stays closed on the sample, when already offered, and during a session", async () => {
    for (const o of [{ sessionId: "sample-photosynthesis" }, { shown: true }, { status: "listening" as const }]) {
      const { controller } = await setup(o);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(controller.calls.saved).toEqual([]);
      document.body.innerHTML = "";
    }
  });

  it("stays closed for an old report that was not produced in this run", async () => {
    const { controller } = await setup({ fresh: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(controller.calls.saved).toEqual([]);
  });

  it("Install keeps focus and is aria-disabled while the prompt is pending", async () => {
    const { store } = await setup({});
    let release: () => void = () => {};
    store.promptInstall = () =>
      new Promise((r) => {
        release = () => r("accepted");
      });
    const install = await screen.findByRole("button", { name: "Install" });
    install.focus();
    await userEvent.click(install);
    expect(install).toHaveAttribute("aria-disabled", "true");
    expect(install).toHaveFocus();
    release();
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("does not open over another sheet and waits for it to close", async () => {
    function Other() {
      const [on, setOn] = useState(true);
      return on ? (
        <Sheet title="Exam sheet" onClose={() => setOn(false)}>
          <p>answer</p>
        </Sheet>
      ) : null;
    }
    const { controller } = await setup({ children: <Other /> });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "Exam sheet" })).toBeInTheDocument();
    expect(controller.calls.saved).toEqual([]);

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Exam sheet" })).toBeNull());
    expect(await screen.findByRole("dialog", { name: "Keep Rewise on your home screen" })).toBeInTheDocument();
  });
});
