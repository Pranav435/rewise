// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from "vitest";
import { EMPTY_STUDY_PROFILE, type AccountSession, type ProfileUpdate } from "@shared/account";
import { AccountError, type AccountApi } from "../../account/api";
import { AccountContext, createAccountStore, readAccountBoot, type AccountSnapshot, type AccountStore } from "../../account/store";
import { SessionControllerContext } from "../../session/context";
import HomeScreen from "../HomeScreen";
import { closeHomePage, currentHomePage } from "../navigation";
import { createFakeController, type FakeController } from "../testing/fake-controller";
import AuthScreen from "./AuthScreen";

const SESSION: AccountSession = {
  user: { id: "u1", email: "asha@example.com", name: "Asha", avatarUrl: null, methods: ["password"], createdAt: 1 },
  profile: { ...EMPTY_STUDY_PROFILE, level: "class-10" },
};

function fakeApi(overrides: Partial<AccountApi> = {}): AccountApi & { updates: ProfileUpdate[] } {
  const updates: ProfileUpdate[] = [];
  let session = SESSION;
  const api = {
    updates,
    providers: vi.fn(async () => ({ email: true, google: false })),
    session: vi.fn(async () => session),
    signup: vi.fn(async () => SESSION),
    login: vi.fn(async () => SESSION),
    logout: vi.fn(async () => undefined),
    updateProfile: vi.fn(async (patch: ProfileUpdate) => {
      updates.push(patch);
      const { name, ...study } = patch;
      session = { user: { ...session.user, ...(name ? { name } : {}) }, profile: { ...session.profile, ...study } };
      return session;
    }),
    changePassword: vi.fn(async () => session),
    deleteAccount: vi.fn(async () => undefined),
    listReports: vi.fn(async () => []),
    getReport: vi.fn(async () => {
      throw new Error("none");
    }),
    putReport: vi.fn(async () => undefined),
    deleteReport: vi.fn(async () => undefined),
    getMemory: vi.fn(async () => null),
    putMemory: vi.fn(async () => null),
    syllabus: vi.fn(async () => ({ status: "unsupported" as const })),
    ...overrides,
  };
  return api as AccountApi & { updates: ProfileUpdate[] };
}

const snapshot = (mode: AccountSnapshot["mode"], patch: Partial<AccountSnapshot> = {}): AccountSnapshot => ({
  mode,
  session: mode === "signed-in" ? SESSION : null,
  signInOutcome: null,
  ...patch,
});

let c: FakeController;
let reload: Mock<() => void>;
let navigate: Mock<(url: string) => void>;

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '<div id="rewise-announcer"></div>';
  c = createFakeController();
  reload = vi.fn<() => void>();
  navigate = vi.fn<(url: string) => void>();
  // The syllabus line asks the server directly; answer "not supported" without a network.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ status: "unsupported" }), { headers: { "content-type": "application/json" } })),
  );
});
afterEach(() => {
  act(() => {
    while (currentHomePage()) closeHomePage();
  });
  vi.unstubAllGlobals();
});

function storeFor(boot: AccountSnapshot, api = fakeApi()): AccountStore {
  return createAccountStore({ api, reload, navigate }, boot);
}

function mountHome(store: AccountStore) {
  return render(
    <AccountContext.Provider value={store}>
      <SessionControllerContext.Provider value={c}>
        <HomeScreen />
      </SessionControllerContext.Provider>
    </AccountContext.Provider>,
  );
}

