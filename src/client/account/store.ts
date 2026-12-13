/**
 * Who is using the app on this phone: nobody chosen yet ("chooser"), a guest, or a signed-in account.
 *
 * The choice is read synchronously at launch (localStorage) so the app starts offline, then checked with the server
 * in the background. Changing who is signed in reloads the app: the session engine, history and memory are built for
 * one owner at a time (src/client/session/engine.ts `account`), so a clean start is the simplest correct switch.
 */
import { createContext, useContext, useSyncExternalStore } from "react";
import {
  AccountSessionSchema,
  type AccountSession,
  type AuthProvider,
  type LoginRequest,
  type PasswordChange,
  type ProfileUpdate,
  type SignupRequest,
} from "@shared/account";
import { DEVICE_OWNER } from "@shared/memory";
import { isBusy } from "../pwa/idle-probe";
import type { AccountApi } from "./api";

export type AccountMode = "chooser" | "guest" | "signed-in";

export interface AccountSnapshot {
  mode: AccountMode;
  /** Set when signed in. */
  session: AccountSession | null;
  /** How the last Google sign-in ended, from its redirect (`?signin=`), shown once. */
  signInOutcome: string | null;
}

const SESSION_KEY = "rewise:account";
const GUEST_KEY = "rewise:guest";

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readCachedSession(): AccountSession | null {
  try {
    const raw = storage()?.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = AccountSessionSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeCachedSession(session: AccountSession | null): void {
  try {
    if (session) storage()?.setItem(SESSION_KEY, JSON.stringify(session));
    else storage()?.removeItem(SESSION_KEY);
  } catch {
    /* storage unavailable: the session still holds for this visit */
  }
}

function setGuest(on: boolean): void {
  try {
    if (on) storage()?.setItem(GUEST_KEY, "1");
    else storage()?.removeItem(GUEST_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** The state at launch, from this phone alone. */
export function readAccountBoot(search: string = globalThis.location?.search ?? ""): AccountSnapshot {
  const signInOutcome = new URLSearchParams(search).get("signin");
  const session = readCachedSession();
  if (session) return { mode: "signed-in", session, signInOutcome };
  let guest = false;
  try {
    guest = storage()?.getItem(GUEST_KEY) === "1";
  } catch {
    guest = false;
  }
  return { mode: guest ? "guest" : "chooser", session: null, signInOutcome };
}

/** Whose sessions and notes these are: the account, or this phone when nobody is signed in. */
export function ownerFor(snapshot: AccountSnapshot): string {
  return snapshot.mode === "signed-in" && snapshot.session ? `user:${snapshot.session.user.id}` : DEVICE_OWNER;
}

export interface AccountStore {
  get(): AccountSnapshot;
  subscribe(listener: () => void): () => void;
  /**
   * Asks the server who is signed in. After the Google redirect this finishes the sign-in; when the
   * session ended elsewhere (password changed, signed out on another device) it signs out here too. Offline: keeps
   * the cached state.
   */
  verify(): Promise<void>;
  signUp(body: SignupRequest): Promise<void>;
  signIn(body: LoginRequest): Promise<void>;
  /** Leaves for the provider's sign-in page. */
  signInWith(provider: AuthProvider): void;
  continueAsGuest(): void;
  /** From guest mode back to the sign-in screen. */
  leaveGuest(): void;
  signOut(): Promise<void>;
  updateProfile(patch: ProfileUpdate): Promise<AccountSession>;
  changePassword(body: PasswordChange): Promise<void>;
  /** Deletes the account on the server, then runs `cleanup` (clearing this phone's copy) before restarting. */
  deleteAccount(cleanup?: () => Promise<void>): Promise<void>;
}

export interface AccountStoreDeps {
  api: AccountApi;
  /** Restarts the app for the new owner. Default: reload the start page. */
  reload?: () => void;
  navigate?: (url: string) => void;
  /** A session is recording (default: what App.tsx reports). A restart the student did not ask for waits for it. */
  isRecording?: () => boolean;
  /** Takes an account's copy off this phone at sign-out (src/client/account/local-data.ts). */
  forgetLocal?: (owner: string) => Promise<void>;
}

/** How often a restart the student did not ask for checks whether the recording has ended. */
const RECORDING_POLL_MS = 1000;

export function createAccountStore(deps: AccountStoreDeps, boot: AccountSnapshot = readAccountBoot()): AccountStore {
  let snap = boot;
  const listeners = new Set<() => void>();
  const set = (next: Partial<AccountSnapshot>) => {
    snap = { ...snap, ...next };
    for (const l of [...listeners]) l();
  };
  // Restart on the same address (the Start shortcut's ?start=1 survives choosing how to sign in), minus ?signin=.
  const reload =
    deps.reload ??
    (() => {
      const url = new URL(globalThis.location.href);
      url.searchParams.delete("signin");
      globalThis.location.replace(`${url.pathname}${url.search}`);
    });
  const navigate = deps.navigate ?? ((url: string) => globalThis.location.assign(url));
  const isRecording = deps.isRecording ?? isBusy;
  /** The server changed who is signed in (signed out elsewhere, a password changed): never cut a recording off. */
  const reloadWhenNotRecording = () => {
    if (!isRecording()) return reload();
    const timer = setInterval(() => {
      if (isRecording()) return;
      clearInterval(timer);
      reload();
    }, RECORDING_POLL_MS);
  };

  const signedIn = (session: AccountSession) => {
    writeCachedSession(session);
    setGuest(false);
    reload();
  };

  return {
    get: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async verify() {
      let session: AccountSession | null;
      try {
        session = await deps.api.session();
      } catch {
        return; // offline or server trouble: keep what this phone knows
      }
      if (session && snap.mode !== "signed-in") return signedIn(session);
      if (!session && snap.mode === "signed-in") {
        writeCachedSession(null);
        return reloadWhenNotRecording();
      }
      if (session) {
        writeCachedSession(session);
        set({ session });
      }
    },

    signUp: async (body) => signedIn(await deps.api.signup(body)),
    signIn: async (body) => signedIn(await deps.api.login(body)),
    signInWith(provider) {
      navigate(`/api/auth/oauth/${provider}/start`);
    },
    continueAsGuest() {
      setGuest(true);
      reload();
    },
    leaveGuest() {
      setGuest(false);
      reload();
    },

    async signOut() {
      const owner = ownerFor(snap);
      try {
        await deps.api.logout();
      } finally {
        // A shared phone: the next person must not find this student's sessions, notes or conversations.
        await deps.forgetLocal?.(owner).catch(() => undefined);
        writeCachedSession(null);
        reload();
      }
    },

    async updateProfile(patch) {
      const session = await deps.api.updateProfile(patch);
      writeCachedSession(session);
      set({ session });
      return session;
    },

    async changePassword(body) {
      const session = await deps.api.changePassword(body);
      writeCachedSession(session);
      set({ session });
    },

    async deleteAccount(cleanup) {
      await deps.api.deleteAccount();
      await cleanup?.().catch(() => undefined);
      writeCachedSession(null);
      reload();
    },
  };
}

/** The account store, provided by main.tsx. Null in component tests and anywhere accounts are not wired. */
export const AccountContext = createContext<AccountStore | null>(null);

const NO_ACCOUNT_STORE = {
  subscribe: () => () => undefined,
  get: (): AccountSnapshot | null => null,
};

/** The account state, or null when no account store is provided (the app then behaves as before accounts). */
export function useAccount(): AccountSnapshot | null {
  const store = useContext(AccountContext);
  const source = store ?? NO_ACCOUNT_STORE;
  return useSyncExternalStore(source.subscribe, source.get, source.get);
}

export function useAccountStore(): AccountStore | null {
  return useContext(AccountContext);
}