describe("account store", () => {
  test("launch state comes from this phone: chooser, guest, or the cached account", () => {
    expect(readAccountBoot("").mode).toBe("chooser");
    localStorage.setItem("rewise:guest", "1");
    expect(readAccountBoot("").mode).toBe("guest");
    localStorage.setItem("rewise:account", JSON.stringify(SESSION));
    expect(readAccountBoot("?signin=cancelled")).toMatchObject({ mode: "signed-in", signInOutcome: "cancelled" });
  });

  test("signing up caches the account, leaves guest mode and restarts the app", async () => {
    localStorage.setItem("rewise:guest", "1");
    const store = storeFor(snapshot("guest"));
    await store.signUp({ name: "Asha", email: "asha@example.com", password: "long enough" });
    expect(JSON.parse(localStorage.getItem("rewise:account")!)).toEqual(SESSION);
    expect(localStorage.getItem("rewise:guest")).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
  });

  test("signing out takes the account's copy off this phone, then restarts, even when the server can't be reached", async () => {
    localStorage.setItem("rewise:account", JSON.stringify(SESSION));
    const forgetLocal = vi.fn<(owner: string) => Promise<void>>(async () => undefined);
    const store = createAccountStore(
      { api: fakeApi({ logout: vi.fn(async () => Promise.reject(new Error("offline"))) }), reload, navigate, forgetLocal },
      snapshot("signed-in"),
    );
    await store.signOut().catch(() => undefined);
    expect(forgetLocal).toHaveBeenCalledWith(`user:${SESSION.user.id}`);
    expect(localStorage.getItem("rewise:account")).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
  });

  test("a session that ended elsewhere signs this phone out; offline keeps it", async () => {
    localStorage.setItem("rewise:account", JSON.stringify(SESSION));
    const offline = storeFor(snapshot("signed-in"), fakeApi({ session: vi.fn(async () => Promise.reject(new Error("offline"))) }));
    await offline.verify();
    expect(reload).not.toHaveBeenCalled();
    const ended = storeFor(snapshot("signed-in"), fakeApi({ session: vi.fn(async () => null) }));
    await ended.verify();
    expect(localStorage.getItem("rewise:account")).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
  });

  test("a session that ended elsewhere never cuts off a recording: the restart waits for it to end", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    localStorage.setItem("rewise:account", JSON.stringify(SESSION));
    let recording = true;
    const store = createAccountStore(
      { api: fakeApi({ session: vi.fn(async () => null) }), reload, navigate, isRecording: () => recording },
      snapshot("signed-in"),
    );
    await store.verify();
    vi.advanceTimersByTime(5000);
    expect(reload).not.toHaveBeenCalled();
    recording = false;
    vi.advanceTimersByTime(1000);
    expect(reload).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  test("Google leaves for the server's start route; deleting runs the local clean-up first", async () => {
    const api = fakeApi();
    const store = storeFor(snapshot("signed-in"), api);
    store.signInWith("google");
    expect(navigate).toHaveBeenCalledWith("/api/auth/oauth/google/start");
    const order: string[] = [];
    vi.mocked(api.deleteAccount).mockImplementation(async () => void order.push("server"));
    await store.deleteAccount(async () => void order.push("phone"));
    expect(order).toEqual(["server", "phone"]);
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe("sign-in screen", () => {
  function mountAuth(store: AccountStore, api = fakeApi()) {
    return render(
      <AccountContext.Provider value={store}>
        <AuthScreen api={api} />
      </AccountContext.Provider>,
    );
  }

  test("Google says it is not set up yet until its keys exist; there is no Microsoft; guest mode is one tap", async () => {
    const user = userEvent.setup();
    const store = storeFor(snapshot("chooser"));
    mountAuth(store);
    const google = await screen.findByRole("button", { name: /Continue with Google/ });
    await waitFor(() => expect(google).toBeDisabled());
    expect(google).toHaveAccessibleDescription("Not set up yet");
    expect(screen.queryByRole("button", { name: /Microsoft/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Welcome to Rewise" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Continue without an account" }));
    expect(localStorage.getItem("rewise:guest")).toBe("1");
    expect(reload).toHaveBeenCalledOnce();
  });

  test("configured providers are enabled and start their sign-in", async () => {
    const user = userEvent.setup();
    const api = fakeApi({ providers: vi.fn(async () => ({ email: true, google: true })) });
    const store = storeFor(snapshot("chooser"), api);
    mountAuth(store, api);
    const google = screen.getByRole("button", { name: /Continue with Google/ });
    await waitFor(() => expect(google).toBeEnabled());
    await user.click(google);
    expect(navigate).toHaveBeenCalledWith("/api/auth/oauth/google/start");
  });

  test("create an account with name, email and password; a server error shows in an alert", async () => {
    const user = userEvent.setup();
    const api = fakeApi({
      signup: vi.fn(async () => {
        throw new AccountError("An account with this email already exists. Sign in instead.", "conflict", 409);
      }),
    });
    mountAuth(storeFor(snapshot("chooser"), api), api);
    await user.click(screen.getByRole("button", { name: "Create account", pressed: false }));
    await user.type(screen.getByLabelText("Your name"), "Asha");
    await user.type(screen.getByLabelText("Email"), "asha@example.com");
    await user.type(screen.getByLabelText("Password"), "a long password");
    const form = screen.getByLabelText("Your name").closest("form")!;
    await user.click(within(form).getAllByRole("button", { name: "Create account" }).at(-1)!);
    expect(api.signup).toHaveBeenCalledWith({ name: "Asha", email: "asha@example.com", password: "a long password" });
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(reload).not.toHaveBeenCalled();
  });

  test("a cancelled Google sign-in says so", () => {
    mountAuth(storeFor(snapshot("chooser", { signInOutcome: "cancelled" })));
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled");
  });
});

describe("home with accounts", () => {
  test("a guest sees that nothing is saved, Sign in, and Settings in place of the theme button", async () => {
    const user = userEvent.setup();
    const store = storeFor(snapshot("guest"));
    mountHome(store);
    expect(await screen.findByRole("heading", { name: "You're not signed in" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Theme/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(reload).toHaveBeenCalledOnce();
  });

  test("Settings opens as a page; a guest's board is saved on this phone; Back returns focus to Settings", async () => {
    const user = userEvent.setup();
    mountHome(storeFor(snapshot("guest")));
    const open = await screen.findByRole("button", { name: "Settings" });
    await user.click(open);
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Start session" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Theme" })).toBeInTheDocument();
    const sound = screen.getByRole("region", { name: "Sound check" });
    await user.click(within(sound).getByRole("button", { name: "Test microphone and speaker" }));
    expect(within(screen.getByRole("dialog", { name: "Sound check" })).getByText(/Checks your microphone, speaker and room/)).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sound check" })).toBeNull());
    await user.selectOptions(await screen.findByLabelText("Board"), "cbse");
    await waitFor(() => expect(c.calls.saved).toContainEqual({ level: "class-10", board: "cbse", speakingLanguages: [] }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Settings" })).toHaveFocus();
  });

  test("signed in: the profile saves class, board and language to the account and to this phone", async () => {
    const user = userEvent.setup();
    const api = fakeApi();
    mountHome(storeFor(snapshot("signed-in"), api));
    await user.click(await screen.findByRole("button", { name: "Your profile" }));
    expect(screen.getByRole("heading", { level: 1, name: "Your profile" })).toHaveFocus();
    expect(screen.getByText("asha@example.com")).toBeInTheDocument();
    expect(screen.getByText("Signs in with email and password")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Board"), "state-mh");
    await user.click(screen.getByRole("button", { name: "Add a language" }));
    await user.click(screen.getByRole("menuitem", { name: "English" }));
    await user.click(save);
    await waitFor(() => expect(api.updates).toHaveLength(1));
    expect(api.updates[0]).toMatchObject({ name: "Asha", level: "class-10", board: "state-mh", speakingLanguages: ["en"] });
    await waitFor(() => expect(c.calls.saved).toContainEqual({ level: "class-10", board: "state-mh", speakingLanguages: ["en"] }));
    // The form starts again from what was saved: nothing left to save.
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeDisabled());
    expect(screen.getByLabelText("Board")).toHaveValue("state-mh");
  });

  test("signed in: the profile shows what Rewise knows and opens its page; Back returns to the profile's button", async () => {
    const user = userEvent.setup();
    c.setMemory({ items: [{ id: "m1", kind: "interests", text: "You bring cricket into your examples.", source: "learned", sessionIds: ["s1"], createdAt: 1, updatedAt: 1 }] });
    mountHome(storeFor(snapshot("signed-in")));
    await user.click(await screen.findByRole("button", { name: "Your profile" }));
    const card = screen.getByRole("region", { name: "What Rewise knows about you" });
    expect(within(card).getByText("On")).toBeInTheDocument();
    expect(within(card).getByText("1 memory")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "See what Rewise knows" }));
    expect(screen.getByRole("heading", { level: 1, name: "What Rewise knows about you" })).toHaveFocus();
    expect(screen.getByText(/saved to your account/)).toBeInTheDocument();
    expect(screen.getByText("You bring cricket into your examples.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { level: 1, name: "Your profile" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See what Rewise knows" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Your profile" })).toHaveFocus();
  });

  test("Settings links to the profile and to memory; Back from either returns to Settings", async () => {
    const user = userEvent.setup();
    mountHome(storeFor(snapshot("signed-in")));
    await user.click(await screen.findByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Change in your profile" }));
    expect(screen.getByRole("heading", { level: 1, name: "Your profile" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    const memory = screen.getByRole("region", { name: "Memory" });
    expect(within(memory).getByText("Nothing yet")).toBeInTheDocument();
    await user.click(within(memory).getByRole("button", { name: "See what Rewise knows" }));
    expect(screen.getByRole("heading", { level: 1, name: "What Rewise knows about you" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(within(screen.getByRole("region", { name: "Memory" })).getByRole("button", { name: "See what Rewise knows" })).toHaveFocus();
  });

  test("Settings: the theme is one three-way switch, Light, Dark or System default", async () => {
    const user = userEvent.setup();
    mountHome(storeFor(snapshot("guest")));
    await user.click(await screen.findByRole("button", { name: "Settings" }));
    const theme = screen.getByRole("group", { name: "Theme" });
    expect(within(theme).getAllByRole("radio").map((r) => r.getAttribute("aria-label"))).toEqual(["Light", "Dark", "System default"]);
    try {
      await user.click(within(theme).getByRole("radio", { name: "Dark" }));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(within(theme).getByRole("radio", { name: "Dark" })).toBeChecked();
      await user.keyboard("{ArrowRight}"); // radios: the arrow keys move the choice
      expect(within(theme).getByRole("radio", { name: "System default" })).toBeChecked();
      expect(document.documentElement.dataset.theme).toBeUndefined();
    } finally {
      await user.click(within(theme).getByRole("radio", { name: "System default" }));
    }
  });

  test("languages are chips: add any number from the plus, remove each with its cross; none means all of them", async () => {
    const user = userEvent.setup();
    mountHome(storeFor(snapshot("guest")));
    await user.click(await screen.findByRole("button", { name: "Settings" }));
    const picker = await screen.findByRole("group", { name: "Languages you speak in sessions" });
    expect(picker).toHaveAccessibleDescription(/None chosen, so Rewise listens for all eight/);
    expect(within(picker).queryByRole("button", { name: /^Remove/ })).toBeNull();

    // The plus lists every language Rewise listens in; there is no "mixed" choice: picking several is the mix.
    await user.click(within(picker).getByRole("button", { name: "Add a language" }));
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "English", "Hindi (हिन्दी)", "Bengali (বাংলা)", "Marathi (मराठी)", "Gujarati (ગુજરાતી)", "Tamil (தமிழ்)", "Telugu (తెలుగు)", "Kannada (ಕನ್ನಡ)",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "Tamil (தமிழ்)" }));
    await waitFor(() => expect(c.calls.saved).toContainEqual(expect.objectContaining({ speakingLanguages: ["ta"] })));
    await user.click(within(picker).getByRole("button", { name: "Add another language" }));
    await user.click(screen.getByRole("menuitem", { name: "English" }));
    await waitFor(() => expect(c.calls.saved).toContainEqual(expect.objectContaining({ speakingLanguages: ["en", "ta"] })));

    // The chips stay after the list has closed, in the order Rewise lists them; a chosen one is not offered again.
    expect(within(picker).getAllByRole("button", { name: /^Remove/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Remove English", "Remove Tamil"]);
    expect(picker).toHaveTextContent("Tamil (தமிழ்)");
    await user.click(within(picker).getByRole("button", { name: "Add another language" }));
    expect(screen.queryByRole("menuitem", { name: "English" })).toBeNull();
    await user.keyboard("{Escape}");

    await user.click(within(picker).getByRole("button", { name: "Remove English" }));
    await waitFor(() => expect(c.calls.saved).toContainEqual(expect.objectContaining({ speakingLanguages: ["ta"] })));
    // Focus moves to the chip that took its place.
    await waitFor(() => expect(within(picker).getByRole("button", { name: "Remove Tamil" })).toHaveFocus());
  });

  test("a guest's Settings says nothing is remembered and offers no way to memory", async () => {
    const user = userEvent.setup();
    mountHome(storeFor(snapshot("guest")));
    await user.click(await screen.findByRole("button", { name: "Settings" }));
    const memory = screen.getByRole("region", { name: "Memory" });
    expect(within(memory).getByText(/doesn't remember anything about you between visits/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "See what Rewise knows" })).toBeNull();
  });

  test("deleting the account asks first, landing on the safe choice", async () => {
    const user = userEvent.setup();
    const api = fakeApi();
    mountHome(storeFor(snapshot("signed-in"), api));
    await user.click(await screen.findByRole("button", { name: "Your profile" }));
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    expect(screen.getByRole("button", { name: "Keep my account" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await waitFor(() => expect(api.deleteAccount).toHaveBeenCalledOnce());
    await waitFor(() => expect(c.calls.forgotAll).toBe(1));
    expect(reload).toHaveBeenCalledOnce();
  });
});
